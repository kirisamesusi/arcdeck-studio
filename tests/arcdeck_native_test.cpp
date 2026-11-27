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
bool rejected(Fn operation) {
  try { operation(); } catch (const std::runtime_error &) { return true; }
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
  const Bytes unauthorised{0, 1, 2, 3};
  assert(rejected([&] { verify_prime_image(unauthorised, prime_image_info(unauthorised)); }));
  bool confirmation = false;
  PrimeChannel no_device(Prime{});
  assert(rejected([&] {
    no_device.flash(unauthorised, prime_image_info(unauthorised), {}, [&] { confirmation = true; return true; });
  }));
  assert(!confirmation);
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
  std::puts("PASS: native JSON and configuration, UF2 identity and protected sectors, PRIME whitelist and 0x5B");
}
