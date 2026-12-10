#include "mai2.hpp"
#include "device_io.hpp"

#include <algorithm>
#include <atomic>
#include <chrono>
#include <mutex>

namespace {
using namespace arcdeck;

struct Link {
  Handle handle, event{CreateEventW(nullptr, TRUE, FALSE, nullptr)};
  OVERLAPPED pending{};
  std::array<uint8_t, 256> buffer{};
  bool reading{};

  ~Link() { close(); }

  void cancel() {
    if (reading) CancelIoEx(handle, &pending);
  }

  void close() {
    if (reading) {
      DWORD count{};
      cancel();
      GetOverlappedResult(handle, &pending, &count, TRUE);
      reading = false;
    }
    handle.reset();
  }

  bool open(const std::wstring &path, DWORD access, DWORD share) {
    if (!event.valid() || path.empty()) return false;
    handle.reset(CreateFileW(path.c_str(), access, share, nullptr, OPEN_EXISTING,
                             FILE_FLAG_OVERLAPPED, nullptr));
    return handle.valid();
  }

  template<typename Consume>
  bool read(DWORD size, Consume consume) {
    for (int limit = 0; handle.valid() && limit < 32; ++limit) {
      DWORD count{};
      if (reading) {
        if (!GetOverlappedResult(handle, &pending, &count, FALSE)) {
          if (GetLastError() == ERROR_IO_INCOMPLETE) return true;
          reading = false;
          return false;
        }
        reading = false;
      } else {
        pending = {};
        pending.hEvent = event;
        ResetEvent(event);
        if (!ReadFile(handle, buffer.data(), size, &count, &pending)) {
          reading = GetLastError() == ERROR_IO_PENDING;
          return reading;
        }
      }
      if (!count) return true;
      consume(std::span<const uint8_t>(buffer.data(), count));
    }
    return true;
  }
};

bool write(HANDLE handle, HANDLE done, HANDLE cancel, std::span<const uint8_t> bytes) {
  if (WaitForSingleObject(cancel, 0) != WAIT_TIMEOUT) return false;
  ResetEvent(done);
  OVERLAPPED request{};
  request.hEvent = done;
  DWORD count{};
  if (!WriteFile(handle, bytes.data(), static_cast<DWORD>(bytes.size()), &count, &request)) {
    if (GetLastError() != ERROR_IO_PENDING) return false;
    const HANDLE events[]{cancel, done};
    if (WaitForMultipleObjects(2, events, FALSE, 25) != WAIT_OBJECT_0 + 1) {
      CancelIoEx(handle, &request);
      GetOverlappedResult(handle, &request, &count, TRUE);
      return false;
    }
    if (!GetOverlappedResult(handle, &request, &count, FALSE)) return false;
  }
  return count == bytes.size();
}

constexpr DWORD shared = FILE_SHARE_READ | FILE_SHARE_WRITE;
constexpr std::array<std::array<uint8_t, 6>, 3> prime_controls{{
  {'{','R','S','E','T','}'}, {'{','H','A','L','T','}'}, {'{','S','T','A','T','}'},
}};

// The reader owns the HANDLE. The writer borrows it until active work drains.
struct WritePort {
  Handle cancel{CreateEventW(nullptr, TRUE, FALSE, nullptr)};
  HANDLE handle{};
  bool active{}, failed{};
};

struct Player {
  std::atomic<bool> enabled{};
  std::mutex output_mutex;
  std::condition_variable output_ready;
  WritePort hid_output, prime_output;
  uint64_t heartbeat{};
  size_t prime_control{};
  LightMailbox lights;
  std::array<uint8_t, 32> colors{};
  std::array<uint8_t, 24> last_rgb{};
};

struct Runtime {
  std::array<Player, 2> players;
  std::array<Binding, 2> bindings;
  std::atomic<MaiTouch> callback{};
  std::mutex inventory_mutex, buttons_mutex;
  Inventory devices;
  GameButtons buttons;
};

Runtime &runtime() {
  static auto *state = new Runtime;
  return *state;
}

DWORD WINAPI discover_loop(void *context) {
  auto &state = *static_cast<Runtime *>(context);
  for (;;) {
    auto next = inventory();
    {
      std::lock_guard guard(state.inventory_mutex);
      state.devices = std::move(next);
    }
    Sleep(500);
  }
}

void attach(Player &player, WritePort &port, HANDLE handle) {
  std::lock_guard guard(player.output_mutex);
  ResetEvent(port.cancel);
  port.handle = handle;
  if (&port == &player.hid_output) {
    player.heartbeat = 0;
    player.lights.pending = player.lights.known;
  } else {
    player.prime_control = 0;
  }
  player.output_ready.notify_all();
}

void stop_writes(Player &player, WritePort &port) {
  std::lock_guard guard(player.output_mutex);
  port.handle = nullptr;
  SetEvent(port.cancel);
  player.output_ready.notify_all();
}

void drain_writes(Player &player, WritePort &port) {
  std::unique_lock lock(player.output_mutex);
  player.output_ready.wait(lock, [&] { return !port.active; });
  port.failed = false;
}

DWORD WINAPI writer_loop(void *context) {
  auto &player = *static_cast<Player *>(context);
  Handle done(CreateEventW(nullptr, TRUE, FALSE, nullptr));
  if (!done.valid()) return 1;
  std::unique_lock lock(player.output_mutex);
  for (;;) {
    auto &hid = player.hid_output;
    auto &prime = player.prime_output;
    const auto now = GetTickCount64();
    WritePort *port{};
    HidCommand report;
    std::span<const uint8_t> bytes;
    if (hid.handle && now >= player.heartbeat) {
      player.heartbeat = now + 250;
      report = command(0x11, {});
      port = &hid;
      bytes = report;
    } else if (prime.handle && player.prime_control < prime_controls.size()) {
      port = &prime;
      bytes = prime_controls[player.prime_control];
    } else if (hid.handle && player.lights.take(report)) {
      port = &hid;
      bytes = report;
    } else {
      if (hid.handle) player.output_ready.wait_for(lock, std::chrono::milliseconds(player.heartbeat - now));
      else player.output_ready.wait(lock);
      continue;
    }

    const auto handle = port->handle;
    port->active = true;
    lock.unlock();
    const bool ok = write(handle, done, port->cancel, bytes);
    lock.lock();
    if (port->handle) {
      if (!ok) {
        port->handle = nullptr;
        port->failed = true;
      } else if (port == &prime) {
        ++player.prime_control;
      }
    }
    port->active = false;
    player.output_ready.notify_all();
  }
}

struct TouchPublisher {
  Runtime &state;
  Player &player;
  uint8_t index;
  Touch last{};
  MaiTouch previous_callback{};
  bool previous_enabled{};

  void send(const Touch &zones, bool force = false) {
    const auto callback = state.callback.load();
    const bool enabled = player.enabled.load();
    if (callback) {
      if (enabled && (force || !previous_enabled || callback != previous_callback || last != zones)) {
        callback(index, zones.data());
        last = zones;
      } else if (!enabled && previous_enabled) {
        const Touch zero{};
        callback(index, zero.data());
        last = {};
      }
    }
    previous_callback = callback;
    previous_enabled = enabled;
  }
};

DWORD WINAPI player_loop(void *context) {
  auto &state = runtime();
  const auto index = static_cast<size_t>(reinterpret_cast<uintptr_t>(context));
  auto &player = state.players[index];
  TouchPublisher touch{state, player, static_cast<uint8_t>(index)};
  Board board;
  Prime target;
  bool prime_mode{};
  Link input, output, cdc;
  HidState hid;
  PrimeStream prime;
  Handle claim, mapping;
  volatile LONG64 *publication{};
  uint64_t scan_at{}, retry_hid{}, retry_prime{}, prime_data{};

  const auto clear_buttons = [&] {
    std::lock_guard guard(state.buttons_mutex);
    state.buttons.clear(index);
  };
  const auto retire_hid = [&] {
    stop_writes(player, player.hid_output);
    input.cancel();
    drain_writes(player, player.hid_output);
    input.close();
    output.close();
    {
      std::lock_guard guard(player.output_mutex);
      player.lights.pending = 0;
    }
    hid = {};
    clear_buttons();
    if (!prime_mode) touch.send({}, true);
  };
  const auto retire_prime = [&] {
    stop_writes(player, player.prime_output);
    cdc.cancel();
    drain_writes(player, player.prime_output);
    cdc.close();
    claim.reset();
    prime.clear();
    if (prime_mode) touch.send({}, true);
  };

  for (;;) {
    const auto now = GetTickCount64();
    if (now >= scan_at) {
      scan_at = now + 150;
      Board next_board;
      Prime next_prime;
      bool uses_prime;
      {
        std::lock_guard guard(state.inventory_mutex);
        const auto &devices = state.devices;
        auto choice = choose(devices.boards, devices.primes, int(index) + 1,
                             state.bindings[index], state.bindings[1 - index]);
        if (choice.board) next_board = *choice.board;
        if (choice.prime) next_prime = *choice.prime;
        uses_prime = choice.uses_prime;
      }
      if (board.serial != next_board.serial || board.arrival != next_board.arrival ||
          board.input != next_board.input || board.output != next_board.output) {
        retire_hid();
        if (publication) {
          InterlockedExchange64(publication, 0);
          UnmapViewOfFile(const_cast<const LONG64 *>(publication));
          publication = nullptr;
        }
        mapping.reset();
        retry_hid = now;
      }
      if (prime_mode != uses_prime || target.interface_path != next_prime.interface_path ||
          target.location != next_prime.location || target.port_instance != next_prime.port_instance) {
        retire_prime();
        if (uses_prime && !prime_mode) touch.send({});
        prime_mode = uses_prime;
        retry_prime = now;
      }
      board = std::move(next_board);
      target = std::move(next_prime);
      if (!board.serial.empty() && !mapping.valid()) {
        mapping.reset(CreateFileMappingW(INVALID_HANDLE_VALUE, nullptr, PAGE_READWRITE,
                                        0, 8, live_name(board.serial).c_str()));
        if (mapping.valid()) publication = static_cast<volatile LONG64 *>(
          MapViewOfFile(mapping, FILE_MAP_WRITE, 0, 0, 8));
      }
      if (cdc.handle.valid() && prime_flash_active(target)) retire_prime();
    }

    bool hid_failed, prime_failed, prime_ready;
    {
      std::lock_guard guard(player.output_mutex);
      hid_failed = player.hid_output.failed;
      prime_failed = player.prime_output.failed;
      prime_ready = player.prime_control == prime_controls.size();
    }
    if (hid_failed) {
      retire_hid();
      retry_hid = now + 150;
    }
    if (prime_failed) {
      retire_prime();
      retry_prime = now + 150;
    }
    if (now >= retry_hid) {
      retry_hid = now + 150;
      if (!input.handle.valid()) input.open(board.input, GENERIC_READ, shared);
      if (!output.handle.valid() && player.hid_output.cancel.valid() &&
          output.open(board.output, GENERIC_WRITE, shared))
        attach(player, player.hid_output, output.handle);
    }
    if (now >= retry_prime && !cdc.handle.valid() && !target.interface_path.empty()) {
      retry_prime = now + 150;
      if (player.prime_output.cancel.valid() && !prime_flash_active(target) && !prime_monitor_active(target)) {
        if (valid_location(target.location))
          claim.reset(CreateFileMappingW(INVALID_HANDLE_VALUE, nullptr, PAGE_READWRITE,
                                         0, 1, prime_game_name(target.location).c_str()));
        if (!prime_flash_active(target) && !prime_monitor_active(target) &&
            cdc.open(target.interface_path, GENERIC_READ | GENERIC_WRITE, 0) && configure_serial(cdc.handle, CBR_9600, 25)) {
          attach(player, player.prime_output, cdc.handle);
          prime_ready = false;
          prime_data = GetTickCount64();
        } else {
          cdc.close();
          claim.reset();
        }
      }
    }

    const auto tick = GetTickCount64();
    if (hid.online && tick - hid.last_frame >= stale_ms) {
      hid.expire(tick);
      clear_buttons();
      if (!prime_mode) touch.send({});
    }
    if (!input.read(25, [&](auto bytes) {
      if (!hid.feed(bytes, GetTickCount64())) return;
      {
        std::lock_guard guard(state.buttons_mutex);
        state.buttons.set(index, hid.keys, hid.functions);
      }
      if (!prime_mode) touch.send(hid.zones);
    })) {
      retire_hid();
      retry_hid = tick + 150;
    }

    if (prime.online && tick - prime.last_frame >= stale_ms) {
      prime.expire(tick);
      if (prime_mode) touch.send({});
    }
    if (cdc.handle.valid() && prime_ready &&
        (!cdc.read(256, [&](auto bytes) {
          const auto sample_time = GetTickCount64();
          if (prime.feed(bytes, sample_time, [](void *context, const Touch &zones) {
            static_cast<TouchPublisher *>(context)->send(zones);
          }, &touch)) prime_data = sample_time;
        }) || GetTickCount64() - prime_data >= 1000)) {
      retire_prime();
      retry_prime = tick + 150;
    }
    touch.send(prime_mode ? prime.zones : hid.zones);
    if (publication) InterlockedExchange64(publication,
      static_cast<LONG64>((tick << 2) | (unsigned(prime.online) << 1) | unsigned(hid.online)));

    HANDLE events[2];
    DWORD count{};
    if (input.reading) events[count++] = input.event;
    if (cdc.reading) events[count++] = cdc.event;
    if (count) WaitForMultipleObjects(count, events, FALSE, 5);
    else Sleep(5);
  }
}

BOOL CALLBACK start(PINIT_ONCE, PVOID, PVOID *) {
  HMODULE module{};
  if (!GetModuleHandleExW(GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS | GET_MODULE_HANDLE_EX_FLAG_PIN,
                          reinterpret_cast<LPCWSTR>(&start), &module)) return FALSE;
  auto &state = runtime();
  state.bindings = {load_binding(1), load_binding(2)};
  Handle discovery(CreateThread(nullptr, 0, discover_loop, &state, 0, nullptr));
  if (!discovery.valid()) return FALSE;
  for (uintptr_t index = 0; index < state.players.size(); ++index) {
    auto context = reinterpret_cast<void *>(index);
    Handle writer(CreateThread(nullptr, 0, writer_loop, &state.players[index], 0, nullptr));
    if (!writer.valid()) OutputDebugStringW(L"ArcDeck IO: Could not start player writer.\n");
    Handle worker(CreateThread(nullptr, 0, player_loop, context, 0, nullptr));
    if (!worker.valid()) OutputDebugStringW(L"ArcDeck IO: Could not start player worker.\n");
  }
  return TRUE;
}

HRESULT ensure_started() {
  static INIT_ONCE once = INIT_ONCE_STATIC_INIT;
  return InitOnceExecuteOnce(&once, start, nullptr, nullptr) ? S_OK : E_FAIL;
}

}

uint16_t mai2_io_get_api_version() { return 0x0102; }
HRESULT mai2_io_init() { return ensure_started(); }
HRESULT mai2_io_led_init() { return ensure_started(); }

HRESULT mai2_io_poll() {
  auto &state = runtime();
  const auto pressed = [](int key) { return (GetAsyncKeyState(key) & 0x8000) != 0; };
  const uint8_t keyboard = unsigned(pressed(VK_F1)) | (unsigned(pressed(VK_F2)) << 1) |
                           (unsigned(pressed(VK_F3)) << 2);
  std::lock_guard guard(state.buttons_mutex);
  state.buttons.poll(keyboard);
  return S_OK;
}

void mai2_io_get_opbtns(uint8_t *out) {
  std::lock_guard guard(runtime().buttons_mutex);
  if (out) *out = runtime().buttons.operators;
}

void mai2_io_get_gamebtns(uint16_t *player_one, uint16_t *player_two) {
  std::lock_guard guard(runtime().buttons_mutex);
  if (player_one) *player_one = runtime().buttons.players[0];
  if (player_two) *player_two = runtime().buttons.players[1];
}

HRESULT mai2_io_touch_init(MaiTouch callback) {
  runtime().callback.store(callback);
  return ensure_started();
}

void mai2_io_touch_update(uint8_t player_one, uint8_t player_two) {
  runtime().players[0].enabled.store(player_one != 0);
  runtime().players[1].enabled.store(player_two != 0);
}

void mai2_io_led_gs_update(uint8_t index, const uint8_t *colors) {
  if (index >= 2 || !colors) return;
  auto &player = runtime().players[index];
  std::lock_guard guard(player.output_mutex);
  if ((player.lights.known & 1) && std::equal(player.colors.begin(), player.colors.end(), colors)) return;
  std::copy_n(colors, player.colors.size(), player.colors.begin());
  player.lights.put(0, command(0x14, game_lights(player.colors, player.last_rgb)));
  player.output_ready.notify_all();
}

void mai2_io_led_billboard_set(uint8_t index, const uint8_t *rgb) {
  if (index >= 2 || !rgb) return;
  auto &player = runtime().players[index];
  std::array<uint8_t, 24> pixels{};
  for (size_t pixel = 0; pixel < 8; ++pixel) std::copy_n(rgb, 3, pixels.begin() + pixel * 3);
  std::lock_guard guard(player.output_mutex);
  player.lights.put(1, command(0x15, pixels));
  player.output_ready.notify_all();
}

HRESULT mai2_io_led_set_fet_output(uint8_t, const uint8_t *) { return S_OK; }

void mai2_io_led_cam_set() {}
void mai2_io_led_dc_update() {}
void mai2_io_touch_set_sens() {}
