#pragma once

#include "windows.hpp"

#include <condition_variable>
#include <deque>
#include <mutex>
#include <optional>
#include <stdexcept>
#include <string_view>
#include <thread>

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
struct ManagementFrame {
  uint8_t cmd, seq;
  Bytes payload;
};

struct ManagementStream {
  static constexpr size_t capacity = 32;
  std::deque<Bytes> frames;
  bool gap{};
  uint64_t received_at{};

  void push(Bytes payload, uint64_t now);
};

// The reader owns pending bytes and routes complete packets by command ID.
std::optional<ManagementFrame> take_management_frame(Bytes &pending);

class Management {
  Handle port_;
  uint8_t seq_{};
  std::jthread reader_;
  std::mutex mutex_;
  std::condition_variable ready_;
  std::optional<std::pair<uint8_t, uint8_t>> expected_;
  std::optional<Bytes> reply_;
  std::exception_ptr read_error_;
  ManagementStream stream_;

  void read(std::stop_token stop, HANDLE port);
public:
  ~Management() { close(); }
  void open(const std::wstring &port);
  void close();
  bool connected() const { return port_.valid(); }
  ManagementStream take_stream();
  Bytes request(uint8_t cmd, std::span<const uint8_t> payload = {}, DWORD timeout = 750);
};

struct DeviceStatus : std::runtime_error {
  uint8_t status;
  explicit DeviceStatus(uint8_t status);
};

}
