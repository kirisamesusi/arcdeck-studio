#pragma once

#include "firmware_image.hpp"

#include <functional>

namespace arcdeck {

using Event = std::function<void(const char *, Json)>;
using PrimePacket = std::array<uint8_t, 64>;

Json prime_json(const Prime &prime);
Prime prime_by_hid(const std::wstring &path);
Array a_delays(std::span<const uint8_t> reply);
bool prime_reply_complete(uint8_t command, std::span<const uint8_t> data);
uint8_t prime_memory_class(size_t size);

class PrimeChannel {
  Prime device_;
  Handle hid_, monitor_;
  bool stream_{};
  ULONGLONG last_event_{}, last_game_{};
  Event event_;

  void open();
  void send(const PrimePacket &packet);
  Bytes reply(DWORD timeout, uint8_t command = 0);
  bool receive(PrimePacket &packet, DWORD timeout);
  bool stream_packet(const PrimePacket &packet);
public:
  explicit PrimeChannel(Prime device, Event event = {});
  ~PrimeChannel();
  const Prime &device() const { return device_; }
  Bytes exchange(uint8_t command, std::span<const uint8_t> payload = {});
  Bytes exchange(const PrimePacket &packet);
  Bytes stream(bool enable);
  std::string version();
  void poll(DWORD timeout);
  void flash(std::span<const uint8_t> image, const Json &expected, const Json &online,
             const std::function<bool()> &confirm);
};

int prime_bridge(const std::wstring &path);

}
