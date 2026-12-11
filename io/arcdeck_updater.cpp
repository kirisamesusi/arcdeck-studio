#include "online_update.hpp"

#include <algorithm>
#include <charconv>
#include <shellapi.h>

using namespace arcdeck;

namespace {

bool path_exists(const Path &path) {
  if (GetFileAttributesW(path.c_str()) != INVALID_FILE_ATTRIBUTES) return true;
  if (const auto error = GetLastError(); error == ERROR_FILE_NOT_FOUND || error == ERROR_PATH_NOT_FOUND) return false;
  throw std::runtime_error("无法读取更新事务路径");
}

bool directory_exists(const Path &path) {
  if (!path_exists(path)) return false;
  if (!plain_update_path(path, true)) throw std::runtime_error("更新目录包含重解析点或不是普通目录");
  return true;
}

uint64_t number(std::wstring_view argument) {
  const auto text = utf8(argument);
  uint64_t value{};
  const auto end = text.data() + text.size();
  const auto result = std::from_chars(text.data(), end, value);
  if (result.ec != std::errc{} || result.ptr != end || !value) throw std::runtime_error("更新器启动参数无效");
  return value;
}

void wait_for_studio(const Path &exe, DWORD pid, uint64_t creation) {
  Handle process(OpenProcess(SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid));
  if (!process.valid()) {
    if (GetLastError() == ERROR_INVALID_PARAMETER) return;
    throw std::runtime_error("无法等待 ArcDeck Studio 主进程");
  }
  FILETIME started{}, exit{}, kernel{}, user{};
  if (!GetProcessTimes(process, &started, &exit, &kernel, &user))
    throw std::runtime_error("无法确认 ArcDeck Studio 主进程身份");
  if (((uint64_t(started.dwHighDateTime) << 32) | started.dwLowDateTime) != creation) return;
  if (WaitForSingleObject(process, 0) == WAIT_OBJECT_0) return;
  std::wstring image(32768, L'\0');
  DWORD length = DWORD(image.size());
  if (!QueryFullProcessImageNameW(process, 0, image.data(), &length)) {
    if (WaitForSingleObject(process, 0) == WAIT_OBJECT_0) return;
    throw std::runtime_error("无法确认 ArcDeck Studio 主进程路径");
  }
  image.resize(length);
  if (_wcsicmp(image.c_str(), exe.c_str()) != 0)
    throw std::runtime_error("更新器收到的主进程路径不匹配");
  if (WaitForSingleObject(process, 60000) != WAIT_OBJECT_0)
    throw std::runtime_error("等待 ArcDeck Studio 退出超时");
}

void rename_directory(const Path &from, const Path &to) {
  const auto deadline = GetTickCount64() + 12000;
  DWORD delay = 50;
  for (;;) {
    if (!plain_update_path(from, true) || path_exists(to)) throw std::runtime_error("更新目录状态已变化");
    if (MoveFileExW(from.c_str(), to.c_str(), MOVEFILE_WRITE_THROUGH)) return;
    const auto error = GetLastError();
    if ((error != ERROR_SHARING_VIOLATION && error != ERROR_LOCK_VIOLATION &&
         error != ERROR_ACCESS_DENIED && error != ERROR_USER_MAPPED_FILE) || GetTickCount64() >= deadline)
      throw std::runtime_error("无法重命名 Studio 更新目录（Windows 错误 " + std::to_string(error) + "）");
    Sleep(delay);
    delay = std::min<DWORD>(delay * 2, 1000);
  }
}

struct JobAttributes {
  Bytes storage;
  LPPROC_THREAD_ATTRIBUTE_LIST attributes{};
  HANDLE job_handle;

  explicit JobAttributes(HANDLE job) : job_handle(job) {
    SIZE_T size{};
    InitializeProcThreadAttributeList(nullptr, 1, 0, &size);
    storage.resize(size);
    auto *list = reinterpret_cast<LPPROC_THREAD_ATTRIBUTE_LIST>(storage.data());
    if (!size || !InitializeProcThreadAttributeList(list, 1, 0, &size))
      throw std::runtime_error("无法初始化更新试启动属性");
    if (!UpdateProcThreadAttribute(list, 0, PROC_THREAD_ATTRIBUTE_JOB_LIST,
                                   &job_handle, sizeof(job_handle), nullptr, nullptr)) {
      DeleteProcThreadAttributeList(list);
      throw std::runtime_error("无法关联更新试启动进程");
    }
    attributes = list;
  }
  ~JobAttributes() { DeleteProcThreadAttributeList(attributes); }
};

void set_trial_lifetime(HANDLE job, bool kill_on_close) {
  JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits{};
  if (kill_on_close) limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
  if (!SetInformationJobObject(job, JobObjectExtendedLimitInformation, &limits, sizeof limits))
    throw std::runtime_error("无法设置更新试启动进程生命周期");
}

void launch_restored_studio(const Path &install) {
  const auto exe = install / studio_executable;
  STARTUPINFOW startup{};
  startup.cb = sizeof startup;
  PROCESS_INFORMATION process{};
  auto command = L"\"" + exe.wstring() + L"\"";
  if (!plain_update_path(exe, false) || !CreateProcessW(exe.c_str(), command.data(), nullptr, nullptr, FALSE,
                                                       0, nullptr, install.c_str(), &startup, &process))
    throw std::runtime_error("旧版目录已恢复，但无法重新启动 ArcDeck Studio");
  CloseHandle(process.hThread);
  CloseHandle(process.hProcess);
}

class Transaction {
  Path install_, staged_, old_, log_;
  Json state_;

  void save(std::string_view phase) {
    state_["phase"] = std::string(phase);
    state_["updatedAt"] = update_timestamp();
    write_update_atomic(log_, state_.dump());
  }

  Path retired_backup() const {
    const auto &retire = state_.get("retireOld");
    return retire.null() ? Path{} : studio_retired_backup(install_, retire.string());
  }

  void restore_retired_backup() const {
    const auto retired = retired_backup();
    if (!retired.empty() && directory_exists(retired) && !directory_exists(old_))
      rename_directory(retired, old_);
  }

  void keep_healthy_backup() const {
    try {
      if (!studio_backup_healthy(old_)) {
        remove_studio_backup(old_);
        const auto retired = retired_backup();
        if (!retired.empty() && studio_backup_healthy(retired)) restore_retired_backup();
      }
      prune_retired_studio_backups(install_);
    } catch (const std::exception &) {}  // A locked backup can be retried from the committed log.
  }

  bool healthy(std::string_view attempt, DWORD pid) const {
    if (!pid || !valid_update_token(attempt)) return false;
    try {
      const auto file = studio_health_receipt(attempt);
      if (!plain_update_path(file, false)) return false;
      const auto marker = Json::parse(file_text(file, 4096));
      return marker.get("attempt").string() == attempt && marker.get("pid").integer() == pid &&
             marker.get("version").string() == state_.get("version").string();
    } catch (const std::exception &) { return false; }
  }

  bool try_studio(unsigned attempt) {
    const auto nonce = token();
    state_["attempts"] = attempt;
    state_["attempt"] = nonce;
    state_["pid"] = 0;
    save("trial");
    const auto exe = install_ / studio_executable;
    auto command = L"\"" + exe.wstring() + L"\" --update-health " + wide(nonce);
    Handle job(CreateJobObjectW(nullptr, nullptr));
    if (!job.valid()) throw std::runtime_error("无法创建更新试启动进程组");
    set_trial_lifetime(job, true);
    const JobAttributes properties(job);
    STARTUPINFOEXW startup{};
    startup.StartupInfo.cb = sizeof startup;
    startup.lpAttributeList = properties.attributes;
    PROCESS_INFORMATION process_info{};
    if (!CreateProcessW(exe.c_str(), command.data(), nullptr, nullptr, FALSE,
                        CREATE_SUSPENDED | EXTENDED_STARTUPINFO_PRESENT, nullptr, install_.c_str(),
                        &startup.StartupInfo, &process_info)) return false;
    Handle process(process_info.hProcess), thread(process_info.hThread);
    state_["pid"] = static_cast<unsigned>(process_info.dwProcessId);
    save("trial");
    if (ResumeThread(thread) == DWORD(-1)) return false;
    const auto deadline = GetTickCount64() + 35000;
    do {
      const auto exited = WaitForSingleObject(process, 150);
      if (healthy(nonce, process_info.dwProcessId)) {
        save("committed");
        set_trial_lifetime(job, false);
        keep_healthy_backup();
        return true;
      }
      if (exited != WAIT_TIMEOUT) break;
    } while (GetTickCount64() < deadline);
    if (!TerminateJobObject(job, 1) && WaitForSingleObject(process, 0) != WAIT_OBJECT_0)
      throw std::runtime_error("无法停止未就绪的 Studio 试启动进程");
    if (WaitForSingleObject(process, 5000) != WAIT_OBJECT_0)
      throw std::runtime_error("等待未就绪的 Studio 试启动进程退出超时");
    return false;
  }

  // Resumable from every intermediate state: nothing renamed, previous `.old` retired,
  // install moved to `.old` but `.new` not promoted, or both renamed but log not advanced.
  void swap() {
    const StudioSwapPaths paths{install_, staged_, old_, retired_backup()};
    StudioSwapStep step = StudioSwapStep::invalid;
    // No Studio can be running while the install directory is (or was) moved away.
    bool stashed = !directory_exists(install_);
    try {
      step = drive_studio_swap(paths, !paths.retired.empty(), [](const Path &path) { return directory_exists(path); },
                               [&](const Path &from, const Path &to) {
                                 rename_directory(from, to);
                                 if (from == install_) stashed = true;
                               });
    } catch (...) {
      // Promotion failed and `.old` went back into place: restart the old Studio.
      try {
        if (stashed && directory_exists(install_) && !directory_exists(old_)) {
          save("abandoned");
          launch_restored_studio(install_);
          restore_retired_backup();
        }
      } catch (const std::exception &) {}
      throw;
    }
    if (step == StudioSwapStep::restore_old || step == StudioSwapStep::abandoned) {
      save("abandoned");
      launch_restored_studio(install_);
      restore_retired_backup();
      throw std::runtime_error("暂存的新版 Studio 目录已丢失，已恢复并重新启动旧版");
    }
    if (step != StudioSwapStep::swapped) throw std::runtime_error("无法确认 Studio 目录切换状态");
    save("trial");
  }

  void rollback() {
    const auto failed = update_sibling(install_, L".failed." + wide(state_.get("id").string()));
    if (directory_exists(old_) && directory_exists(install_) && !directory_exists(failed))
      rename_directory(install_, failed);
    if (directory_exists(old_) && !directory_exists(install_) && directory_exists(failed))
      rename_directory(old_, install_);
    if (directory_exists(old_) || !directory_exists(install_) || !directory_exists(failed))
      throw std::runtime_error("无法确认 Studio 回滚目录状态");
    try {
      mark_bad_studio_version(state_.get("version").string());
      save("rolled-back");
    } catch (...) {
      launch_restored_studio(install_);
      throw;
    }
    launch_restored_studio(install_);
    restore_retired_backup();
  }

public:
  explicit Transaction(Path install) : install_(std::move(install)), staged_(update_sibling(install_, L".new")),
    old_(update_sibling(install_, L".old")), log_(studio_update_log(install_)) {
    if (!path_exists(log_)) return;
    if (!plain_update_path(log_, false)) throw std::runtime_error("Studio 更新事务日志路径无效");
    state_ = Json::parse(file_text(log_, 16384));
    const auto &phase = state_.get("phase").string();
    if (!valid_update_token(state_.get("id").string()) || !valid_update_version(state_.get("version").string()) ||
        (phase != "swap" && phase != "trial" && phase != "rollback" &&
         phase != "committed" && phase != "rolled-back" && phase != "abandoned"))
      throw std::runtime_error("Studio 更新事务日志无效");
    state_.get("attempts").integer(0, 2);
    if (!state_.get("attempt").null() && !valid_update_token(state_.get("attempt").string()))
      throw std::runtime_error("Studio 更新试启动记录无效");
    if (!state_.get("retireOld").null() && !valid_update_token(state_.get("retireOld").string()))
      throw std::runtime_error("Studio 更新事务的旧目录记录无效");
    state_.get("pid").integer();
  }

  void begin(std::string version) {
    if (!plain_update_path(install_ / studio_executable, false) ||
        !directory_exists(staged_) || !plain_update_path(staged_ / studio_executable, false))
      throw std::runtime_error("缺少已暂存的 Studio 更新目录或主程序");
    const auto phase = state_.null() ? std::string() : state_.get("phase").string();
    if (!studio_phase_settled(phase))
      throw std::runtime_error("已有未完成的更新事务，请重新运行原更新器的 --resume 命令");
    if (phase == "committed") keep_healthy_backup();
    if (phase == "rolled-back" || phase == "abandoned") restore_retired_backup();
    // A leftover `.old` is only retired when the log proves which transaction produced it.
    Json retire;
    if (directory_exists(old_)) {
      if (phase == "committed") retire = state_.get("id");
      else if ((phase == "rolled-back" || phase == "abandoned") && !state_.get("retireOld").null())
        retire = token();
      else throw std::runtime_error("已存在来源不明的 .old 目录");
    }
    // The log is durable before the first rename (including retiring `.old`); swap() does every rename.
    state_ = Object{{"id", token()}, {"version", std::move(version)}, {"attempts", 0},
                    {"attempt", nullptr}, {"pid", 0}, {"retireOld", std::move(retire)}};
    save("swap");
  }

  void resume() {
    if (state_.null()) throw std::runtime_error("找不到 Studio 更新事务日志");
    if (state_.get("phase").string() == "swap") swap();
    if (state_.get("phase").string() == "trial") {
      if (!directory_exists(install_) || !directory_exists(old_) || directory_exists(staged_))
        throw std::runtime_error("Studio 试启动目录状态异常");
      if (!state_.get("attempt").null() && healthy(state_.get("attempt").string(), state_.get("pid").integer())) {
        save("committed");
        keep_healthy_backup();
        launch_restored_studio(install_);
        return;
      }
      for (auto attempt = state_.get("attempts").integer(0, 2) + 1; attempt <= 2; ++attempt)
        if (try_studio(attempt)) return;
      save("rollback");
    }
    if (state_.get("phase").string() == "rollback") rollback();
    else if (state_.get("phase").string() == "committed") keep_healthy_backup();
    else if (state_.get("phase").string() == "abandoned" || state_.get("phase").string() == "rolled-back")
      restore_retired_backup();
  }
};

}

int WINAPI wWinMain(HINSTANCE, HINSTANCE, PWSTR, int) {
  int argc{};
  auto argv = CommandLineToArgvW(GetCommandLineW(), &argc);
  struct Args { LPWSTR *value; ~Args() { if (value) LocalFree(value); } } args{argv};
  try {
    const bool apply = argv && argc == 6 && std::wstring_view(argv[1]) == L"--apply";
    const bool resume = argv && argc == 3 && std::wstring_view(argv[1]) == L"--resume";
    if (!apply && !resume) throw std::runtime_error("更新器需要由 ArcDeck Studio 启动或提供恢复事务的目录");
    const Path install(argv[2]);
    if (!install.is_absolute() || install != install.lexically_normal() ||
        _wcsicmp(install.filename().c_str(), studio_install_name) != 0 ||
        !plain_update_path(install.parent_path(), true))
      throw std::runtime_error("Studio 更新目录无效");
    const UpdateLock updater(updater_mutex, 20000);
    std::string version;
    if (apply) {
      version = utf8(argv[3]);
      const auto pid = number(argv[4]);
      if (pid > MAXDWORD || !valid_update_version(version)) throw std::runtime_error("更新器版本或进程参数无效");
      wait_for_studio(install / studio_executable, DWORD(pid), number(argv[5]));
    }
    const UpdateLock updating(update_job_mutex, 20000);
    Transaction transaction(install);
    if (apply) transaction.begin(version);
    transaction.resume();
    return 0;
  } catch (const std::exception &e) {
    MessageBoxW(nullptr, wide(e.what()).c_str(), L"ArcDeckUpdater", MB_OK | MB_ICONERROR);
    return 1;
  }
}
