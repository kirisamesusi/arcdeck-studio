#include "../io/core.hpp"

#ifdef NDEBUG
#undef NDEBUG
#endif
#include <cassert>
#include <cstdio>

using namespace arcdeck;

int main() {
  for (size_t zone = 0; zone < 34; ++zone) {
    const auto bucket = zone / 5;
    const auto mask = static_cast<uint8_t>(1u << (zone % 5));
    std::array<uint8_t, 9> frame{'(', 0, 0, 0, 0, 0, 0, 0x80, ')'};
    frame[1 + bucket] |= mask;
    Touch expected{};
    expected[bucket] = mask;
    for (size_t split = 1; split < frame.size(); ++split) {
      PrimeStream stream;
      assert(stream.feed(std::span(frame).first(split), 100) == 0);
      assert(stream.feed(std::span(frame).subspan(split), 111) == 1);
      assert(stream.online && stream.zones == expected);
      stream.expire(210);
      assert(stream.online);
      stream.expire(211);
      assert(!stream.online && stream.zones == Touch{});
    }
    HidState hid;
    std::array<uint8_t, 25> report{};
    report[1] = 0xa5;
    report[2] = 0x11;
    report[5 + zone / 8] = 1u << (zone % 8);
    assert(hid.feed(report, 100) && hid.zones == expected && hid.keys == 0xa5);
    report[1] = 0;
    report[2] = 0x40;
    assert(!hid.feed(report, 110) && hid.keys == 0xa5);
  }

  PrimeStream prime;
  constexpr std::array<uint8_t, 27> noisy{
    9, '(', 'r', 2, 3, 4, ')', '(', 1,
    '(', 31, 31, 31, 31, 31, 31, 0x9f, ')',
    '(', 0, 0, 0, 0, 0, 0, 0x80, ')'};
  assert(prime.feed(std::span(noisy).first(18), 10) == 1);
  assert((prime.zones == Touch{31, 31, 31, 31, 31, 31, 15}));
  assert(prime.feed(noisy, 20) == 2 && prime.online && prime.zones == Touch{});
  assert(prime.feed(std::span(noisy).subspan(9, 4), 21) == 0);
  assert(prime.feed(std::span(noisy).subspan(13, 5), 121) == 0 && !prime.online);
  assert(prime.feed(std::span(noisy).subspan(9, 9), 122) == 1);

  HidState hid;
  std::array<uint8_t, 25> hold{};
  hold[1] = 8;
  assert(hid.feed(hold, 221));
  prime.expire(222);
  hid.expire(222);
  assert(!prime.online && prime.zones == Touch{} && hid.online && hid.keys == 8);
  auto heart = command(0x11, {});
  assert(heart[0] == 0 && heart[1] == 0xff && heart[2] == 0x11 && heart[3] == 0 && heart[4] == 0x10);
  hid.expire(321);
  assert(!hid.online && hid.keys == 0);

  std::array<uint8_t, 32> colors{};
  std::array<uint8_t, 24> previous{};
  colors[0] = 20;
  assert(game_lights(colors, previous)[0] == 20);
  colors[0] = 42;
  colors[3] = 17;
  auto fade = game_lights(colors, previous);
  assert(fade[0] == 20 && fade[3] == 42 && fade[6] == 17);
  auto led = command(0x14, fade);
  uint8_t sum{};
  for (size_t index = 1; index < 60; ++index) sum += led[index];
  assert(led[0] == 0 && led[3] == 56 && led[60] == sum && led[64] == 0);

  GameButtons buttons;
  buttons.update({1, 2}, {0x37, 0});
  assert(buttons.operators == 7 && buttons.players[0] == 0x101 && buttons.players[1] == 0x102);
  buttons.update({1, 2}, {0x37, 0});
  assert(buttons.operators == 3);
  buttons.update({0, 0}, {0, 0});
  buttons.update({0, 0}, {4, 0});
  assert(buttons.operators == 4);

  const auto serial = L"0001020304050607";
  std::vector<Board> boards{{1, false, serial, L"USB(1)", L"USBROOT(0)#USB(1)"}};
  std::vector<Prime> primes{{L"USB(2)", L"USBROOT(0)#USB(1)", L"COM12"}};
  auto legacy = choose(boards, primes, 1, {});
  assert(legacy.state == Choice::selected && !legacy.uses_prime && !legacy.prime);
  boards[0].declares_prime = true;
  auto unpaired = choose(boards, primes, 1, {});
  assert(unpaired.state == Choice::selected && unpaired.uses_prime && !unpaired.prime);
  Binding binding{true, true, serial, L"USB(2)"};
  assert(choose(boards, primes, 1, binding).prime == &primes[0]);
  primes[0].port = L"COM68";
  assert(choose(boards, primes, 1, binding).prime->port == L"COM68");
  assert(choose({}, primes, 1, binding).prime == &primes[0]);
  primes.push_back(primes.front());
  auto duplicate_prime = choose(boards, primes, 1, binding);
  assert(duplicate_prime.state == Choice::selected && duplicate_prime.board == &boards[0] &&
         duplicate_prime.uses_prime && !duplicate_prime.prime);
  primes.pop_back();
  primes[0].location = L"USB(9)";
  assert(choose(boards, primes, 1, binding).uses_prime && !choose(boards, primes, 1, binding).prime);
  boards.push_back({1, false, L"0001020304050608"});
  assert(choose(boards, primes, 1, {}).state == Choice::ambiguous);
  assert(choose(boards, primes, 1, binding).board == &boards[0]);
  boards[1].serial = serial;
  assert(choose(boards, primes, 1, binding).state == Choice::ambiguous);
  assert(choose(boards, primes, 1, {true, false}).state == Choice::invalid_binding);

  const auto hub1 = L"USBROOT(0)#USB(1)", hub2 = L"USBROOT(0)#USB(2)";
  Board first{1, false, serial, L"USB(1)#USB(1)", hub1};
  Board second{2, false, L"0001020304050608", L"USB(2)#USB(1)", hub2};
  first.psoc_link = second.psoc_link = 1;
  const Prime touch1{L"USB(1)#USB(2)", hub1, L"COM12"}, touch2{L"USB(2)#USB(2)", hub2, L"COM13"};
  boards = {first, second};
  primes = {touch1, touch2};
  for (int role : {1, 2})
    assert(choose(boards, primes, role, {}).state == Choice::selected && !choose(boards, primes, role, {}).prime);
  boards[1].declares_prime = true;
  boards[1].psoc_link = 0;
  assert(!choose(boards, primes, 1, {}).prime && choose(boards, primes, 2, {}).prime == &primes[1]);
  boards[0].hub = hub2;
  assert(!choose(boards, primes, 2, {}).prime);
  assert(!choose(boards, primes, 1, {true, true, first.serial, touch2.location}).prime);
  boards[0].hub = hub1;
  boards[0].declares_prime = true;
  assert(!choose(boards, primes, 1, {}).prime);
  boards[0].psoc_link = -1;
  assert(!choose(boards, primes, 1, {}).prime);
  boards[0].psoc_link = 0;
  assert(choose(boards, primes, 1, {}).prime == &primes[0]);
  assert(choose(boards, primes, 2, {}).prime == &primes[1]);
  primes[1].bootloader = true;
  assert(!choose(boards, primes, 2, {}).prime);
  primes[1].bootloader = false;
  boards[1].role = 1;
  assert(choose(boards, primes, 1, {}).state == Choice::ambiguous);
  assert(paired_prime(boards[0], boards, primes, {}, {}) == &primes[0]);
  assert(paired_prime(boards[1], boards, primes, {}, {}) == &primes[1]);
  boards[1].role = 2;
  boards[1].hub = primes[1].hub = hub1;
  assert(!choose(boards, primes, 1, {}).prime && !choose(boards, primes, 2, {}).prime);
  boards[1].hub = hub2;
  assert(!choose(boards, primes, 1, {}).prime);
  boards[1].hub.clear();
  primes[1].hub.clear();
  const Binding pinned{true, true, boards[1].serial, primes[1].location};
  assert(!choose(boards, primes, 2, {}).prime);
  assert(choose(boards, primes, 2, pinned).prime == &primes[1]);
  assert(!choose(boards, primes, 2, pinned, {true, true, first.serial, primes[1].location}).prime);
  std::puts("PASS: Prime CDC 34 zones, startup/split/noise/expiry/recovery; HID isolation and mapping; LED framing; safe routing");
}
