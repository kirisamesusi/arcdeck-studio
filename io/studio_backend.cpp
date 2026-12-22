#include "studio_backend.hpp"
#include "studio_config.hpp"

#include <algorithm>
#include <optional>
#include <shellapi.h>

namespace arcdeck {
namespace {
std::wstring upper(std::wstring value) {
  for (auto &letter : value)
    if (letter >= L'a' && letter <= L'z') letter -= L'a' - L'A';
  return value;
}

std::array<Binding, 2> bindings() { return {load_binding(1), load_binding(2)}; }

bool is_keys(const Board &board) { return board.declares_prime && board.psoc_link != 1; }

const Board &find_board(const Inventory &devices, const std::wstring &path) {
  const Board *match = nullptr;
  for (const auto &board : devices.boards) if (board.management == path && !path.empty()) {
    if (match) throw std::runtime_error("管理接口不唯一，请刷新后重试");
    match = &board;
  }
  if (!match || std::count_if(devices.boards.begin(), devices.boards.end(), [&](const auto &board) {
    return board.serial == match->serial;
  }) != 1) throw std::runtime_error("找不到唯一的 RP2040 管理接口");
  return *match;
}

const Prime &find_prime(const Inventory &devices, const std::wstring &place, bool allow_boot) {
  const Prime *match = nullptr;
  for (const auto &prime : devices.primes)
    if ((!prime.bootloader || allow_boot) && prime.location == place && !prime.hid.empty()) {
      if (match) throw std::runtime_error("PRIME USB 位置不唯一，请刷新后重试");
      match = &prime;
    }
  if (!match) throw std::runtime_error("找不到指定 USB 位置的 PRIME 触摸板");
  return *match;
}

Path binding_path(unsigned role) { return app_data() / (L"p" + std::to_wstring(role) + L".ini"); }

bool slot_busy(const Inventory &inventory, unsigned role) {
  return std::any_of(inventory.boards.begin(), inventory.boards.end(), [&](const auto &board) {
    return unsigned(board.role) == role && read_live_status(board.serial) >= 0;
  });
}

void remove_binding(const Path &path) {
  if (!DeleteFileW(path.c_str()) && GetLastError() != ERROR_FILE_NOT_FOUND &&
      GetLastError() != ERROR_PATH_NOT_FOUND)
    throw std::runtime_error("无法删除玩家绑定");
}

class BindingLock {
  Handle mutex_{CreateMutexW(nullptr, FALSE, L"Local\\ArcDeckStudioBindings")};
public:
  BindingLock() {
    const auto result = WaitForSingleObject(mutex_, 3000);
    if (result != WAIT_OBJECT_0 && result != WAIT_ABANDONED) throw std::runtime_error("玩家绑定正在更新");
  }
  ~BindingLock() { ReleaseMutex(mutex_); }
};

Json load_preferences() {
  try {
    auto file = app_data() / L"preferences.json";
    const auto roaming = environment(L"APPDATA");
    if (!std::filesystem::exists(file) && !roaming.empty())
      file = Path(roaming) / L"ArcDeck Studio" / L"preferences.json";
    auto saved = Json::parse(file_text(file, 32768));
    if (saved.get("lightingConfigured").null()) saved["lightingConfigured"] = true;
    return preferences(saved);
  } catch (const std::exception &) { return preferences(); }
}

void save_preferences(const Json &prefs) {
  std::filesystem::create_directories(app_data());
  write_text_atomic(app_data() / L"preferences.json", prefs.dump() + "\n");
}

Json current_ports(const Json &scan, const Board &board, bool require_touch = true) {
  const auto parent = std::wstring(L"USB\\VID_AFF1&PID_") + (board.role == 1 ? L"52A5\\" : L"52A6\\") + board.serial;
  Json current = Object{};
  for (const auto &port : scan.get("ports").array()) {
    if (!port.get("present").boolean() || upper(wide(port.get("parent").string())) != parent) continue;
    const auto id = upper(wide(port.get("id").string()));
    for (const auto &[mi, kind] : {std::pair{L"&MI_00\\", "touch"},
                                  {L"&MI_02\\", "management"}, {L"&MI_04\\", "lighting"}}) {
      if (id.find(mi) == std::wstring::npos) continue;
      if (!require_touch && std::string_view(kind) == "touch") continue;
      if (!current.get(kind).null()) throw std::runtime_error("COM 设备接口不唯一");
      if (port.get("disabled").boolean()) throw std::runtime_error("COM 设备接口已禁用");
      current[kind] = port.get("port");
    }
  }
  const size_t expected = require_touch ? 3 : 2;
  if (current.object().size() != expected || current.get("management").string() != utf8(board.management))
    throw std::runtime_error(require_touch ? "未完整识别当前板卡的三个 COM 接口" : "未完整识别当前板卡的灯光与管理 COM 接口");
  return current;
}

std::optional<std::string> find_mi09(const Json &scan, const Board &board) {
  const auto parent = std::wstring(L"USB\\VID_AFF1&PID_") + (board.role == 1 ? L"52A5\\" : L"52A6\\") + board.serial;
  std::optional<std::string> found;
  for (const auto &port : scan.get("ports").array()) {
    if (!port.get("present").boolean() || upper(wide(port.get("parent").string())) != parent) continue;
    const auto id = upper(wide(port.get("id").string()));
    if (id.find(L"&MI_09\\") == std::wstring::npos) continue;
    if (found || port.get("disabled").boolean()) return std::nullopt;
    const auto &name = port.get("port").string();
    if (name.empty()) return std::nullopt;
    found = name;
  }
  return found;
}

void save_text(const Path &file, const std::string &text) {
  write_text_atomic(file, text);
}

bool accept(HWND owner, const std::wstring &message, const wchar_t *title) {
  return MessageBoxW(owner, message.c_str(), title, MB_OKCANCEL | MB_ICONWARNING | MB_DEFBUTTON2) == IDOK;
}
}

StudioBackend::StudioBackend(HWND window, Path helper, Path install, Event event)
  : window_(window), helper_(std::move(helper)), install_(std::move(install)), event_(std::move(event)) {}

StudioBackend::~StudioBackend() { disconnect(false); }

std::string StudioBackend::serial() const { return utf8(board_.serial); }
unsigned StudioBackend::kind() const {
  if (backend_ == "curva") return 1;
  if (channel_.connected()) return 2;
  return 0;
}

Json StudioBackend::discovery(bool ports) {
  const auto devices = inventory();
  const auto saved = bindings();
  Array boards, primes, entries;
  for (const auto &board : devices.boards) {
    const auto &binding = saved[board.role - 1];
    const auto choice = choose(devices.boards, devices.primes, board.role, binding, saved[2 - board.role]);
    const bool selected = choice.board == &board;
    const auto *prime = paired_prime(board, devices.boards, devices.primes, binding, saved[2 - board.role]);
    const auto serial = utf8(board.serial), path = utf8(board.management);
    const auto label = path + " · " + (is_keys(board) ? "Prime Zero Keys" : "Curva Zero") + " · " +
      std::to_string(board.role) + "P · " + serial.substr(10);
    Json entry = Object{{"role", board.role}, {"serial", serial}, {"path", path},
      {"declaresPrime", board.declares_prime}, {"psocLink", board.psoc_link},
      {"location", utf8(board.location)}, {"hub", utf8(board.hub)}, {"hid", !board.input.empty()},
      {"live", read_live_status(board.serial)}, {"pinned", binding.present && binding.valid && binding.serial == board.serial},
      {"selected", selected}, {"primePort", prime ? utf8(prime->port) : ""},
      {"primeLocation", prime ? utf8(prime->location) : ""}, {"pairNeeded", is_keys(board) && !prime},
      {"backend", is_keys(board) ? "prime" : "psoc"}, {"label", label}};
    if (!path.empty()) entries.push_back(entry);
    boards.push_back(std::move(entry));
  }
  for (unsigned role = 1; role <= 2; ++role) {
    const auto &bound = saved[role - 1];
    if (!bound.present || !bound.valid || std::any_of(devices.boards.begin(), devices.boards.end(), [&](const auto &board) {
          return unsigned(board.role) == role && board.serial == bound.serial;
        })) continue;
    boards.emplace_back(Object{{"role", role}, {"serial", utf8(bound.serial)}, {"offline", true},
      {"pinned", true}, {"selected", false}, {"path", ""}, {"live", read_live_status(bound.serial)},
      {"primeLocation", utf8(bound.prime_location)}, {"backend", bound.prime_location.empty() ? "psoc" : "prime"}});
  }
  for (const auto &prime : devices.primes) {
    auto entry = prime_json(prime);
    entry["label"] = std::string(prime.bootloader ? "PRIME Touch · Bootloader" : "PRIME Touch") +
                      " · " + (prime.port.empty() ? utf8(prime.location) : utf8(prime.port));
    if (!entry.get("path").string().empty()) entries.push_back(entry);
    primes.push_back(std::move(entry));
  }
  if (ports) return entries;
  return Object{{"boards", std::move(boards)}, {"primes", std::move(primes)}};
}

Json StudioBackend::connect(const std::string &path, bool discard) {
  disconnect(false);
  const auto devices = inventory();
  const Prime *touch = nullptr;
  Json config;
  try {
    if (path.starts_with("PRIME:")) {
      const auto place = wide(std::string_view(path).substr(6));
      if (!valid_location(place)) throw std::runtime_error("PRIME USB 位置无效");
      touch = &find_prime(devices, place, true);
      backend_ = "prime-touch-only";
      info_ = Object{{"product", "PrimeTouch"}, {"serial", ""}, {"version", "—"},
                     {"psocLink", 0}, {"touchSupported", 0}};
    } else {
      board_ = find_board(devices, wide(path));
      channel_.open(board_.management);
      info_ = read_studio_board_info(channel_, board_);
      const auto &product = info_.get("product").string();
      const bool keys = product == "ArcDeck Prime Zero Keys";
      backend_ = keys ? "prime-keys-only" : "curva";
      config = decode_config(channel_.request(3));
      capabilities_ = management_capabilities(info_);
      extended_stream_ = !keys && (capabilities_ & curva_extended_telemetry);
      if (!keys) curva_map_ = config.get("map").array();
      const std::array<uint8_t, 1> on{uint8_t(extended_stream_ ? 2 : 1)};
      channel_.request(9, on);
      stream_started_ = GetTickCount64();
      const auto saved = bindings();
      auto confirmed = devices.boards;
      if (keys && !info_.get("psocLink").null() && info_.get("psocLink").integer() == 0) {
        // Let the game verify this attachment while Studio owns its management COM port.
        const auto identity = keys_identity_name(board_);
        if (board_.declares_prime && !identity.empty())
          keys_identity_.reset(CreateFileMappingW(INVALID_HANDLE_VALUE, nullptr, PAGE_READWRITE,
                                                  0, 1, identity.c_str()));
        auto &current = *std::find_if(confirmed.begin(), confirmed.end(),
          [&](const auto &candidate) { return candidate.serial == board_.serial; });
        current.psoc_link = 0;
        touch = paired_prime(current, confirmed, devices.primes, saved[board_.role - 1], saved[2 - board_.role]);
      }
      if (touch && !touch->hid.empty()) {
        backend_ = "prime-combo";
      } else touch = nullptr;
    }
    Json prime_state;
    if (touch) {
      prime_ = std::make_unique<PrimeChannel>(*touch, event_);
      controls_ = std::make_unique<PrimeControls>(*prime_);
      std::string version;
      if (!touch->bootloader && !prime_game_active(*touch)) version = controls_->version();
      prime_state = Object{{"connected", true}, {"fw", version}, {"port", utf8(touch->port)},
                           {"location", utf8(touch->location)}, {"mode", touch->bootloader ? "bootloader" : "ap"}};
      if (backend_ == "prime-touch-only") info_["version"] = version.empty() ? (touch->bootloader ? "Bootloader" : "—") : version;
    }
    path_ = path;
    next_snapshot_ = 0;
    Json state = Object{{"connected", true}, {"backend", backend_}, {"path", path}, {"info", info_},
      {"config", config}, {"prime", prime_state},
      {"capabilities", Object{{"curvaZoneDisable", bool(capabilities_ & curva_zone_disable)},
                              {"curvaOpticalLab", curva_optical_supported(backend_, info_, capabilities_)},
                              {"curvaWeakBoost", backend_ == "curva" && curva_weak_supported(capabilities_)},
                              {"curvaRebuild", backend_ == "curva" && curva_rebuild_supported(capabilities_)}}}};
    event_("connection", state);
    // On a discard reconnect, read the boot policy without writing PC preferences back.
    if (channel_.connected()) sync_lighting(discard ? Json(Object{{"lightingConfigured", false}}) : load_preferences());
    if (update_.copied && channel_.connected()) {
      const bool same = board_.serial == update_.serial && info_.get("version").string() == update_.version &&
                        kind() == update_.kind;
      event_("update-result", Object{{"ok", same}, {"message", same
        ? "已重新连接并核对板卡序列号及固件版本" : "重新连接的板卡或固件版本与更新目标不匹配"}});
      if (same) update_ = {};
    }
    return state;
  } catch (...) {
    disconnect();
    throw;
  }
}

void StudioBackend::disconnect(bool notify) {
  ++connection_generation_;
  controls_.reset();
  prime_.reset();
  keys_identity_.reset();
  if (channel_.connected()) try {
    constexpr std::array<uint8_t, 1> off{0};
    channel_.request(9, off, 150);
  } catch (const std::exception &) {}
  channel_.close();
  capabilities_ = 0;
  extended_stream_ = legacy_snapshot_ = false;
  optical_mask_ = 0;
  curva_map_.clear();
  curva_stream_.reset();
  path_.clear();
  backend_.clear();
  info_ = {};
  board_ = {};
  binary_ = {};
  reviewed_com_ = {};
  lighting_pending_ = false;
  if (notify) event_("connection", Object{{"connected", false},
    {"capabilities", Object{{"curvaZoneDisable", false}}}});
}

Json StudioBackend::read_snapshot(DWORD timeout) {
  if (!legacy_snapshot_) {
    constexpr std::array<uint8_t, 1> sections{1};
    try {
      const auto data = channel_.request(2, sections, timeout);
      legacy_snapshot_ = data.size() == 164; // Older cmd2 ignored the payload.
      return decode_snapshot(data, capabilities_);
    } catch (const DeviceStatus &e) {
      if (e.status != 2) throw;
      legacy_snapshot_ = true; // Older cmd2 rejected the payload.
    }
  }
  return decode_snapshot(channel_.request(2, {}, timeout), capabilities_);
}

bool StudioBackend::game() {
  return channel_.connected() && (read_live_status(board_.serial) >= 0 ||
    decode_snapshot(channel_.request(2), capabilities_).get("game").boolean());
}

Json StudioBackend::action(const std::string &name, const Json &arg) {
  if (!channel_.connected()) throw std::runtime_error("尚未连接 RP2040 管理接口");
  if (name == "curva-ito-status" || name == "curva-ito-mode" ||
      name == "curva-zero-drift" || name == "curva-weak-boost")
    return curva_touch(name, arg);
  if (name == "curva-optical") {
    if (!curva_optical_supported(backend_, info_, capabilities_))
      throw std::runtime_error("当前设备不支持光眼检测实验");
    const auto request = curva_optical_request(arg);
    if (request[1] && game()) throw std::runtime_error("请先退出游戏，再验证光眼");
    auto state = decode_curva_optical(channel_.request(31, request), request[1]);
    if (state.get("selected").integer() != request[1])
      throw std::runtime_error("未开启光眼检测，请重新连接");
    optical_mask_ = request[1];
    return state;
  }
  if (name == "read") return decode_config(channel_.request(3));
  if (name == "snapshot") return read_snapshot();
  if (name == "lighting-save" || name == "delay-save" || name == "psoc-link-save") {
    const Maintenance maintenance(channel_);
    channel_.request(name == "lighting-save" ? 13 : name == "delay-save" ? 20 : 16, {}, 2000);
    return true;
  }
  if (name == "lights") { channel_.request(7, byte_array(arg, 27)); return true; }
  if (name == "maintenance") {
    const std::array<uint8_t, 1> mode{uint8_t(arg.boolean())};
    channel_.request(10, mode);
    return true;
  }
  if (name == "lighting-read" || name == "lighting-apply") {
    if (info_.get("lightingPolicy").null() || info_.get("lightingPolicy").integer() != 1)
      return Object{{"supported", false}};
    if (name == "lighting-read") return decode_lighting(channel_.request(11));
    const auto payload = encode_lighting(preferences(arg));
    channel_.request(12, payload);
    auto actual = decode_lighting(channel_.request(11));
    if (encode_lighting(actual) != payload) throw std::runtime_error("灯光策略读回不一致");
    if (actual.get("dirty").boolean()) try {
      const Maintenance maintenance(channel_);
      channel_.request(13, {}, 2000);
    } catch (const DeviceStatus &e) { if (e.status != 3) throw; }
    actual = decode_lighting(channel_.request(11));
    actual["saved"] = !actual.get("dirty").boolean();
    return actual;
  }
  if (name == "delay-read" || name == "delay-apply") {
    auto decode_delay = [](const Bytes &data) -> Json {
      if (data.size() != 7 || data[6] > 1) throw std::runtime_error("设备输入延迟数据格式无效");
      const auto max_ms = le(data, 4, 2);
      const auto btn = le(data, 0, 2);
      const auto touch = le(data, 2, 2);
      if (max_ms == 0 || max_ms > 2000 || btn > max_ms || touch > max_ms)
        throw std::runtime_error("设备输入延迟数据超出范围");
      return Object{{"supported", true}, {"buttonDelayMs", btn}, {"touchDelayMs", touch},
        {"maxDelayMs", max_ms}, {"dirty", bool(data[6])}};
    };
    if (name == "delay-read") {
      try {
        auto state = decode_delay(channel_.request(18));
        state["saved"] = !state.get("dirty").boolean();
        return state;
      } catch (const DeviceStatus &e) {
        if (e.status == 1) return Object{{"supported", false}};
        throw;
      }
    }
    const auto btn = arg.get("buttonDelayMs").null() ? uint32_t(0) : arg.get("buttonDelayMs").integer(0, 1000);
    const auto touch = arg.get("touchDelayMs").null() ? uint32_t(0) : arg.get("touchDelayMs").integer(0, 1000);
    if (kind() == 2 && touch != 0) throw std::runtime_error("Prime Keys 不支持设置 RP2040 触摸延迟");
    Bytes payload;
    append_le(payload, btn, 2);
    append_le(payload, kind() == 2 ? uint32_t(0) : touch, 2);
    try {
      channel_.request(19, payload);
    } catch (const DeviceStatus &e) {
      if (e.status == 1) return Object{{"supported", false}};
      throw;
    }
    auto actual = decode_delay(channel_.request(18));
    if (actual.get("buttonDelayMs").integer() != btn ||
        actual.get("touchDelayMs").integer() != (kind() == 2 ? uint32_t(0) : touch))
      throw std::runtime_error("输入延迟读回不一致");
    if (actual.get("dirty").boolean()) try {
      const Maintenance maintenance(channel_);
      channel_.request(20, {}, 2000);
    } catch (const DeviceStatus &e) { if (e.status != 3) throw; }
    actual = decode_delay(channel_.request(18));
    actual["saved"] = !actual.get("dirty").boolean();
    return actual;
  }
  if (name == "nfc-status" || name == "nfc-probe" || name == "nfc-mode" ||
      name == "nfc-poll-pref" || name == "nfc-scan") {
    const auto &nfc_cap = info_.get("nfc");
    if (!std::holds_alternative<double>(nfc_cap.value) || nfc_cap.number() != 1)
      return unsupported_nfc_status();
    try {
      if (name != "nfc-status") {
        Bytes ctrl;
        if (name == "nfc-probe") ctrl = encode_nfc_control("probe", arg);
        else if (name == "nfc-mode") ctrl = encode_nfc_control("mode", arg.get("mode"));
        else if (name == "nfc-poll-pref") ctrl = encode_nfc_control("pollPref", arg.get("pollPref"));
        else ctrl = encode_nfc_control("studioScan", arg.get("enabled"));
        channel_.request(22, ctrl);
      }
      return decode_nfc_status(channel_.request(21));
    } catch (const DeviceStatus &e) {
      if (e.status == 1) return unsupported_nfc_status();
      throw;
    }
  }
  if (name == "nfc-light-get" || name == "nfc-light-apply" || name == "nfc-light-save") {
    const auto &nfc_cap = info_.get("nfc");
    if (!std::holds_alternative<double>(nfc_cap.value) || nfc_cap.number() != 1)
      return Object{{"supported", false}};
    try {
      if (name == "nfc-light-get") return decode_nfc_light(channel_.request(23));
      if (name == "nfc-light-apply") {
        const auto payload = encode_nfc_light(arg);
        channel_.request(24, payload);
        auto actual = decode_nfc_light(channel_.request(23));
        if (encode_nfc_light(actual) != payload) throw std::runtime_error("读卡器灯光配置读回不一致");
        return actual;
      }
      bool busy = false;
      try {
        const Maintenance maintenance(channel_);
        channel_.request(25, {}, 2000);
      } catch (const DeviceStatus &e) {
        if (e.status == 1) return Object{{"supported", false}};
        if (e.status == 3) busy = true;
        else throw;
      }
      auto actual = decode_nfc_light(channel_.request(23));
      if (busy) actual["saved"] = false; // Preserve the actual cmd23 dirty bit.
      return actual;
    } catch (const DeviceStatus &e) {
      if (e.status == 1) return Object{{"supported", false}};
      throw;
    }
  }
  if (name == "calibrate" || name.starts_with("psoc-link-")) {
    if (backend_ != "curva" || info_.get("psocLink").null() || info_.get("psocLink").integer() != 1) {
      if (name == "psoc-link-read") return Object{{"supported", false}};
      throw std::runtime_error("当前手台没有 PSoC 触摸链路");
    }
    if (name == "psoc-link-read") {
      const auto data = channel_.request(14);
      const auto baud = le(data, 0, 4);
      if (data.size() != 4 || (baud != 230400 && baud != 222222))
        throw std::runtime_error("设备返回了无效的 PSoC 速率");
      return Object{{"supported", true}, {"baud", baud}};
    }
    const Maintenance maintenance(channel_);
    if (name == "calibrate") { channel_.request(5); return true; }
    const auto baud = arg.integer();
    if (name != "psoc-link-apply" || (baud != 230400 && baud != 222222))
      throw std::runtime_error("设备不支持此触摸速率");
    Bytes bytes;
    append_le(bytes, baud, 4);
    channel_.request(15, bytes);
    if (channel_.request(14) != bytes) throw std::runtime_error("PSoC 速率读回不一致");
    channel_.request(16, {}, 2000);
    return Object{{"supported", true}, {"baud", baud}};
  }
  if (name == "apply") {
    const auto payload = encode_config(arg);
    const Maintenance maintenance(channel_);
    if (kind() == 2) {
      const auto before = channel_.request(3);
      static_cast<void>(decode_config(before));
      if (!std::equal(payload.begin(), payload.begin() + 102, before.begin()) || payload[120] != before[120])
        throw std::runtime_error("Prime Keys 不支持修改触摸阈值、映射或数据格式");
    }
    channel_.request(4, payload);
    const auto actual = channel_.request(3);
    auto config = decode_config(actual);
    if (backend_ == "curva") {
      const auto &map = config.get("map");
      if (map.dump() != Json(curva_map_).dump()) {
        channel_.take_stream();
        curva_stream_.reset();
        curva_map_ = map.array();
      }
    }
    if (actual != payload) throw std::runtime_error("设备参数读回不一致");
    return config;
  }
  if (name == "save") {
    const Maintenance maintenance(channel_);
    channel_.request(6, {}, 2000);
    return true;
  }
  if (name == "restart" || name == "bootsel") {
    if (name == "bootsel" && (uf2_.bytes.empty() || kind() != uf2_.info.get("targetKind").integer()))
      throw std::runtime_error("所选 UF2 与当前硬件不符");
    std::optional<UpdateLock> bootsel_lock;
    if (name == "bootsel") bootsel_lock.emplace(bootsel_mutex);
    const Maintenance maintenance(channel_);
    if (name == "restart") {
      try { channel_.request(17); }
      catch (const DeviceStatus &e) { if (e.status == 1) return false; throw; }
    } else {
      if (!valid_location(board_.location)) throw std::runtime_error("无法确定当前板卡的物理 USB 位置");
      constexpr std::array<uint8_t, 4> boot{'B', 'O', 'O', 'T'};
      const auto entered = filetime_now();
      channel_.request(8, boot);
      update_ = {board_.location, board_.serial, kind(), uf2_.info.get("version").string(), false, entered};
    }
    channel_.close();
    disconnect();
    return true;
  }
  throw std::runtime_error("未知的设备操作");
}

Json StudioBackend::curva_touch(std::string_view name, const Json &arg) {
  constexpr uint8_t set_mode = 0x1b, save_ref = 0x1c, start_cal = 0x1d, telemetry = 0x1e;
  const bool boot = capabilities_ & curva_boot_cal;
  const uint8_t view = curva_telemetry_view(capabilities_);
  if (backend_ != "curva") throw std::runtime_error("当前硬件不支持 Curva ITO 稳星");
  const auto optional_flag = [&](std::string_view key) {
    if (arg.null()) return false;
    const auto &fields = arg.object();
    const auto value = fields.find(key);
    return value != fields.end() && value->second.boolean();
  };
  if (name == "curva-weak-boost") {
    const auto request = curva_weak_request(capabilities_, arg);
    channel_.request(32, request);
  }
  if (name == "curva-ito-mode") {
    const auto mode = arg.get("mode").integer(0, 2);
    const std::array<uint8_t, 2> payload{uint8_t(mode), uint8_t(optional_flag("save"))};
    const Maintenance maintenance(channel_);
    channel_.request(set_mode, payload, 2000);
  }
  const auto config = decode_config(channel_.request(3));
  const auto &map = config.get("map").array();
  const auto read_status = [&](bool confirmed, DWORD timeout) {
    const uint8_t flags = view | uint8_t(confirmed);
    const auto payload = std::span<const uint8_t>(&flags, flags ? 1 : 0);
    return decode_curva_telemetry(channel_.request(telemetry, payload, timeout), map, capabilities_);
  };
  if (name != "curva-zero-drift") {
    auto status = read_status(false, 1000).status;
    status["dirty"] = read_snapshot().get("itoDirty");
    return status;
  }

  const bool save = optional_flag("saveRef"), rebuild = optional_flag("rebuild");
  const auto request = curva_calibration_request(capabilities_, rebuild);
  auto old_base = decode_curva_samples(channel_.request(start_cal, request), map);
  // Allow the full firmware deadline plus one final management round trip.
  const auto deadline = GetTickCount64() + (boot ? 11000 : 500);
  CurvaTouchTelemetry result;
  for (;;) {
    const auto now = GetTickCount64();
    if (now >= deadline) throw std::runtime_error("Curva 零漂校准应答超时");
    result = read_status(true, DWORD(deadline - now));
    if (!result.status.get("calibrating").boolean()) break;
    Sleep(boot ? 80 : 15);
  }
  const bool confirmed = curva_calibration_confirmed(result, rebuild);
  bool saved_ref = false;
  if (confirmed && save) {
    try {
      const Maintenance maintenance(channel_);
      channel_.request(save_ref, {}, 2000);
      saved_ref = true;
    } catch (const DeviceStatus &e) {
      // The calibration succeeded even if persistence was refused.
      if (e.status != 3 && e.status != 5 && !(rebuild && e.status == 4)) throw;
    }
  }
  Json response = Object{{"ok", confirmed}, {"faultZones", result.status.get("faultZones")},
    {"stage", result.status.get("stage")}, {"isolatedPhysMask", result.status.get("isolatedPhysMask")},
    {"isolatedZones", result.status.get("isolatedZones")},
    {"faultCodes", result.status.get("faultCodes")},
    {"oldBase", std::move(old_base)}, {"newBase", result.status.get("base")}, {"savedRef", saved_ref}};
  if (curva_weak_supported(capabilities_))
    for (const auto key : {"weakMask", "weakZones", "weakBoostMask", "weakBoostZones"})
      response[key] = result.status.get(key);
  return response;
}

Json StudioBackend::bind(const std::wstring &port, const std::wstring &target) {
  if (!backend_.empty()) throw std::runtime_error("请先断开 Studio 管理连接");
  const auto devices = inventory();
  const auto board = find_board(devices, port);
  if (slot_busy(devices, board.role)) throw std::runtime_error("该玩家的 ArcDeck IO 正在运行，请先退出游戏");
  const bool automatic = target == L"auto", psoc = target == L"psoc";
  if (!automatic && ((psoc && is_keys(board)) || (!psoc && !is_keys(board))))
    throw std::runtime_error("所选触摸后端与主控硬件不符");
  std::wstring detail;
  if (!automatic && !psoc) {
    if (!valid_location(target)) throw std::runtime_error("PRIME USB 位置无效");
    const auto &prime = find_prime(devices, target, false);
    detail = L"将触摸板 " + prime.port + L"（" + target + L"）绑定到此 RP2040。\n请确认这两块板属于同一台手台。";
  } else detail = automatic ? L"清除此角色的手动绑定并恢复自动识别。" : L"固定此角色使用所选 Curva 主控。";
  if (!accept(window_, std::to_wstring(board.role) + L"P · " + board.serial + L"\n" + detail, L"确认 ArcDeck 游戏绑定"))
    return false;
  const BindingLock lock;
  const auto refreshed = inventory();
  const auto &current = find_board(refreshed, port);
  if (current.serial != board.serial || current.role != board.role || current.location != board.location || slot_busy(refreshed, board.role))
    throw std::runtime_error("绑定目标或游戏会话已变化，请重新确认");
  const auto path = binding_path(board.role);
  if (automatic) {
    remove_binding(path);
    return true;
  }
  if (!psoc) {
    static_cast<void>(find_prime(refreshed, target, false));
    const auto other = load_binding(3 - board.role);
    if (other.present && other.valid && other.prime_location == target)
      throw std::runtime_error("此 PRIME 已绑定到另一位玩家");
  }
  std::filesystem::create_directories(path.parent_path());
  write_text_atomic(path, "serial=" + utf8(board.serial) + "\nprime=" + (psoc ? "" : utf8(target)) + "\n");
  return true;
}

Json StudioBackend::migrate(const Json &request) {
  if (!backend_.empty()) throw std::runtime_error("请先断开 Studio 管理连接");
  const auto serial = upper(wide(request.get("serial").string()));
  const auto from = request.get("from").integer(1, 2), to = request.get("to").integer(1, 2);
  if (!valid_serial(serial) || from == to) throw std::runtime_error("角色迁移参数无效");
  // check=true is the dual-1P wizard's preflight, run before any role is
  // written: the board must still be on `from` and nothing may own `to`.
  const bool check = !request.get("check").null() && request.get("check").boolean();
  const unsigned at = check ? from : to;
  const auto devices = inventory();
  if (std::count_if(devices.boards.begin(), devices.boards.end(), [&](const auto &board) {
    return board.serial == serial;
  }) != 1 || std::none_of(devices.boards.begin(), devices.boards.end(), [&](const auto &board) {
    return board.serial == serial && unsigned(board.role) == at && !board.management.empty();
  })) throw std::runtime_error(check ? "所选手台已变化，请刷新后重试" : "未检测到目标角色下的同一块 RP2040");
  const auto slot = std::to_string(to) + "P";
  if (check && std::any_of(devices.boards.begin(), devices.boards.end(), [&](const auto &board) {
        return unsigned(board.role) == to && board.serial != serial;
      }))
    throw std::runtime_error(slot + " 已有其他手台在线；双打最多两台，请先拔下多余的手台");
  const BindingLock lock;
  if (slot_busy(devices, from) || slot_busy(devices, to)) throw std::runtime_error("请退出游戏后迁移绑定");
  const auto source = load_binding(from), target = load_binding(to);
  const bool pinned = source.present && source.valid && source.serial == serial;
  if (check) {
    if (target.present && (!target.valid || target.serial != serial ||
                           (pinned && target.prime_location != source.prime_location)))
      throw std::runtime_error(slot + " 已绑定其他手台或触摸板，请先在设置页恢复 " + slot + " 自动识别");
    return Object{{"ok", true}, {"migrate", pinned}};
  }
  if (!pinned) return false;
  if (target.present && (!target.valid || target.serial != serial || target.prime_location != source.prime_location))
    throw std::runtime_error("目标角色已绑定其他设备或触摸板");
  const auto origin = binding_path(from), destination = binding_path(to);
  if (target.present) remove_binding(origin);
  else if (!MoveFileExW(origin.c_str(), destination.c_str(), MOVEFILE_WRITE_THROUGH))
    throw std::runtime_error("未能迁移玩家绑定");
  return true;
}

void StudioBackend::refresh_bootsel() {
  // A BOOTSEL record older than its window no longer describes whatever is
  // plugged in now; flashing falls back to the cold-boot model confirmation.
  if (update_.kind && !update_.copied && !bootsel_record_fresh(update_.entered, filetime_now())) update_ = {};
}

unsigned StudioBackend::firmware_target() {
  if (uf2_.bytes.empty()) throw std::runtime_error("请先选择并校验 UF2 固件");
  if (!backend_.empty()) throw std::runtime_error("请让 RP2040 进入 BOOTSEL 后再刷写");
  const unsigned target = uf2_.info.get("targetKind").integer();
  if (update_.kind && !update_.copied && update_.kind != target)
    throw std::runtime_error("目标 UF2 与进入 BOOTSEL 的硬件不符");
  return target;
}

Json StudioBackend::firmware(std::string_view op, const Path &selected) {
  refresh_bootsel();
  if (op == "choose-firmware") {
    const auto &file = selected;
    if (file.empty()) return {};
    if (_wcsicmp(file.extension().c_str(), L".uf2") != 0) throw std::runtime_error("请选择 .uf2 固件");
    auto bytes = read_file(file, 4 * 1024 * 1024);
    const Path sidecar(file.wstring() + L".json");
    const auto manifest = std::filesystem::exists(sidecar) ? Json::parse(file_text(sidecar, 65536)) : Json{};
    auto details = inspect_uf2(bytes, manifest);
    if ((!backend_.empty() && kind() != details.get("targetKind").integer()) ||
        (update_.kind && !update_.copied && update_.kind != details.get("targetKind").integer()))
      throw std::runtime_error("所选 UF2 与当前硬件不符，禁止跨硬件刷写");
    details["name"] = utf8(file.filename().wstring());
    uf2_ = {std::move(bytes), details, {}};
    return details;
  }
  if (op == "enter-boot") return action("bootsel", {});
  const auto &root = selected;
  if (root.empty()) return false;
  const UpdateLock flash_lock(bootsel_mutex);
  const unsigned target = firmware_target();
  const auto boot_device = rp2040_boot_device(root.wstring());
  const auto &place = boot_device.location;
  if (place.empty()) throw std::runtime_error("所选启动盘无法验证为 RP2040 ROM BOOTSEL 设备");
  if (update_.kind && !update_.copied) {
    // The record names a USB port, not a board: it only vouches for this drive
    // when the original board actually left (its serial is gone from the
    // system) and this ROM device enumerated after our BOOT command, inside the
    // window. Anything else (board swapped before choosing the drive, stale
    // record, pre-existing BOOTSEL board) is treated as a cold BOOTSEL board.
    const auto devices = inventory();
    const bool original_online = std::any_of(devices.boards.begin(), devices.boards.end(),
      [&](const auto &board) { return board.serial == update_.serial; });
    const auto now = filetime_now();
    if (original_online || !bootsel_record_fresh(update_.entered, now)) update_ = {};
    else if (place == update_.location &&
             !bootsel_record_valid(update_.entered, now, boot_device.arrival, original_online))
      update_ = {};
  }
  // Pin an open read handle to INFO_UF2.TXT across the confirmation dialog:
  // unplugging and re-plugging another board into the same USB port dismounts
  // the volume and invalidates this handle even if drive letter & path match.
  Handle boot_anchor(CreateFileW((root / L"INFO_UF2.TXT").c_str(), GENERIC_READ,
                                 FILE_SHARE_READ | FILE_SHARE_WRITE, nullptr, OPEN_EXISTING,
                                 FILE_ATTRIBUTE_NORMAL, nullptr));
  if (!boot_anchor.valid()) throw std::runtime_error("无法读取设备启动盘 INFO_UF2.TXT");
  const auto read_anchor = [&]() -> std::string {
    LARGE_INTEGER zero{};
    if (!SetFilePointerEx(boot_anchor, zero, nullptr, FILE_BEGIN))
      throw std::runtime_error("BOOTSEL 启动盘已变化");
    std::string text;
    std::array<char, 512> chunk{};
    while (text.size() <= 2048) {
      DWORD count{};
      if (!ReadFile(boot_anchor, chunk.data(), DWORD(chunk.size()), &count, nullptr))
        throw std::runtime_error("BOOTSEL 启动盘已变化");
      if (!count) break;
      text.append(chunk.data(), count);
    }
    if (text.size() > 2048) throw std::runtime_error("INFO_UF2.TXT 长度异常");
    return text;
  };
  BY_HANDLE_FILE_INFORMATION anchor_before{};
  if (!GetFileInformationByHandle(boot_anchor, &anchor_before))
    throw std::runtime_error("无法验证 BOOTSEL 启动盘句柄信息");
  const auto boot = read_anchor();
  if (boot.find("UF2 Bootloader") == std::string::npos || boot.find("Board-ID: RPI-RP2") == std::string::npos)
    throw std::runtime_error("设备启动盘标识与 RP2040 ROM 不匹配");
  const bool recorded = update_.kind && !update_.copied;
  if (recorded && place != update_.location)
    throw std::runtime_error("所选启动盘与进入 BOOTSEL 的板卡 USB 位置不一致");
  // Standard RP2040 ROM BOOTSEL volumes only expose INFO_UF2.TXT and INDEX.HTM;
  // Studio's recorded BOOTSEL device + USB location identifies boards entered from
  // Studio, optional CURRENT.UF2 is verified if present, and cold BOOTSEL asks.
  const auto installed = installed_target_kind(root);
  const auto gate = bootsel_gate(target, recorded ? update_.kind : 0u, installed);
  if (gate == FlashGate::block) {
    const auto owner = installed && installed != target ? installed : update_.kind;
    throw std::runtime_error(std::string("这块板属于") + (owner == 1 ? "Curva 主控" : "Prime Zero Keys") +
                             "，与所选 UF2 不符，已阻止跨硬件刷写");
  }
  if (gate == FlashGate::ask) {
    const auto answer = MessageBoxW(window_,
      L"RP2040 ROM 启动盘不提供板载固件自识别信息（冷启动 BOOTSEL、空白板或其他固件），无法自动确认硬件。\n"
      L"请选择这块板实际的硬件：\n\n是：Curva 主控\n否：Prime Zero Keys\n取消：退出更新",
      L"确认 BOOTSEL 板卡型号", MB_YESNOCANCEL | MB_ICONQUESTION | MB_DEFBUTTON3);
    if (answer != IDYES && answer != IDNO) return false;
    if (target != (answer == IDYES ? 1u : 2u)) throw std::runtime_error("UF2 与所选板卡不符，已阻止刷写");
  }
  const auto message = L"将 " + wide(uf2_.info.get("version").string()) + L" 写入 " + root.wstring() +
    (target == 1 ? L" 的 Curva 主控。\n" : L" 的 Prime Zero Keys。\n") + L"正在写入时请勿拔线或断电。";
  if (!accept(window_, message, L"确认 RP2040 固件更新")) return false;
  BY_HANDLE_FILE_INFORMATION anchor_after{};
  if (rp2040_boot_location(root.wstring()) != place ||
      !GetFileInformationByHandle(boot_anchor, &anchor_after) ||
      anchor_after.dwVolumeSerialNumber != anchor_before.dwVolumeSerialNumber ||
      anchor_after.nFileIndexHigh != anchor_before.nFileIndexHigh ||
      anchor_after.nFileIndexLow != anchor_before.nFileIndexLow ||
      read_anchor() != boot)
    throw std::runtime_error("BOOTSEL 启动盘已变化");
  const auto installed_after = installed_target_kind(root);
  if (bootsel_gate(target, recorded ? update_.kind : 0u, installed_after) == FlashGate::block) {
    const auto owner = installed_after && installed_after != target ? installed_after : update_.kind;
    throw std::runtime_error(std::string("这块板属于") + (owner == 1 ? "Curva 主控" : "Prime Zero Keys") +
                             "，与所选 UF2 不符，已阻止跨硬件刷写");
  }
  boot_anchor.reset();
  write_file(root / L"ARCDECK.UF2", uf2_.bytes);
  if (update_.kind && place == update_.location) {
    update_.version = uf2_.info.get("version").string();
    update_.copied = true;
  }
  return Object{{"copied", true}, {"message", "固件已复制，等待设备重启后重新连接核对版本"}};
}

FileOperation StudioBackend::config_file(std::string_view op, const Json &args) {
  if (op == "export-csv") {
    const auto &rows = args.at(0).array();
    if (rows.size() > 3000) throw std::runtime_error("采样记录超出 3000 行");
    std::string text = "\xef\xbb\xbftime_ms";
    for (const auto *key : {"raw_", "baseline_"})
      for (int i = 0; i < 34; ++i) text += "," + std::string(key) + std::to_string(i);
    for (const auto &row : rows) {
      if (row.array().size() != 69) throw std::runtime_error("采样记录字段数不匹配");
      text += "\r\n";
      for (size_t i = 0; i < 69; ++i) {
        static_cast<void>(row.at(i).number());
        if (i) text += ',';
        text += row.at(i).dump();
      }
    }
    return {{L"导出触摸采样 CSV", L"*.csv", L"arcdeck-capture.csv"},
      [text = std::move(text)](const Path &file) {
        if (file.empty()) return false;
        save_text(file, text);
        return true;
      }};
  }
  if (backend_.empty()) throw std::runtime_error("请先连接要导入或导出配置的设备");
  if (op == "import-config") {
    return {{L"导入 ArcDeck 配置", backend_ == "curva" ? L"*.ini;*.json" : L"*.json"},
      [base = args.at(0), backend = backend_](const Path &file) -> Json {
        if (file.empty()) return {};
        return parse_config(file_text(file, 32768), base, backend);
      }};
  }
  const auto format = args.at(2).null() ? "ini" : args.at(2).string();
  auto text = serialize_config(args.at(0), args.at(1), format, backend_);
  const bool ini = format == "ini" || format == "legacy-ini";
  return {{L"导出 ArcDeck 配置", ini ? L"*.ini" : L"*.json",
                                 ini ? L"arcdeck-config.ini" : L"arcdeck-config.json"},
    [text = std::move(text)](const Path &file) {
      if (file.empty()) return false;
      save_text(file, text);
      return true;
    }};
}

Json StudioBackend::com(std::string_view op, const Json &arg) {
  const bool available = std::filesystem::is_regular_file(helper_);
  if (op == "com-capabilities") return Object{{"available", available}};
  const bool curva = backend_ == "curva";
  const auto *touch = prime_ && !prime_->device().bootloader && !prime_->device().port_instance.empty()
    ? &prime_->device() : nullptr;
  const bool has_rp = channel_.connected() && !board_.serial.empty();
  const bool combo = touch && has_rp;
  const auto fw_nfc_ready = [&]() -> bool {
    if (!has_rp) return false;
    try {
      const auto nfc = action("nfc-status", {});
      return !nfc.get("supported").null() && nfc.get("supported").boolean() &&
             nfc.get("module").string() == "ready";
    } catch (const std::exception &) {
      return false;
    }
  };
  const auto read_current = [&](const Json &scan, bool nfc_ready) -> Json {
    if (combo) {
      auto rp = current_ports(scan, board_, false);
      const auto mi09 = nfc_ready ? find_mi09(scan, board_) : std::nullopt;
      return Object{{"touch", utf8(touch->port)}, {"lighting", rp.get("lighting")},
                    {"management", rp.get("management")}, {"nfc", mi09 ? Json(*mi09) : Json(nullptr)}};
    }
    if (touch) return Object{{"touch", utf8(touch->port)}, {"nfc", nullptr}};
    auto rp = current_ports(scan, board_, true);
    const auto mi09 = nfc_ready ? find_mi09(scan, board_) : std::nullopt;
    rp["nfc"] = mi09 ? Json(*mi09) : Json(nullptr);
    return rp;
  };
  if (op == "com-current") {
    if (!available) return {};
    if (combo || (curva && has_rp)) {
      const auto scan = port_helper(helper_, {L"--inventory"});
      auto current = read_current(scan, fw_nfc_ready());
      const bool nfc_ready = !current.get("nfc").null();
      return Object{{"current", std::move(current)}, {"serial", serial()}, {"role", board_.role},
                    {"nfcReady", nfc_ready}};
    }
    if (touch)
      return Object{{"current", Object{{"touch", utf8(touch->port)}, {"nfc", nullptr}}},
                    {"role", board_.role}, {"nfcReady", false}};
    return {};
  }
  if (!available || (!curva && !touch)) throw std::runtime_error("COM 适配需要端口助手和可用的游戏串口");
  if (game() || (touch && prime_game_active(*touch))) throw std::runtime_error("请关闭游戏后再适配 COM 口");
  if (has_rp && decode_config(channel_.request(3)).get("role").integer() != unsigned(board_.role))
    throw std::runtime_error("请先保存角色并重启手台，再适配 COM 口");
  if (op == "com-preview") {
    auto scan = port_helper(helper_, {L"--inventory"});
    const auto current = read_current(scan, fw_nfc_ready());
    const bool include_nfc = !current.get("nfc").null();
    const auto role = touch && !board_.role ? arg.integer(1, 2) : unsigned(board_.role);
    Json request = Object{{"schema", 1}, {"role", role}, {"includeNfc", include_nfc}, {"inventory", std::move(scan)}};
    if (touch) {
      request["primeId"] = utf8(touch->port_instance);
      request["primePort"] = utf8(touch->port);
    }
    if (curva || combo) {
      request["serial"] = serial();
      request["managementPort"] = path_;
    }
    const auto plan = port_helper(helper_, {L"--plan"}, request);
    const auto ticket = token();
    reviewed_com_ = Object{{"request", request}, {"ticket", ticket}, {"plan", plan}};
    com_expiry_ = GetTickCount64() + 120000;
    return Object{{"token", ticket}, {"plan", plan}, {"current", current}};
  }
  const auto review = std::exchange(reviewed_com_, Json{});
  if (review.null() || review.get("ticket").string() != arg.string() || GetTickCount64() > com_expiry_)
    throw std::runtime_error("COM 适配方案已过期，请重新预览");
  const auto &request = review.get("request"), &plan = review.get("plan");
  const bool req_prime = !request.get("primeId").null(), req_rp = !request.get("serial").null();
  const bool req_nfc = !request.get("includeNfc").null() && request.get("includeNfc").boolean();
  if (req_prime != bool(touch) || req_rp != (curva || combo) ||
      (req_prime && (request.get("primeId").string() != utf8(touch->port_instance) ||
                     request.get("primePort").string() != utf8(touch->port))) ||
      (req_rp && (request.get("serial").string() != serial() || request.get("managementPort").string() != path_ ||
                  request.get("role").integer() != unsigned(board_.role))) ||
      (req_nfc && (!has_rp || !fw_nfc_ready())))
    throw std::runtime_error("COM 适配目标已变化");
  // A plan that migrates COM1/COM2 for the reader is only valid while cmd 21
  // still reports module == ready over the management port we are about to use.
  const auto require_nfc_ready = [&] {
    if (req_nfc && (!channel_.connected() || serial() != request.get("serial").string() || !fw_nfc_ready()))
      throw std::runtime_error("读卡器模块已断开或未就绪，未修改任何端口，请重新预览");
  };
  if (!plan.get("needsAdmin").boolean()) {
    Json fast;
    try {
      Json live_request = request;
      const auto live_inv = port_helper(helper_, {L"--inventory"});
      live_request["inventory"] = live_inv;
      const auto live_plan = port_helper(helper_, {L"--plan"}, live_request);
      if (live_plan.get("needsAdmin").boolean() ||
          live_plan.get("nfc").null() != plan.get("nfc").null() ||
          (!plan.get("nfc").null() && live_plan.get("nfc").string() != plan.get("nfc").string()))
        throw std::runtime_error("COM 端口状态已变化，请重新预览");
      const auto &live_nums = live_inv.get("live").array();
      for (const char *key : {"touch", "lighting", "management", "nfc"}) {
        const auto &val = live_plan.get(key);
        if (val.null()) continue;
        const auto s = val.string();
        if (s.size() <= 3) throw std::runtime_error("COM 端口状态已变化，请重新预览");
        const auto num = std::stoul(s.substr(3));
        bool online = false;
        for (const auto &entry : live_nums)
          if (entry.integer() == num) { online = true; break; }
        if (!online) throw std::runtime_error("COM 端口状态已变化，请重新预览");
      }
      fast = Object{{"ok", true}, {"plan", live_plan}, {"reconnected", true}, {"message", "端口已经适配"}};
    } catch (const std::exception &) {
      throw std::runtime_error("COM 端口状态已变化，请重新预览");
    }
    require_nfc_ready();
    return fast;
  }
  // Last cmd 21 check over the still-open management port before it is closed
  // for the elevation prompt (the helper itself cannot talk to the firmware).
  require_nfc_ready();
  const auto board = board_;
  const auto original_path = path_;
  const auto original_touch = touch ? *touch : Prime{};
  disconnect();
  event_("com-status", Object{{"stage", "planned"}, {"plan", plan}, {"message", "等待 Windows 管理员授权"}});
  Json result;
  try { result = apply_port_plan(helper_, request); }
  catch (const std::exception &e) {
    result = Object{{"ok", false}, {"rollbackComplete", false}, {"error", e.what()}, {"message", "端口适配未完成"}};
  }
  const bool ok = !result.get("ok").null() && result.get("ok").boolean();
  const auto &rb = result.get("rollbackComplete");
  const bool uncertain = !ok && (rb.null() || !rb.boolean());
  if (result.get("plan").null()) result["plan"] = plan;
  const auto planned_mgmt = (curva || combo) && !plan.get("management").null()
    ? plan.get("management").string() : original_path;
  const auto target = ok ? planned_mgmt : original_path;
  const auto planned_touch = !curva && !plan.get("touch").null()
    ? wide(plan.get("touch").string()) : original_touch.port;
  const auto touch_port = ok ? planned_touch : original_touch.port;
  event_("com-status", Object{{"stage", "reconnecting"}, {"plan", plan}, {"message", "正在重新识别管理接口"}});
  bool connected = false;
  for (unsigned tries = 0; tries < 8 && !connected; ++tries) {
    Sleep(tries ? 700 : 400);
    try {
      const auto devices = inventory();
      std::string connect_path = target;
      std::wstring expected_touch = touch_port;
      if (board.role) {
        const Board *matched = nullptr;
        if (uncertain) {
          for (const auto &b : devices.boards)
            if (b.serial == board.serial && b.role == board.role && b.location == board.location &&
                (utf8(b.management) == original_path || utf8(b.management) == planned_mgmt)) {
              matched = &b;
              break;
            }
        } else {
          const auto &candidate = find_board(devices, wide(target));
          if (candidate.serial == board.serial && candidate.role == board.role && candidate.location == board.location)
            matched = &candidate;
        }
        if (!matched) continue;
        connect_path = utf8(matched->management);
      }
      if (!curva) {
        const auto &candidate = find_prime(devices, original_touch.location, false);
        if (candidate.port_instance != original_touch.port_instance) continue;
        if (uncertain) {
          if (candidate.port != original_touch.port && candidate.port != planned_touch) continue;
          expected_touch = candidate.port;
        } else if (candidate.port != touch_port) continue;
      }
      connect(connect_path);
      connected = board_.serial == board.serial && board_.role == board.role &&
        (curva || (prime_ && prime_->device().location == original_touch.location && prime_->device().port == expected_touch));
      if (!connected) disconnect();
    } catch (const std::exception &) {}
  }
  result["reconnected"] = connected;
  if (!connected) result["message"] = result.get("message").string() + " 管理接口尚未恢复，请重新连接手台。";
  return result;
}

void StudioBackend::sync_lighting(const Json &prefs) {
  try {
    const auto state = prefs.get("lightingConfigured").boolean() ? action("lighting-apply", prefs)
                                                                 : action("lighting-read", {});
    lighting_pending_ = !state.get("saved").null() && !state.get("saved").boolean();
    next_lighting_ = GetTickCount64() + 1000;
    event_("lighting-status", state);
  } catch (const std::exception &e) {
    lighting_pending_ = false;
    event_("lighting-status", Object{{"supported", true}, {"error", e.what()}});
  }
}

bool StudioBackend::picks_file(std::string_view op) {
  return op == "choose-firmware" || op == "install-firmware" || op == "prime-firmware-choose" ||
         op == "export-config" || op == "import-config" || op == "export-csv";
}

FileOperation StudioBackend::prepare_file(std::string_view op, const Json &args) {
  static_cast<void>(args.array());
  if (online_update_.running()) throw UpdateFailure("busy", "在线更新任务正在运行");
  if (op == "choose-firmware") {
    uf2_ = {};
    return {{L"选择 ArcDeck RP2040 UF2", L"*.uf2"},
      [this](const Path &file) { return firmware("choose-firmware", file); }};
  }
  if (op == "install-firmware") {
    refresh_bootsel();
    static_cast<void>(firmware_target());
    return {{L"选择 RP2040 BOOTSEL 启动盘根目录", L"*", nullptr, true},
      [this](const Path &file) { return firmware("install-firmware", file); }};
  }
  if (op == "prime-firmware-choose") {
    binary_ = {};
    if (!prime_) throw std::runtime_error("请先连接 PRIME 触摸板");
    return {{L"选择 PRIME Touch 固件", L"*.bin"}, [this](const Path &file) -> Json {
      if (file.empty()) return {};
      if (_wcsicmp(file.extension().c_str(), L".bin") != 0) throw std::runtime_error("请选择 .bin 固件");
      auto bytes = read_file(file, 128 * 1024);
      auto details = prime_image_info(bytes);
      const auto ticket = token();
      details["token"] = ticket;
      details["name"] = utf8(file.filename().wstring());
      binary_ = {std::move(bytes), details, ticket};
      return details;
    }};
  }
  return config_file(op, args);
}

void StudioBackend::check_updates(const Json &args, OnlineUpdate::CheckDone done) {
  const bool force = !args.array().empty() && args.at(0).boolean();
  online_update_.check_async(force, std::move(done));
}

Json StudioBackend::dispatch(std::string_view op, const Json &args, const std::function<void(Json)> &respond) {
  static_cast<void>(args.array());
  if (op == "hello") return Object{{"v", 1}, {"host", "webview2"},
    {"capabilities", Object{{"desktop", true}, {"prime", true}, {"roleRestart", true},
#if defined(ARCDECK_TEST_BUILD) && ARCDECK_TEST_BUILD
                            {"testBuild", true},
#endif
                            {"rolePreflight", true}, {"bootselVerify", true}, {"onlineUpdate", true},
                            {"closeGuard", true}, {"discardFirmwareChanges", true}}}};
  if (op == "update-job-status") return online_update_.status(args.at(0).string());
  if (online_update_.running()) throw UpdateFailure("busy", "在线更新任务正在运行");
  if (op == "update-check") throw std::logic_error("update-check 必须经由异步检查通道");
  if ((op == "studio-update-start" || op == "firmware-online-flash") && online_update_.checking())
    throw UpdateFailure("busy", "正在检查更新，请稍候再试");
  if (op == "studio-update-start") {
    const auto offer = online_update_.offer(args.at(0).string());
    require_current_offer(offer);
    if (offer.target != "studio") throw UpdateFailure("wrong-target", "此制品不是 Studio 更新");
    studio_update_job_ = online_update_.start(
      [path = install_, offer](std::stop_token job_stop, const UpdateProgress &progress) {
        stage_studio_update(path, offer, job_stop, progress);
        return std::string();
      }, "更新程序已启动，Studio 即将重启");
    return Object{{"jobId", studio_update_job_}};
  }
  if (op == "firmware-online-flash") {
    const auto offer = online_update_.offer(args.at(0).string());
    require_current_offer(offer);
    if (!channel_.connected() || args.at(1).string() != serial() || !valid_serial(board_.serial) ||
        !valid_location(board_.location))
      throw UpdateFailure("device-changed", "当前连接的板卡与请求的序列号不符");
    const auto [force_reflash, policy] = firmware_flash_options(args);
    const FirmwareUpdateTarget target{board_, kind(), info_, prime_ ? std::optional(prime_->device()) : std::nullopt,
                                      policy};
    check_firmware_offer(target, offer, online_update_.offers(), force_reflash);
    if (force_reflash && !compare_update_versions(offer.release.get("version").string(), info_.get("version").string()) &&
        !accept(window_, L"即将对 " + board_.serial + L" 重刷相同版本的固件。仅在修复设备时继续。",
                L"确认救援重刷"))
      throw UpdateFailure("cancelled", "已取消同版本救援重刷");
    if (game() || (target.touch && prime_game_active(*target.touch)))
      throw UpdateFailure("game-running", "请先退出游戏再更新固件");
    if (policy == FirmwareConfigPolicy::saved) {
      auto snapshot = read_snapshot();
      if (legacy_snapshot_) {
        snapshot["lightingDirty"] = action("lighting-read", {}).get("dirty");
        snapshot["delayDirty"] = action("delay-read", {}).get("dirty");
        snapshot["nfcLightDirty"] = action("nfc-light-get", {}).get("dirty");
      }
      require_saved_sections(snapshot);
    }
    online_reconnect_ = Reconnect{board_, policy == FirmwareConfigPolicy::discard};
    update_ = {};
    // The job opens its own control channel after Studio has released the COM port.
    disconnect(false);
    const auto id = online_update_.start(
      [target, offer](std::stop_token job_stop, const UpdateProgress &progress) {
        return flash_online_firmware(target, offer, job_stop, progress);
      }, "固件版本与板卡已核对，配置已恢复");
    return Object{{"jobId", id}};
  }
  if (op == "inventory" || op == "ports") return discovery(op == "ports");
  if (op == "connect") return connect(args.at(0).string());
  if (op == "disconnect") { disconnect(); return true; }
  if (op == "action") return action(args.at(0).string(), args.at(1));
  if (op == "bind-board") return bind(wide(args.at(0).string()), wide(args.at(1).string()));
  if (op == "migrate-binding") return migrate(args.at(0));
  if (op == "enter-boot") return firmware(op);
  if (op == "load-preferences") return load_preferences();
  if (op == "save-preferences") {
    auto prefs = preferences(args.at(0));
    prefs["lightingConfigured"] = true;
    save_preferences(prefs);
    if (channel_.connected()) sync_lighting(prefs);
    return prefs;
  }
  if (op == "com-capabilities" || op == "com-current" || op == "com-preview" || op == "com-apply")
    return com(op, args.at(0));
  if (op == "toggle-maximize") {
    const bool maximize = !IsZoomed(window_);
    PostMessageW(window_, WM_SYSCOMMAND, maximize ? SC_MAXIMIZE : SC_RESTORE, 0);
    return maximize;
  }
  if (op == "prime-manifest-fetch") {
    online_ = fetch_prime_manifest();
    return online_;
  }
  if (op == "prime-firmware-flash") {
    if (!prime_ || binary_.bytes.empty() || args.at(0).get("token").string() != binary_.ticket)
      throw std::runtime_error("PRIME 固件或设备已变化，请重新选择");
    const auto image = std::exchange(binary_, Image{});
    if (game()) throw std::runtime_error("请先退出游戏再更新 PRIME 固件");
    bool started = false;
    try {
      prime_->flash(image.bytes, args.at(0), online_, [&] {
        if (!accept(window_, L"已校验固件哈希。继续将擦除并写入当前 PRIME 触摸板。", L"确认 PRIME 固件烧录"))
          return false;
        respond(Object{{"started", true}});
        started = true;
        return true;
      });
      controls_ = std::make_unique<PrimeControls>(*prime_);
    } catch (const std::exception &e) {
      if (!started) throw;
      event_("prime-flash-progress", Object{{"stage", "error"}, {"message", e.what()}});
    }
    return Object{{"started", started}};
  }
  if (op.starts_with("prime-")) {
    if (!controls_ && op == "prime-stream" && !args.at(0).boolean()) return true;
    if (!controls_) throw std::runtime_error("尚未连接 PRIME 触摸板");
    if (op == "prime-stream" && args.at(0).boolean() && game())
      throw std::runtime_error("游戏会话正在运行，PRIME 实时流已暂停");
    return controls_->handle(op, args.at(0));
  }
  throw std::runtime_error("未知的宿主操作");
}

void StudioBackend::tick() {
  for (auto &[op, data] : online_update_.take_events()) {
    if (std::string_view(op) == "update-result" && data.get("jobId").string() == studio_update_job_) {
      studio_update_job_.clear();
      const bool restart = data.get("ok").boolean();
      event_(op, std::move(data));
      if (restart) {
        PostMessageW(window_, studio_update_exit_message, 0, 0);
        return;  // Do not start another blocking device poll while the host shuts down.
      }
    } else event_(op, std::move(data));
  }
  if (!studio_update_job_.empty() || online_update_.running()) return;
  if (online_reconnect_) {
    const auto wanted = std::exchange(online_reconnect_, std::nullopt);
    try {
      const auto current = inventory();
      const auto board = std::ranges::find_if(current.boards, [&](const Board &candidate) {
        return candidate.serial == wanted->board.serial && candidate.location == wanted->board.location &&
               !candidate.management.empty();
      });
      if (board == current.boards.end()) disconnect();
      else connect(utf8(board->management), wanted->discard);
    } catch (const std::exception &e) { event_("fault", e.what()); }
  }
  if (prime_) try { prime_->poll(2); }
  catch (const std::exception &e) { event_("fault", e.what()); }
  const auto now = GetTickCount64();
  if (!channel_.connected() || now < next_snapshot_) return;
  next_snapshot_ = now + 65;
  try {
    auto snapshot = read_snapshot(350);
    auto stream = channel_.take_stream();
    if (extended_stream_) {
      const auto tick = GetTickCount64();
      if (tick - std::max(stream_started_, stream.received_at) >= 400) {
        constexpr std::array<uint8_t, 1> on{2};
        channel_.request(9, on);
        stream_started_ = GetTickCount64();
        curva_stream_.reset();
        stream.frames.clear();
        stream.gap = true;
      }
      snapshot["curvaStream"] = curva_stream_.ingest(stream, curva_map_);
    } else if (legacy_snapshot_ && !stream.frames.empty() && stream.frames.back().size() == 164 &&
               le(stream.frames.back(), 0, 4) >= snapshot.get("uptime").integer()) {
      snapshot = decode_snapshot(stream.frames.back(), capabilities_);
    }
    if (snapshot.get("game").boolean() && prime_) try { prime_->stream(false); }
    catch (const std::exception &e) { event_("fault", e.what()); }
    if (lighting_pending_ && now >= next_lighting_ && !snapshot.get("game").boolean() &&
        !snapshot.get("buttons").integer()) sync_lighting(load_preferences());
    if (optical_mask_) {
      try {
        constexpr std::array<uint8_t, 1> poll{0xc1};
        auto state = decode_curva_optical(channel_.request(31, poll, 150), optical_mask_);
        if (!state.get("selected").integer()) optical_mask_ = 0;
        snapshot["curvaOptical"] = std::move(state);
      } catch (const std::exception &e) {
        // This optional diagnostic must not drop the normal device connection.
        optical_mask_ = 0;
        snapshot["curvaOptical"] = nullptr;
        event_("fault", std::string("已停止光眼检测：") + e.what());
      }
    }
    event_("snapshot", std::move(snapshot));
  } catch (const std::exception &e) {
    event_("fault", e.what());
    disconnect();
  }
}

}
