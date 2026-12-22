#include "online_update.hpp"
#include "studio_config.hpp"

#include <algorithm>

namespace arcdeck {
namespace {

class WakeLock {
public:
  WakeLock() {
    if (!SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED))
      throw UpdateFailure("power", "无法阻止系统休眠");
  }
  ~WakeLock() { SetThreadExecutionState(ES_CONTINUOUS); }
};

void require_idle(Management &channel, const FirmwareUpdateTarget &target) {
  if (read_live_status(target.board.serial) >= 0 || (target.touch && prime_game_active(*target.touch)) ||
      decode_snapshot(channel.request(2)).get("game").boolean())
    throw UpdateFailure("game-running", "请先退出游戏再更新固件");
}

std::optional<Board> locate_board(const Board &original) {
  const auto devices = inventory();
  std::optional<Board> found;
  for (const auto &board : devices.boards) {
    if (board.serial != original.serial) continue;
    if (found || board.location != original.location)
      throw UpdateFailure("device-changed", "板卡序列号重复或 USB 位置已变化");
    found = board;
  }
  return found;
}

std::optional<Bytes> read_delay(Management &channel) {
  try {
    const auto data = channel.request(18);
    if (data.size() != 7 || data[6] > 1 || !le(data, 4, 2) ||
        le(data, 0, 2) > le(data, 4, 2) || le(data, 2, 2) > le(data, 4, 2))
      throw std::runtime_error("设备输入延迟配置格式无效");
    return data;
  } catch (const DeviceStatus &e) {
    if (e.status != 1) throw;
    return {};
  }
}

// Returns false when an optional input delay was left at the target firmware's default.
bool restore_firmware_config(Management &channel, const FirmwareUpdateTarget &target,
                             Bytes config, const std::optional<Bytes> &delay, bool delay_optional) {
  const Maintenance maintenance(channel);
  const auto current = channel.request(3);
  static_cast<void>(decode_config(current));
  if (target.kind == 2) {
    // Keys rejects writes to touch-only fields.
    std::copy_n(current.begin(), 102, config.begin());
    config[120] = current[120];
  }
  if (current != config) channel.request(4, config);
  if (decode_snapshot(channel.request(2)).get("dirty").boolean()) channel.request(6, {}, 2000);
  if (channel.request(3) != config || decode_snapshot(channel.request(2)).get("dirty").boolean())
    throw UpdateFailure("config-restore", "设备配置恢复后读回不一致");
  if (!delay) return true;
  auto actual = read_delay(channel);
  if (!actual || le(*delay, 0, 2) > le(*actual, 4, 2) || le(*delay, 2, 2) > le(*actual, 4, 2)) {
    if (delay_optional) return false;
    throw UpdateFailure("config-restore", "目标固件不支持备份中的输入延迟");
  }
  const auto same_delay = [&] { return std::equal(delay->begin(), delay->begin() + 4, actual->begin()); };
  if (!same_delay()) {
    channel.request(19, std::span(*delay).first(4));
    actual = read_delay(channel);
  }
  if (actual && (*actual)[6]) {
    channel.request(20, {}, 2000);
    actual = read_delay(channel);
  }
  if (!actual || !same_delay() || (*actual)[6])
    throw UpdateFailure("config-restore", "输入延迟恢复后读回不一致");
  return true;
}

std::vector<ConfigSnapshot> target_config_backups(const Path &directory, const Board &board, unsigned kind,
                                                  uint32_t schema, std::string_view version) {
  std::vector<ConfigSnapshot> found;
  std::error_code error;
  std::filesystem::directory_iterator entries(directory, error);
  for (; !error && entries != std::filesystem::directory_iterator(); entries.increment(error)) {
    const auto &path = entries->path();
    if (_wcsicmp(path.extension().c_str(), L".json") != 0 || !plain_update_path(path, false)) continue;
    try {
      if (auto backup = read_config_backup(file_text(path, 64 * 1024), utf8(board.serial), kind, schema, version))
        found.push_back(std::move(*backup));
    } catch (const std::exception &) {}  // unreadable or oversized records are not candidates
  }
  return found;
}

std::string restore_planned_config(Management &channel, const FirmwareUpdateTarget &target,
                                   const ConfigRestorePlan &plan, const Json &info) {
  if (plan.source == ConfigRestoreSource::skip || info.get("schema").integer() != plan.schema)
    return "固件版本与板卡已核对；目标固件的配置格式与现有备份不兼容，未自动恢复配置（备份已保留）";
  const bool delay = restore_firmware_config(channel, target, plan.snapshot.config, plan.snapshot.delay,
                                             plan.delay_optional);
  std::string message = plan.source == ConfigRestoreSource::target_backup
    ? "固件版本与板卡已核对，已恢复 " + plan.snapshot.version + " 版本的本地配置备份"
    : std::string("固件版本与板卡已核对，配置已恢复");
  if (!delay) message += "；目标固件不支持原输入延迟，已保留其默认值";
  return message;
}

std::optional<Path> bootsel_volume() {
  const DWORD mask = GetLogicalDrives();
  if (!mask) throw UpdateFailure("bootsel-scan", "无法枚举 Windows 启动盘");
  std::optional<Path> found;
  for (unsigned drive = 0; drive < 26; ++drive) {
    if (!(mask & (1u << drive))) continue;
    const wchar_t root[]{wchar_t(L'A' + drive), L':', L'\\', 0};
    const auto type = GetDriveTypeW(root);
    if (type != DRIVE_REMOVABLE && type != DRIVE_FIXED) continue;
    wchar_t label[MAX_PATH]{};
    if (!GetVolumeInformationW(root, label, MAX_PATH, nullptr, nullptr, nullptr, nullptr, 0) ||
        _wcsicmp(label, L"RPI-RP2") != 0) continue;
    if (found) throw UpdateFailure("multiple-bootsel", "检测到多个 RPI-RP2 卷，已中止自动刷写");
    found = root;
  }
  return found;
}

void verify_boot_info(HANDLE file) {
  LARGE_INTEGER zero{};
  std::array<char, 2049> data{};
  DWORD read{};
  if (!SetFilePointerEx(file, zero, nullptr, FILE_BEGIN) ||
      !ReadFile(file, data.data(), DWORD(data.size()), &read, nullptr) || read >= data.size())
    throw UpdateFailure("bootsel-identity", "无法读取或验证 INFO_UF2.TXT");
  const std::string_view info(data.data(), read);
  if (!info.starts_with("UF2 Bootloader") || info.find("\nBoard-ID: RPI-RP2") == info.npos)
    throw UpdateFailure("bootsel-identity", "INFO_UF2.TXT 与 RP2040 ROM 不匹配");
}

Path wait_for_bootsel(const Board &board, uint64_t entered, std::stop_token stop) {
  const auto deadline = GetTickCount64() + 15000;
  do {
    update_cancel_point(stop);
    if (const auto root = bootsel_volume()) {
      const auto rom = rp2040_boot_device(root->wstring());
      if (!rom.location.empty() && rom.location != board.location)
        throw UpdateFailure("bootsel-identity", "新启动盘与目标板卡的 USB 位置不符");
      if (rom.location == board.location &&
          bootsel_record_valid(entered, filetime_now(), rom.arrival, locate_board(board).has_value()))
        return *root;
    }
    Sleep(100);
  } while (GetTickCount64() < deadline);
  throw UpdateFailure("bootsel-timeout", "未找到能确认属于目标板卡的 RPI-RP2 卷");
}

void write_bootsel(const Path &root, const FirmwareUpdateTarget &target, uint64_t entered,
                   std::span<const uint8_t> bytes, const UpdateProgress &progress) {
  Handle anchor(CreateFileW((root / L"INFO_UF2.TXT").c_str(), GENERIC_READ,
    FILE_SHARE_READ | FILE_SHARE_WRITE, nullptr, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr));
  if (!anchor.valid()) throw UpdateFailure("bootsel-identity", "无法固定启动盘身份");
  verify_boot_info(anchor);
  const auto rom = rp2040_boot_device(root.wstring());
  if (bootsel_volume() != root || rom.location != target.board.location ||
      !bootsel_record_valid(entered, filetime_now(), rom.arrival, locate_board(target.board).has_value()) ||
      bootsel_gate(target.kind, target.kind, installed_target_kind(root)) != FlashGate::write)
    throw UpdateFailure("bootsel-identity", "写入前启动盘身份发生变化");
  Handle output(CreateFileW((root / L"ARCDECK.UF2").c_str(), GENERIC_WRITE, 0, nullptr,
    CREATE_NEW, FILE_ATTRIBUTE_NORMAL, nullptr));
  BY_HANDLE_FILE_INFORMATION source{}, sink{};
  if (!output.valid()) throw UpdateFailure("flash-write", "无法在启动盘创建 UF2 文件");
  if (!GetFileInformationByHandle(anchor, &source) || !GetFileInformationByHandle(output, &sink) ||
      source.dwVolumeSerialNumber != sink.dwVolumeSerialNumber || bootsel_volume() != root)
    throw UpdateFailure("bootsel-identity", "UF2 目标卷身份已变化");
  verify_boot_info(anchor);
  // Once the first block reaches ROM, finish the image even if the host is closing.
  for (size_t done = 0; done < bytes.size();) {
    const auto part = bytes.subspan(done, std::min<size_t>(16 * 1024, bytes.size() - done));
    DWORD written{};
    if (!WriteFile(output, part.data(), DWORD(part.size()), &written, nullptr) || written != part.size())
      throw UpdateFailure("flash-write", "写入 UF2 失败，板卡可能需要重新进入 BOOTSEL");
    done += written;
    progress("flash", done, bytes.size());
  }
  if (!FlushFileBuffers(output)) {
    const auto error = GetLastError();
    if (error != ERROR_DEVICE_NOT_CONNECTED && error != ERROR_DEV_NOT_EXIST && error != ERROR_NOT_READY &&
        error != ERROR_INVALID_HANDLE && error != ERROR_GEN_FAILURE && error != ERROR_MEDIA_CHANGED &&
        error != ERROR_IO_DEVICE)
      throw UpdateFailure("flash-flush", "UF2 落盘失败");
    // ROM can disconnect immediately after the final block. Reconnection must prove the new version.
  }
}

std::string reconnect_firmware(const FirmwareUpdateTarget &target, std::string_view version,
                               const std::optional<ConfigRestorePlan> &plan) {
  const auto deadline = GetTickCount64() + 25000;
  do {
    const auto board = locate_board(target.board);
    if (board && !board->management.empty()) {
      Management channel;
      Json info;
      try {
        channel.open(board->management);
        info = read_studio_board_info(channel, *board);
      } catch (const std::exception &) { Sleep(150); continue; }
      if (info.get("product").string() != target.info.get("product").string() &&
          (target.kind != 1 || info.get("product").string() == "ArcDeck Prime Zero Keys"))
        throw UpdateFailure("device-changed", "重连板卡型号与更新目标不匹配");
      if (info.get("version").string() != version)
        throw UpdateFailure("version-mismatch", "重连后固件版本与清单不符");
      require_idle(channel, target);
      if (!plan) return "固件版本与板卡已核对，已跳过配置回放，保留设备启动时加载的设置";
      return restore_planned_config(channel, target, *plan, info);
    }
    Sleep(150);
  } while (GetTickCount64() < deadline);
  throw UpdateFailure("reconnect-timeout", plan ? "同序列号板卡未及时重连，配置备份已保留"
                                                : "同序列号板卡未及时重连，未回放配置");
}

Path create_updater_directory() {
  const Path temp(environment(L"TEMP"));
  if (!temp.is_absolute()) throw UpdateFailure("updater-start", "无法定位 Windows 临时目录");
  for (auto path = temp; path.has_relative_path(); path = path.parent_path()) {
    if (!plain_update_path(path, true)) throw UpdateFailure("updater-start", "Windows 临时目录无效");
  }
  const auto root = temp / L"ArcDeckUpdater";
  if ((!CreateDirectoryW(root.c_str(), nullptr) && GetLastError() != ERROR_ALREADY_EXISTS) ||
      !plain_update_path(root, true))
    throw UpdateFailure("updater-start", "更新器临时目录无效");
  const auto directory = root / wide(token());
  if (!CreateDirectoryW(directory.c_str(), nullptr) || !plain_update_path(directory, true))
    throw UpdateFailure("updater-start", "无法创建更新器临时目录");
  return directory;
}

std::wstring portable_update_command(const Path &exe, const Path &install, const std::string &version) {
  FILETIME started{}, exit{}, kernel{}, user{};
  if (!GetProcessTimes(GetCurrentProcess(), &started, &exit, &kernel, &user))
    throw UpdateFailure("updater-start", "无法读取主程序启动时间");
  const uint64_t creation = (uint64_t(started.dwHighDateTime) << 32) | started.dwLowDateTime;
  return L"\"" + exe.wstring() + L"\" --apply \"" + install.wstring() + L"\" " +
    wide(version) + L" " + std::to_wstring(GetCurrentProcessId()) + L" " + std::to_wstring(creation);
}

void launch_updater(const Path &exe, std::wstring command) {
  const auto cwd = exe.parent_path();
  STARTUPINFOW startup{};
  startup.cb = sizeof(startup);
  PROCESS_INFORMATION process{};
  if (!CreateProcessW(exe.c_str(), command.data(), nullptr, nullptr, FALSE, 0, nullptr,
                      cwd.c_str(), &startup, &process))
    throw UpdateFailure("updater-start", "无法启动 Studio 更新程序");
  CloseHandle(process.hThread);
  CloseHandle(process.hProcess);
}

bool update_path_exists(const Path &path) {
  if (GetFileAttributesW(path.c_str()) != INVALID_FILE_ATTRIBUTES) return true;
  if (const auto error = GetLastError(); error == ERROR_FILE_NOT_FOUND || error == ERROR_PATH_NOT_FOUND) return false;
  throw UpdateFailure("stage-directory", "无法读取 Studio 更新目录状态");
}

// A `.new` left by an interrupted staging (crash, power loss, killed updater before its
// first rename) would make CreateDirectoryW fail forever. Clear it unless a logged swap
// has already moved the install directory, which only `ArcDeckUpdater --resume` may finish.
void clear_stale_staging(const Path &install) {
  const auto staged = update_sibling(install, L".new");
  const auto log = studio_update_log(install);
  Json state;
  if (update_path_exists(log)) {
    try {
      if (!plain_update_path(log, false)) throw std::runtime_error("log");
      state = Json::parse(file_text(log, 16384));
      static_cast<void>(state.get("phase").string());
    } catch (const std::exception &) {
      throw UpdateFailure("pending-transaction", "Studio 更新事务日志无法读取，请先运行 ArcDeckUpdater --resume");
    }
  }
  const auto phase = state.null() ? std::string() : state.get("phase").string();
  const bool has_staged = update_path_exists(staged);
  if (has_staged && !plain_update_path(staged, true))
    throw UpdateFailure("stage-directory", "残留的更新暂存目录不是普通目录，请手动删除");
  const auto &retire = state.get("retireOld");
  if (!retire.null() && !valid_update_token(retire.string()))
    throw UpdateFailure("pending-transaction", "Studio 更新事务的旧目录记录无效");
  const bool retired = !retire.null() && update_path_exists(studio_retired_backup(install, retire.string()));
  switch (studio_staging_cleanup(phase, !retire.null(), has_staged,
                                 update_path_exists(update_sibling(install, L".old")), retired)) {
    case StagingCleanup::none: return;
    case StagingCleanup::blocked:
      throw UpdateFailure("pending-transaction", "上次 Studio 更新尚未完成目录切换，请先运行 ArcDeckUpdater --resume");
    case StagingCleanup::abandon:
      // Log first: the updater must never resume a swap whose staged copy is being deleted.
      state["phase"] = "abandoned";
      state["updatedAt"] = update_timestamp();
      write_update_atomic(log, state.dump());
      [[fallthrough]];
    case StagingCleanup::remove: {
      if (!has_staged) return;
      std::error_code error;
      std::filesystem::remove_all(staged, error);
      if (error || update_path_exists(staged))
        throw UpdateFailure("stage-directory", "无法清理上次中断留下的更新暂存目录");
    }
  }
}

}

Maintenance::Maintenance(Management &channel) : channel_(channel) {
  constexpr std::array<uint8_t, 1> on{1};
  channel_.request(10, on);
}

Maintenance::~Maintenance() {
  if (channel_.connected()) try {
    constexpr std::array<uint8_t, 1> off{0};
    channel_.request(10, off, 200);
  } catch (const std::exception &) {}
}

Json read_studio_board_info(Management &channel, const Board &board) {
  const auto reply = channel.request(1);
  auto info = Json::parse(std::string_view(reinterpret_cast<const char *>(reply.data()), reply.size()));
  const auto &product = info.get("product").string();
  if ((product != "ArcDeck Prime Zero Keys" && product != "Curva RP2040-Zero" && product != "ArcDeck Curva Zero") ||
      info.get("protocol").integer() != 1 || info.get("schema").integer() != 1 ||
      info.get("bootRole").integer() != unsigned(board.role) ||
      _wcsicmp(wide(info.get("serial").string()).c_str(), board.serial.c_str()) != 0)
    throw std::runtime_error("设备身份或管理协议版本不匹配");
  return info;
}

FirmwareFlashOptions firmware_flash_options(const Json &args) {
  const auto count = args.array().size();
  if (count < 2 || count > 4) throw std::runtime_error("刷机参数数量无效");
  FirmwareFlashOptions options;
  if (count >= 3) options.force_reflash = args.at(2).boolean();
  if (count == 4) {
    const auto &policy = args.at(3).string();
    if (policy == "discard") options.policy = FirmwareConfigPolicy::discard;
    else if (policy == "saved") options.policy = FirmwareConfigPolicy::saved;
    else throw std::runtime_error("刷机配置选项无效");
  }
  return options;
}

void require_saved_sections(const Json &snapshot) {
  for (const auto *key : {"dirty", "linkDirty", "itoDirty", "lightingDirty", "delayDirty", "nfcLightDirty"}) {
    const auto &flag = snapshot.get(key);
    if (!flag.null() && flag.boolean())
      throw UpdateFailure("unsaved-changes", "设备仍有未保存的设置，请先保存或选择放弃改动");
  }
}

void check_firmware_offer(const FirmwareUpdateTarget &target, const UpdateOffer &offer,
                          const std::map<std::string, UpdateOffer> &offers, bool force_reflash) {
  if (offer.target != (target.kind == 1 ? "curva-zero" : "prime-keys"))
    throw UpdateFailure("wrong-target", "清单制品与当前 RP2040 板型不符");
  if (compare_update_versions(studio_version, offer.release.get("minStudioVersion").string()) < 0 ||
      target.info.get("protocol").integer() < offer.release.get("minProtocol").integer())
    throw UpdateFailure("incompatible", "目标固件要求更新的 Studio 或管理协议");
  const auto &current = target.info.get("version").string();
  const auto &requested = offer.release.get("version").string();
  const int order = compare_update_versions(requested, current);
  if (!order && !force_reflash)
    throw UpdateFailure("same-version", "已安装相同版本的固件，仅允许明确确认的救援重刷");
  if (order >= 0) return;
  const Json *running = nullptr, *latest = nullptr;
  for (const auto &[id, candidate] : offers) {
    if (candidate.target != offer.target) continue;
    const auto &version = candidate.release.get("version").string();
    if (compare_update_versions(current, version) == 0) running = &candidate.release;
    if (!latest || candidate.release.get("recommended").boolean() > latest->get("recommended").boolean() ||
        (candidate.release.get("recommended").boolean() == latest->get("recommended").boolean() &&
         compare_update_versions(version, latest->get("version").string()) > 0)) latest = &candidate.release;
  }
  const auto &floor = (running ? *running : latest ? *latest : offer.release).get("minDowngradeVersion").string();
  if (compare_update_versions(requested, floor) < 0)
    throw UpdateFailure("downgrade-blocked", "目标版本低于签名清单允许的最低降级版本");
}

std::string flash_online_firmware(const FirmwareUpdateTarget &target, const UpdateOffer &offer,
                                  std::stop_token stop, const UpdateProgress &progress) {
  const UpdateLock flash_lock(bootsel_mutex);
  const WakeLock wake;
  const auto &original = target.board;
  const auto board = locate_board(original);
  if (!board || board->management.empty() || board->arrival != original.arrival)
    throw UpdateFailure("device-changed", "开始刷写前板卡连接已变化");
  Management channel;
  channel.open(board->management);
  const auto info = read_studio_board_info(channel, *board);
  if (info.get("product").string() != target.info.get("product").string() ||
      info.get("version").string() != target.info.get("version").string())
    throw UpdateFailure("device-changed", "开始刷写前板卡身份已变化");
  require_idle(channel, target);
  if (bootsel_volume()) throw UpdateFailure("bootsel-present", "请先移除已处于 BOOTSEL 的设备");

  const auto &version = offer.release.get("version").string();
  // Discard must neither seed a future downgrade backup with RAM nor replay an older backup.
  std::optional<ConfigRestorePlan> plan;
  if (target.policy != FirmwareConfigPolicy::discard) {
    const auto config = channel.request(3);
    const auto delay = read_delay(channel);
    // Recheck the two sections we actually back up after reopening the management port.
    if (target.policy == FirmwareConfigPolicy::saved) {
      auto state = decode_snapshot(channel.request(2));
      state["delayDirty"] = delay && (*delay)[6];
      require_saved_sections(state);
    }
    const auto &current_version = info.get("version").string();
    const auto schema = info.get("schema").integer();
    // Manifests predating configSchema keep the single v1 layout.
    const auto &declared = offer.release.get("configSchema");
    const auto target_schema = declared.null() ? schema : declared.integer(1);

    // Decide the restore source before anything changes on the board: a backup taken under
    // the target version wins on downgrade; the current config is replayed only if compatible.
    const auto backup = app_data() / L"backups" / original.serial;
    std::filesystem::create_directories(backup);
    if (!plain_update_path(backup, true) || !plain_update_path(backup.parent_path(), true))
      throw UpdateFailure("config-backup", "固件备份目录无效");
    auto candidates = target_config_backups(backup, original, target.kind, target_schema, version);
    write_update_atomic(backup / (wide(token()) + L".json"),
      config_backup_record(utf8(original.serial), info.get("product").string(), target.kind, schema,
                           current_version, config, delay));
    prune_config_backups(backup, utf8(original.serial));
    plan = plan_config_restore(std::move(candidates), ConfigSnapshot{current_version, {}, config, delay},
                               version, schema, target_schema);
  }

  progress("download", 0, offer.release.get("bytes").integer());
  const auto bytes = download_update(offer, stop, [&](size_t done, size_t total) { progress("download", done, total); });
  progress("verify", 0, 1);
  const auto image = inspect_uf2(bytes);
  if (image.get("targetKind").integer() != target.kind || image.get("version").string() != version)
    throw UpdateFailure("wrong-image", "UF2 板型或内嵌版本与签名清单不符");
  require_current_offer(offer);
  require_idle(channel, target);
  if (bootsel_volume()) throw UpdateFailure("bootsel-present", "检测到已有 BOOTSEL 设备，已中止");
  update_cancel_point(stop);
  progress("verify", 1, 1);
  progress("flash", 0, bytes.size());

  uint64_t entered{};
  {
    const Maintenance maintenance(channel);
    require_idle(channel, target);
    constexpr std::array<uint8_t, 4> boot{'B', 'O', 'O', 'T'};
    entered = filetime_now();
    channel.request(8, boot);
    channel.close();
  }
  const auto root = wait_for_bootsel(original, entered, stop);
  update_cancel_point(stop);
  write_bootsel(root, target, entered, bytes, progress);
  progress("reconnect", 0, 1);
  auto result = reconnect_firmware(target, version, plan);
  progress("reconnect", 1, 1);
  return result;
}

std::wstring studio_installer_command(const Path &exe, const Path &install) {
  // ShouldLaunchStudio in ArcDeckStudio.iss uses /RESTARTAPPLICATIONS for silent installs.
  return L"\"" + exe.wstring() + L"\" /SILENT /NORESTART /CLOSEAPPLICATIONS /RESTARTAPPLICATIONS /DIR=\"" +
    install.wstring() + L"\"";
}

void stage_studio_update(const Path &install, const UpdateOffer &offer, std::stop_token stop,
                         const UpdateProgress &progress) {
  const auto &version = offer.release.get("version").string();
  if (offer.target != "studio" || compare_update_versions(version, studio_version) <= 0 ||
      bad_studio_version(version))
    throw UpdateFailure("offer-stale", "此 Studio 版本已不可更新");
  const auto artifact = studio_artifact(offer.release.get("path").string());
  if (artifact == StudioArtifact::unsupported)
    throw UpdateFailure("invalid-artifact", "不支持的 Studio 更新包格式");
  const bool installer = artifact == StudioArtifact::installer;
  if (installer) {
    if (!plain_update_path(install, true) || !plain_update_path(install / studio_executable, false))
      throw UpdateFailure("install-location", "Studio 安装目录无效或缺少 ArcDeckStudio.exe");
  } else {
    if (_wcsicmp(install.filename().c_str(), studio_install_name) != 0 ||
        !plain_update_path(install, true) || !plain_update_path(install.parent_path(), true))
      throw UpdateFailure("install-location", "请在 ArcDeckStudio-win64 便携版目录中使用自更新");
    clear_stale_staging(install);
  }
  progress("download", 0, offer.release.get("bytes").integer());
  const auto bytes = download_update(offer, stop, [&](size_t done, size_t total) { progress("download", done, total); });
  progress("verify", 0, 1);
  Path staged, temporary;
  try {
    if (installer) {
      if (bytes.size() < 2 || bytes[0] != 'M' || bytes[1] != 'Z')
        throw UpdateFailure("invalid-installer", "Studio 安装包缺少 MZ 文件头");
    } else {
      const auto directory = update_sibling(install, L".new");
      if (!CreateDirectoryW(directory.c_str(), nullptr))
        throw UpdateFailure("stage-directory", "无法创建同卷更新目录，目录可能已存在或不可写");
      staged = directory;
      extract_update_zip(bytes, staged, stop);
      if (!plain_update_path(staged / studio_executable, false) ||
          !plain_update_path(staged / updater_executable, false) ||
          !plain_update_path(staged / L"WebView2Loader.dll", false) ||
          !plain_update_path(staged / L"app" / L"index.html", false))
        throw UpdateFailure("invalid-zip", "更新 ZIP 缺少 Studio、更新器或启动资源");
    }
    progress("verify", 1, 1);
    temporary = create_updater_directory();
    const auto exe = temporary / (installer ? L"ArcDeckStudio-Setup-" + wide(version) + L".exe"
                                           : updater_executable);
    if (installer) {
      write_file(exe, bytes, CREATE_NEW);
    } else if (!CopyFileW((staged / updater_executable).c_str(), exe.c_str(), TRUE)) {
      throw UpdateFailure("updater-start", "无法复制更新器到临时目录");
    }
    progress("restart", 0, 1);
    require_current_offer(offer);
    update_cancel_point(stop);
    if (!plain_update_path(exe, false)) throw UpdateFailure("updater-start", "更新程序路径无效");
    launch_updater(exe, installer ? studio_installer_command(exe, install)
                                  : portable_update_command(exe, install, version));
  } catch (...) {
    std::error_code ignored;
    if (!temporary.empty()) std::filesystem::remove_all(temporary, ignored);
    if (!staged.empty()) std::filesystem::remove_all(staged, ignored);
    throw;
  }
}

void write_studio_health(std::string_view attempt) {
  const auto root = app_data();
  std::filesystem::create_directories(root);
  const auto marker = Json(Object{{"version", studio_version}, {"pid", static_cast<unsigned>(GetCurrentProcessId())},
    {"attempt", std::string(attempt)}, {"readyAt", update_timestamp()}}).dump();
  write_update_atomic(root / L"healthy.json", marker);
  if (valid_update_token(attempt)) {
    const auto receipt = studio_health_receipt(attempt);
    std::filesystem::create_directories(receipt.parent_path());
    write_update_atomic(receipt, marker);
  }
}

Json OnlineUpdate::check(bool force, std::stop_token stop) {
  auto checked = check_online_update(force, stop);
  {
    std::lock_guard guard(mutex_);
    offers_ = std::move(checked.offers);
  }
  auto &result = checked.result;
  const auto &studio = result.get("studio");
  auto studio_offer = studio.get("hasUpdate").boolean() ? studio : Json{};
  if (!studio_offer.null()) studio_offer["version"] = studio.get("latest");
  const auto available = result.get("ok").boolean();
  result["status"] = available ? "ok" : "offline";
  result["studioOffer"] = std::move(studio_offer);
  result["firmwareOffers"] = result.get("firmware");
  result["studio"]["current"] = studio_version;
  return result;
}

void OnlineUpdate::check_async(bool force, CheckDone done) {
  std::lock_guard guard(mutex_);
  if (!active_.empty()) throw UpdateFailure("busy", "在线更新任务正在运行");
  if (!checker_.joinable()) checker_ = std::jthread([this](std::stop_token stop) { run_checks(stop); });
  if (!checking_) check_force_ = force;
  auto &waiters = force && !check_force_ ? forced_waiters_ : waiters_;
  waiters.push_back(std::move(done));
  checking_ = true;
  check_ready_.notify_one();
}

void OnlineUpdate::run_checks(std::stop_token stop) {
  std::unique_lock guard(mutex_);
  while (check_ready_.wait(guard, stop, [&] { return checking_; }) && !stop.stop_requested()) {
    const bool force = check_force_;
    guard.unlock();
    Json result;
    std::exception_ptr error;
    try { result = check(force, stop); } catch (...) { error = std::current_exception(); }

    guard.lock();
    std::vector<CheckDone> waiters;
    waiters.swap(waiters_);
    waiters_.swap(forced_waiters_);
    checking_ = check_force_ = !waiters_.empty();
    guard.unlock();
    for (auto &waiter : waiters) try { waiter(result, error); } catch (...) {}
    guard.lock();
  }
}

bool OnlineUpdate::checking() const {
  std::lock_guard guard(mutex_);
  return checking_;
}

UpdateOffer OnlineUpdate::offer(std::string_view id) const {
  std::lock_guard guard(mutex_);
  const auto found = offers_.find(std::string(id));
  if (found == offers_.end()) throw UpdateFailure("unknown-offer", "更新制品已失效，请重新检查");
  return found->second;
}

std::map<std::string, UpdateOffer> OnlineUpdate::offers() const {
  std::lock_guard guard(mutex_);
  return offers_;
}

std::string OnlineUpdate::start(Work work, const char *message) {
  {
    std::lock_guard guard(mutex_);
    if (!active_.empty()) throw UpdateFailure("busy", "另一个更新任务正在运行");
    if (checking_) throw UpdateFailure("busy", "正在检查更新，请稍候再试");
  }
  if (worker_.joinable()) worker_.join();
  const auto id = token();
  std::lock_guard guard(mutex_);
  jobs_.emplace(id, Object{{"jobId", id}, {"state", "running"}, {"stage", "download"},
                           {"percent", 0}, {"bytes", 0}, {"totalBytes", 0}});
  jobs_order_.push_back(id);
  if (jobs_order_.size() > 16) {
    jobs_.erase(jobs_order_.front());
    jobs_order_.pop_front();
  }
  active_ = id;
  try {
    worker_ = std::jthread([this, id, work = std::move(work), message](std::stop_token stop) {
      const auto progress = [&](const char *stage, size_t done, size_t total) {
        const size_t percent = total ? (done * 100) / total : 0;
        std::lock_guard lock(mutex_);
        auto &job = jobs_.at(id);
        const bool changed = job.get("stage").string() != stage || job.get("percent").integer() != percent ||
                             job.get("totalBytes").integer() != total;
        job["stage"] = stage;
        job["percent"] = percent;
        job["bytes"] = done;
        job["totalBytes"] = total;
        if (changed) events_.emplace_back("update-progress", job);
      };
      const auto finish = [&](bool ok, const char *code, std::string detail) {
        std::lock_guard lock(mutex_);
        auto &job = jobs_.at(id);
        job["state"] = ok ? "done" : "failed";
        job["ok"] = ok;
        job["code"] = code;
        job["message"] = std::move(detail);
        if (ok) job["percent"] = 100;
        events_.emplace_back("update-result", job);
        active_.clear();
      };
      try {
        const UpdateLock lock(update_job_mutex);
        auto detail = work(stop, progress);
        finish(true, "ok", detail.empty() ? std::string(message) : std::move(detail));
      } catch (const UpdateFailure &e) { finish(false, e.code, e.what()); }
      catch (const std::exception &e) { finish(false, "update-failed", e.what()); }
    });
  } catch (...) {
    active_.clear();
    jobs_order_.pop_back();
    jobs_.erase(id);
    throw;
  }
  return id;
}

Json OnlineUpdate::status(std::string_view id) const {
  std::lock_guard guard(mutex_);
  const auto found = jobs_.find(std::string(id));
  if (found == jobs_.end()) throw UpdateFailure("unknown-job", "找不到此更新任务");
  return found->second;
}

bool OnlineUpdate::running() const {
  std::lock_guard guard(mutex_);
  return !active_.empty();
}

std::deque<std::pair<const char *, Json>> OnlineUpdate::take_events() {
  std::lock_guard guard(mutex_);
  return std::exchange(events_, {});
}

}
