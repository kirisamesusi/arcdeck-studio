#include "windows.hpp"

#include <cstdio>

int main() {
  const auto devices = arcdeck::inventory();
  for (const auto &board : devices.boards)
    std::printf("R\t%d\t%ls\t%d\t%ls\t%ls\t%ls\t%d\t%d\n", board.role, board.serial.c_str(),
                board.declares_prime, board.management.c_str(), board.location.c_str(),
                board.hub.c_str(), int(!board.input.empty()), arcdeck::read_live_status(board.serial));
  for (const auto &prime : devices.primes)
    std::printf("P\t%ls\t%ls\t%ls\n", prime.port.c_str(), prime.location.c_str(), prime.hub.c_str());
  for (int role : {1, 2}) {
    const auto binding = arcdeck::load_binding(role);
    if (binding.present && binding.valid)
      std::printf("S\t%d\t%ls\t%d\n", role, binding.serial.c_str(), arcdeck::read_live_status(binding.serial));
  }
}
