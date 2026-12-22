#include "update_network.hpp"

#include <algorithm>
#include <atomic>
#include <winhttp.h>

namespace arcdeck {
namespace {
constexpr wchar_t state_mutex[] = L"Local\\ArcDeckUpdateState";
constexpr wchar_t blacklist_mutex[] = L"Local\\ArcDeckUpdateBlacklist";
constexpr std::array sources{UpdateSource::primary, UpdateSource::github};

struct HttpHandle {
  HINTERNET value{};
  ~HttpHandle() { if (value) WinHttpCloseHandle(value); }
  operator HINTERNET() const { return value; }
};

struct HttpError : std::runtime_error { using std::runtime_error::runtime_error; };

struct HttpCallback {
  std::atomic<unsigned> refs{1};
  Handle done{CreateEventW(nullptr, TRUE, FALSE, nullptr)};
  DWORD status{}, detail{};
  std::array<uint8_t, 65536> buffer{};
  void release() { if (refs.fetch_sub(1) == 1) delete this; }
  static void CALLBACK callback(HINTERNET, DWORD_PTR context, DWORD what, void *info, DWORD length) {
    auto *self = reinterpret_cast<HttpCallback *>(context);
    if (!self) return;
    if (what == WINHTTP_CALLBACK_STATUS_HANDLE_CLOSING) { self->release(); return; }
    if (what != WINHTTP_CALLBACK_STATUS_SENDREQUEST_COMPLETE && what != WINHTTP_CALLBACK_STATUS_HEADERS_AVAILABLE &&
        what != WINHTTP_CALLBACK_STATUS_READ_COMPLETE && what != WINHTTP_CALLBACK_STATUS_REQUEST_ERROR) return;
    self->status = what;
    self->detail = what == WINHTTP_CALLBACK_STATUS_REQUEST_ERROR
      ? static_cast<const WINHTTP_ASYNC_RESULT *>(info)->dwError : length;
    SetEvent(self->done);
  }
};

struct Endpoint { const wchar_t *host, *prefix; };
Endpoint endpoint(UpdateSource source) {
  return source == UpdateSource::primary ? Endpoint{L"update.baka.moe", L"/"}
    : Endpoint{L"raw.githubusercontent.com", L"/kirisamesusi/arcdeck-update/main/"};
}

class Request {
  struct Owner {
    HttpCallback *value = new HttpCallback;
    ~Owner() { value->release(); }
    HttpCallback *operator->() const { return value; }
  } callback_;
  HttpHandle session_, connection_, request_;
  std::stop_token stop_;
  ULONGLONG deadline_;

  template<class Fn>
  DWORD complete(DWORD expected, Fn initiate) {
    update_cancel_point(stop_);
    ResetEvent(callback_->done);
    if (!initiate() && GetLastError() != ERROR_IO_PENDING) throw HttpError("WinHTTP 无法发起请求");
    for (;;) {
      update_cancel_point(stop_);
      const auto now = GetTickCount64();
      if (now >= deadline_) throw HttpError("WinHTTP 达到总时限");
      const DWORD result = WaitForSingleObject(callback_->done, DWORD(std::min<ULONGLONG>(50, deadline_ - now)));
      if (result == WAIT_TIMEOUT) continue;
      if (result != WAIT_OBJECT_0 || callback_->status != expected)
        throw HttpError("WinHTTP 请求失败");
      return callback_->detail;
    }
  }

public:
  Request(UpdateSource source, std::string_view path, ULONGLONG deadline, std::stop_token stop, bool manifest)
    : stop_(stop), deadline_(deadline) {
    update_cancel_point(stop_);
    if (!valid_update_path(path)) throw std::runtime_error("无效的更新路径");
    const auto remote = endpoint(source);
    const auto object = remote.prefix + wide(path);
    session_.value = WinHttpOpen(L"ArcDeckStudio/OnlineUpdate", WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY,
                                 WINHTTP_NO_PROXY_NAME, WINHTTP_NO_PROXY_BYPASS, WINHTTP_FLAG_ASYNC);
    if (!session_.value || !callback_->done.valid() ||
        !WinHttpSetTimeouts(session_, manifest ? 4000 : 5000, manifest ? 6000 : 15000,
                            manifest ? 5000 : 15000, manifest ? 8000 : 30000))
      throw HttpError("WinHTTP 初始化失败");
    connection_.value = WinHttpConnect(session_, remote.host, INTERNET_DEFAULT_HTTPS_PORT, 0);
    if (!connection_.value) throw HttpError("WinHTTP 连接初始化失败");
    request_.value = WinHttpOpenRequest(connection_, L"GET", object.c_str(), nullptr, WINHTTP_NO_REFERER,
                                        WINHTTP_DEFAULT_ACCEPT_TYPES, WINHTTP_FLAG_SECURE);
    DWORD redirect = WINHTTP_OPTION_REDIRECT_POLICY_NEVER;
    DWORD_PTR context = reinterpret_cast<DWORD_PTR>(callback_.value);
    if (!request_.value || !WinHttpSetOption(request_, WINHTTP_OPTION_REDIRECT_POLICY, &redirect, sizeof redirect) ||
        !WinHttpSetOption(request_, WINHTTP_OPTION_CONTEXT_VALUE, &context, sizeof context))
      throw HttpError("WinHTTP 安全选项设置失败");
    callback_->refs.fetch_add(1);
    if (WinHttpSetStatusCallback(request_, HttpCallback::callback,
        WINHTTP_CALLBACK_FLAG_ALL_COMPLETIONS | WINHTTP_CALLBACK_FLAG_HANDLES, 0) == WINHTTP_INVALID_STATUS_CALLBACK) {
      callback_->release();
      throw HttpError("WinHTTP 回调初始化失败");
    }
  }

  DWORD send(const std::wstring &headers) {
    complete(WINHTTP_CALLBACK_STATUS_SENDREQUEST_COMPLETE, [&] {
      return WinHttpSendRequest(request_, headers.c_str(), DWORD(headers.size()), WINHTTP_NO_REQUEST_DATA, 0, 0,
                                reinterpret_cast<DWORD_PTR>(callback_.value));
    });
    complete(WINHTTP_CALLBACK_STATUS_HEADERS_AVAILABLE, [&] { return WinHttpReceiveResponse(request_, nullptr); });
    DWORD status{}, size = sizeof status;
    if (!WinHttpQueryHeaders(request_, WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER, nullptr,
                             &status, &size, nullptr)) throw HttpError("无法获取 HTTP 响应状态");
    return status;
  }

  std::wstring header(DWORD field) {
    std::array<wchar_t, 1024> value{};
    DWORD size = DWORD(value.size() * sizeof(wchar_t));
    if (!WinHttpQueryHeaders(request_, field, nullptr, value.data(), &size, nullptr)) {
      if (GetLastError() == ERROR_WINHTTP_HEADER_NOT_FOUND) return {};
      throw HttpError("HTTP 响应头无效");
    }
    return {value.data(), size / sizeof(wchar_t)};
  }

  void read(Bytes &out, size_t limit, const DownloadProgress &progress = {}) {
    for (;;) {
      const auto bytes = complete(WINHTTP_CALLBACK_STATUS_READ_COMPLETE, [&] {
        auto &buffer = callback_->buffer;
        return WinHttpReadData(request_, buffer.data(), DWORD(buffer.size()), nullptr);
      });
      if (!bytes) return;
      if (bytes > limit - out.size()) throw UpdateFailure("size-mismatch", "下载内容超过声明大小");
      out.insert(out.end(), callback_->buffer.begin(), callback_->buffer.begin() + bytes);
      if (progress) progress(out.size(), limit);
    }
  }
};

bool exists_strict(const Path &path) {
  const auto attributes = GetFileAttributesW(path.c_str());
  if (attributes != INVALID_FILE_ATTRIBUTES) return true;
  const auto error = GetLastError();
  if (error == ERROR_FILE_NOT_FOUND || error == ERROR_PATH_NOT_FOUND) return false;
  throw std::runtime_error("无法读取更新状态");
}

Json update_state() {
  const auto file = app_data() / L"update-state.json";
  return exists_strict(file) ? Json::parse(file_text(file, manifest_limit * 2 + 4096)) : Json{};
}

void commit_manifest(const VerifiedManifest &verified, UpdateSource source, std::string_view text) {
  const UpdateLock lock(state_mutex, 300);
  const auto state = update_state();
  if (!state.null()) {
    const auto seq = update_sequence(state.get("seq"));
    require_update_sequence(verified.seq, seq);
    if (seq == verified.seq && state.get("hash").string() != verified.hash)
      throw std::runtime_error("同一序号的清单内容不一致");
    if (seq == verified.seq && state.get("source").string() == source_name(source)) return;
  }
  std::filesystem::create_directories(app_data());
  write_update_atomic(app_data() / L"update-state.json",
    Json(Object{{"seq", double(verified.seq)}, {"hash", verified.hash}, {"source", source_name(source)},
                {"manifest", std::string(text)}}).dump());
}

UpdateCheck make_check(const VerifiedManifest &manifest, UpdateSource source, const char *name) {
  UpdateCheck check;
  const auto add_offer = [&](const Json &release, std::string target) {
    const auto id = token();
    check.offers.emplace(id, UpdateOffer{source, manifest.seq, manifest.expires, manifest.hash, std::move(target), release});
    return id;
  };
  const auto &studio = manifest.payload.get("studio");
  const auto &latest = studio.get("latest").string();
  Json studio_result;
  for (const auto &release : studio.get("releases").array()) {
    if (release.get("version").string() != latest) continue;
    const bool available = compare_update_versions(latest, studio_version) > 0 && !bad_studio_version(latest);
    studio_result = Object{{"latest", latest}, {"hasUpdate", available},
      {"forced", available && release.get("forced").boolean()}, {"offerId", available ? Json(add_offer(release, "studio")) : Json{}},
      {"changelog", release.get("changelog")}, {"bytes", release.get("bytes")},
      {"sha256", release.get("sha256")}, {"md5", release.get("md5")}};
    break;
  }
  Object targets;
  for (const auto *target : {"curva-zero", "prime-keys"}) {
    Array releases;
    for (const auto &release : manifest.payload.get("firmware").get(target).array()) {
      auto item = release;
      item["offerId"] = add_offer(release, target);
      releases.push_back(std::move(item));
    }
    targets.emplace(target, std::move(releases));
  }
  check.result = Object{{"ok", true}, {"source", name}, {"checkedAt", update_timestamp()},
    {"currentStudioVersion", studio_version}, {"studio", std::move(studio_result)},
    {"firmware", std::move(targets)}, {"error", nullptr}};
  return check;
}

bool strong_etag(std::wstring_view etag) {
  return etag.size() >= 2 && etag.front() == L'"' && etag.back() == L'"' &&
    std::ranges::all_of(etag.substr(1, etag.size() - 2), [](wchar_t c) { return c > 32 && c < 127 && c != L'"'; });
}

Array read_blacklist() {
  const auto path = app_data() / L"bad-studio-versions.json";
  return exists_strict(path) ? Json::parse(file_text(path, 128 * 1024)).array() : Array{};
}
}

UpdateLock::UpdateLock(const wchar_t *name, DWORD timeout) : mutex_(CreateMutexW(nullptr, FALSE, name)) {
  const auto wait = WaitForSingleObject(mutex_, timeout);
  if (wait != WAIT_OBJECT_0 && wait != WAIT_ABANDONED)
    throw UpdateFailure("busy", "另一个更新操作正在运行");
}
UpdateLock::~UpdateLock() { ReleaseMutex(mutex_); }

void update_cancel_point(std::stop_token stop) {
  if (stop.stop_requested()) throw UpdateFailure("cancelled", "更新任务已取消");
}

void write_update_atomic(const Path &path, std::span<const uint8_t> bytes) {
  const Path temp(path.wstring() + L"." + wide(token()) + L".tmp");
  Handle file(CreateFileW(temp.c_str(), GENERIC_WRITE, 0, nullptr, CREATE_NEW, FILE_ATTRIBUTE_NORMAL, nullptr));
  if (!file.valid()) throw std::runtime_error("无法创建更新临时文件");
  try {
    DWORD count{};
    if (!WriteFile(file, bytes.data(), DWORD(bytes.size()), &count, nullptr) || count != bytes.size() ||
        !FlushFileBuffers(file)) throw std::runtime_error("无法持久化更新文件");
    file.reset();
    if (!MoveFileExW(temp.c_str(), path.c_str(), MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH))
      throw std::runtime_error("无法提交更新文件");
  } catch (...) {
    file.reset();
    DeleteFileW(temp.c_str());
    throw;
  }
}

void write_update_atomic(const Path &path, std::string_view text) {
  write_update_atomic(path, {reinterpret_cast<const uint8_t *>(text.data()), text.size()});
}

UpdateCheck check_online_update(bool force, std::stop_token stop) {
  std::string error;
  const auto deadline = GetTickCount64() + 25000;
  for (const auto source : sources) {
    update_cancel_point(stop);
    try {
      Request request(source, "manifest.json", std::min<ULONGLONG>(deadline, GetTickCount64() + 12000), stop, true);
      const auto status = request.send(force ? L"Cache-Control: no-cache, no-store\r\nPragma: no-cache\r\n"
                                             : L"Cache-Control: no-cache\r\n");
      if (status != 200) throw HttpError("清单 HTTP " + std::to_string(status));
      Bytes bytes;
      request.read(bytes, manifest_limit);
      const std::string text(bytes.begin(), bytes.end());
      auto manifest = parse_update_manifest(text);
      commit_manifest(manifest, source, text);
      return make_check(manifest, source, source_name(source));
    } catch (const std::exception &e) {
      if (!error.empty()) error += " | ";
      error += std::string(source_name(source)) + ": " + e.what();
    }
  }

  update_cancel_point(stop);
  try {
    const auto state = update_state();
    if (!state.null()) {
      const auto manifest = parse_update_manifest(state.get("manifest").string());
      const auto &name = state.get("source").string();
      if (manifest.seq != update_sequence(state.get("seq")) || manifest.hash != state.get("hash").string() ||
          (name != "primary" && name != "github")) throw std::runtime_error("本地清单状态不一致");
      return make_check(manifest, name == "primary" ? UpdateSource::primary : UpdateSource::github, "cache");
    }
  } catch (const std::exception &e) { error += std::string(" | cache: ") + e.what(); }
  return {Object{{"ok", false}, {"source", nullptr}, {"checkedAt", update_timestamp()},
    {"currentStudioVersion", studio_version},
    {"studio", Object{{"latest", nullptr}, {"hasUpdate", false}, {"forced", false}, {"offerId", nullptr},
                      {"changelog", Array{}}, {"bytes", 0}, {"sha256", nullptr}, {"md5", nullptr}}},
    {"firmware", Object{{"curva-zero", Array{}}, {"prime-keys", Array{}}}}, {"error", error}}, {}};
}

void require_current_offer(const UpdateOffer &offer) {
  if (filetime_now() >= offer.expires) throw UpdateFailure("offer-expired", "更新清单已过期，请重新检查");
  const auto state = update_state();
  if (state.null() || update_sequence(state.get("seq")) != offer.seq ||
      state.get("hash").string() != offer.manifest_hash)
    throw UpdateFailure("offer-stale", "更新清单已变化，请重新检查");
}

Path update_artifact_cache(const UpdateOffer &offer) {
  const auto &path = offer.release.get("path").string();
  const auto extension = offer.target != "studio" ? L".uf2" :
    studio_artifact(path) == StudioArtifact::installer ? L".exe" : L".zip";
  return app_data() / L"cache" / (wide(offer.release.get("sha256").string()) + extension);
}

Bytes download_update(const UpdateOffer &offer, std::stop_token stop, const DownloadProgress &progress) {
  require_current_offer(offer);
  const auto &release = offer.release;
  const auto size = release.get("bytes").integer();
  const auto &hash = release.get("sha256").string();
  const auto &path = release.get("path").string();
  const auto cache = update_artifact_cache(offer);
  std::filesystem::create_directories(cache.parent_path());
  const auto valid = [&](const Bytes &bytes) { return bytes.size() == size && sha256(bytes) == hash; };
  if (exists_strict(cache)) {
    Bytes cached;
    try { cached = read_file(cache, size); } catch (const std::exception &) {}
    if (valid(cached)) { progress(size, size); return cached; }
  }

  const auto fetch = [&](UpdateSource source, ULONGLONG deadline, Bytes &bytes, std::wstring &etag) {
    Request request(source, path, deadline, stop, false);
    const auto headers = bytes.empty() ? L"" :
      L"Range: bytes=" + std::to_wstring(bytes.size()) + L"-\r\nIf-Range: " + etag + L"\r\n";
    const auto status = request.send(headers);
    if (status == 200) {
      bytes.clear();
      etag = request.header(WINHTTP_QUERY_ETAG);
      if (!strong_etag(etag)) etag.clear();
    } else if (status == 206 && !bytes.empty()) {
      const auto expected = L"bytes " + std::to_wstring(bytes.size()) + L"-" + std::to_wstring(size - 1) +
        L"/" + std::to_wstring(size);
      if (request.header(WINHTTP_QUERY_CONTENT_RANGE) != expected || request.header(WINHTTP_QUERY_ETAG) != etag) {
        etag.clear();
        throw HttpError("断点续传响应不匹配");
      }
    } else throw HttpError("制品 HTTP " + std::to_string(status));
    request.read(bytes, size, progress);
  };
  auto bytes = download_from_sources(offer, stop, fetch, GetTickCount64, Sleep);
  update_cancel_point(stop);
  write_update_atomic(cache, bytes);
  return bytes;
}

Bytes download_from_sources(const UpdateOffer &offer, std::stop_token stop, const DownloadAttempt &fetch,
                            const std::function<ULONGLONG()> &now, const std::function<void(DWORD)> &sleep) {
  constexpr ULONGLONG total_ms = 600000, source_ms = 300000, attempt_ms = 150000;
  const auto size = offer.release.get("bytes").integer();
  const auto &hash = offer.release.get("sha256").string();
  const auto deadline = now() + total_ms;
  const auto alternate = offer.source == UpdateSource::primary ? UpdateSource::github : UpdateSource::primary;
  std::string errors;
  const char *integrity_error = nullptr;
  for (const auto source : {offer.source, alternate}) {
    const auto source_deadline = std::min(deadline, now() + source_ms);
    // Never resume a partial response against a different origin.
    Bytes bytes;
    std::wstring etag;
    const auto record = [&](const char *message) {
      if (!errors.empty()) errors += " | ";
      errors += std::string(source_name(source)) + ": " + message;
    };
    for (unsigned attempt = 0; attempt < 2; ++attempt) {
      // Retry backoff counts against this origin's budget.
      if (attempt) for (unsigned i = 0; i < 2; ++i) {
        update_cancel_point(stop);
        const auto tick = now();
        if (tick >= source_deadline) break;
        sleep(DWORD(std::min<ULONGLONG>(250, source_deadline - tick)));
      }
      update_cancel_point(stop);
      const auto started = now();
      if (started >= source_deadline) break;
      if (etag.empty() || bytes.size() >= size) bytes.clear();
      try {
        fetch(source, std::min(source_deadline, started + attempt_ms), bytes, etag);
        update_cancel_point(stop);
        if (bytes.size() != size) throw HttpError("制品下载未完成");
        if (sha256(bytes) != hash) throw UpdateFailure("hash-mismatch", "制品 SHA-256 校验失败");
        return bytes;
      } catch (const HttpError &e) {
        record(e.what());
      } catch (const UpdateFailure &e) {
        if (std::string_view(e.code) != "hash-mismatch" && std::string_view(e.code) != "size-mismatch") throw;
        integrity_error = e.code;
        record(e.what());
        OutputDebugStringW(wide(errors + "\n").c_str());
        break; // A corrupt response must not be resumed or cached.
      }
    }
  }
  update_cancel_point(stop);
  if (integrity_error) throw UpdateFailure(integrity_error, errors.c_str());
  throw HttpError(errors.empty() ? "制品下载失败" : errors);
}

bool bad_studio_version(std::string_view version) {
  const auto bad = read_blacklist();
  return std::ranges::any_of(bad, [&](const Json &entry) { return entry.string() == version; });
}

void mark_bad_studio_version(std::string_view version) {
  const UpdateLock lock(blacklist_mutex, 2000);
  auto bad = read_blacklist();
  if (std::ranges::any_of(bad, [&](const Json &entry) { return entry.string() == version; })) return;
  bad.emplace_back(std::string(version));
  std::filesystem::create_directories(app_data());
  write_update_atomic(app_data() / L"bad-studio-versions.json", Json(std::move(bad)).dump());
}

}
