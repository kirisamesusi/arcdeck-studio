#include "prime.hpp"

#include <cstdio>
#include <iostream>

int wmain(int argc, wchar_t **argv) try {
  if (argc == 3 && std::wstring_view(argv[1]) == L"--prime-bridge")
    return arcdeck::prime_bridge(argv[2]);
  const bool json = argc == 2 && std::wstring_view(argv[1]) == L"--json";
  if (argc != 1 && !json) {
    std::fputs("Usage: ArcDeckDiscover [--json | --prime-bridge <hidPath>]\n", stderr);
    return 2;
  }
  const auto devices = arcdeck::inventory();
  if (json) {
    using namespace arcdeck;
    Array boards, primes;
    for (const auto &board : devices.boards)
      boards.emplace_back(Object{{"kind", "rp2040"}, {"role", board.role}, {"serial", utf8(board.serial)},
        {"declaresPrime", board.declares_prime}, {"psocLink", board.psoc_link}, {"path", utf8(board.management)},
        {"location", utf8(board.location)}, {"hubLocation", utf8(board.hub)},
        {"hidInput", utf8(board.input)}, {"hidOutput", utf8(board.output)}, {"live", read_live_status(board.serial)}});
    for (const auto &prime : devices.primes) primes.emplace_back(prime_json(prime));
    std::cout << Json(Object{{"boards", std::move(boards)}, {"primes", std::move(primes)}}).dump() << '\n';
    return 0;
  }
  for (const auto &board : devices.boards)
    std::printf("R\t%d\t%ls\t%d\t%ls\t%ls\t%ls\t%d\t%d\n", board.role, board.serial.c_str(),
                board.declares_prime, board.management.c_str(), board.location.c_str(),
                board.hub.c_str(), int(!board.input.empty()), arcdeck::read_live_status(board.serial));
  for (const auto &prime : devices.primes)
    if (!prime.port.empty())
      std::printf("P\t%ls\t%ls\t%ls\n", prime.port.c_str(), prime.location.c_str(), prime.hub.c_str());
  for (int role : {1, 2}) {
    const auto binding = arcdeck::load_binding(role);
    if (binding.present && binding.valid)
      std::printf("S\t%d\t%ls\t%d\n", role, binding.serial.c_str(), arcdeck::read_live_status(binding.serial));
  }
  return 0;
} catch (const std::exception &e) {
  std::cerr << e.what() << '\n';
  return 1;
}
