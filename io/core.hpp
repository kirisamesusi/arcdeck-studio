#pragma once

#include <array>
#include <cstddef>
#include <cstdint>
#include <span>
#include <string>
#include <vector>

namespace arcdeck {

constexpr uint64_t stale_ms = 100;
using Touch = std::array<uint8_t, 7>;

struct PrimeStream {
  uint8_t position{};
  Touch partial{}, zones{};
  bool online{};
  uint64_t last_frame{};

  void clear();
  void expire(uint64_t now);
  size_t feed(std::span<const uint8_t> bytes, uint64_t now);
};

struct HidState {
  uint8_t keys{}, functions{};
  Touch zones{};
  bool online{};
  uint64_t last_frame{};

  bool feed(std::span<const uint8_t> bytes, uint64_t now);
  void expire(uint64_t now);
};

std::array<uint8_t, 65> command(uint8_t opcode, std::span<const uint8_t> payload);
std::array<uint8_t, 56> game_lights(std::span<const uint8_t, 32> colors,
                                    std::array<uint8_t, 24> &previous);
struct GameButtons {
  std::array<uint16_t, 2> players{};
  uint8_t operators{};
  bool coin_held{};

  void update(std::array<uint8_t, 2> keys, std::array<uint8_t, 2> functions,
              uint8_t keyboard_operators = 0);
};

struct Board {
  int role{};
  bool declares_prime{};
  std::wstring serial{}, location{}, hub{}, input{}, output{}, management{};
  int psoc_link{-1};
  uint64_t arrival{};
};

struct Prime {
  std::wstring location{}, hub{}, port{}, interface_path{};
  std::wstring hid{};
  bool bootloader{};
  uint16_t hid_input_size{64}, hid_output_size{64};
  std::wstring port_instance{};
};

struct Binding {
  bool present{}, valid{true};
  std::wstring serial{}, prime_location{};
};

struct Choice {
  enum State { missing, selected, ambiguous, invalid_binding } state{};
  const Board *board{};
  bool uses_prime{};
  const Prime *prime{};
};

bool valid_serial(const std::wstring &text);
bool valid_location(const std::wstring &text);
const Prime *paired_prime(const Board &board, const std::vector<Board> &boards,
                          const std::vector<Prime> &primes, const Binding &binding, const Binding &other);
Choice choose(const std::vector<Board> &boards, const std::vector<Prime> &primes,
              int role, const Binding &binding, const Binding &other = {});

}
