#pragma once

#include "core.hpp"

#define WIN32_LEAN_AND_MEAN
#include <windows.h>

namespace arcdeck {

struct Inventory {
  std::vector<Board> boards;
  std::vector<Prime> primes;
};

Inventory inventory();
Binding load_binding(int role);
int read_live_status(const std::wstring &serial);
std::wstring live_name(const std::wstring &serial);

}
