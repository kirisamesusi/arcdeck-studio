#pragma once

#include "update_zip.hpp"

#include <deque>

namespace arcdeck {

inline constexpr wchar_t studio_install_name[] = L"ArcDeckStudio-win64";
inline constexpr wchar_t studio_executable[] = L"ArcDeckStudio.exe";
inline constexpr wchar_t updater_executable[] = L"ArcDeckUpdater.exe";
inline constexpr wchar_t updater_mutex[] = L"Local\\ArcDeckStudioUpdater";
inline constexpr UINT studio_update_exit_message = WM_APP + 3;

inline Path studio_update_log(const Path &install) { return update_sibling(install, L".update.json"); }
inline Path studio_health_receipt(std::string_view attempt) {
  return app_data() / L"update-health" / (wide(attempt) + L".json");
}

inline bool valid_update_token(std::string_view value) {
  return value.size() == 32 && value.find_first_not_of("0123456789abcdef") == value.npos;
}

struct FirmwareUpdateTarget {
  Board board;
  unsigned kind;
  Json info;
  std::optional<Prime> touch;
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
                          const std::map<std::string, UpdateOffer> &offers);
void flash_online_firmware(const FirmwareUpdateTarget &target, const UpdateOffer &offer,
                           std::stop_token stop, const UpdateProgress &progress);
void stage_studio_update(const Path &install, const UpdateOffer &offer, std::stop_token stop,
                         const UpdateProgress &progress);
void write_studio_health(std::string_view attempt);

class OnlineUpdate {
  std::map<std::string, UpdateOffer> offers_;
  mutable std::mutex mutex_;
  std::map<std::string, Json> jobs_;
  std::deque<std::string> jobs_order_;
  std::deque<std::pair<const char *, Json>> events_;
  std::string active_;
  // Joined before the state it publishes to is destroyed.
  std::jthread worker_;

public:
  using Work = std::function<void(std::stop_token, const UpdateProgress &)>;
  Json check(bool force, std::stop_token stop);
  const UpdateOffer &offer(std::string_view id) const;
  const auto &offers() const { return offers_; }
  std::string start(Work work, const char *message);
  Json status(std::string_view job) const;
  bool running() const;
  std::deque<std::pair<const char *, Json>> take_events();
};

}
