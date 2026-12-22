#pragma once

#include "update_zip.hpp"

#include <condition_variable>
#include <deque>
#include <exception>
#include <vector>

namespace arcdeck {

inline constexpr wchar_t studio_install_name[] = L"ArcDeckStudio-win64";
inline constexpr wchar_t studio_executable[] = L"ArcDeckStudio.exe";
inline constexpr wchar_t updater_executable[] = L"ArcDeckUpdater.exe";
inline constexpr wchar_t updater_mutex[] = L"Local\\ArcDeckStudioUpdater";
inline constexpr UINT studio_update_exit_message = WM_APP + 3;

inline Path studio_update_log(const Path &install) { return update_sibling(install, L".update.json"); }
inline Path studio_retired_backup(const Path &install, std::string_view id) {
  return update_sibling(install, L".previous." + wide(id));
}
inline Path studio_health_receipt(std::string_view attempt) {
  return app_data() / L"update-health" / (wide(attempt) + L".json");
}

inline bool valid_update_token(std::string_view value) {
  return value.size() == 32 && value.find_first_not_of("0123456789abcdef") == value.npos;
}

bool studio_backup_healthy(const Path &directory, std::string_view version = {});
void remove_studio_backup(const Path &directory);
void prune_retired_studio_backups(const Path &install);

// ---- Studio directory transaction (shared by Studio staging and ArcDeckUpdater) ----
//
// The transaction log is always made durable before the first rename. Every later step
// is derived from which directories exist, so a crash between any two renames resumes
// from the right place instead of trusting the last logged phase.

inline bool studio_phase_settled(std::string_view phase) {
  return phase.empty() || phase == "committed" || phase == "rolled-back" || phase == "abandoned";
}

enum class StagingCleanup { none, remove, abandon, blocked };

// What a new Studio staging may do with an existing `.new` before downloading.
// `retire_old`: the logged swap still has to move a previously committed `.old` aside.
// The caller is the Studio running from the install directory under update_job_mutex,
// so the updater is not running.
inline StagingCleanup studio_staging_cleanup(std::string_view phase, bool retire_old, bool staged, bool old,
                                            bool retired) {
  if (studio_phase_settled(phase)) return staged ? StagingCleanup::remove : StagingCleanup::none;
  // The running install is untouched, and no retired backup needs moving back.
  if (phase == "swap" && !retired && (!old || retire_old)) return StagingCleanup::abandon;
  return StagingCleanup::blocked;
}

enum class StudioSwapStep { retire_old, stash_install, promote_staged, restore_old, abandoned, swapped, invalid };

inline StudioSwapStep studio_swap_step(bool retire_old, bool install, bool staged, bool old) {
  // install→.old needs .old absent, so all three present means the previous .old is still there.
  if (install && staged && old) return retire_old ? StudioSwapStep::retire_old : StudioSwapStep::invalid;
  if (install && staged) return StudioSwapStep::stash_install;     // staged, nothing swapped yet
  if (!install && staged && old) return StudioSwapStep::promote_staged;  // `.old` done, `.new` not
  if (install && !staged) {
    // With retireOld still outstanding, this .old predates the current swap.
    return old && !retire_old ? StudioSwapStep::swapped : StudioSwapStep::abandoned;
  }
  if (!install && !staged && old) return StudioSwapStep::restore_old;   // staged copy lost
  return StudioSwapStep::invalid;
}

struct StudioSwapPaths { Path install, staged, old, retired; };

// Runs the swap to completion from any intermediate state. Returns swapped, restore_old
// (old install put back because the staged copy is gone) or invalid; rename failures
// propagate, and a failed promotion first moves `.old` back so the old Studio stays runnable.
template<class Exists, class Rename>
StudioSwapStep drive_studio_swap(const StudioSwapPaths &paths, bool retire_old, Exists exists, Rename rename) {
  for (unsigned guard = 0; guard < 4; ++guard) {
    const bool retired = retire_old && !paths.retired.empty() && exists(paths.retired);
    const auto step = studio_swap_step(retire_old && !retired, exists(paths.install), exists(paths.staged),
                                       exists(paths.old));
    switch (step) {
      case StudioSwapStep::retire_old:
        if (paths.retired.empty() || exists(paths.retired)) return StudioSwapStep::invalid;
        rename(paths.old, paths.retired);
        break;
      case StudioSwapStep::stash_install: rename(paths.install, paths.old); break;
      case StudioSwapStep::promote_staged:
        try { rename(paths.staged, paths.install); }
        catch (...) { rename(paths.old, paths.install); throw; }
        break;
      case StudioSwapStep::restore_old: rename(paths.old, paths.install); return step;
      case StudioSwapStep::abandoned: return step;
      case StudioSwapStep::swapped:
      case StudioSwapStep::invalid: return step;
    }
  }
  return StudioSwapStep::invalid;
}

// ---- Firmware config restore planning (defined in studio_config.cpp; native-tested) ----

struct ConfigSnapshot {
  std::string version, saved_at;
  Bytes config;
  std::optional<Bytes> delay;
};

// One backups/<serial>/*.json record, keyed by (serial, board kind, firmware version, config schema).
std::string config_backup_record(std::string_view serial, std::string_view product, unsigned kind,
                                 uint32_t schema, std::string_view version, std::span<const uint8_t> config,
                                 const std::optional<Bytes> &delay);
// Legacy records may omit kind and schema. Identity fields present in the record must match.
std::optional<ConfigSnapshot> read_config_backup(std::string_view text, std::string_view serial, unsigned kind,
                                                 uint32_t schema, std::string_view version);
void prune_config_backups(const Path &directory, std::string_view serial);

enum class ConfigRestoreSource { target_backup, current, skip };
struct ConfigRestorePlan {
  ConfigRestoreSource source{ConfigRestoreSource::skip};
  ConfigSnapshot snapshot;
  uint32_t schema{};        // config schema the reflashed board must report before restoring
  bool delay_optional{};    // downgrade: older firmware may lack the input-delay range
};
// Decided before flashing. Downgrades (or schema changes) prefer the newest backup taken under
// the target version; the just-read current config is replayed only when the schemas match.
ConfigRestorePlan plan_config_restore(std::vector<ConfigSnapshot> target_backups, ConfigSnapshot current,
                                      std::string_view target_version, uint32_t current_schema,
                                      uint32_t target_schema);

// ---- Online update jobs ----

enum class FirmwareConfigPolicy { legacy, saved, discard };
struct FirmwareFlashOptions {
  bool force_reflash{};
  FirmwareConfigPolicy policy{FirmwareConfigPolicy::legacy};
};
FirmwareFlashOptions firmware_flash_options(const Json &args);
void require_saved_sections(const Json &snapshot);

struct FirmwareUpdateTarget {
  Board board;
  unsigned kind;
  Json info;
  std::optional<Prime> touch;
  FirmwareConfigPolicy policy{FirmwareConfigPolicy::legacy};
};

class Maintenance {
  Management &channel_;
public:
  explicit Maintenance(Management &channel);
  ~Maintenance();
};

using UpdateProgress = std::function<void(const char *, size_t, size_t)>;
Json read_studio_board_info(Management &channel, const Board &board);
void check_firmware_offer(const FirmwareUpdateTarget &target, const UpdateOffer &offer,
                          const std::map<std::string, UpdateOffer> &offers, bool force_reflash = false);
// Returns the user-facing result (which config source was restored, or why none was).
std::string flash_online_firmware(const FirmwareUpdateTarget &target, const UpdateOffer &offer,
                                  std::stop_token stop, const UpdateProgress &progress);
std::wstring studio_installer_command(const Path &exe, const Path &install);
void stage_studio_update(const Path &install, const UpdateOffer &offer, std::stop_token stop,
                         const UpdateProgress &progress);
void write_studio_health(std::string_view attempt);

class OnlineUpdate {
public:
  // Returns a result message overriding the default one; empty keeps the default.
  using Work = std::function<std::string(std::stop_token, const UpdateProgress &)>;
  // Exactly one of result / error is meaningful. Called on the check thread.
  using CheckDone = std::function<void(Json result, std::exception_ptr error)>;

private:
  std::map<std::string, UpdateOffer> offers_;
  mutable std::mutex mutex_;
  std::map<std::string, Json> jobs_;
  std::deque<std::string> jobs_order_;
  std::deque<std::pair<const char *, Json>> events_;
  std::string active_;
  bool checking_{}, check_force_{};
  std::vector<CheckDone> waiters_, forced_waiters_;
  std::condition_variable_any check_ready_;
  // Joined before the state they publish to is destroyed.
  std::jthread worker_, checker_;

  Json check(bool force, std::stop_token stop);
  void run_checks(std::stop_token stop);

public:
  // Forced callers share a forced query, queued behind any ordinary query in progress.
  void check_async(bool force, CheckDone done);
  bool checking() const;
  UpdateOffer offer(std::string_view id) const;
  std::map<std::string, UpdateOffer> offers() const;
  std::string start(Work work, const char *message);
  Json status(std::string_view job) const;
  bool running() const;
  std::deque<std::pair<const char *, Json>> take_events();
};

}
