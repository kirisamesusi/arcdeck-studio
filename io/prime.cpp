#include "prime.hpp"

#include <algorithm>
#include <charconv>
#include <condition_variable>
#include <deque>
#include <hidsdi.h>
#include <iostream>
#include <mutex>
#include <thread>

namespace arcdeck {
namespace {
int response_size(uint8_t cmd) {
  switch (cmd) {
    case 0x18: case 0x44: case 0x45: return 1;
    case 0x31: case 0x46: case 0x4d: case 0x51: case 0x55: return 2;
    case 0x21: case 0x43: case 0x4e: case 0x53: return 3;
    case 0x36: case 0x48: return 4;
    case 0x4b: case 0x4c: case 0x50: case 0x5c: return 5;
    case 0x56: case 0x5a: return 6;
    case 0x33: return 7;
    case 0x59: return 8;
    case 0x20: case 0x34: return 9;
    case 0x5b: return 16;
    case 0x22: return 17;
    case 0x4f: return 20;
    case 0x41: case 0x42: case 0x47: case 0x49: case 0x4a: case 0x52: case 0x54: return 35;
    case 0x57: return 36;
    default: return 0;
  }
}

PrimePacket literal(std::initializer_list<uint8_t> prefix) {
  PrimePacket packet{1};
  std::copy(prefix.begin(), prefix.end(), packet.begin() + 1);
  return packet;
}

void success(std::span<const uint8_t> reply) {
  if (reply.empty() || reply[0] != 0x80)
    throw std::runtime_error("PRIME 拒绝了操作，或固件版本不支持此命令");
}

Prime wait_mode(const std::wstring &location, bool bootloader, DWORD timeout) {
  const auto deadline = GetTickCount64() + timeout;
  do {
    const auto devices = inventory();
    const Prime *match = nullptr;
    for (const auto &prime : devices.primes) {
      if (prime.location != location || prime.bootloader != bootloader || prime.hid.empty()) continue;
      if (match) throw std::runtime_error("PRIME USB 位置不唯一，操作已中止");
      match = &prime;
    }
    if (match) return *match;
    Sleep(150);
  } while (GetTickCount64() < deadline);
  throw std::runtime_error(bootloader ? "未检测到同一 USB 位置上的 PRIME Bootloader"
                                    : "PRIME 已写入，但未检测到应用模式重新枚举");
}

void store_word(PrimePacket &packet, size_t at, uint32_t value) {
  for (size_t i = 0; i < 4; ++i) packet[at + i] = uint8_t(value >> (i * 8));
}

PrimePacket request_packet(const Json &value) {
  PrimePacket packet{};
  if (const auto *hex = std::get_if<std::string>(&value.value)) {
    if (hex->size() != 128) throw std::runtime_error("PRIME HID 十六进制报告须为 64 字节");
    for (size_t i = 0; i < packet.size(); ++i) {
      unsigned byte{};
      const auto end = hex->data() + i * 2 + 2;
      const auto result = std::from_chars(end - 2, end, byte, 16);
      if (result.ec != std::errc{} || result.ptr != end) throw std::runtime_error("HID 十六进制数据无效");
      packet[i] = uint8_t(byte);
    }
  } else {
    const auto bytes = byte_array(value, packet.size());
    std::copy(bytes.begin(), bytes.end(), packet.begin());
  }
  return packet;
}
}

Json prime_json(const Prime &prime) {
  return Object{{"kind", "prime-touch"}, {"mode", prime.bootloader ? "bootloader" : "ap"},
                {"hidPath", utf8(prime.hid)}, {"comPort", utf8(prime.port)}, {"port", utf8(prime.port)},
                {"location", utf8(prime.location)}, {"hubLocation", utf8(prime.hub)}, {"hub", utf8(prime.hub)},
                {"path", prime.location.empty() || prime.hid.empty() ? "" : "PRIME:" + utf8(prime.location)}};
}

Prime prime_by_hid(const std::wstring &path) {
  if (path.empty()) throw std::runtime_error("请指定 PRIME HID 接口");
  const auto devices = inventory();
  const auto match = std::find_if(devices.primes.begin(), devices.primes.end(), [&](const auto &prime) {
    return !prime.hid.empty() && _wcsicmp(prime.hid.c_str(), path.c_str()) == 0;
  });
  if (match == devices.primes.end()) throw std::runtime_error("找不到匹配的 PRIME HID 设备");
  return *match;
}

Array a_delays(std::span<const uint8_t> reply) {
  if (reply.size() != 16 && reply.size() != 17) throw std::runtime_error("PRIME A 区延迟回包长度无效");
  Array result;
  for (size_t i = 0; i < 8; ++i) {
    const size_t offset = 1 + 2 * i;
    result.push_back(offset + 2 <= reply.size() ? Json(le(reply, offset, 2)) : Json{});
  }
  return result;
}

bool prime_reply_complete(uint8_t command, std::span<const uint8_t> data) {
  if (data.empty()) return false;
  if (data.front() != 0x80) return true;
  const auto expected = size_t(response_size(command));
  if (!expected) return true;
  if (data.size() < expected) return false;
  if (data.size() == expected || (command == 0x48 && data.size() == 6) ||
      (command == 0x5b && data.size() == 17)) return true;
  throw std::runtime_error("PRIME 命令应答长度不匹配");
}

uint8_t prime_memory_class(size_t size) {
  return size > 131072 ? 5 : size > 65536 ? 4 : size > 32768 ? 3 : size > 16384 ? 2 : 1;
}

PrimeChannel::PrimeChannel(Prime device, Event event) : device_(std::move(device)), event_(std::move(event)) {}

PrimeChannel::~PrimeChannel() {
  if (stream_) try { stream(false); } catch (const std::exception &) {}
}

void PrimeChannel::open() {
  if (hid_.valid()) return;
  hid_.reset(CreateFileW(device_.hid.c_str(), GENERIC_READ | GENERIC_WRITE, 0, nullptr, OPEN_EXISTING,
                         FILE_FLAG_OVERLAPPED, nullptr));
  if (!hid_.valid()) throw std::runtime_error("无法打开 PRIME HID，设备可能被占用或已断开");
  HidD_SetNumInputBuffers(hid_, 16);
}

void PrimeChannel::send(const PrimePacket &packet) {
  open();
  std::array<uint8_t, 65> report{};
  std::copy(packet.begin(), packet.end(), report.begin());
  write_bytes(hid_, std::span(report).first(device_.hid_output_size), 750);
}

bool PrimeChannel::receive(PrimePacket &packet, DWORD timeout) {
  std::array<uint8_t, 65> report{};
  const auto size = transfer(hid_, std::span(report).first(device_.hid_input_size), timeout);
  if (!size) return false;
  if (size != device_.hid_input_size || report[0] != 1 || !(report[1] & 0x80))
    throw std::runtime_error("PRIME HID 回包格式无效");
  std::copy_n(report.begin(), packet.size(), packet.begin());
  return true;
}

bool PrimeChannel::stream_packet(const PrimePacket &packet) {
  if (packet[2] != 0xc1 || packet[1] != 0xbe) return false;
  const auto now = GetTickCount64();
  if (stream_ && event_ && now - last_event_ >= 30) {
    last_event_ = now;
    Array active;
    for (size_t zone = 0; zone < 34; ++zone)
      active.emplace_back(bool(packet[39 + zone / 8] & (1 << (zone % 8))));
    event_("prime-levels", Object{{"counter", packet[3]}, {"levels", json_bytes(std::span(packet).subspan(5, 34))},
                                  {"active", std::move(active)}, {"thresholds", json_bytes(std::span(packet).subspan(44))},
                                  {"bytes", json_bytes(packet)}});
  }
  return true;
}

Bytes PrimeChannel::reply(DWORD timeout, uint8_t command) {
  const auto deadline = GetTickCount64() + timeout;
  Bytes data;
  PrimePacket packet{};
  for (auto now = GetTickCount64(); now < deadline; now = GetTickCount64()) {
    if (!receive(packet, DWORD(deadline - now))) break;
    if (stream_packet(packet)) continue;
    const size_t count = packet[1] & 0x3f;
    if (!count || count > packet.size() - 2 || data.size() + count > 256)
      throw std::runtime_error("PRIME HID 回包长度无效");
    data.insert(data.end(), packet.begin() + 2, packet.begin() + 2 + count);
    if (prime_reply_complete(command, data)) return data;
  }
  throw std::runtime_error("PRIME HID 应答超时");
}

Bytes PrimeChannel::exchange(uint8_t command, std::span<const uint8_t> payload) {
  if (payload.size() > 61) throw std::runtime_error("PRIME HID 命令参数过长");
  PrimePacket packet{1, uint8_t(0x80 | (1 + payload.size())), command};
  std::copy(payload.begin(), payload.end(), packet.begin() + 3);
  return exchange(packet);
}

Bytes PrimeChannel::exchange(const PrimePacket &packet) {
  if (device_.bootloader) throw std::runtime_error("Bootloader 仅接受已验证的固件升级");
  const auto length = packet[1] & 0x7f;
  if (packet[0] != 1 || !(packet[1] & 0x80) || !length || length > 62 ||
      std::any_of(packet.begin() + 2 + length, packet.end(), [](auto b) { return b != 0; }))
    throw std::runtime_error("PRIME HID 命令帧无效");
  const auto cmd = packet[2];
  if (!response_size(cmd)) throw std::runtime_error("不支持的 PRIME AP 命令");
  if (cmd == 0x46) {
    if (length != 2 || packet[3] > 1) throw std::runtime_error("PRIME 流开关无效");
    return stream(packet[3] != 0);
  }
  if (prime_flash_active(device_)) throw std::runtime_error("PRIME 正在更新固件");
  if (prime_game_active(device_))
    throw std::runtime_error("PRIME 游戏串口正在使用，请先退出游戏");
  try {
    send(packet);
    auto data = reply(cmd == 0x44 ? 5000 : 800, cmd);
    if (!stream_) hid_.reset();
    return data;
  } catch (...) {
    if (stream_) try { stream(false); } catch (const std::exception &) {}
    hid_.reset();
    throw;
  }
}

Bytes PrimeChannel::stream(bool enable) {
  if (!enable && !stream_ && !hid_.valid()) return {0x80, 0};
  if (device_.bootloader) throw std::runtime_error("Bootloader 不支持 PRIME 实时流");
  try {
    if (enable) {
      if (!valid_location(device_.location)) throw std::runtime_error("无法确认 PRIME 实时流的物理 USB 位置");
      if (!monitor_.valid()) {
        const auto claim = CreateFileMappingW(INVALID_HANDLE_VALUE, nullptr, PAGE_READWRITE,
                                             0, 1, prime_monitor_name(device_.location).c_str());
        const auto existing = GetLastError() == ERROR_ALREADY_EXISTS;
        monitor_.reset(claim);
        if (!monitor_.valid() || existing) throw std::runtime_error("PRIME 已由另一个监控会话打开");
      }
      if (prime_flash_active(device_)) throw std::runtime_error("PRIME 正在更新固件");
      if (prime_game_active(device_))
        throw std::runtime_error("PRIME 游戏串口正在使用，请先退出游戏");
    }
    send(literal({0x82, 0x46, uint8_t(enable)}));
    auto data = reply(800, 0x46);
    success(data);
    stream_ = enable;
    if (!stream_) { hid_.reset(); monitor_.reset(); }
    return data;
  } catch (...) {
    if (enable && hid_.valid()) {
      try { send(literal({0x82, 0x46, 0})); } catch (const std::exception &) {}
    }
    stream_ = false;
    hid_.reset();
    monitor_.reset();
    throw;
  }
}

std::string PrimeChannel::version() {
  const auto data = exchange(0x21);
  success(data);
  return std::to_string(data[1]) + "." + std::to_string(data[2]);
}

void PrimeChannel::poll(DWORD timeout) {
  if (!stream_) return;
  const auto now = GetTickCount64();
  if (now - last_game_ >= 200) {
    last_game_ = now;
    if (prime_game_active(device_)) {
      stream(false);
      if (event_) event_("fault", "PRIME 实时监控已暂停，游戏串口正在使用");
      return;
    }
  }
  try {
    PrimePacket packet{};
    for (unsigned i = 0; i < 16 && receive(packet, i ? 0 : timeout); ++i) stream_packet(packet);
  } catch (...) {
    try { stream(false); } catch (const std::exception &) {}
    throw;
  }
}

void PrimeChannel::flash(std::span<const uint8_t> image, const Json &expected, const Json &online,
                         const std::function<bool()> &confirm) {
  verify_prime_image(image, expected, online);
  const auto release = prime_release(image, online);
  if (!valid_location(device_.location)) throw std::runtime_error("无法确认 PRIME 的物理 USB 位置");
  if (prime_flash_active(device_)) throw std::runtime_error("PRIME 正在更新固件");
  if (prime_game_active(device_)) throw std::runtime_error("请先退出游戏再更新 PRIME 固件");
  if (!confirm()) throw std::runtime_error("已取消 PRIME 固件更新");
  const auto mapping = CreateFileMappingW(INVALID_HANDLE_VALUE, nullptr, PAGE_READWRITE,
                                           0, 1, prime_flash_name(device_.location).c_str());
  const bool existing = GetLastError() == ERROR_ALREADY_EXISTS;
  const Handle flashing(mapping);
  if (!flashing.valid() || existing) throw std::runtime_error("无法锁定 PRIME 固件更新会话");
  if (prime_game_active(device_)) throw std::runtime_error("游戏串口已被占用，未开始 PRIME 更新");
  const auto progress = [&](const char *stage, size_t percent) {
    if (event_) event_("prime-flash-progress", Object{{"stage", stage}, {"percent", percent}});
  };
  const auto transact = [&](const PrimePacket &packet, DWORD timeout) {
    send(packet);
    auto result = reply(timeout);
    success(result);
    return result;
  };
  if (stream_) stream(false);
  if (prime_monitor_active(device_)) throw std::runtime_error("请先关闭另一个 PRIME 监控会话");
  try {
    const auto location = device_.location;
    if (!device_.bootloader) {
      progress("isp", 0);
      send(literal({0x83, 0x81, 0x83, 1}));
      hid_.reset();
      device_ = wait_mode(location, true, 20000);
    }
    transact(literal({0x82, 0x97, 0}), 2500);
    transact(literal({0x83, 0x81, 0x83, 0}), 2500);
    const auto version = transact(literal({0x81, 0x21}), 2500);
    if (version.size() < 3 || version[2] != 0x77)
      throw std::runtime_error("PRIME Bootloader 未通过 0x77 校验，已禁止擦除");
    if (prime_game_active(device_)) throw std::runtime_error("游戏串口已被占用，未擦除 PRIME 固件");
    const auto size = image.size();
    progress("erase", 5);
    transact(literal({0x82, 0x8a, prime_memory_class(size), 0x77}), 15000);
    size_t previous{};
    for (size_t offset = 0; offset < size; offset += 56) {
      const auto part = image.subspan(offset, std::min(size - offset, size_t(56)));
      if (!std::all_of(part.begin(), part.end(), [](auto b) { return b == 0xff; })) {
        auto packet = literal({0xb9, 0x7c, 0});
        store_word(packet, 4, uint32_t(offset / 56));
        std::fill(packet.begin() + 8, packet.end(), 0xff);
        std::copy(part.begin(), part.end(), packet.begin() + 8);
        send(packet);
      }
      const auto percent = 10 + 80 * (offset + part.size()) / size;
      if (percent != previous) { progress("write", percent); previous = percent; }
    }
    uint32_t sum{};
    for (size_t offset = 0; offset < size; offset += 4) sum += le(image, offset, 4);
    auto check = literal({0xb9, 0x70, 0});
    store_word(check, 4, (uint32_t(size) + 3) & ~3u);
    store_word(check, 8, sum);
    progress("verify", 92);
    transact(check, 15000);
    progress("reboot", 97);
    send(literal({0x83, 0x81, 0x80}));
    hid_.reset();
    device_ = wait_mode(location, false, 30000);
    send(literal({0x81, 0x21}));
    const auto app = reply(800, 0x21);
    success(app);
    hid_.reset();
    if (app.size() < 3) throw std::runtime_error("PRIME 烧录后未能读回应用版本");
    // A reply only proves an application answers; the allow-list's internalVer
    // proves it is the one just written (formatted like PrimeChannel::version()).
    const auto running = std::to_string(app[1]) + "." + std::to_string(app[2]);
    const bool compared = check_prime_internal_version(release, running);
    if (event_)
      event_("prime-flash-progress", Object{{"stage", "done"}, {"percent", 100}, {"runningVersion", running},
        {"versionVerified", compared}, {"coolDownSec", 10},
        {"note", compared ? "写入与运行版本均已校验（内部版本 " + running + "）"
                          : "写入已校验，但白名单未提供内部版本，运行版本 " + running + " 未比对"}});
  } catch (...) {
    hid_.reset();
    throw;
  }
}

int prime_bridge(const std::wstring &path) {
  std::mutex mutex;
  std::condition_variable ready;
  std::deque<std::string> requests;
  bool eof = false;
  const auto emit = [](const Json &message) { std::cout << message.dump() << '\n' << std::flush; };
  PrimeChannel channel(prime_by_hid(path), [&](const char *name, Json data) {
    emit(Object{{"event", name}, {"data", std::move(data)}});
  });
  std::thread reader([&] {
    for (std::string line; std::getline(std::cin, line);) {
      std::unique_lock lock(mutex);
      ready.wait(lock, [&] { return requests.size() < 32; });
      requests.push_back(line.size() <= 32768 ? std::move(line) : std::string{});
      ready.notify_all();
    }
    std::lock_guard lock(mutex);
    eof = true;
    ready.notify_all();
  });
  for (;;) {
    std::string line;
    bool have_request = false;
    {
      std::unique_lock lock(mutex);
      ready.wait_for(lock, std::chrono::milliseconds(5), [&] { return eof || !requests.empty(); });
      if (requests.empty() && eof) break;
      if (!requests.empty()) {
        have_request = true;
        line = std::move(requests.front());
        requests.pop_front();
        ready.notify_all();
      }
    }
    if (!have_request) {
      try { channel.poll(2); } catch (const std::exception &e) {
        emit(Object{{"event", "fault"}, {"data", e.what()}});
      }
      continue;
    }
    Json id;
    try {
      const auto req = Json::parse(line);
      id = req.get("id");
      const auto cmd = req.get("cmd").string();
      Json result;
      if (cmd == "xmit" || cmd == "stream") {
        const auto packet = cmd == "xmit" ? request_packet(req.get("bytes")) : PrimePacket{};
        const auto reply = cmd == "xmit" ? channel.exchange(packet) : channel.stream(req.get("enable").boolean());
        result = Object{{"bytes", json_bytes(reply)}};
        if (cmd == "xmit" && packet[2] == 0x5b && reply[0] == 0x80) result["aDelay"] = a_delays(reply);
      } else if (cmd == "flash") {
        const Path file(wide(req.get("binPath").string()));
        if (_wcsicmp(file.extension().c_str(), L".bin") != 0)
          throw std::runtime_error("请选择 PRIME .bin 固件");
        const auto image = read_file(file, 128 * 1024);
        const auto actual = prime_image_info(image);
        auto expected = actual;
        expected["md5"] = req.get("expectedMd5");
        if (!req.get("expectedSha256").null()) expected["sha256"] = req.get("expectedSha256");
        if (!req.get("size").null()) expected["size"] = req.get("size");
        Json online;
        try { online = fetch_prime_manifest(); } catch (const std::exception &) {}
        channel.flash(image, expected, online, [&] {
          return MessageBoxW(nullptr, L"已校验 PRIME 固件。继续将擦除并写入当前触摸板。",
                             L"确认 PRIME 固件烧录", MB_OKCANCEL | MB_ICONWARNING | MB_DEFBUTTON2) == IDOK;
        });
        result = Object{{"flashed", true}};
      } else throw std::runtime_error("未知的 PRIME 桥接命令");
      emit(Object{{"id", id}, {"ok", true}, {"result", std::move(result)}});
    } catch (const std::exception &e) {
      emit(Object{{"id", id}, {"ok", false}, {"error", e.what()}});
    }
  }
  reader.join();
  return 0;
}

}
