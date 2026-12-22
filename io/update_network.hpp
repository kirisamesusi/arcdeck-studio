#pragma once

#include "update_manifest.hpp"

#include <functional>

namespace arcdeck {

class UpdateLock {
  Handle mutex_;
public:
  explicit UpdateLock(const wchar_t *name, DWORD timeout = 0);
  ~UpdateLock();
};

struct UpdateFailure : std::runtime_error {
  const char *code;
  UpdateFailure(const char *code, const char *message) : std::runtime_error(message), code(code) {}
};

inline constexpr wchar_t update_job_mutex[] = L"Local\\ArcDeckOnlineUpdateJob";
inline constexpr wchar_t bootsel_mutex[] = L"Local\\ArcDeckBootsel";

struct UpdateOffer {
  UpdateSource source;
  uint64_t seq, expires;
  std::string manifest_hash, target;
  Json release;
};

struct UpdateCheck {
  Json result;
  std::map<std::string, UpdateOffer> offers;
};

using DownloadProgress = std::function<void(size_t, size_t)>;
using DownloadAttempt = std::function<void(UpdateSource, ULONGLONG, Bytes &, std::wstring &)>;
Bytes download_from_sources(const UpdateOffer &offer, std::stop_token stop, const DownloadAttempt &fetch,
                            const std::function<ULONGLONG()> &now, const std::function<void(DWORD)> &sleep);
UpdateCheck check_online_update(bool force, std::stop_token stop);
Path update_artifact_cache(const UpdateOffer &offer);
Bytes download_update(const UpdateOffer &offer, std::stop_token stop, const DownloadProgress &progress);
void require_current_offer(const UpdateOffer &offer);
bool bad_studio_version(std::string_view version);
void mark_bad_studio_version(std::string_view version);
void update_cancel_point(std::stop_token stop);
void write_update_atomic(const Path &path, std::span<const uint8_t> bytes);
void write_update_atomic(const Path &path, std::string_view text);

}
