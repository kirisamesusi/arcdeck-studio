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
  // Raw (unescaped) string bytes must be well-formed UTF-8.
  assert(Json::parse("\"\xe6\xb5\x8b\xf0\x9f\x98\x80\"").string() == "\xe6\xb5\x8b\xf0\x9f\x98\x80");
  for (const char *bad : {"\"\x80\"", "\"\xc0\xaf\"", "\"\xc1\xbf\"", "\"\xe0\x80\xaf\"", "\"\xed\xa0\x80\"",
                          "\"\xf0\x80\x80\xaf\"", "\"\xf4\x90\x80\x80\"", "\"\xf5\x80\x80\x80\"", "\"\xff\"",
                          "\"\xe6\xb5\"", "\"\xe6\x41\x8b\"", "{\"\xe6\":1}"})
    assert(rejected([&] { Json::parse(bad); }, "JSON"));
  assert(rejected([] { Json::parse(R"("\uDC00")"); }));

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
  // A 512-byte-aligned truncation (header declares numBlocks=2, only 1 block read)
  // must reject rather than passing for an unknown board; a genuine 1-block dump
  // (numBlocks=1) with no ArcDeck header returns 0.
  partial.resize(512);
  write_file(current, partial);
  assert(rejected([&] { installed_target_kind(drive); }));
  write_le(partial, 24, 1, 4);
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
  // The BOOTSEL record only covers one continuous re-enumeration of the board
  // Studio itself rebooted (FILETIME ticks, 1 s = 10'000'000).
  {
    constexpr uint64_t second = 10000000, entered = 133000000000000000ull;
    assert(bootsel_record_fresh(entered, entered + 59 * second));
    assert(!bootsel_record_fresh(entered, entered + 61 * second));
    assert(!bootsel_record_fresh(0, 5 * second));
    assert(!bootsel_record_fresh(entered, entered - second));
    assert(bootsel_record_valid(entered, entered + 5 * second, entered + 2 * second, false));
    // Original board still online: the drive behind this port is another board.
    assert(!bootsel_record_valid(entered, entered + 5 * second, entered + 2 * second, true));
    // ROM device that was already attached before BOOT, or of unknown arrival.
    assert(!bootsel_record_valid(entered, entered + 5 * second, entered - second, false));
    assert(!bootsel_record_valid(entered, entered + 5 * second, 0, false));
    // Record expired before the drive was chosen.
    assert(!bootsel_record_valid(entered, entered + 61 * second, entered + 2 * second, false));
    const auto now = filetime_now();
    assert(bootsel_record_valid(now, now, now, false));
  }
  // PRIME post-flash: the read-back application version must equal internalVer.
  {
    const Json release = prime_manifest().get("releases").at(0);
    assert(check_prime_internal_version(release, "4.28"));
    assert(rejected([&] { check_prime_internal_version(release, "4.27"); }, "4.27"));
    assert(rejected([&] { check_prime_internal_version(release, ""); }));
    assert(!check_prime_internal_version(Object{{"version", "9.99"}}, "1.0"));
    assert(!check_prime_internal_version(Object{{"internalVer", ""}}, "1.0"));
    assert(!check_prime_internal_version(Object{{"internalVer", 4.28}}, "1.0"));
    assert(!check_prime_internal_version({}, "1.0"));
  }
  const Bytes unauthorised{0, 1, 2, 3};
  assert(prime_release(unauthorised).null());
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
    assert(prime_release(image, online(md5, sha)).get("version").string() == "9.99");
    assert(prime_release(image, online(md5, std::string(64, '0'))).null());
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
  {
    // Imports return only the normalised known fields, never extra file text.
    auto padded = config;
    padded["comment"] = "\xe6\xb5\x8b";
    const auto text = Json(Object{{"schema", 1}, {"product", "arcdeck-curva-v1"}, {"config", padded},
                                  {"extra", "x"}}).dump();
    const auto imported = parse_config(text, config, "curva");
    assert(imported.get("config").dump() == config.dump());
    assert(imported.get("config").get("comment").null());
    assert(rejected([&] { parse_config("{\"schema\":1,\"product\":\"arcdeck-curva-v1\",\"x\":\"\xc0\xaf\"}", config, "curva"); }));
    auto keys_base = config;
    keys_base["stray"] = "s";
    const auto keys_text = Json(Object{{"schema", 1}, {"product", "arcdeck-prime-keys-v1"},
      {"keys", Object{{"key", Array(14, 59)}, {"role", 1}, {"activeHigh", 0}, {"debounceMs", 3}, {"junk", "j"}}}}).dump();
    const auto keys = parse_config(keys_text, keys_base, "prime-keys-only").get("config");
    assert(keys.get("stray").null() && keys.get("junk").null() && keys.get("debounceMs").integer() == 3);
  }

  assert(!unsupported_nfc_status().get("supported").boolean());
  assert(unsupported_nfc_status().get("card").null());
  {
    Bytes nfc(36);
    nfc[0] = 2; nfc[1] = 0; nfc[2] = 0; nfc[3] = 1;
    nfc[4] = 7; nfc[5] = 0;
    nfc[6] = 3; nfc[7] = 1; nfc[8] = 19;
    const std::string_view tunion_id = "3105000012345678901";
    std::copy(tunion_id.begin(), tunion_id.end(), nfc.begin() + 9);
    nfc[29] = 1;
    write_le(nfc, 30, uint32_t(-250), 4);
    nfc[34] = 1;
    nfc[35] = 1;
    const auto status = decode_nfc_status(nfc);
    assert(status.get("supported").boolean());
    assert(status.get("module").string() == "ready");
    assert(status.get("studioScan").boolean());
    assert(status.get("eventSeq").integer() == 7);
    assert(status.get("cardPresent").boolean());
    assert(!status.get("gameActive").boolean());
    assert(status.get("card").get("type").string() == "tunion");
    assert(status.get("card").get("id").string() == tunion_id);
    assert(status.get("card").get("balance").number() == -250);
    assert(status.get("card").get("currency").string() == "CNY");

    // BCD (idFormat = 2): a 2-byte Aime access code violates contract §2.3.
    Bytes short_bcd(36);
    short_bcd[0] = 2; short_bcd[6] = 2; short_bcd[7] = 2; short_bcd[8] = 2;
    short_bcd[9] = 0x12; short_bcd[10] = 0x34;
    assert(rejected([&] { decode_nfc_status(short_bcd); }));

    // Valid 10-byte BCD access code -> 20 decimal digits.
    Bytes bcd(36);
    bcd[0] = 2; bcd[6] = 2; bcd[7] = 2; bcd[8] = 10;
    const uint8_t digits[10] = {0x01, 0x23, 0x45, 0x67, 0x89, 0x01, 0x23, 0x45, 0x67, 0x89};
    std::copy(std::begin(digits), std::end(digits), bcd.begin() + 9);
    const auto bcd_status = decode_nfc_status(bcd);
    assert(bcd_status.get("card").get("type").string() == "aime_mifare");
    assert(bcd_status.get("card").get("id").string() == "01234567890123456789");
    bcd[9] = 0x1a;
    assert(rejected([&] { decode_nfc_status(bcd); }));

    // Cross-field violations: Suica with 1-byte ASCII id and CNY; T-Union with JPY;
    // AIC carrying a balance; unknown with an ASCII id.
    Bytes suica_bad(36);
    suica_bad[0] = 2; suica_bad[6] = 4; suica_bad[7] = 1; suica_bad[8] = 1; suica_bad[9] = 'X';
    suica_bad[29] = 1; suica_bad[34] = 1;
    assert(rejected([&] { decode_nfc_status(suica_bad); }));
    Bytes tunion_jpy = nfc;
    tunion_jpy[34] = 2;
    assert(rejected([&] { decode_nfc_status(tunion_jpy); }));
    Bytes aic(36);
    aic[0] = 2; aic[6] = 1; aic[7] = 0; aic[8] = 8;
    for (int i = 0; i < 8; ++i) aic[9 + i] = uint8_t(0x10 + i);
    assert(decode_nfc_status(aic).get("card").get("id").string() == "1011121314151617");
    aic[29] = 1; aic[34] = 2;
    assert(rejected([&] { decode_nfc_status(aic); }));
    Bytes unknown_ascii(36);
    unknown_ascii[0] = 2; unknown_ascii[6] = 5; unknown_ascii[7] = 1; unknown_ascii[8] = 2;
    unknown_ascii[9] = 'A'; unknown_ascii[10] = 'B';
    assert(rejected([&] { decode_nfc_status(unknown_ascii); }));

    Bytes bad_len(36);
    bad_len[6] = 1; bad_len[8] = 21;
    assert(rejected([&] { decode_nfc_status(bad_len); }));
  }
  {
    assert((encode_nfc_control("probe", {}) == Bytes{0, 0}));
    assert((encode_nfc_control("mode", Json("passthrough")) == Bytes{1, 1}));
    assert((encode_nfc_control("pollPref", Json("felica")) == Bytes{2, 1}));
    assert((encode_nfc_control("studioScan", Json(true)) == Bytes{3, 1}));
    assert(rejected([&] { encode_nfc_control("mode", Json("bad")); }));
    const Json light_req = Object{{"color", "#7CE3C6"}, {"brightness", 65}, {"flashOnTap", true},
                                  {"idleMode", "breathe"}, {"sleepMinutes", 5}};
    auto light_payload = encode_nfc_light(light_req);
    assert((light_payload == Bytes{1, 1, 2, 65, 5, 0x7c, 0xe3, 0xc6}));
    light_payload.push_back(2);
    light_payload.push_back(1);
    const auto light_dto = decode_nfc_light(light_payload);
    assert(light_dto.get("color").string() == "#7ce3c6");
    assert(light_dto.get("state").string() == "idle");
    assert(light_dto.get("dirty").boolean() && !light_dto.get("saved").boolean());
    assert(rejected([&] {
      encode_nfc_light(Object{{"color", "#7ce3c6"}, {"brightness", 65}, {"flashOnTap", true},
                              {"idleMode", "breathe"}, {"sleepMinutes", 7}});
    }));
  }
  std::puts("PASS: native JSON (UTF-8) and configuration, UF2 identity and protected sectors, BOOTSEL cross-flash "
            "gate and record window, PRIME whitelist, internalVer and 0x5B");
}
