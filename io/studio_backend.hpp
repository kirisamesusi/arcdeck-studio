#pragma once

#include "studio_platform.hpp"
#include "studio_config.hpp"
#include "studio_prime.hpp"
#include "online_update.hpp"

#include <memory>

namespace arcdeck {

struct FileOperation {
  FileDialogSpec dialog;
  std::function<Json(const Path &)> resume;
};

class StudioBackend {
  struct Image { Bytes bytes; Json info; std::string ticket; };
  // `entered`: FILETIME of the BOOT command (see bootsel_record_valid).
  struct Update {
    std::wstring location, serial; unsigned kind{}; std::string version; bool copied{}; uint64_t entered{};
  };

  HWND window_;
  Path helper_, install_;
  Event event_;
  Management channel_;
  Handle keys_identity_;
  Board board_;
  Json info_;
  std::string backend_, path_;
  std::unique_ptr<PrimeChannel> prime_;
  std::unique_ptr<PrimeControls> controls_;
  Image uf2_, binary_;
  Update update_;
  Json online_, reviewed_com_;
  ULONGLONG com_expiry_{}, next_snapshot_{}, next_lighting_{};
  uint32_t capabilities_{};
  uint64_t stream_started_{}, connection_generation_{};
  CurvaStream curva_stream_;
  Array curva_map_;
  bool extended_stream_{}, legacy_snapshot_{};
  uint8_t optical_mask_{};
  bool lighting_pending_{};
  struct Reconnect { Board board; bool discard; };
  std::optional<Reconnect> online_reconnect_;
  std::string studio_update_job_;
  OnlineUpdate online_update_;

  Json discovery(bool ports);
  Json connect(const std::string &path, bool discard = false);
  void disconnect(bool notify = true);
  Json action(const std::string &name, const Json &arg);
  Json curva_touch(std::string_view name, const Json &arg);
  Json bind(const std::wstring &port, const std::wstring &target);
  Json migrate(const Json &request);
  void refresh_bootsel();
  unsigned firmware_target();
  Json firmware(std::string_view op, const Path &selected = {});
  FileOperation config_file(std::string_view op, const Json &args);
  Json com(std::string_view op, const Json &arg);
  std::string serial() const;
  unsigned kind() const;
  bool game();
  Json read_snapshot(DWORD timeout = 750);
  void sync_lighting(const Json &prefs);

public:
  StudioBackend(HWND window, Path helper, Path install, Event event);
  ~StudioBackend();
  static bool picks_file(std::string_view op);
  FileOperation prepare_file(std::string_view op, const Json &args);
  uint64_t connection_generation() const { return connection_generation_; }
  Json dispatch(std::string_view op, const Json &args, const std::function<void(Json)> &respond);
  // `update-check` never runs on the device thread: `done` is called later from the
  // check thread, so heartbeat, streams and NFC polling keep ticking through slow networks.
  void check_updates(const Json &args, OnlineUpdate::CheckDone done);
  void tick();
};

}
