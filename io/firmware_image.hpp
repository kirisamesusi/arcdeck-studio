#pragma once

#include "device_io.hpp"
#include "json.hpp"

#include <filesystem>

namespace arcdeck {

using Path = std::filesystem::path;
Bytes read_file(const Path &path, size_t limit);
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
Json prime_manifest();
Json fetch_prime_manifest();
Json prime_image_info(std::span<const uint8_t> bytes);
void verify_prime_image(std::span<const uint8_t> bytes, const Json &expected, const Json &online = {});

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
