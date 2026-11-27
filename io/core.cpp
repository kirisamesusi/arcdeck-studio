#include "core.hpp"

#include <algorithm>

namespace arcdeck {

void PrimeStream::clear() { *this = {}; }

void PrimeStream::expire(uint64_t now) {
  if ((online || position) && now - last_frame >= stale_ms) clear();
}

size_t PrimeStream::feed(std::span<const uint8_t> bytes, uint64_t now) {
  expire(now);
  size_t frames = 0;
  for (uint8_t byte : bytes) {
    if (byte == '(') {
      position = 1;
      if (!online) last_frame = now;
    } else if (position == 8 && byte == ')') {
      zones = partial;
      zones.back() &= 0x0f;
      last_frame = now;
      online = true;
      position = 0;
      ++frames;
    } else if (position >= 1 && position <= 7 &&
               !(byte & (position == 7 ? 0x60 : 0xe0))) {
      partial[position++ - 1] = byte & 0x1f;
    } else {
      position = 0;
    }
  }
  return frames;
}

bool HidState::feed(std::span<const uint8_t> bytes, uint64_t now) {
  if (bytes.size() != 25 || bytes[0] || bytes[2] >= 0x40) return false;
  keys = bytes[1];
  functions = bytes[2];
  zones = {};
  for (size_t zone = 0; zone < 34; ++zone)
    if (bytes[5 + zone / 8] & (1u << (zone % 8)))
      zones[zone / 5] |= 1u << (zone % 5);
  last_frame = now;
  online = true;
  return true;
}

void HidState::expire(uint64_t now) {
  if (online && now - last_frame >= stale_ms) *this = {};
}

std::array<uint8_t, 65> command(uint8_t opcode, std::span<const uint8_t> payload) {
  std::array<uint8_t, 65> report{};
  if (payload.size() > 60) return report;
  report[1] = 0xff;
  report[2] = opcode;
  report[3] = static_cast<uint8_t>(payload.size());
  std::copy(payload.begin(), payload.end(), report.begin() + 4);
  uint8_t sum = 0;
  for (size_t index = 1; index < 4 + payload.size(); ++index) sum += report[index];
  report[4 + payload.size()] = sum;
  return report;
}

std::array<uint8_t, 56> game_lights(std::span<const uint8_t, 32> colors,
                                    std::array<uint8_t, 24> &previous) {
  std::array<uint8_t, 56> payload{};
  for (size_t key = 0; key < 8; ++key) {
    const auto rgb = colors.subspan(key * 4, 3);
    const auto speed = colors[key * 4 + 3];
    auto old = std::span(previous).subspan(key * 3, 3);
    const auto source = speed ? std::span<const uint8_t>(old) : rgb;
    std::copy(source.begin(), source.end(), payload.begin() + key * 7);
    std::copy(rgb.begin(), rgb.end(), payload.begin() + key * 7 + 3);
    std::copy(rgb.begin(), rgb.end(), old.begin());
    payload[key * 7 + 6] = speed;
  }
  return payload;
}

void GameButtons::update(std::array<uint8_t, 2> keys, std::array<uint8_t, 2> functions,
                         uint8_t keyboard_operators) {
  const auto combined = functions[0] | functions[1];
  const bool coin = (combined | keyboard_operators) & 4;
  operators = ((combined | keyboard_operators) & 3) | (coin && !coin_held ? 4 : 0);
  coin_held = coin;
  players = {static_cast<uint16_t>(keys[0] | ((combined & 0x10) << 4)),
             static_cast<uint16_t>(keys[1] | ((combined & 0x20) << 3))};
}

bool valid_serial(const std::wstring &text) {
  return text.size() == 16 && std::all_of(text.begin(), text.end(), [](wchar_t value) {
    return (value >= L'0' && value <= L'9') || (value >= L'A' && value <= L'F');
  });
}

bool valid_location(const std::wstring &text) {
  return !text.empty() && text.size() < 512 &&
         std::all_of(text.begin(), text.end(), [](wchar_t value) {
           return (value >= L'A' && value <= L'Z') || (value >= L'0' && value <= L'9') ||
                  value == L'#' || value == L'(' || value == L')' || value == L'_';
         });
}

namespace {
const Prime *unique_prime(const std::vector<Prime> &primes, const std::wstring &identity,
                          bool by_hub, const Binding &other) {
  const Prime *result = nullptr;
  for (const auto &prime : primes) {
    if (prime.bootloader || (by_hub ? prime.hub : prime.location) != identity) continue;
    if (result) return nullptr;
    result = &prime;
  }
  if (result && (result->location.empty() ||
      (other.present && other.valid && other.prime_location == result->location))) return nullptr;
  return result;
}
}

const Prime *paired_prime(const Board &board, const std::vector<Board> &boards,
                          const std::vector<Prime> &primes, const Binding &binding, const Binding &other) {
  if (!board.declares_prime || board.psoc_link == 1) return nullptr;
  if (binding.present) {
    if (!binding.valid || binding.serial != board.serial || binding.prime_location.empty()) return nullptr;
    return unique_prime(primes, binding.prime_location, false, other);
  }
  if (board.psoc_link != 0 || board.hub.empty()) return nullptr;
  for (const auto &peer : boards) {
    if (&peer == &board || peer.hub != board.hub) continue;
    // An unidentified ArcDeck board on this hub could be either competing hardware type.
    if (peer.psoc_link != 0 || peer.declares_prime) return nullptr;
  }
  return unique_prime(primes, board.hub, true, other);
}

Choice choose(const std::vector<Board> &boards, const std::vector<Prime> &primes,
              int role, const Binding &binding, const Binding &other) {
  if (binding.present && !binding.valid) return {Choice::invalid_binding};
  Choice result;
  for (const auto &board : boards) {
    if (board.role != role || (binding.present && board.serial != binding.serial)) continue;
    if (result.board) return {Choice::ambiguous};
    result.board = &board;
  }
  if (result.board) {
    result.state = Choice::selected;
    result.uses_prime = result.board->declares_prime && result.board->psoc_link != 1;
    result.prime = paired_prime(*result.board, boards, primes, binding, other);
  } else if (binding.present && !binding.prime_location.empty()) {
    result.uses_prime = true;
    result.prime = unique_prime(primes, binding.prime_location, false, other);
  }
  return result;
}

}
