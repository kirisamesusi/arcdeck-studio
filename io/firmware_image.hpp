#pragma once

#include "device_io.hpp"
#include "json.hpp"

#include <filesystem>

namespace arcdeck {

using Path = std::filesystem::path;
Bytes read_file(const Path &path, size_t limit);
uint32_t update_crc32(std::span<const uint8_t> data);
std::string file_text(const Path &path, size_t limit);
std::string digest(std::span<const uint8_t> bytes, const wchar_t *algorithm);
inline std::string sha256(std::span<const uint8_t> bytes) { return digest(bytes, L"SHA256"); }
void write_file(const Path &path, std::span<const uint8_t> bytes, DWORD creation = CREATE_ALWAYS);
void write_text_atomic(const Path &path, std::string_view text);
Path app_data();
std::wstring environment(const wchar_t *name);
std::string token();
Json inspect_uf2(std::span<const uint8_t> bytes, const Json &manifest = {});
// target_kind of the ArcDeckFwMeta inside the firmware currently on the board
// behind an RP2040 BOOTSEL drive when CURRENT.UF2 is exposed; 0 for standard
// RP2040 ROM drives (INFO_UF2.TXT + INDEX.HTM only), blank flash, or firmware
// without a valid ArcDeck header.
unsigned installed_target_kind(const Path &drive);
// UF2 cross-flash gate. `recorded`: target_kind of the board Studio itself
// sent to BOOTSEL (0 = none); `installed`: installed_target_kind() of the
// drive. `ask` only when neither identifies the hardware (blank/unknown board).
enum class FlashGate { write, ask, block };
FlashGate bootsel_gate(unsigned target, unsigned recorded, unsigned installed);
// Studio's BOOTSEL record only stands in for the board identity across one
// continuous re-enumeration: times are FILETIME ticks (100 ns, UTC). It is
// fresh for 60 s after `entered`; it is valid for a chosen drive only while
// fresh, while the original board's own interfaces are gone, and when that
// drive's RP2040 ROM device arrived after `entered` within the same window.
constexpr uint64_t bootsel_record_window = 60ull * 10000000ull;
bool bootsel_record_fresh(uint64_t entered, uint64_t now);
bool bootsel_record_valid(uint64_t entered, uint64_t now, uint64_t boot_arrival, bool original_online);
uint64_t filetime_now();
// PRIME post-flash check: the application version read back must equal the
// allow-list entry's non-empty internalVer. Returns false when the entry has
// no internalVer (written image verified, running version not compared) and
// throws on a mismatch.
bool check_prime_internal_version(const Json &entry, const std::string &running);
Json prime_manifest();
Json fetch_prime_manifest();
Json prime_image_info(std::span<const uint8_t> bytes);
void verify_prime_image(std::span<const uint8_t> bytes, const Json &expected, const Json &online = {});
// Allow-list entry (built-in first, then online) whose size/MD5/SHA-256 match
// the image; null when none does.
Json prime_release(std::span<const uint8_t> bytes, const Json &online = {});

inline Bytes byte_array(const Json &value, size_t length) {
  if (value.array().size() != length) throw std::runtime_error("字节数组长度无效");
  Bytes out;
  out.reserve(length);
  for (const auto &item : value.array()) out.push_back(uint8_t(item.integer(0, 255)));
  return out;
}

inline Array json_bytes(std::span<const uint8_t> bytes) {
  return Array(bytes.begin(), bytes.end());
}

}
