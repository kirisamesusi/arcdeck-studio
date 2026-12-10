#include "firmware_image.hpp"

#include <algorithm>
#include <bcrypt.h>
#include <fstream>
#include <set>
#include <winhttp.h>

namespace arcdeck {
namespace {
constexpr size_t max_uf2 = 4 * 1024 * 1024;
constexpr size_t max_bin = 128 * 1024;
constexpr size_t max_manifest = 65536;
constexpr uint32_t flash_base = 0x10000000, config_base = 0x101fe000;

std::string hex(std::span<const uint8_t> bytes) {
  constexpr char alphabet[] = "0123456789abcdef";
  std::string result;
  for (auto byte : bytes) { result += alphabet[byte >> 4]; result += alphabet[byte & 15]; }
  return result;
}

uint32_t crc32(std::span<const uint8_t> data) {
  uint32_t crc = UINT32_MAX;
  for (auto b : data) {
    crc ^= b;
    for (int bit = 0; bit < 8; ++bit) crc = (crc >> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return ~crc;
}

std::string field(std::span<const uint8_t> data, size_t at, size_t width) {
  const auto bytes = data.subspan(at, width);
  const auto end = std::find(bytes.begin(), bytes.end(), 0);
  if (end == bytes.end()) throw std::runtime_error("UF2 自识别文本字段缺少结束符");
  return {bytes.begin(), end};
}

constexpr std::string_view meta_magic("ARCDECKFWv1\0", 12);
// CURRENT.UF2 is read until this much flash is covered (ArcDeck images are
// ~50 KiB, so their embedded meta is far inside this window).
constexpr size_t installed_scan = 1024 * 1024;

struct Meta {
  uint32_t kind{}, caps{};
  std::string target, version;
};

// 64-byte ArcDeckFwMeta (handoff §4.5): length, CRC32 and target/caps agreement.
Meta decode_meta(std::span<const uint8_t> meta) {
  if (meta.size() != 64 || le(meta, 12, 2) != 64 || crc32(meta.first(60)) != le(meta, 60, 4))
    throw std::runtime_error("UF2 必须有且只有一个通过 CRC32 的固件自识别头");
  Meta m{le(meta, 14, 2), le(meta, 16, 4), field(meta, 20, 24), field(meta, 44, 16)};
  const bool curva = m.kind == 1 && (m.caps & 1) && m.target.starts_with("arcdeck-curva-");
  const bool keys = m.kind == 2 && !(m.caps & 1) && m.target.starts_with("arcdeck-prime-keys-");
  if ((!curva && !keys) || m.target.size() > 23 || m.target.size() < 9 ||
      m.target.find_first_not_of("abcdefghijklmnopqrstuvwxyz0123456789-") != std::string::npos ||
      m.version.empty() ||
      m.version.find_first_not_of("0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ.+-") != std::string::npos)
    throw std::runtime_error("UF2 固件目标、能力和版本字段不一致");
  return m;
}

bool lowercase_hex(const std::string &text, size_t length) {
  return text.size() == length && text.find_first_not_of("0123456789abcdef") == std::string::npos;
}

void validate_manifest(const Json &document) {
  if (document.get("schema").integer() != 1 || document.get("device").string() != "prime-touch-stm32")
    throw std::runtime_error("PRIME 固件清单格式无效");
  const auto &releases = document.get("releases").array();
  if (releases.empty() || releases.size() > 128) throw std::runtime_error("PRIME 固件清单无有效条目");
  for (const auto &r : releases) {
    if (r.get("version").string().empty() || r.get("filename").string().empty() ||
        r.get("size").integer(4, max_bin) % 4 ||
        !lowercase_hex(r.get("md5").string(), 32) || !lowercase_hex(r.get("sha256").string(), 64))
      throw std::runtime_error("PRIME 固件清单条目无效");
  }
}

struct Internet {
  HINTERNET value{};
  ~Internet() { if (value) WinHttpCloseHandle(value); }
  operator HINTERNET() const { return value; }
};

bool same_hashes(const Json &left, const Json &right) {
  return left.get("size").integer() == right.get("size").integer() &&
         left.get("md5").string() == right.get("md5").string() &&
         left.get("sha256").string() == right.get("sha256").string();
}
}

std::wstring environment(const wchar_t *name) {
  const auto needed = GetEnvironmentVariableW(name, nullptr, 0);
  if (!needed) return {};
  std::wstring result(needed, 0);
  const auto length = GetEnvironmentVariableW(name, result.data(), needed);
  if (!length || length >= needed) return {};
  result.resize(length);
  return result;
}

Path app_data() {
  const auto root = environment(L"LOCALAPPDATA");
  if (root.empty()) throw std::runtime_error("无法定位本机 ArcDeck 数据目录");
  return Path(root) / L"ArcDeck";
}

uint32_t update_crc32(std::span<const uint8_t> data) { return crc32(data); }

Bytes read_file(const Path &path, size_t limit) {
  std::ifstream input(path, std::ios::binary | std::ios::ate);
  const auto end = input.tellg();
  if (end < 0 || static_cast<uint64_t>(end) > limit) throw std::runtime_error("无法读取文件或文件过大");
  Bytes bytes(static_cast<size_t>(end));
  input.seekg(0);
  if (!bytes.empty() && !input.read(reinterpret_cast<char *>(bytes.data()), end))
    throw std::runtime_error("文件读取失败");
  if (input.peek() != std::char_traits<char>::eof()) throw std::runtime_error("文件在读取期间发生变化");
  return bytes;
}

std::string file_text(const Path &path, size_t limit) {
  const auto bytes = read_file(path, limit);
  return {bytes.begin(), bytes.end()};
}

void write_file(const Path &path, std::span<const uint8_t> bytes, DWORD creation) {
  Handle file(CreateFileW(path.c_str(), GENERIC_WRITE, 0, nullptr, creation, FILE_ATTRIBUTE_NORMAL, nullptr));
  if (!file.valid()) throw std::runtime_error("无法打开目标文件");
  DWORD count{};
  if (!WriteFile(file, bytes.data(), DWORD(bytes.size()), &count, nullptr) || count != bytes.size())
    throw std::runtime_error("文件写入失败");
}

void write_text_atomic(const Path &path, std::string_view text) {
  const Path temp(path.wstring() + L"." + wide(token()) + L".tmp");
  write_file(temp, {reinterpret_cast<const uint8_t *>(text.data()), text.size()}, CREATE_NEW);
  if (!MoveFileExW(temp.c_str(), path.c_str(), MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH)) {
    DeleteFileW(temp.c_str());
    throw std::runtime_error("保存本机文件失败");
  }
}

std::string token() {
  std::array<uint8_t, 16> bytes{};
  if (BCryptGenRandom(nullptr, bytes.data(), bytes.size(), BCRYPT_USE_SYSTEM_PREFERRED_RNG) < 0)
    throw std::runtime_error("无法生成操作令牌");
  return hex(bytes);
}

std::string digest(std::span<const uint8_t> bytes, const wchar_t *algorithm) {
  struct Algorithm {
    BCRYPT_ALG_HANDLE value{};
    ~Algorithm() { if (value) BCryptCloseAlgorithmProvider(value, 0); }
  } alg;
  struct Hash {
    BCRYPT_HASH_HANDLE value{};
    ~Hash() { if (value) BCryptDestroyHash(value); }
  } hash;
  DWORD length{}, size{};
  if (BCryptOpenAlgorithmProvider(&alg.value, algorithm, nullptr, 0) < 0 ||
      BCryptGetProperty(alg.value, BCRYPT_HASH_LENGTH, reinterpret_cast<PUCHAR>(&length), sizeof length, &size, 0) < 0 ||
      BCryptCreateHash(alg.value, &hash.value, nullptr, 0, nullptr, 0, 0) < 0)
    throw std::runtime_error("无法初始化文件哈希校验");
  Bytes result(length);
  if (BCryptHashData(hash.value, const_cast<PUCHAR>(bytes.data()), ULONG(bytes.size()), 0) < 0 ||
      BCryptFinishHash(hash.value, result.data(), length, 0) < 0)
    throw std::runtime_error("文件哈希计算失败");
  return hex(result);
}

Json inspect_uf2(std::span<const uint8_t> bytes, const Json &manifest) {
  if (bytes.empty() || bytes.size() % 512 || bytes.size() > max_uf2)
    throw std::runtime_error("UF2 文件长度无效");
  const auto count = bytes.size() / 512;
  std::set<uint32_t> indices;
  std::map<uint32_t, std::span<const uint8_t>> blocks;
  for (size_t i = 0; i < count; ++i) {
    const auto b = bytes.subspan(i * 512, 512);
    const auto address = le(b, 12, 4), index = le(b, 20, 4);
    if (le(b, 0, 4) != 0x0a324655 || le(b, 4, 4) != 0x9e5d5157 ||
        le(b, 508, 4) != 0x0ab16f30 || le(b, 8, 4) != 0x2000 || le(b, 28, 4) != 0xe48bff56)
      throw std::runtime_error("UF2 格式或 RP2040 family 无效");
    if (le(b, 16, 4) != 256 || index >= count || le(b, 24, 4) != count ||
        address % 256 || address < flash_base || address > config_base - 256 ||
        !indices.insert(index).second || !blocks.emplace(address, b.subspan(32, 256)).second)
      throw std::runtime_error("UF2 地址、配置保留区或分块校验失败");
  }
  if (!blocks.contains(flash_base)) throw std::runtime_error("UF2 缺少启动块");
  Bytes run, meta;
  unsigned matches = 0;
  const auto scan = [&] {
    for (size_t at = 0; at + meta_magic.size() <= run.size(); at += 4) {
      if (!std::equal(meta_magic.begin(), meta_magic.end(), run.data() + at)) continue;
      ++matches;
      if (run.size() - at >= 64) meta.assign(run.begin() + at, run.begin() + at + 64);
    }
    run.clear();
  };
  uint32_t end{};
  for (const auto &[address, block] : blocks) {
    if (address != end) scan();
    run.insert(run.end(), block.begin(), block.end());
    end = address + 256;
  }
  scan();
  if (matches != 1) throw std::runtime_error("UF2 必须有且只有一个通过 CRC32 的固件自识别头");
  const auto [kind, caps, target, version] = decode_meta(meta);
  const bool curva = kind == 1;
  const auto hash = sha256(bytes);
  if (!manifest.null() &&
      (manifest.get("family").string() != "0xe48bff56" || manifest.get("schema").integer() != 1 ||
       manifest.get("flashSize").integer() != 2097152 || manifest.get("sha256").string() != hash ||
       manifest.get("target").string() != target || manifest.get("version").string() != version ||
       (manifest.object().contains("target_kind") && manifest.get("target_kind").integer() != kind) ||
       (manifest.object().contains("cap_flags") && manifest.get("cap_flags").integer() != caps)))
    throw std::runtime_error("UF2 旁路清单与内嵌自识别信息不一致");
  return Object{{"version", version}, {"sha256", hash}, {"bytes", bytes.size()}, {"blocks", count},
                {"target", target}, {"targetKind", kind}, {"capFlags", caps},
                {"targetKindName", curva ? "CURVA_RP2040_MAIN" : "PRIME_RP2040_KEYS"}};
}

unsigned installed_target_kind(const Path &drive) {
  const Handle input(CreateFileW((drive / L"CURRENT.UF2").c_str(), GENERIC_READ, FILE_SHARE_READ, nullptr,
                                 OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr));
  if (!input.valid()) {
    const auto err = GetLastError();
    // Standard RP2040 ROM BOOTSEL volumes expose only INFO_UF2.TXT and INDEX.HTM
    // (RP2040 Datasheet §2.8.4–2.8.5), without a live CURRENT.UF2 flash dump.
    if (err == ERROR_FILE_NOT_FOUND && std::filesystem::is_directory(drive)) return 0;
    throw std::runtime_error("无法读取启动盘的 CURRENT.UF2，不能确认板卡现有固件");
  }
  Bytes flash;
  std::array<uint8_t, 512> raw{};
  size_t next = 0;
  uint32_t total_blocks = 0;
  uint32_t blocks_read = 0;
  bool boot2_erased = false;
  unsigned found_kind = 0;
  while (flash.size() < installed_scan) {
    // ReadFile reports I/O errors and returns 0 bytes only at end of file, so
    // a failed or short read never passes for a complete scan without meta.
    size_t got = 0;
    while (got < raw.size()) {
      DWORD count{};
      if (!ReadFile(input, raw.data() + got, DWORD(raw.size() - got), &count, nullptr))
        throw std::runtime_error("CURRENT.UF2 读取失败，不能确认板卡现有固件");
      if (!count) break;
      got += count;
    }
    if (!got) break;  // end of file: every block up to here was scanned
    if (got != raw.size()) throw std::runtime_error("CURRENT.UF2 读取不完整，不能确认板卡现有固件");
    const std::span<const uint8_t> block(raw);
    const uint32_t block_no = le(block, 20, 4);
    const uint32_t num_blocks = le(block, 24, 4);
    if (!blocks_read) {
      total_blocks = num_blocks;
      if (!total_blocks) throw std::runtime_error("CURRENT.UF2 格式无效，不能确认板卡现有固件");
    }
    if (le(block, 0, 4) != 0x0a324655 || le(block, 4, 4) != 0x9e5d5157 || le(block, 508, 4) != 0x0ab16f30 ||
        le(block, 16, 4) != 256 || le(block, 12, 4) != flash_base + flash.size() ||
        block_no != blocks_read || num_blocks != total_blocks)
      throw std::runtime_error("CURRENT.UF2 格式无效，不能确认板卡现有固件");
    ++blocks_read;
    flash.insert(flash.end(), block.begin() + 32, block.begin() + 32 + 256);
    // RP2040 always boots through the 256-byte boot2 stage at the start of
    // flash; keep validating all remaining blocks before returning.
    if (flash.size() == 256 && std::all_of(flash.begin(), flash.end(), [](uint8_t v) { return v == 0xff; }))
      boot2_erased = true;
    for (; next + 64 <= flash.size(); next += 4) {
      if (!std::equal(meta_magic.begin(), meta_magic.end(), flash.data() + next)) continue;
      // A damaged header proves nothing about the hardware; keep looking.
      try {
        const auto kind = decode_meta(std::span(flash).subspan(next, 64)).kind;
        if (found_kind && found_kind != kind)
          throw std::runtime_error("CURRENT.UF2 含冲突的固件自识别信息，不能确认板卡现有固件");
        found_kind = kind;
      } catch (const std::runtime_error &e) {
        if (std::string_view(e.what()).find("冲突") != std::string_view::npos) throw;
      }
    }
  }
  if (flash.empty()) throw std::runtime_error("CURRENT.UF2 为空，不能确认板卡现有固件");
  const uint32_t expected_blocks = std::min<uint32_t>(total_blocks, uint32_t(installed_scan / 256));
  if (blocks_read < expected_blocks)
    throw std::runtime_error("CURRENT.UF2 读取不完整，不能确认板卡现有固件");
  return boot2_erased ? 0 : found_kind;
}

FlashGate bootsel_gate(unsigned target, unsigned recorded, unsigned installed) {
  if ((installed && installed != target) || (recorded && recorded != target)) return FlashGate::block;
  return installed || recorded ? FlashGate::write : FlashGate::ask;
}

bool bootsel_record_fresh(uint64_t entered, uint64_t now) {
  return entered && now >= entered && now - entered <= bootsel_record_window;
}

bool bootsel_record_valid(uint64_t entered, uint64_t now, uint64_t boot_arrival, bool original_online) {
  // A ROM device that was already attached before Studio sent BOOT (or that
  // appeared after the window) is not the board this connection rebooted.
  return bootsel_record_fresh(entered, now) && !original_online && boot_arrival >= entered &&
         boot_arrival - entered <= bootsel_record_window;
}

uint64_t filetime_now() {
  FILETIME now{};
  GetSystemTimeAsFileTime(&now);
  return (uint64_t(now.dwHighDateTime) << 32) | now.dwLowDateTime;
}

bool check_prime_internal_version(const Json &entry, const std::string &running) {
  const auto &expected = entry.get("internalVer");
  if (!std::holds_alternative<std::string>(expected.value) || expected.string().empty()) return false;
  if (running != expected.string())
    throw std::runtime_error("PRIME 写入已校验，但运行版本 " + (running.empty() ? std::string("（空）") : running) +
                             " 与白名单内部版本 " + expected.string() + " 不一致，请重新烧录或联系售后");
  return true;
}

Json prime_manifest() {
  return Object{{"schema", 1}, {"device", "prime-touch-stm32"},
    {"releases", Array{
      Object{{"version", "2.47"}, {"internalVer", "4.28"}, {"filename", "PrimeTouch2.47正式版.bin"},
        {"size", 83428}, {"md5", "3084bb07bf22fcbc62a058b6d6561aae"},
        {"sha256", "a3fe9b7509e49e576c406ae3a2030b5df1da84edf6c5e7b95fa82d1d3a4f8995"}},
      Object{{"version", "2.55"}, {"internalVer", ""}, {"filename", "PrimeTouch2.55.bin"},
        {"size", 83428}, {"md5", "bcef69603ab6313e8b3ba6265f5cb828"},
        {"sha256", "14d7bb0bd25ca314493dbdb61ff436ca17c71da8a2818c1bd6c0a49a9394054e"}}}}};
}

Json fetch_prime_manifest() {
  const auto url = environment(L"ARCDECK_PRIME_MANIFEST_URL");
  if (url.empty()) throw std::runtime_error("未配置 PRIME 官方在线清单，使用内置离线白名单");
  URL_COMPONENTS parts{};
  parts.dwStructSize = sizeof parts;
  parts.dwHostNameLength = parts.dwUrlPathLength = parts.dwExtraInfoLength = DWORD(-1);
  parts.dwUserNameLength = parts.dwPasswordLength = DWORD(-1);
  if (!WinHttpCrackUrl(url.c_str(), 0, 0, &parts) || parts.nScheme != INTERNET_SCHEME_HTTPS ||
      !parts.dwHostNameLength || parts.dwUserNameLength || parts.dwPasswordLength)
    throw std::runtime_error("PRIME 在线清单必须使用 HTTPS");
  const std::wstring host(parts.lpszHostName, parts.dwHostNameLength);
  std::wstring path(parts.lpszUrlPath, parts.dwUrlPathLength);
  if (parts.dwExtraInfoLength) path.append(parts.lpszExtraInfo, parts.dwExtraInfoLength);
  Internet session{WinHttpOpen(L"ArcDeck Studio", WINHTTP_ACCESS_TYPE_DEFAULT_PROXY, nullptr, nullptr, 0)};
  if (!session || !WinHttpSetTimeouts(session, 800, 800, 800, 800))
    throw std::runtime_error("无法初始化 PRIME 在线清单请求");
  Internet connection{WinHttpConnect(session, host.c_str(), parts.nPort, 0)};
  if (!connection) throw std::runtime_error("无法连接 PRIME 清单服务器");
  Internet request{WinHttpOpenRequest(connection, L"GET", path.c_str(), nullptr, nullptr, nullptr, WINHTTP_FLAG_SECURE)};
  DWORD redirect = WINHTTP_OPTION_REDIRECT_POLICY_NEVER;
  DWORD status{}, len = sizeof status;
  const auto deadline = GetTickCount64() + 3200;
  if (!request || !WinHttpSetOption(request, WINHTTP_OPTION_REDIRECT_POLICY, &redirect, sizeof redirect) ||
      !WinHttpSendRequest(request, nullptr, 0, nullptr, 0, 0, 0) || !WinHttpReceiveResponse(request, nullptr) ||
      !WinHttpQueryHeaders(request, WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER, nullptr, &status, &len, nullptr) ||
      status != 200)
    throw std::runtime_error("PRIME 在线清单下载失败");
  std::string body;
  std::array<char, 4096> chunk{};
  for (;;) {
    DWORD count{};
    if (GetTickCount64() >= deadline || !WinHttpReadData(request, chunk.data(), chunk.size(), &count) ||
        body.size() + count > max_manifest) throw std::runtime_error("PRIME 在线清单超时或过大");
    if (!count) break;
    body.append(chunk.data(), count);
  }
  auto document = Json::parse(body);
  validate_manifest(document);
  return document;
}

Json prime_image_info(std::span<const uint8_t> bytes) {
  if (bytes.size() < 4 || bytes.size() > max_bin || bytes.size() % 4)
    throw std::runtime_error("PRIME 固件文件大小无效");
  return Object{{"size", bytes.size()}, {"md5", digest(bytes, L"MD5")}, {"sha256", sha256(bytes)}};
}

void verify_prime_image(std::span<const uint8_t> bytes, const Json &expected, const Json &online) {
  const auto actual = prime_image_info(bytes);
  const auto matches = [&](const Json &doc) {
    const auto &releases = doc.get("releases").array();
    return std::any_of(releases.begin(), releases.end(), [&](const auto &r) { return same_hashes(actual, r); });
  };
  if (!same_hashes(actual, expected) || !(matches(prime_manifest()) || (!online.null() && matches(online))))
    throw std::runtime_error("固件 MD5 校验未通过，为防止变砖已禁止写入");
}

Json prime_release(std::span<const uint8_t> bytes, const Json &online) {
  const auto actual = prime_image_info(bytes);
  const auto builtin = prime_manifest();
  for (const auto *doc : {&builtin, &online}) {
    if (doc->null()) continue;
    for (const auto &r : doc->get("releases").array())
      if (same_hashes(actual, r)) return r;
  }
  return {};
}

}
