#pragma once

#include "studio_platform.hpp"
#include "studio_prime.hpp"

#include <memory>

namespace arcdeck {

class StudioBackend {
  struct Image { Bytes bytes; Json info; std::string ticket; };
  // `entered`: FILETIME of the BOOT command (see bootsel_record_valid).
  struct Update {
    std::wstring location, serial; unsigned kind{}; std::string version; bool copied{}; uint64_t entered{};
  };

  HWND window_;
  Path helper_;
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
  bool lighting_pending_{};

  Json discovery(bool ports);
  Json connect(const std::string &path);
  void disconnect(bool notify = true);
  Json action(const std::string &name, const Json &arg);
  Json bind(const std::wstring &port, const std::wstring &target);
  Json migrate(const Json &request);
  Json firmware(std::string_view op);
  Json config_file(std::string_view op, const Json &args);
  Json com(std::string_view op, const Json &arg);
  std::string serial() const;
  unsigned kind() const;
  bool game();
  void sync_lighting(const Json &prefs);

public:
  StudioBackend(HWND window, Path helper, Event event);
  ~StudioBackend();
  Json dispatch(std::string_view op, const Json &args, const std::function<void(Json)> &respond);
  void tick();
};

}
