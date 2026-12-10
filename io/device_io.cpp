#include "device_io.hpp"

#include <algorithm>
#include <chrono>
#include <utility>

namespace arcdeck {
namespace {
uint16_t crc16(std::span<const uint8_t> bytes) {
  uint16_t crc = 0xffff;
  for (uint8_t byte : bytes) {
    crc ^= uint16_t(byte) << 8;
    for (int bit = 0; bit < 8; ++bit)
      crc = uint16_t((crc << 1) ^ (crc & 0x8000 ? 0x1021 : 0));
  }
  return crc;
}
}

std::wstring wide(std::string_view text) {
  if (text.empty()) return {};
  const auto length = static_cast<int>(text.size());
  const int count = MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, text.data(), length, nullptr, 0);
  if (!count) throw std::runtime_error("UTF-8 文本无效");
  std::wstring result(count, 0);
  MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, text.data(), length, result.data(), count);
  return result;
}

std::string utf8(std::wstring_view text) {
  if (text.empty()) return {};
  const auto length = static_cast<int>(text.size());
  const int count = WideCharToMultiByte(CP_UTF8, WC_ERR_INVALID_CHARS, text.data(), length, nullptr, 0, nullptr, nullptr);
  if (!count) throw std::runtime_error("UTF-16 文本无效");
  std::string result(count, 0);
  WideCharToMultiByte(CP_UTF8, WC_ERR_INVALID_CHARS, text.data(), length, result.data(), count, nullptr, nullptr);
  return result;
}

bool configure_serial(HANDLE handle, DWORD baud, DWORD write_timeout) {
  DCB dcb{};
  dcb.DCBlength = sizeof dcb;
  if (!GetCommState(handle, &dcb)) return false;
  dcb.BaudRate = baud;
  dcb.ByteSize = 8;
  dcb.Parity = NOPARITY;
  dcb.StopBits = ONESTOPBIT;
  dcb.fBinary = TRUE;
  dcb.fParity = dcb.fOutxCtsFlow = dcb.fOutxDsrFlow = dcb.fDsrSensitivity = FALSE;
  dcb.fOutX = dcb.fInX = dcb.fErrorChar = dcb.fNull = dcb.fAbortOnError = FALSE;
  dcb.fDtrControl = DTR_CONTROL_ENABLE;
  dcb.fRtsControl = RTS_CONTROL_DISABLE;
  dcb.XonChar = 0x11;
  dcb.XoffChar = 0x13;
  COMMTIMEOUTS timeouts{MAXDWORD, MAXDWORD, 20, 0, write_timeout};
  return SetCommState(handle, &dcb) && SetCommTimeouts(handle, &timeouts) &&
         PurgeComm(handle, PURGE_RXCLEAR | PURGE_TXCLEAR);
}

void open_serial(Handle &handle, const std::wstring &path, DWORD baud) {
  const auto full = path.starts_with(L"COM") ? L"\\\\.\\" + path : path;
  handle.reset(CreateFileW(full.c_str(), GENERIC_READ | GENERIC_WRITE, 0, nullptr,
                          OPEN_EXISTING, FILE_FLAG_OVERLAPPED, nullptr));
  if (!handle.valid()) throw std::runtime_error("无法打开串口，设备可能已断开或被占用");
  if (!configure_serial(handle, baud, 250)) {
    handle.reset();
    throw std::runtime_error("无法初始化串口");
  }
}

DWORD transfer(HANDLE handle, std::span<uint8_t> bytes, DWORD timeout, bool write) {
  Handle event(CreateEventW(nullptr, TRUE, FALSE, nullptr));
  if (!event.valid()) throw std::runtime_error("无法创建 Windows I/O 事件");
  OVERLAPPED request{};
  request.hEvent = event;
  DWORD count{};
  const auto size = static_cast<DWORD>(bytes.size());
  const BOOL ok = write ? WriteFile(handle, bytes.data(), size, &count, &request)
                        : ReadFile(handle, bytes.data(), size, &count, &request);
  if (ok) return count;
  if (GetLastError() == ERROR_IO_PENDING) {
    if (WaitForSingleObject(event, timeout) == WAIT_OBJECT_0) {
      if (GetOverlappedResult(handle, &request, &count, FALSE)) return count;
    } else {
      CancelIoEx(handle, &request);
      if (GetOverlappedResult(handle, &request, &count, TRUE)) return count;
      if (GetLastError() == ERROR_OPERATION_ABORTED) return 0;
    }
  }
  throw std::runtime_error("设备 I/O 失败，请检查 USB 连接");
}

void write_bytes(HANDLE handle, std::span<const uint8_t> bytes, DWORD timeout) {
  // WriteFile takes a const buffer. transfer shares its cancellation path with ReadFile.
  if (transfer(handle, {const_cast<uint8_t *>(bytes.data()), bytes.size()}, timeout, true) != bytes.size())
    throw std::runtime_error("设备写入超时");
}

uint32_t le(std::span<const uint8_t> bytes, size_t offset, size_t width) {
  if (offset > bytes.size() || width > bytes.size() - offset || width > 4)
    throw std::runtime_error("数据字段截断");
  uint32_t value{};
  for (size_t i = 0; i < width; ++i) value |= uint32_t(bytes[offset + i]) << (8 * i);
  return value;
}

void append_le(Bytes &bytes, uint32_t value, size_t width) {
  for (size_t i = 0; i < width; ++i) bytes.push_back(uint8_t(value >> (8 * i)));
}

void Management::open(const std::wstring &port) {
  close();
  open_serial(port_, port, CBR_115200);
  try {
    reader_ = std::jthread([this, handle = HANDLE(port_)](std::stop_token stop) { read(stop, handle); });
  } catch (...) {
    close();
    throw;
  }
}

void Management::close() {
  if (reader_.joinable()) {
    reader_.request_stop();
    CancelIoEx(port_, nullptr);
    reader_.join();
  }
  port_.reset();
  expected_.reset();
  reply_.reset();
  read_error_ = {};
  stream_ = {};
}

ManagementStream Management::take_stream() {
  ManagementStream batch;
  std::lock_guard guard(mutex_);
  batch.frames.swap(stream_.frames);
  batch.gap = std::exchange(stream_.gap, false);
  batch.received_at = stream_.received_at;
  return batch;
}

void ManagementStream::push(Bytes payload, uint64_t now) {
  if (frames.size() == capacity) {
    frames.pop_front();
    gap = true;
  }
  frames.push_back(std::move(payload));
  received_at = now;
}

DeviceStatus::DeviceStatus(uint8_t code)
  : std::runtime_error(code == 1 ? "固件不支持此命令" :
                       code == 2 ? "固件拒绝了参数" :
                       code == 3 ? "手台忙碌，请退出游戏并松开按键" :
                       code == 4 ? "PSoC 触摸数据尚未就绪" :
                       code == 5 ? "固件保存配置失败" : "设备管理协议返回错误"),
    status(code) {}

std::optional<ManagementFrame> take_management_frame(Bytes &pending) {
  constexpr std::array<uint8_t, 2> magic{'C', 'V'};
  while (pending.size() >= 2) {
    const auto start = std::search(pending.begin(), pending.end(), magic.begin(), magic.end());
    if (start == pending.end()) {
      pending = pending.back() == 'C' ? Bytes{'C'} : Bytes{};
      break;
    }
    pending.erase(pending.begin(), start);
    if (pending.size() < 7) break;
    const auto length = le(pending, 5, 2);
    // The 256-byte request limit does not apply to telemetry replies.
    if (pending[2] != 1 || length > 512 || !length) {
      pending.erase(pending.begin());
      continue;
    }
    if (pending.size() < length + 9) break;
    const auto packet = std::span(pending).first(length + 9);
    if (crc16(packet.subspan(2, length + 5)) == le(packet, length + 7, 2)) {
      ManagementFrame result{packet[3], packet[4], Bytes(packet.begin() + 7, packet.end() - 2)};
      pending.erase(pending.begin(), pending.begin() + packet.size());
      return result;
    }
    pending.erase(pending.begin(), pending.begin() + packet.size());
  }
  return std::nullopt;
}

void Management::read(std::stop_token stop, HANDLE port) {
  Bytes pending;
  std::array<uint8_t, 512> data{};
  try {
    while (!stop.stop_requested()) {
      const auto count = transfer(port, data, 50);
      pending.insert(pending.end(), data.begin(), data.begin() + count);
      while (auto frame = take_management_frame(pending)) {
        std::lock_guard guard(mutex_);
        if (frame->cmd == 0x40) {
          stream_.push(std::move(frame->payload), GetTickCount64());
        } else if (expected_ && *expected_ == std::pair{frame->cmd, frame->seq} && !reply_) {
          reply_.emplace(std::move(frame->payload));
          ready_.notify_one();
        }
      }
    }
  } catch (...) {
    std::lock_guard guard(mutex_);
    read_error_ = std::current_exception();
    ready_.notify_one();
  }
}

Bytes Management::request(uint8_t cmd, std::span<const uint8_t> payload, DWORD timeout) {
  if (!connected() || payload.size() > 256) throw std::runtime_error("设备管理连接或参数无效");
  const auto seq = ++seq_;
  Bytes frame{'C', 'V', 1, cmd, seq};
  append_le(frame, uint32_t(payload.size()), 2);
  frame.insert(frame.end(), payload.begin(), payload.end());
  append_le(frame, crc16(std::span(frame).subspan(2)), 2);
  {
    std::lock_guard guard(mutex_);
    if (read_error_) std::rethrow_exception(read_error_);
    expected_ = {uint8_t(cmd | 0x80), seq};
  }
  try {
    write_bytes(port_, frame, timeout);
  } catch (...) {
    std::lock_guard guard(mutex_);
    expected_.reset();
    reply_.reset();
    throw;
  }
  std::unique_lock guard(mutex_);
  ready_.wait_for(guard, std::chrono::milliseconds(timeout), [&] { return reply_ || read_error_; });
  expected_.reset();
  if (!reply_) {
    if (read_error_) std::rethrow_exception(read_error_);
    throw std::runtime_error("设备管理应答超时");
  }
  auto response = std::move(*reply_);
  reply_.reset();
  guard.unlock();
  if (response.front()) throw DeviceStatus(response.front());
  return Bytes(response.begin() + 1, response.end());
}

}
