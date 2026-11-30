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
std::wstring keys_identity_name(const Board &board);
std::wstring prime_game_name(const std::wstring &location);
bool prime_game_active(const Prime &prime);
std::wstring prime_flash_name(const std::wstring &location);
bool prime_flash_active(const Prime &prime);
std::wstring prime_monitor_name(const std::wstring &location);
bool prime_monitor_active(const Prime &prime);
std::wstring rp2040_boot_location(const std::wstring &drive_root);
// RP2040 ROM BOOTSEL USB device behind a drive root: physical USB location and
// PnP last-arrival time (FILETIME ticks, 0 if unknown); empty if not RP2040 ROM.
struct BootDevice {
  std::wstring location;
  uint64_t arrival{};
};
BootDevice rp2040_boot_device(const std::wstring &drive_root);

}
