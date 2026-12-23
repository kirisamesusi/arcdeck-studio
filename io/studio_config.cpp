#include "studio_config.hpp"
#include "online_update.hpp"

#include <algorithm>
#include <bit>
#include <charconv>
#include <cstdio>
#include <mutex>
#include <set>
#include <sstream>

namespace arcdeck {
namespace {
constexpr std::array modes{"sleep", "solid", "breathe", "gradient"};
constexpr std::array keys{"key", "role", "activeHigh", "debounceMs"};
constexpr std::array nfc_modules{"absent", "probing", "ready", "error"};
constexpr std::array nfc_modes{"aime", "passthrough"};
constexpr std::array nfc_poll_prefs{"auto", "felica", "typea"};
constexpr std::array nfc_card_types{"none", "aic", "aime_mifare", "tunion", "suica", "unknown"};
constexpr std::array nfc_light_states{"sleep", "active", "idle", "tap_flash"};

bool valid_sleep_minutes(uint32_t value) {
  return value == 1 || value == 3 || value == 5 || value == 10 || value == 30;
}

std::string upper_hex(std::span<const uint8_t> data) {
  const char *hex = "0123456789ABCDEF";
  std::string result;
  result.reserve(data.size() * 2);
  for (auto b : data) { result += hex[b >> 4]; result += hex[b & 15]; }
  return result;
}

Array values(std::span<const uint8_t> bytes, size_t start, size_t count, size_t stride) {
  Array out;
  for (size_t i = 0; i < count; ++i) out.emplace_back(le(bytes, start + i * stride, stride));
  return out;
}

void append_values(Bytes &out, const Json &data, size_t count, size_t width, uint32_t max) {
  if (data.array().size() != count) throw std::runtime_error("配置数组长度无效");
  for (const auto &item : data.array()) append_le(out, item.integer(0, max), width);
}

std::string color(std::span<const uint8_t> data) {
  const char *hex = "0123456789abcdef";
  std::string result = "#";
  for (auto b : data) { result += hex[b >> 4]; result += hex[b & 15]; }
  return result;
}

std::string section_key(std::string v) {
  for (char &c : v) if (c >= 'A' && c <= 'Z') c += 'a' - 'A';
  return v;
}

std::string trim(std::string_view value) {
  const auto start = value.find_first_not_of(" \r\n\t");
  if (start == std::string::npos) return {};
  return std::string(value.substr(start, value.find_last_not_of(" \r\n\t") - start + 1));
}

std::string name(size_t i) {
  if (i < 16) return std::string(1, i < 8 ? 'A' : 'B') + std::to_string(i % 8 + 1);
  if (i < 18) return "C" + std::to_string(i - 15);
  return std::string(1, i < 26 ? 'D' : 'E') + std::to_string((i - 18) % 8 + 1);
}

std::string key_name(size_t i) {
  return i < 8 ? "Main" + std::to_string(i + 1) : "Function" + std::to_string(i - 7);
}

unsigned scale(unsigned raw) {
  return raw == 65535 ? 0 : std::min(998u, raw * 999 / 16384) + 1;
}

Json latency(const Json &metadata) {
  const auto &value = metadata.get("latency");
  if (value.null()) return Object{{"touch", 0}, {"button", 0}};
  return Object{{"touch", value.get("touch").integer(0, 9)}, {"button", value.get("button").integer(0, 9)}};
}

Json prime_preset(const Json &config) {
  for (const auto *key : {"thresholds", "gates", "gains"}) {
    const auto &array = config.get(key).array();
    const std::string_view field(key);
    if (array.size() != 34) throw std::runtime_error("PRIME 预设必须包含 34 路参数");
    for (const auto &value : array) value.integer(field == "gains" ? 10 : 0, field == "gates" ? 60 : 255);
  }
  return Object{{"thresholds", config.get("thresholds")}, {"gates", config.get("gates")}, {"gains", config.get("gains")}};
}

std::string product(const std::string &backend) {
  if (backend == "curva") return "arcdeck-curva-v1";
  if (backend == "prime-combo" || backend == "prime-touch-only") return "arcdeck-prime-v1";
  if (backend == "prime-keys-only") return "arcdeck-prime-keys-v1";
  throw std::runtime_error("请先连接要导入或导出配置的设备");
}

using Ini = std::map<std::string, std::map<std::string, std::string>>;
Ini read_ini(std::string_view text) {
  Ini config;
  std::istringstream input{std::string(text)};
  std::string section, line;
  while (std::getline(input, line)) {
    line = trim(line);
    if (line.empty() || line[0] == ';' || line[0] == '#') continue;
    if (line.size() > 2 && line.front() == '[' && line.back() == ']') {
      section = section_key(trim(std::string_view(line).substr(1, line.size() - 2)));
      if (!config.try_emplace(section).second) throw std::runtime_error("INI 包含重复分组");
      continue;
    }
    const auto at = line.find('=');
    if (section.empty() || at == std::string::npos ||
        !config[section].try_emplace(section_key(trim(std::string_view(line).substr(0, at))),
                                     trim(std::string_view(line).substr(at + 1))).second)
      throw std::runtime_error("INI 包含无效或重复字段");
  }
  return config;
}

std::string ini_value(const Ini &ini, const char *section, const std::string &key) {
  const auto group = ini.find(section);
  if (group != ini.end()) {
    const auto value = group->second.find(section_key(key));
    if (value != group->second.end()) return value->second;
  }
  throw std::runtime_error("INI 缺少字段 " + key);
}

unsigned ini_number(const Ini &ini, const char *section, const std::string &key, unsigned min, unsigned max) {
  const auto text = ini_value(ini, section, key);
  const auto end = text.data() + text.size();
  unsigned number{};
  const auto result = std::from_chars(text.data(), end, number);
  if (result.ec != std::errc{} || result.ptr != end || number < min || number > max)
    throw std::runtime_error("INI 字段超出范围 " + key);
  return number;
}
}

Bytes encode_config(const Json &config) {
  Bytes data;
  append_values(data, config.get("threshold"), 34, 2, 65535);
  append_values(data, config.get("map"), 34, 1, 33);
  if (std::set<uint8_t>(data.begin() + 68, data.end()).size() != 34)
    throw std::runtime_error("34 路触摸映射必须各不相同");
  append_values(data, config.get("key"), 14, 1, 221);
  append_le(data, config.get("role").integer(1, 2), 1);
  append_le(data, config.get("activeHigh").integer(0, 16383), 2);
  append_le(data, config.get("debounceMs").integer(0, 20), 1);
  append_le(data, config.get("psocFormat").integer(0, 1), 1);
  return data;
}

Json decode_config(std::span<const uint8_t> data) {
  if (data.size() != 121) throw std::runtime_error("配置长度不匹配");
  Json config = Object{{"threshold", values(data, 0, 34, 2)}, {"map", values(data, 68, 34, 1)},
    {"key", values(data, 102, 14, 1)}, {"role", data[116]}, {"activeHigh", le(data, 117, 2)},
    {"debounceMs", data[119]}, {"psocFormat", data[120]}};
  static_cast<void>(encode_config(config));
  return config;
}

Json decode_snapshot(std::span<const uint8_t> bytes, uint32_t capabilities) {
  if (bytes.size() != 164 && bytes.size() != 165) throw std::runtime_error("设备状态长度无效");
  const auto flags = bytes[22];
  const bool sections = bytes.size() == 165;
  const auto extra = sections ? bytes[164] : 0;
  if ((extra & 16) && !(extra & 8))
    throw std::runtime_error("设备配置状态标志无效");
  const auto age = le(bytes, 16, 4), frames = le(bytes, 4, 4);
  Array active;
  for (size_t i = 0; i < 34; ++i) active.emplace_back(bool(bytes[159 + i / 8] & (1 << (i % 8))));
  Json snapshot = Object{{"uptime", le(bytes, 0, 4)}, {"frames", frames}, {"errors", le(bytes, 8, 4)},
    {"overflow", le(bytes, 12, 4)}, {"age", age}, {"buttons", le(bytes, 20, 2)},
    {"calibrated", bool(flags & 1)}, {"maintenance", bool(flags & 2)}, {"dirty", bool(flags & 4)},
    {"lightingDirty", sections ? Json(bool(extra & 1)) : Json(nullptr)},
    {"delayDirty", sections ? Json(bool(extra & 2)) : Json(nullptr)},
    {"nfcLightDirty", sections ? Json(bool(extra & 4)) : Json(nullptr)},
    {"itoDirty", (extra & 8) ? Json(bool(extra & 16)) : Json(nullptr)},
    {"linkDirty", (flags & 32) ? Json(bool(flags & 16)) : Json(nullptr)},
    {"game", bool(flags & 8)}, {"raw", values(bytes, 23, 34, 2)}, {"baseline", values(bytes, 91, 34, 2)},
    {"active", std::move(active)}, {"psocOnline", frames > 0 && age <= 100}, {"curvaStream", nullptr}};
  // Reserved bits are meaningful only with cmd1 capability 6. Omit the field
  // for legacy firmware so Studio can retain its inputPresenceMask fallback.
  if (capabilities & curva_button_presence)
    snapshot["buttonPresenceMask"] = 0x3f00 | (flags & 0xc0) | (bytes[163] >> 2);
  return snapshot;
}

namespace {
constexpr size_t curva_zones = 34;
constexpr size_t curva_base_size = 4 * curva_zones;
}

uint32_t management_capabilities(const Json &info) {
  const auto &mask = info.get("capMask");
  return mask.null() ? 0 : mask.integer();
}

bool curva_optical_supported(std::string_view backend, const Json &info, uint32_t capabilities) {
  constexpr uint32_t required = curva_extended_telemetry | curva_zone_disable |
                                curva_touch_rebuild | curva_optical_lab;
  return backend == "curva" && (capabilities & required) == required &&
    !info.get("product").null() && info.get("product").string() == "Curva RP2040-Zero" &&
    !info.get("psocLink").null() && info.get("psocLink").integer() == 1 &&
    !info.get("inputPresenceMask").null() && info.get("inputPresenceMask").integer() == 0x3fff;
}

Bytes curva_optical_request(const Json &arg) {
  const auto mask = arg.get("mask").integer(0, 255);
  if (mask && (!arg.get("rested").boolean() || (mask != 255 && (mask & (mask - 1)))))
    throw std::runtime_error("请选择单个主键或全部主键，并确认已松开");
  return {0xc1, uint8_t(mask)};
}

Json decode_curva_optical(std::span<const uint8_t> data, uint8_t selected) {
  // A polarity change or expired management lease can legitimately disarm it.
  if (data.size() != 8 || data[0] != 1 || (data[1] && data[1] != selected) ||
      (data[2] & ~data[1]) || (data[3] & ~data[2]) || (data[4] & ~data[3]) ||
      (data[5] & ~data[4]) || (data[6] & ~data[1]) || (data[6] & data[5]) ||
      data[7] > 1)
    throw std::runtime_error("光眼检测状态无效");
  return Object{{"selected", data[1]}, {"ready", data[2]}, {"down", data[3]},
                {"verified", data[4]}, {"present", data[5]}, {"floating", data[6]},
                {"paused", bool(data[7])}};
}

void CurvaStream::reset() {
  ++generation_;
  last_seq_.reset();
}

Json CurvaStream::ingest(const ManagementStream &batch, const Array &map) {
  constexpr size_t prefix = 164, header = 7, zone_bytes = 2 * curva_zones;
  if (map.size() != curva_zones) throw std::runtime_error("Curva 触摸映射长度无效");
  Array frames;
  bool gap = batch.gap;
  for (const auto &bytes : batch.frames) {
    if (bytes.size() != prefix + header + 2 * zone_bytes) {
      gap = true;
      continue;
    }
    const auto seq = le(bytes, prefix, 4);
    if (last_seq_) {
      if (seq == *last_seq_) continue;
      if (seq < *last_seq_) {
        // Restart and uint32_t wrap both need a new generation for IPC clients.
        reset();
        frames.clear();
      }
      if (!last_seq_ || seq != *last_seq_ + 1) gap = true;
    } else if (seq > 1) gap = true;
    last_seq_ = seq;
    Array peak, range;
    peak.reserve(curva_zones);
    range.reserve(curva_zones);
    for (const auto &source : map) {
      const size_t offset = prefix + header + 2 * source.integer(0, curva_zones - 1);
      peak.emplace_back(le(bytes, offset, 2));
      range.emplace_back(le(bytes, offset + zone_bytes, 2));
    }
    frames.emplace_back(Object{{"seq", seq}, {"samples", le(bytes, prefix + 4, 2)},
      {"valid", bool(bytes[prefix + 6] & 1)}, {"peak", std::move(peak)}, {"range16", std::move(range)}});
  }
  return Object{{"generation", generation_}, {"gap", gap}, {"frames", std::move(frames)}};
}

Array decode_curva_samples(std::span<const uint8_t> bytes, const Array &map) {
  if (bytes.size() != curva_base_size || map.size() != curva_zones)
    throw std::runtime_error("Curva 触摸数据长度无效");
  Array result;
  result.reserve(curva_zones);
  for (const auto &source : map) {
    const auto q8 = std::bit_cast<int32_t>(le(bytes, 4 * source.integer(0, curva_zones - 1), 4));
    result.emplace_back(q8 / 256.0);
  }
  return result;
}

bool curva_weak_supported(uint32_t capabilities) {
  constexpr uint32_t required = curva_boot_cal | curva_weak_boost;
  return (capabilities & required) == required;
}

uint8_t curva_telemetry_view(uint32_t capabilities) {
  if (curva_weak_supported(capabilities)) return 14;
  if (capabilities & curva_boot_cal) return 6;
  return (capabilities & curva_extended_telemetry) ? 2 : 0;
}

Bytes curva_weak_request(uint32_t capabilities, const Json &arg) {
  if (!curva_weak_supported(capabilities))
    throw std::runtime_error("当前固件不支持逐区弱区增强");
  const auto zone = arg.get("zone").integer(0, curva_zones - 1);
  const auto &enabled = arg.object().at("enabled");
  return {uint8_t(zone), uint8_t(enabled.null() ? 2 : enabled.boolean())};
}

CurvaTouchTelemetry decode_curva_telemetry(std::span<const uint8_t> bytes, const Array &map,
                                           uint32_t capabilities) {
  constexpr size_t header = 20;
  constexpr size_t legacy_size = header + 13 * curva_zones + 8;
  constexpr size_t fault_size = legacy_size + curva_zones / 2;
  const bool weak = curva_weak_supported(capabilities);
  const bool boot = capabilities & curva_boot_cal;
  const bool extended = boot || bytes.size() == fault_size;
  if ((boot ? bytes.size() != fault_size + (weak ? 16 : 6) : (!extended && bytes.size() != legacy_size)) ||
      map.size() != curva_zones ||
      bytes[0] > 2 || bytes[1] > 1 || bytes[2] > 1 || le(bytes, 8, 4) > 3)
    throw std::runtime_error("Curva 触摸遥测格式无效");
  const uint64_t faults = le(bytes, 4, 4) | (uint64_t(le(bytes, 8, 4)) << 32);
  Json stage, isolated_mask, isolated_zones;
  if (boot) {
    if (bytes[fault_size] > 6 || bytes[fault_size + 5] > 3)
      throw std::runtime_error("Curva 校准阶段或隔离掩码超出范围");
    const uint64_t mask = le(bytes, fault_size + 1, 4) | (uint64_t(bytes[fault_size + 5]) << 32);
    Array isolated;
    uint64_t seen = 0;
    for (size_t i = 0; i < curva_zones; ++i) {
      const auto bit = uint64_t{1} << map[i].integer(0, curva_zones - 1);
      if (seen & bit) throw std::runtime_error("Curva 触摸映射重复");
      seen |= bit;
      if (mask & bit) isolated.emplace_back(i);
    }
    stage = unsigned(bytes[fault_size]);
    isolated_mask = std::to_string(mask);
    isolated_zones = std::move(isolated);
  }
  Array zones, codes;
  for (size_t i = 0; i < curva_zones; ++i) {
    if (faults & (uint64_t{1} << i)) zones.emplace_back(i);
    if (extended) {
      // The firmware packs these in logical zone order, like the fault mask.
      const unsigned code = (bytes[legacy_size + i / 2] >> (4 * (i % 2))) & 15;
      if (code > 4) throw std::runtime_error("Curva 触摸故障码超出范围");
      codes.emplace_back(code);
    }
  }
  Json status = Object{{"mode", unsigned(bytes[0])}, {"haveBase", bool(bytes[1])},
    {"calibrating", bool(bytes[2])}, {"faultZones", std::move(zones)},
    {"stage", std::move(stage)}, {"isolatedPhysMask", std::move(isolated_mask)},
    {"isolatedZones", std::move(isolated_zones)},
    {"faultCodes", extended ? Json(std::move(codes)) : Json{}},
    {"gap8ms", le(bytes, 12, 4)}, {"gap100ms", le(bytes, 16, 4)},
    {"base", decode_curva_samples(bytes.subspan(header, curva_base_size), map)},
    {"d", decode_curva_samples(bytes.subspan(header + curva_base_size, curva_base_size), map)},
    {"refBase", decode_curva_samples(bytes.subspan(header + 2 * curva_base_size, curva_base_size), map)}};
  if (weak) {
    // Both masks already use logical indices. Never remap them via TouchSheet.
    const auto add_mask = [&](size_t pos, const char *key, const char *list) {
      if (bytes[pos + 4] > 3) throw std::runtime_error("Curva 弱区掩码超出范围");
      const uint64_t mask = le(bytes, pos, 4) | (uint64_t(bytes[pos + 4]) << 32);
      Array indices;
      for (size_t i = 0; i < curva_zones; ++i)
        if (mask & (uint64_t{1} << i)) indices.emplace_back(i);
      status[key] = std::to_string(mask);
      status[list] = std::move(indices);
    };
    add_mask(fault_size + 6, "weakMask", "weakZones");
    add_mask(fault_size + 11, "weakBoostMask", "weakBoostZones");
  }
  return {std::move(status), bool(bytes[3] & 8), bool(bytes[3] & 16), bool(bytes[3] & 32)};
}

bool curva_rebuild_supported(uint32_t capabilities) {
  constexpr uint32_t required = curva_extended_telemetry | curva_touch_rebuild;
  return (capabilities & required) == required;
}

Bytes curva_calibration_request(uint32_t capabilities, bool rebuild) {
  if (!rebuild) return {1};
  if (!curva_rebuild_supported(capabilities))
    throw std::runtime_error("当前固件不支持换膜后重建基线，请更新 Curva 固件");
  return {1, 1};
}

bool curva_calibration_confirmed(const CurvaTouchTelemetry &result, bool rebuild) {
  if (!rebuild) return result.confirmed;
  const auto &status = result.status;
  const auto &codes = status.get("faultCodes");
  if (!result.rebuild || status.get("mode").integer() != 2 ||
      status.get("calibrating").boolean() || codes.null())
    throw std::runtime_error("未收到本次稳星重建结果，请重新检查设备；未请求写入 Flash");
  if (result.interrupted)
    throw std::runtime_error("重建已中止，未更改基线。请退出游戏、松开按键并保持连接");
  // A faulty frame can arrive between the final sample and our poll.
  // Never promote a stale confirmation to Flash in that case.
  if (result.confirmed && (!status.get("haveBase").boolean() ||
      !status.get("faultZones").array().empty() ||
      std::any_of(codes.array().begin(), codes.array().end(),
                  [](const Json &v) { return v.integer() != 0; })))
    throw std::runtime_error("采样后触摸状态异常，未请求写入 Flash。请检查分区诊断后重试");
  return result.confirmed;
}

Json preferences(const Json &value) {
  Json result = Object{{"presenceMode", "auto"}, {"manualMask", 1023}, {"lightOnConnect", true},
    {"lightColor", "#579bff"}, {"lightBrightness", 50}, {"lightBrightnessScale", 100},
    {"lightIdleMinutes", 3}, {"lightIdleMode", "sleep"}, {"lightingConfigured", false}};
  if (value.null()) return result;
  const bool legacy_brightness =
      value.get("lightBrightnessScale").null() && !value.get("lightBrightness").null();
  for (const auto &[key, item] : value.object())
    if (result.object().contains(key)) result[key] = item;
  if (legacy_brightness) {
    const auto raw = result.get("lightBrightness").integer(0, 100);
    if (raw >= 1 && raw <= 20) result["lightBrightness"] = raw * 5;
  }
  result.get("lightBrightnessScale").integer(100, 100);
  const auto mode = result.get("presenceMode").string();
  if (mode != "auto" && mode != "manual") throw std::runtime_error("按键显示设置无效");
  result.get("manualMask").integer(0, 16383);
  result.get("lightingConfigured").boolean();
  static_cast<void>(encode_lighting(result));
  return result;
}

namespace {
std::mutex &preferences_mutex() {
  static std::mutex mutex;
  return mutex;
}

Path existing_preferences_path() {
  auto file = app_data() / L"preferences.json";
  const auto roaming = environment(L"APPDATA");
  if (!std::filesystem::exists(file) && !roaming.empty())
    file = Path(roaming) / L"ArcDeck Studio" / L"preferences.json";
  return file;
}

Json read_raw_preferences(bool throw_on_corrupt = false) {
  const auto file = existing_preferences_path();
  if (!std::filesystem::exists(file)) return Object{};
  try {
    auto parsed = Json::parse(file_text(file, 32768));
    static_cast<void>(parsed.object());
    return parsed;
  } catch (const std::exception &) {
    if (throw_on_corrupt) throw;
    return Object{};
  }
}
}

Json load_preferences_file() {
  std::lock_guard guard(preferences_mutex());
  try {
    const auto file = existing_preferences_path();
    if (!std::filesystem::exists(file)) return preferences();
    auto saved = Json::parse(file_text(file, 32768));
    if (saved.get("lightingConfigured").null()) saved["lightingConfigured"] = true;
    return preferences(saved);
  } catch (const std::exception &) { return preferences(); }
}

void save_preferences_file(const Json &prefs) {
  std::lock_guard guard(preferences_mutex());
  auto out = prefs;
  const auto existing = read_raw_preferences(false);
  if (!existing.get("cabinetMode").null()) out["cabinetMode"] = existing.get("cabinetMode");
  std::filesystem::create_directories(app_data());
  write_text_atomic(app_data() / L"preferences.json", out.dump() + "\n");
}

CabinetModePref load_cabinet_mode_file() {
  std::lock_guard guard(preferences_mutex());
  return parse_cabinet_mode(read_raw_preferences(false));
}

void save_cabinet_mode_file(const CabinetModePref &pref) {
  std::lock_guard guard(preferences_mutex());
  auto existing = read_raw_preferences(true);
  if (existing.object().empty()) {
    existing = preferences();
  } else {
    if (existing.get("lightingConfigured").null()) existing["lightingConfigured"] = true;
    existing = preferences(existing);
  }
  existing["cabinetMode"] = serialize_cabinet_mode(pref);
  std::filesystem::create_directories(app_data());
  write_text_atomic(app_data() / L"preferences.json", existing.dump() + "\n");
}

Bytes encode_lighting(const Json &prefs) {
  const auto &mode = prefs.get("lightIdleMode").string();
  const auto it = std::find(modes.begin(), modes.end(), mode);
  const auto &rgb = prefs.get("lightColor").string();
  if (it == modes.end() || rgb.size() != 7 || rgb[0] != '#' ||
      rgb.find_first_not_of("0123456789abcdefABCDEF", 1) != std::string::npos)
    throw std::runtime_error("灯光模式或颜色无效");
  Bytes bytes{1, uint8_t(prefs.get("lightOnConnect").boolean()), uint8_t(it - modes.begin()),
    uint8_t(prefs.get("lightBrightness").integer(0, 100)), uint8_t(prefs.get("lightIdleMinutes").integer(1, 30))};
  for (size_t i = 1; i < 7; i += 2) {
    unsigned byte{};
    std::from_chars(rgb.data() + i, rgb.data() + i + 2, byte, 16);
    bytes.push_back(uint8_t(byte));
  }
  return bytes;
}

Json decode_lighting(std::span<const uint8_t> data) {
  if (data.size() != 10 || data[0] != 1 || data[1] > 1 || data[2] > 3 ||
      data[3] > 100 || data[4] < 1 || data[4] > 30 ||
      data[8] > 3 || data[9] > 1)
    throw std::runtime_error("设备灯光策略格式无效");
  return Object{{"supported", true}, {"lightOnConnect", bool(data[1])}, {"lightIdleMode", modes[data[2]]},
    {"lightBrightness", data[3]}, {"lightIdleMinutes", data[4]}, {"lightColor", color(data.subspan(5, 3))},
    {"state", data[8]}, {"dirty", bool(data[9])}};
}

Json unsupported_nfc_status() {
  return Object{{"supported", false}, {"module", "absent"}, {"mode", "aime"}, {"pollPref", "auto"},
    {"studioScan", false}, {"eventSeq", 0}, {"cardPresent", false}, {"gameActive", false}, {"card", nullptr}};
}

Json decode_nfc_status(std::span<const uint8_t> data) {
  if (data.size() != 36 || data[0] > 3 || data[1] > 1 || data[2] > 2 || data[3] > 1 ||
      data[6] > 5 || data[7] > 2 || data[8] > 20 || data[29] > 1 || data[34] > 2)
    throw std::runtime_error("读卡器状态数据格式无效");
  const auto event_seq = le(data, 4, 2);
  const auto card_type = data[6];
  const auto id_format = data[7];
  const auto id_len = data[8];
  const auto has_balance = data[29];
  const auto balance_raw = static_cast<int32_t>(le(data, 30, 4));
  const auto currency = data[34];
  const auto flags = data[35];

  Json card = nullptr;
  if (card_type == 0) {
    if (id_len != 0 || has_balance != 0 || currency != 0)
      throw std::runtime_error("空卡片状态字段不一致");
  } else {
    if (id_len == 0) throw std::runtime_error("卡片编号长度无效");
    if ((has_balance == 0 && currency != 0) || (has_balance == 1 && currency == 0))
      throw std::runtime_error("卡片余额与货币类型不一致");
    // Contract §2.3: cardType constrains idFormat / idLen / balance / currency.
    bool fields_ok = false;
    switch (card_type) {
      case 1: fields_ok = id_format == 0 && id_len == 8 && !has_balance; break;  // aic
      case 2: fields_ok = ((id_format == 0 && (id_len == 4 || id_len == 7 || id_len == 10)) ||
                           (id_format == 2 && id_len == 10)) && !has_balance; break;  // aime_mifare
      case 3: fields_ok = id_format == 1 && id_len == 19 && (!has_balance || currency == 1); break;  // tunion
      case 4: fields_ok = id_format == 0 && id_len == 8 && (!has_balance || currency == 2); break;  // suica
      case 5: fields_ok = id_format == 0 && id_len >= 1 && id_len <= 10 && !has_balance; break;  // unknown
      default: break;
    }
    if (!fields_ok) throw std::runtime_error("读卡器卡片类型与卡号编码、长度或货币不一致");
    const auto id_bytes = data.subspan(9, id_len);
    std::string card_id;
    if (id_format == 0) {
      card_id = upper_hex(id_bytes);
    } else if (id_format == 1) {
      card_id.reserve(id_bytes.size());
      for (uint8_t b : id_bytes) {
        if (b < 0x20 || b > 0x7e) throw std::runtime_error("读卡器 ASCII 卡号包含不可打印字符");
        card_id.push_back(char(b));
      }
    } else {
      card_id.reserve(id_bytes.size() * 2);
      for (uint8_t b : id_bytes) {
        const uint8_t hi = b >> 4, lo = b & 0x0f;
        if (hi > 9 || lo > 9) throw std::runtime_error("读卡器 BCD 卡号格式无效");
        card_id.push_back(char('0' + hi));
        card_id.push_back(char('0' + lo));
      }
    }
    const char *currency_name = currency == 1 ? "CNY" : "JPY";
    card = Object{{"type", nfc_card_types[card_type]}, {"id", std::move(card_id)},
      {"hasBalance", bool(has_balance)},
      {"balance", has_balance ? Json(int(balance_raw)) : Json(nullptr)},
      {"currency", has_balance ? Json(currency_name) : Json(nullptr)}};
  }

  return Object{{"supported", true}, {"module", nfc_modules[data[0]]}, {"mode", nfc_modes[data[1]]},
    {"pollPref", nfc_poll_prefs[data[2]]}, {"studioScan", bool(data[3])}, {"eventSeq", event_seq},
    {"dirty", (flags & 8) ? Json(bool(flags & 4)) : Json(nullptr)},
    {"cardPresent", bool(flags & 1)}, {"gameActive", bool(flags & 2)}, {"card", std::move(card)}};
}

Bytes encode_nfc_control(std::string_view op, const Json &arg) {
  if (op == "probe") return {0, 0};
  if (op == "mode") {
    const auto &mode = arg.string();
    const auto it = std::find(nfc_modes.begin(), nfc_modes.end(), mode);
    if (it == nfc_modes.end()) throw std::runtime_error("读卡器工作模式无效");
    return {1, uint8_t(it - nfc_modes.begin())};
  }
  if (op == "pollPref") {
    const auto &pref = arg.string();
    const auto it = std::find(nfc_poll_prefs.begin(), nfc_poll_prefs.end(), pref);
    if (it == nfc_poll_prefs.end()) throw std::runtime_error("读卡器轮询偏好无效");
    return {2, uint8_t(it - nfc_poll_prefs.begin())};
  }
  if (op == "studioScan") return {3, uint8_t(arg.boolean())};
  throw std::runtime_error("读卡器控制操作无效");
}

Bytes encode_nfc_light(const Json &req) {
  const auto &rgb = req.get("color").string();
  const auto &mode = req.get("idleMode").string();
  const auto it = std::find(modes.begin(), modes.end(), mode);
  const auto minutes = req.get("sleepMinutes").integer(1, 30);
  if (it == modes.end() || !valid_sleep_minutes(minutes) || rgb.size() != 7 || rgb[0] != '#' ||
      rgb.find_first_not_of("0123456789abcdefABCDEF", 1) != std::string::npos)
    throw std::runtime_error("读卡器灯光参数无效");
  Bytes bytes{1, uint8_t(req.get("flashOnTap").boolean()), uint8_t(it - modes.begin()),
    uint8_t(req.get("brightness").integer(0, 100)), uint8_t(minutes)};
  for (size_t i = 1; i < 7; i += 2) {
    unsigned byte{};
    std::from_chars(rgb.data() + i, rgb.data() + i + 2, byte, 16);
    bytes.push_back(uint8_t(byte));
  }
  return bytes;
}

Json decode_nfc_light(std::span<const uint8_t> data) {
  if (data.size() != 10 || data[0] != 1 || data[1] > 1 || data[2] > 3 ||
      data[3] > 100 || !valid_sleep_minutes(data[4]) || data[8] > 3 || data[9] > 1)
    throw std::runtime_error("读卡器灯光配置数据格式无效");
  const bool dirty = data[9] == 1;
  return Object{{"supported", true}, {"color", color(data.subspan(5, 3))}, {"brightness", data[3]},
    {"flashOnTap", bool(data[1])}, {"idleMode", modes[data[2]]}, {"sleepMinutes", data[4]},
    {"state", nfc_light_states[data[8]]}, {"dirty", dirty}, {"saved", !dirty}};
}

std::string serialize_config(const Json &config, const Json &metadata, const std::string &format,
                             const std::string &backend) {
  const auto target = product(backend);
  Json doc = Object{{"schema", 1}, {"product", target}};
  if (target == "arcdeck-prime-v1" && format == "prime-json") {
    doc["prime"] = prime_preset(config);
    return doc.dump() + "\n";
  }
  if (backend == "prime-keys-only" && format == "keys-json") {
    static_cast<void>(encode_config(config));
    Object selected;
    for (auto key : keys) selected[key] = config.get(key);
    doc["keys"] = std::move(selected);
    return doc.dump() + "\n";
  }
  if (backend != "curva") throw std::runtime_error("配置文件格式与当前硬件不匹配");
  const auto data = encode_config(config);
  const auto delay = latency(metadata);
  if (format == "json") {
    doc["config"] = config;
    doc["legacy"] = Object{{"latency", delay}};
    return doc.dump() + "\n";
  }
  const bool legacy = format == "legacy-ini";
  if (!legacy && format != "ini") throw std::runtime_error("配置文件格式无效");
  std::ostringstream out;
  out << "[Curva Settings]\r\nVersion=" << (legacy ? "v0.8b" : "1") << "\r\n\r\n[Thresholds]\r\n";
  for (size_t i = 0; i < 34; ++i) {
    const auto raw = le(data, 2 * i, 2);
    if (legacy && raw == 65535) throw std::runtime_error("旧版 INI 无法保存停用分区");
    out << name(i) << '=' << scale(raw) << "\r\n";
  }
  out << "\r\n[TouchSheet]\r\n";
  for (uint8_t i = 0; i < 34; ++i)
    out << "Channel" << unsigned(i) << '=' << name(std::find(data.begin() + 68, data.begin() + 102, i) - (data.begin() + 68)) << "\r\n";
  out << "\r\n[Latency]\r\nTouchLatency=" << delay.get("touch").integer()
      << "\r\nButtonLatency=" << delay.get("button").integer() << "\r\n";
  if (!legacy) {
    out << "\r\n[ArcDeck Studio]\r\nSchema=1\r\nProduct=" << target << "\r\n\r\n[RawThresholds]\r\n";
    for (size_t i = 0; i < 34; ++i) out << name(i) << '=' << le(data, 2 * i, 2) << "\r\n";
    out << "\r\n[Device]\r\nRole=" << unsigned(data[116]) << "\r\nActiveHigh=" << le(data, 117, 2)
        << "\r\nDebounceMs=" << unsigned(data[119]) << "\r\nPsocFormat=" << unsigned(data[120]) << "\r\n\r\n[Keys]\r\n";
    for (size_t i = 0; i < 14; ++i) out << key_name(i) << '=' << unsigned(data[102 + i]) << "\r\n";
  }
  return out.str();
}

Json parse_config(std::string_view source, const Json &base, const std::string &backend) {
  const auto target = product(backend);
  if (source.starts_with("\xef\xbb\xbf")) source.remove_prefix(3);
  const auto text = trim(source);
  if (text.starts_with('{')) {
    const auto doc = Json::parse(text);
    if (doc.get("schema").integer() != 1 || doc.get("product").string() != target)
      throw std::runtime_error("配置文件版本或型号与当前硬件不符");
    if (target == "arcdeck-prime-v1")
      return Object{{"prime", prime_preset(doc.get("prime"))}, {"format", "prime-json"}, {"note", "PRIME 预设已载入"}};
    if (backend == "prime-keys-only") {
      auto next = base;
      for (auto key : keys) next[key] = doc.get("keys").get(key);
      // Round-trip through the device encoding: only the known, range-checked
      // fields come back (no arbitrary extra strings from the file).
      return Object{{"config", decode_config(encode_config(next))}, {"format", "keys-json"}, {"note", "按键配置已载入"}};
    }
    return Object{{"config", decode_config(encode_config(doc.get("config")))},
                  {"metadata", Object{{"latency", latency(doc.get("legacy"))}}},
                  {"format", "json"}, {"note", "完整配置已载入"}};
  }
  if (backend != "curva") throw std::runtime_error("当前硬件只支持 ArcDeck JSON 配置");
  const auto ini = read_ini(text);
  const bool full = ini.contains("arcdeck studio");
  if (full && (ini_value(ini, "arcdeck studio", "product") != target ||
               ini_number(ini, "arcdeck studio", "schema", 1, 1) != 1))
    throw std::runtime_error("INI 型号或版本不匹配");
  if (!full && (ini.contains("rawthresholds") || ini.contains("device") || ini.contains("keys")))
    throw std::runtime_error("INI 扩展参数缺少 ArcDeck Studio 型号和版本标记");
  for (const auto *section : {"thresholds", "touchsheet"})
    if (!ini.contains(section) || ini.at(section).size() != 34)
      throw std::runtime_error("INI 必须包含完整的 34 路 Thresholds 和 TouchSheet");
  Json config = base;
  Array threshold, mapping(34);
  for (size_t i = 0; i < 34; ++i) {
    const auto zone = name(i);
    const auto display = ini_number(ini, "thresholds", zone, full ? 0 : 1, 999);
    const auto raw = full ? ini_number(ini, "rawthresholds", zone, 0, 65535)
                         : display == 1 ? 16 : ((display - 1) * 16384 + 998) / 999;
    if (full && scale(raw) != display) throw std::runtime_error("INI 原始阈值与显示值不一致");
    threshold.emplace_back(raw);
    const auto channel = section_key(ini_value(ini, "touchsheet", "Channel" + std::to_string(i)));
    for (size_t j = 0; j < 34; ++j)
      if (channel == section_key(name(j)) && mapping[j].null()) mapping[j] = i;
  }
  config["threshold"] = std::move(threshold);
  config["map"] = std::move(mapping);
  if (full) {
    if (ini.at("rawthresholds").size() != 34 || !ini.contains("keys") || ini.at("keys").size() != 14)
      throw std::runtime_error("INI 缺少完整原始阈值或按键参数");
    Array key;
    for (size_t i = 0; i < 14; ++i) key.emplace_back(ini_number(ini, "keys", key_name(i), 0, 221));
    config["key"] = std::move(key);
    config["role"] = ini_number(ini, "device", "role", 1, 2);
    config["activeHigh"] = ini_number(ini, "device", "activeHigh", 0, 16383);
    config["debounceMs"] = ini_number(ini, "device", "debounceMs", 0, 20);
    config["psocFormat"] = ini_number(ini, "device", "psocFormat", 0, 1);
  }
  config = decode_config(encode_config(config));
  Json meta = Object{{"latency", ini.contains("latency")
    ? Json(Object{{"touch", ini_number(ini, "latency", "TouchLatency", 0, 9)},
                  {"button", ini_number(ini, "latency", "ButtonLatency", 0, 9)}})
    : latency({})}};
  return Object{{"config", std::move(config)}, {"format", full ? "ini" : "legacy-ini"},
                {"metadata", std::move(meta)}, {"note", "已载入配置，应用参数后生效"}};
}

namespace {
Bytes backup_bytes(const Json &value, size_t size) {
  Bytes bytes;
  for (const auto &item : value.array()) bytes.push_back(uint8_t(item.integer(0, 255)));
  if (bytes.size() != size) throw std::runtime_error("配置备份长度无效");
  return bytes;
}

// FILETIME order within the same savedAt second; zero-padded so it compares as text.
std::string backup_tick() {
  char text[24]{};
  std::snprintf(text, sizeof text, "%020llu", static_cast<unsigned long long>(filetime_now()));
  return text;
}

std::optional<ConfigSnapshot> decode_config_backup(const Json &record) {
  auto config = backup_bytes(record.get("rawConfig"), 121);
  if (record.get("crc32").integer() != update_crc32(config)) return {};
  static_cast<void>(decode_config(config));
  std::optional<Bytes> delay;
  if (!record.get("delay").null()) {
    delay = backup_bytes(record.get("delay"), 7);
    if ((*delay)[6] > 1 || !le(*delay, 4, 2) || le(*delay, 0, 2) > le(*delay, 4, 2) ||
        le(*delay, 2, 2) > le(*delay, 4, 2)) return {};
  }
  const auto &tick = record.get("savedTick");
  return ConfigSnapshot{record.get("version").string(),
                        record.get("savedAt").string() + (tick.null() ? "" : tick.string()),
                        std::move(config), std::move(delay)};
}
}

std::string config_backup_record(std::string_view serial, std::string_view product, unsigned kind,
                                 uint32_t schema, std::string_view version, std::span<const uint8_t> config,
                                 const std::optional<Bytes> &delay) {
  return Json(Object{{"serial", std::string(serial)}, {"product", std::string(product)}, {"kind", kind},
    {"schema", schema}, {"version", std::string(version)},
    {"savedAt", update_timestamp()}, {"savedTick", backup_tick()},
    {"config", decode_config(config)}, {"rawConfig", json_bytes(config)}, {"crc32", update_crc32(config)},
    {"delay", delay ? Json(json_bytes(*delay)) : Json{}}}).dump();
}

std::optional<ConfigSnapshot> read_config_backup(std::string_view text, std::string_view serial, unsigned kind,
                                                 uint32_t schema, std::string_view version) {
  try {
    const auto record = Json::parse(text);
    const auto &fields = record.object();
    if (record.get("serial").string() != serial || record.get("version").string() != version ||
        (fields.contains("kind") && record.get("kind").integer() != kind) ||
        (fields.contains("schema") && record.get("schema").integer() != schema))
      return {};
    return decode_config_backup(record);
  } catch (const std::exception &) { return {}; }
}

void prune_config_backups(const Path &directory, std::string_view serial) {
  struct VersionBackups {
    std::string newest;
    std::vector<Path> files;
  };
  std::map<std::string, VersionBackups> versions;
  for (const auto &entry : std::filesystem::directory_iterator(directory)) {
    const auto &path = entry.path();
    if (_wcsicmp(path.extension().c_str(), L".json") != 0 || !plain_update_path(path, false)) continue;
    try {
      const auto record = Json::parse(file_text(path, 64 * 1024));
      if (record.get("serial").string() != serial || !valid_update_version(record.get("version").string()))
        continue;
      if (const auto snapshot = decode_config_backup(record)) {
        auto &group = versions[snapshot->version];
        group.newest = std::max(group.newest, snapshot->saved_at);
        group.files.push_back(path);
      }
    } catch (const std::exception &) {}  // Leave unrelated or unreadable records alone.
  }
  std::vector<const VersionBackups *> ordered;
  for (const auto &[version, group] : versions) ordered.push_back(&group);
  std::ranges::stable_sort(ordered, std::greater{}, [](const VersionBackups *group) { return group->newest; });
  for (size_t i = 5; i < ordered.size(); ++i)
    for (const auto &path : ordered[i]->files) std::filesystem::remove(path);
}

ConfigRestorePlan plan_config_restore(std::vector<ConfigSnapshot> target_backups, ConfigSnapshot current,
                                      std::string_view target_version, uint32_t current_schema,
                                      uint32_t target_schema) {
  ConfigRestorePlan plan;
  plan.schema = target_schema;
  const bool downgrade = compare_update_versions(target_version, current.version) < 0;
  std::erase_if(target_backups, [&](const ConfigSnapshot &backup) { return backup.version != target_version; });
  const auto newest = std::ranges::max_element(target_backups, {}, &ConfigSnapshot::saved_at);
  if ((downgrade || target_schema != current_schema) && newest != target_backups.end()) {
    plan.source = ConfigRestoreSource::target_backup;
    plan.snapshot = std::move(*newest);
  } else if (target_schema == current_schema) {
    // Same layout: replaying is safe, but an older target may not accept the newer delay range.
    plan.source = ConfigRestoreSource::current;
    plan.snapshot = std::move(current);
    plan.delay_optional = downgrade;
  }
  return plan;
}

}
