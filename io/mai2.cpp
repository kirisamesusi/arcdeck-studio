#include "mai2.hpp"

#include <algorithm>
#include <atomic>
#include <mutex>

namespace {
using namespace arcdeck;

class Handle {
  HANDLE value = INVALID_HANDLE_VALUE;
public:
  Handle() = default;
  explicit Handle(HANDLE incoming) : value(incoming) {}
  Handle(const Handle &) = delete;
  Handle &operator=(const Handle &) = delete;
  ~Handle() { reset(); }
  operator HANDLE() const { return value; }
  bool valid() const { return value && value != INVALID_HANDLE_VALUE; }
  void reset(HANDLE incoming = INVALID_HANDLE_VALUE) {
    if (valid()) CloseHandle(value);
    value = incoming;
  }
};

struct Link {
  Handle handle, event{CreateEventW(nullptr, TRUE, FALSE, nullptr)};
  OVERLAPPED pending{};
  std::array<uint8_t, 256> buffer{};
  bool reading{};

  ~Link() { close(); }

  void close() {
    if (reading) {
      DWORD count{};
      CancelIoEx(handle, &pending);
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
  void read(DWORD size, Consume consume) {
    for (int limit = 0; handle.valid() && limit < 32; ++limit) {
      DWORD count{};
      if (reading) {
        if (!GetOverlappedResult(handle, &pending, &count, FALSE)) {
          if (GetLastError() == ERROR_IO_INCOMPLETE) return;
          reading = false;
          close();
          return;
        }
        reading = false;
      } else {
        pending = {};
        pending.hEvent = event;
        ResetEvent(event);
        if (!ReadFile(handle, buffer.data(), size, &count, &pending)) {
          if (GetLastError() == ERROR_IO_PENDING) reading = true;
          else close();
          return;
        }
      }
      if (!count) return;
      consume(std::span<const uint8_t>(buffer.data(), count));
    }
  }

  bool write(std::span<const uint8_t> bytes) {
    if (!handle.valid()) return false;
    Handle done(CreateEventW(nullptr, TRUE, FALSE, nullptr));
    if (!done.valid()) return false;
    OVERLAPPED request{};
    request.hEvent = done;
    DWORD count{};
    if (!WriteFile(handle, bytes.data(), static_cast<DWORD>(bytes.size()), &count, &request)) {
      if (GetLastError() != ERROR_IO_PENDING) return false;
      if (WaitForSingleObject(done, 25) != WAIT_OBJECT_0) {
        CancelIoEx(handle, &request);
        GetOverlappedResult(handle, &request, &count, TRUE);
        return false;
      }
      if (!GetOverlappedResult(handle, &request, &count, FALSE)) return false;
    }
    return count == bytes.size();
  }
};

constexpr DWORD shared = FILE_SHARE_READ | FILE_SHARE_WRITE;
constexpr std::array<uint8_t, 6> stat{'{','S','T','A','T','}'};

bool open_prime(Link &link, const std::wstring &path) {
  if (!link.open(path, GENERIC_READ | GENERIC_WRITE, 0)) return false;
  DCB config{sizeof config};
  COMMTIMEOUTS timeouts{MAXDWORD, MAXDWORD, 20, 0, 25};
  config.BaudRate = CBR_9600;
  config.ByteSize = 8;
  config.Parity = NOPARITY;
  config.StopBits = ONESTOPBIT;
  config.fBinary = TRUE;
  config.fDtrControl = DTR_CONTROL_ENABLE;
  if (!SetCommState(link.handle, &config) || !SetCommTimeouts(link.handle, &timeouts) ||
      !PurgeComm(link.handle, PURGE_RXCLEAR) || !link.write(stat)) {
    link.close();
    return false;
  }
  return true;
}

struct Light {
  std::array<uint8_t, 65> report{};
  uint64_t revision{};
};

struct Player {
  std::atomic<uint16_t> input{};
  std::atomic<bool> enabled{};
  std::mutex light_mutex, touch_mutex;
  PrimeStream touch_state;
  std::array<Light, 3> lights;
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

void apply_light(Player &player, size_t index, uint8_t opcode, std::span<const uint8_t> bytes) {
  auto report = command(opcode, bytes);
  auto &light = player.lights[index];
  if (light.revision && light.report == report) return;
  light.report = report;
  ++light.revision;
}

DWORD WINAPI prime_loop(void *context) {
  auto &state = runtime();
  const auto index = static_cast<size_t>(reinterpret_cast<uintptr_t>(context));
  auto &player = state.players[index];
  const auto &binding = state.bindings[index];
  Link cdc;
  PrimeStream prime;
  uint64_t retry{}, prime_data{};
  for (;;) {
    const auto now = GetTickCount64();
    if (!cdc.handle.valid() && now >= retry) {
      retry = now + 500;
      std::wstring path;
      {
        std::lock_guard guard(state.inventory_mutex);
        const auto &devices = state.devices;
        const auto choice = choose(devices.boards, devices.primes, int(index) + 1, binding);
        if (choice.prime) path = choice.prime->interface_path;
      }
      if (!path.empty() && open_prime(cdc, path)) prime_data = GetTickCount64();
    }
    cdc.read(256, [&](auto bytes) {
      const auto sample_time = GetTickCount64();
      if (prime.feed(bytes, sample_time)) prime_data = sample_time;
    });
    const auto tick = GetTickCount64();
    if (!cdc.handle.valid()) prime.clear();
    prime.expire(tick);
    {
      std::lock_guard guard(player.touch_mutex);
      player.touch_state = prime;
    }
    if (cdc.handle.valid() && tick - prime_data >= 1000) cdc.close();
    if (cdc.reading) WaitForSingleObject(cdc.event, 5);
    else Sleep(5);
  }
}

DWORD WINAPI player_loop(void *context) {
  auto &state = runtime();
  const auto index = static_cast<size_t>(reinterpret_cast<uintptr_t>(context));
  auto &player = state.players[index];
  const auto &binding = state.bindings[index];
  if (!binding.valid) return 0;
  Binding route = binding;
  bool latched = binding.present && !binding.prime_location.empty(),
       prime_mode = latched, previous_enabled = false;
  Link input, output;
  HidState hid;
  Handle mapping;
  volatile LONG64 *publication{};
  std::array<uint64_t, 3> sent{};
  uint64_t retry{}, heartbeat{};
  for (;;) {
    const auto now = GetTickCount64();
    if (now >= retry && (!latched || !input.handle.valid() || !output.handle.valid())) {
      retry = now + 500;
      Board board;
      {
        std::lock_guard guard(state.inventory_mutex);
        const auto &devices = state.devices;
        auto choice = choose(devices.boards, devices.primes, int(index) + 1, route);
        if (!latched && choice.state == Choice::selected && !choice.board->input.empty()) {
          route.present = true;
          route.serial = choice.board->serial;
          prime_mode = choice.uses_prime;
          latched = true;
        }
        if (latched && choice.board) board = *choice.board;
      }
      if (latched && !mapping.valid()) {
        mapping.reset(CreateFileMappingW(INVALID_HANDLE_VALUE, nullptr, PAGE_READWRITE,
                                        0, 8, live_name(route.serial).c_str()));
        if (mapping.valid()) publication = static_cast<volatile LONG64 *>(
          MapViewOfFile(mapping, FILE_MAP_WRITE, 0, 0, 8));
      }
      if (!input.handle.valid()) input.open(board.input, GENERIC_READ, shared);
      if (!output.handle.valid() && output.open(board.output, GENERIC_WRITE, shared)) {
        heartbeat = 0;
        sent = {};
      }
    }

    input.read(25, [&](auto bytes) { hid.feed(bytes, GetTickCount64()); });
    const auto tick = GetTickCount64();
    if (!input.handle.valid()) hid = {};
    hid.expire(tick);
    PrimeStream prime;
    if (prime_mode) {
      std::lock_guard guard(player.touch_mutex);
      prime = player.touch_state;
    }
    prime.expire(GetTickCount64());
    player.input.store(static_cast<uint16_t>(hid.keys | (hid.functions << 8)));
    if (publication) InterlockedExchange64(publication,
      static_cast<LONG64>((tick << 2) | (unsigned(prime.online) << 1) | unsigned(hid.online)));

    const bool enable = player.enabled.load();
    if (const auto callback = state.callback.load(); callback && (enable || previous_enabled)) {
      const Touch sample = !enable ? Touch{} : prime_mode ? prime.zones : hid.zones;
      callback(static_cast<uint8_t>(index), sample.data());
    }
    previous_enabled = enable;

    if (output.handle.valid() && tick >= heartbeat) {
      if (!output.write(command(0x11, {}))) output.close();
      heartbeat = tick + 250;
    }
    if (output.handle.valid()) {
      std::array<Light, 3> lights;
      {
        std::lock_guard guard(player.light_mutex);
        lights = player.lights;
      }
      for (size_t slot = 0; slot < lights.size(); ++slot) {
        if (lights[slot].revision == sent[slot]) continue;
        if (!output.write(lights[slot].report)) { output.close(); break; }
        sent[slot] = lights[slot].revision;
      }
    }

    if (input.reading) WaitForSingleObject(input.event, 5);
    else Sleep(5);
  }
}

BOOL CALLBACK start(PINIT_ONCE, PVOID, PVOID *) {
  HMODULE module{};
  if (!GetModuleHandleExW(GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS | GET_MODULE_HANDLE_EX_FLAG_PIN,
                          reinterpret_cast<LPCWSTR>(&start), &module)) return FALSE;
  auto &state = runtime();
  state.bindings = {load_binding(1), load_binding(2)};
  const bool duplicate_prime = !state.bindings[0].prime_location.empty() &&
      state.bindings[0].prime_location == state.bindings[1].prime_location;
  Handle discovery(CreateThread(nullptr, 0, discover_loop, &state, 0, nullptr));
  if (!discovery.valid()) return FALSE;
  for (uintptr_t index = 0; index < state.players.size(); ++index) {
    auto context = reinterpret_cast<void *>(index);
    Handle worker(CreateThread(nullptr, 0, player_loop, context, 0, nullptr));
    if (!worker.valid()) OutputDebugStringW(L"ArcDeck IO: Could not start player worker.\n");
    if (!duplicate_prime && state.bindings[index].valid && !state.bindings[index].prime_location.empty()) {
      Handle reader(CreateThread(nullptr, 0, prime_loop, context, 0, nullptr));
      if (!reader.valid()) OutputDebugStringW(L"ArcDeck IO: Could not start PRIME worker.\n");
    }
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
  const auto first = state.players[0].input.load(), second = state.players[1].input.load();
  const auto pressed = [](int key) { return (GetAsyncKeyState(key) & 0x8000) != 0; };
  const uint8_t keyboard = unsigned(pressed(VK_F1)) | (unsigned(pressed(VK_F2)) << 1) |
                           (unsigned(pressed(VK_F3)) << 2);
  std::lock_guard guard(state.buttons_mutex);
  state.buttons.update({uint8_t(first), uint8_t(second)}, {uint8_t(first >> 8), uint8_t(second >> 8)}, keyboard);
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
  std::lock_guard guard(player.light_mutex);
  if (player.lights[0].revision && std::equal(player.colors.begin(), player.colors.end(), colors)) return;
  std::copy_n(colors, player.colors.size(), player.colors.begin());
  apply_light(player, 0, 0x14, game_lights(player.colors, player.last_rgb));
}

void mai2_io_led_billboard_set(uint8_t index, const uint8_t *rgb) {
  if (index >= 2 || !rgb) return;
  auto &player = runtime().players[index];
  std::array<uint8_t, 24> pixels{};
  for (size_t pixel = 0; pixel < 8; ++pixel) std::copy_n(rgb, 3, pixels.begin() + pixel * 3);
  std::lock_guard guard(player.light_mutex);
  apply_light(player, 1, 0x15, pixels);
}

void mai2_io_led_set_fet_output(uint8_t index, const uint8_t *pwm) {
  if (index >= 2 || !pwm) return;
  auto &player = runtime().players[index];
  std::lock_guard guard(player.light_mutex);
  apply_light(player, 2, 0x16, {pwm, 3});
}

void mai2_io_led_cam_set() {}
void mai2_io_led_dc_update() {}
void mai2_io_touch_set_sens() {}
