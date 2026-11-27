#pragma once

#include "windows.hpp"

#include <stdexcept>
#include <string_view>

namespace arcdeck {

using Bytes = std::vector<uint8_t>;

class Handle {
  HANDLE value_ = INVALID_HANDLE_VALUE;
public:
  Handle() = default;
  explicit Handle(HANDLE value) : value_(value) {}
  Handle(const Handle &) = delete;
  Handle &operator=(const Handle &) = delete;
  ~Handle() { reset(); }
  operator HANDLE() const { return value_; }
  bool valid() const { return value_ && value_ != INVALID_HANDLE_VALUE; }
  void reset(HANDLE value = INVALID_HANDLE_VALUE) {
    if (valid()) CloseHandle(value_);
    value_ = value;
  }
};

std::wstring wide(std::string_view text);
std::string utf8(std::wstring_view text);
bool configure_serial(HANDLE handle, DWORD baud, DWORD write_timeout);
void open_serial(Handle &handle, const std::wstring &path, DWORD baud);
// A timeout returns zero. Device removal and other I/O errors throw.
DWORD transfer(HANDLE handle, std::span<uint8_t> bytes, DWORD timeout, bool write = false);
void write_bytes(HANDLE handle, std::span<const uint8_t> bytes, DWORD timeout);
uint32_t le(std::span<const uint8_t> bytes, size_t offset, size_t width);
void append_le(Bytes &bytes, uint32_t value, size_t width);

class Management {
  Handle port_;
  uint8_t seq_{};
  Bytes pending_;
public:
  void open(const std::wstring &port);
  void close() { port_.reset(); pending_.clear(); }
  bool connected() const { return port_.valid(); }
  Bytes request(uint8_t cmd, std::span<const uint8_t> payload = {}, DWORD timeout = 750);
};

struct DeviceStatus : std::runtime_error {
  uint8_t status;
  explicit DeviceStatus(uint8_t status);
};

}
