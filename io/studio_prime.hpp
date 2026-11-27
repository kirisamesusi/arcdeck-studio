#pragma once

#include "prime.hpp"

namespace arcdeck {

class PrimeControls {
  PrimeChannel &channel_;
  unsigned major_{}, minor_{};
  bool dirty_{};
  Bytes run(uint8_t opcode, std::span<const uint8_t> payload = {});
  Bytes run(uint8_t opcode, std::initializer_list<uint8_t> payload);
  Json read();
  Json advanced();
  Json set_advanced(const Json &edit);
  Json set_zones(const Json &edit);
  bool supports(unsigned minor) const { return major_ > 4 || (major_ == 4 && minor_ >= minor); }

public:
  explicit PrimeControls(PrimeChannel &channel) : channel_(channel) {}
  std::string version();
  Json handle(std::string_view op, const Json &arg);
};

}
