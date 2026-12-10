#pragma once

#include "prime.hpp"

#include <chrono>
#include <functional>

namespace arcdeck {

class PrimeControls {
  using Exchange = std::function<Bytes(uint8_t, std::span<const uint8_t>)>;
  struct ZoneSettings {
    Bytes thresholds, gates, gains;
    bool operator==(const ZoneSettings &) const = default;
    Json json(const std::string &fw, bool dirty) const;
  };

  Exchange exchange_;
  std::chrono::milliseconds retry_delay_;
  unsigned major_{}, minor_{};
  bool dirty_{};
  Bytes run(uint8_t opcode, std::span<const uint8_t> payload = {}, bool allow_unsupported = false);
  Bytes run(uint8_t opcode, std::initializer_list<uint8_t> payload);
  Bytes read_table(uint8_t opcode, bool allow_unsupported = false);
  Bytes read_acc_lut(bool allow_unsupported = false);
  ZoneSettings read_zones();
  void save_and_verify(const ZoneSettings &zones);
  Json read();
  Json advanced();
  Json set_advanced(const Json &edit);
  Json set_zones(const Json &edit);
  bool supports(unsigned minor) const { return major_ > 4 || (major_ == 4 && minor_ >= minor); }

public:
  explicit PrimeControls(PrimeChannel &channel);
  explicit PrimeControls(Exchange exchange, std::chrono::milliseconds retry_delay = std::chrono::milliseconds(3500));
  std::string version();
  Json handle(std::string_view op, const Json &arg);
};

}
