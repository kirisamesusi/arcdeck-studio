#include "../io/firmware_image.hpp"
#include "../io/prime.hpp"
#include "../io/studio_config.hpp"

#ifdef NDEBUG
#undef NDEBUG
#endif
#include <algorithm>
#include <cassert>
#include <cstdio>

using namespace arcdeck;

namespace {
template<class Fn>
bool rejected(Fn operation, std::string_view reason = {}) {
  try { operation(); } catch (const std::runtime_error &e) { return std::string_view(e.what()).find(reason) != std::string_view::npos; }
  return false;
}

void write_le(Bytes &bytes, size_t offset, uint32_t value, size_t width) {
  for (size_t i = 0; i < width; ++i) bytes.at(offset + i) = uint8_t(value >> (8 * i));
}

Bytes fake_uf2(unsigned kind) {
  Bytes image(1024), meta(64);
  const std::string_view magic("ARCDECKFWv1\0", 12);
  std::copy(magic.begin(), magic.end(), meta.begin());
  write_le(meta, 12, 64, 2);
  write_le(meta, 14, kind, 2);
  write_le(meta, 16, kind == 1 ? 15 : 14, 4);
  const std::string_view target = kind == 1 ? "arcdeck-curva-zero-v1" : "arcdeck-prime-keys-v1";
  std::copy(target.begin(), target.end(), meta.begin() + 20);
  meta[44] = '1';
  uint32_t crc = UINT32_MAX;
  for (size_t i = 0; i < 60; ++i) {
    crc ^= meta[i];
    for (int j = 0; j < 8; ++j) crc = (crc >> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  write_le(meta, 60, ~crc, 4);
  for (unsigned i = 0; i < 2; ++i) {
    const size_t base = i * 512;
    const std::array<uint32_t, 8> header{
      0x0a324655, 0x9e5d5157, 0x2000, 0x10000000 + 256 * i, 256, i, 2, 0xe48bff56};
    for (size_t j = 0; j < header.size(); ++j) write_le(image, base + j * 4, header[j], 4);
    write_le(image, base + 508, 0x0ab16f30, 4);
  }
  std::copy_n(meta.begin(), 16, image.begin() + 32 + 240);
  std::copy(meta.begin() + 16, meta.end(), image.begin() + 512 + 32);
  return image;
}
}

int main() {
  const auto unicode = Json::parse(R"({"a":"测试\u0020\uD83D\uDE00","b":[true,null,1.25]})");
  assert(Json::parse(unicode.dump()).dump() == unicode.dump());
  assert(rejected([] { Json::parse(R"({"x":1,"x":2})"); }));

  for (const unsigned kind : {1, 2}) {
    auto image = fake_uf2(kind);
    assert(inspect_uf2(image).get("targetKind").integer() == kind);
    auto damaged = image;
    damaged[512 + 32 + 17] ^= 1;
    assert(rejected([&] { inspect_uf2(damaged); }));
    damaged = image;
    write_le(damaged, 512 + 12, 0x101fe000, 4);
    assert(rejected([&] { inspect_uf2(damaged); }));
  }
  // Standard RP2040 ROM RPI-RP2 volume: only INFO_UF2.TXT + INDEX.HTM (no CURRENT.UF2).
  const auto drive = std::filesystem::temp_directory_path() / ("arcdeck-bootsel-" + token());
  std::filesystem::create_directories(drive);
  const std::string rom_info = "UF2 Bootloader v3.0\r\nModel: Raspberry Pi RP2\r\nBoard-ID: RPI-RP2\r\n";
  write_file(drive / L"INFO_UF2.TXT", {reinterpret_cast<const uint8_t *>(rom_info.data()), rom_info.size()});
  const std::string rom_index = "<meta http-equiv=\"refresh\" content=\"0;URL='https://raspberrypi.com/'\"/>";
  write_file(drive / L"INDEX.HTM", {reinterpret_cast<const uint8_t *>(rom_index.data()), rom_index.size()});
  assert(installed_target_kind(drive) == 0);
  assert(bootsel_gate(1, 1, installed_target_kind(drive)) == FlashGate::write);
  assert(bootsel_gate(2, 1, installed_target_kind(drive)) == FlashGate::block);
  assert(bootsel_gate(1, 0, installed_target_kind(drive)) == FlashGate::ask);
  // Optional CURRENT.UF2 (when exposed by a bootloader) names the installed hardware.
  const auto current = drive / L"CURRENT.UF2";
  for (const unsigned kind : {1u, 2u}) {
    const auto installed = fake_uf2(kind);
    write_file(current, installed);
    assert(installed_target_kind(drive) == kind);
  }
  auto blank = fake_uf2(1);
  std::fill(blank.begin() + 32, blank.begin() + 32 + 256, uint8_t(0xff));  // erased boot2
  write_file(current, blank);
  assert(installed_target_kind(drive) == 0);
  auto foreign = fake_uf2(2);
  foreign[512 + 32 + 17] ^= 1;  // header CRC broken: no ArcDeck identity
  write_file(current, foreign);
  assert(installed_target_kind(drive) == 0);
  const Bytes truncated(100);
  write_file(current, truncated);
  assert(rejected([&] { installed_target_kind(drive); }));
  // One good block, then the read stops mid-block (before the meta): that is a
  // failed read, never "no ArcDeck header" (which would allow a first flash).
  auto partial = fake_uf2(2);
  partial.resize(512 + 100);
  write_file(current, partial);
  assert(rejected([&] { installed_target_kind(drive); }));
  // A dump that ends cleanly on a block boundary was scanned completely.
  partial.resize(512);
  write_file(current, partial);
  assert(installed_target_kind(drive) == 0);
  // Trailing malformed block after a valid meta or erased boot2 must still reject (no early return).
  auto trailing_bad = fake_uf2(1);
  trailing_bad.resize(trailing_bad.size() + 512, 0xaa);
  write_file(current, trailing_bad);
  assert(rejected([&] { installed_target_kind(drive); }));
  auto blank_trailing_bad = blank;
  blank_trailing_bad.resize(blank_trailing_bad.size() + 512, 0xaa);
  write_file(current, blank_trailing_bad);
  assert(rejected([&] { installed_target_kind(drive); }));
  std::filesystem::remove_all(drive);
  assert(rejected([&] { installed_target_kind(drive); }));
  // Cross-flash gate: installed meta or the Studio BOOTSEL record must agree.
  assert(bootsel_gate(1, 0, 2) == FlashGate::block);
  assert(bootsel_gate(2, 0, 1) == FlashGate::block);
  assert(bootsel_gate(1, 2, 0) == FlashGate::block);
  assert(bootsel_gate(2, 2, 1) == FlashGate::block);
  assert(bootsel_gate(1, 0, 1) == FlashGate::write);
  assert(bootsel_gate(2, 2, 0) == FlashGate::write);
  assert(bootsel_gate(2, 2, 2) == FlashGate::write);
  assert(bootsel_gate(1, 0, 0) == FlashGate::ask);
  const Bytes unauthorised{0, 1, 2, 3};
  assert(rejected([&] { verify_prime_image(unauthorised, prime_image_info(unauthorised)); }));
  bool confirmation = false;
  PrimeChannel no_device(Prime{});
  assert(rejected([&] {
    no_device.flash(unauthorised, prime_image_info(unauthorised), {}, [&] { confirmation = true; return true; });
  }));
  assert(!confirmation);
  // PRIME .bin: an online manifest only helps when size, MD5 and SHA-256 all
  // match the bytes; any mismatch stops before the confirmation and ISP steps.
  {
    const Bytes image{1, 2, 3, 4, 5, 6, 7, 8};
    const auto info = prime_image_info(image);
    const auto online = [&](std::string md5, std::string sha) {
      return Json(Object{{"schema", 1}, {"device", "prime-touch-stm32"},
        {"releases", Array{Object{{"version", "9.99"}, {"filename", "test.bin"}, {"size", image.size()},
                                  {"md5", std::move(md5)}, {"sha256", std::move(sha)}}}}});
    };
    const auto md5 = info.get("md5").string(), sha = info.get("sha256").string();
    verify_prime_image(image, info, online(md5, sha));
    assert(rejected([&] { verify_prime_image(image, info); }));
    assert(rejected([&] { verify_prime_image(image, info, online(std::string(32, '0'), sha)); }));
    assert(rejected([&] { verify_prime_image(image, info, online(md5, std::string(64, '0'))); }));
    auto tampered = info;
    tampered["md5"] = std::string(32, '0');  // picker token no longer matches the bytes
    assert(rejected([&] { verify_prime_image(image, tampered, online(md5, sha)); }));
    Prime located{};
    located.location = L"PCIROOT(0)#USB(1)";
    PrimeChannel board(located);
    // Refused at the hash gate itself: confirm() precedes every HID write, so
    // neither the ISP switch nor the 0x8A erase command was ever sent.
    for (const auto &manifest : {online(std::string(32, '0'), sha), online(md5, std::string(64, '0'))})
      assert(rejected([&] { board.flash(image, info, manifest, [&] { confirmation = true; return true; }); },
                      "MD5 校验未通过"));
    assert(!confirmation);
  }
  Bytes delays(16);
  delays[0] = 0x80;
  delays[1] = 0xe8;
  delays[2] = 3;
  assert(a_delays(delays)[0].integer() == 1000 && a_delays(delays)[7].null());
  delays.push_back(2);
  assert(a_delays(delays)[7].integer() == 512);

  Array mapping;
  for (size_t i = 0; i < 34; ++i) mapping.emplace_back(i);
  Json config = Object{{"threshold", Array(34, 2000)}, {"map", mapping}, {"key", Array(14, 58)},
                       {"role", 2}, {"debounceMs", 2}, {"activeHigh", 0}, {"psocFormat", 1}};
  const auto encoded = encode_config(config);
  assert(decode_config(encoded).dump() == config.dump());
  for (const auto *format : {"json", "ini"}) {
    const auto text = serialize_config(config, {}, format, "curva");
    assert(parse_config(text, config, "curva").get("config").dump() == config.dump());
    assert(rejected([&] { parse_config(text, config, "prime-keys-only"); }));
  }
  std::puts("PASS: native JSON and configuration, UF2 identity and protected sectors, BOOTSEL cross-flash gate, "
            "PRIME whitelist and 0x5B");
}
