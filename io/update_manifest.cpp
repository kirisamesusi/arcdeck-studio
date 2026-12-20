#include "update_manifest.hpp"

#include <algorithm>
#include <charconv>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <set>

namespace arcdeck {
namespace {
constexpr std::string_view primary_key = "3b4c0797cb914632c59a9a153dc9f06e41bf3eeee9ac7f639db59e0021776260";
constexpr std::string_view digits = "0123456789";

bool decimal(std::string_view s) { return !s.empty() && s.find_first_not_of(digits) == s.npos; }
bool version_char(char c) {
  return (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') ||
         (c >= '0' && c <= '9') || c == '-';
}

std::vector<std::string_view> split(std::string_view text, char separator) {
  std::vector<std::string_view> pieces;
  for (size_t at = 0;;) {
    const auto end = text.find(separator, at);
    pieces.push_back(text.substr(at, end == text.npos ? end : end - at));
    if (end == text.npos) return pieces;
    at = end + 1;
  }
}

struct Version {
  std::vector<std::string_view> main, pre;
  explicit Version(std::string_view version) {
    if (version.size() > 64) throw std::runtime_error("版本号过长");
    const auto plus = version.find('+');
    const auto build = plus == version.npos ? std::string_view{} : version.substr(plus + 1);
    version = version.substr(0, plus);
    const auto dash = version.find('-');
    const auto valid_ids = [](const auto &parts, bool check_zero) {
      for (const auto id : parts)
        if (id.empty() || !std::ranges::all_of(id, version_char) ||
            (check_zero && decimal(id) && id.size() > 1 && id.front() == '0'))
          throw std::runtime_error("无效版本号");
    };
    main = split(version.substr(0, dash), '.');
    if (main.size() != 3) throw std::runtime_error("无效版本号");
    for (const auto part : main)
      if (!decimal(part) || (part.size() > 1 && part.front() == '0')) throw std::runtime_error("无效版本号");
    if (dash != version.npos) {
      pre = split(version.substr(dash + 1), '.');
      valid_ids(pre, true);
    }
    if (plus != version.npos) valid_ids(split(build, '.'), false);
  }
};

int compare_decimal(std::string_view a, std::string_view b) {
  if (a.size() != b.size()) return a.size() < b.size() ? -1 : 1;
  return a.compare(b);
}

void quote_jcs(std::string &out, std::string_view s) {
  constexpr char hex[] = "0123456789abcdef";
  out += '"';
  for (const unsigned char c : s) {
    switch (c) {
      case '"': out += "\\\""; break;
      case '\\': out += "\\\\"; break;
      case '\b': out += "\\b"; break;
      case '\t': out += "\\t"; break;
      case '\n': out += "\\n"; break;
      case '\f': out += "\\f"; break;
      case '\r': out += "\\r"; break;
      default:
        if (c >= 32) out += char(c);
        else { out += "\\u00"; out += hex[c >> 4]; out += hex[c & 15]; }
    }
  }
  out += '"';
}

void number_jcs(std::string &out, double n) {
  if (n == 0) { out += '0'; return; }
  if (n < 0) { out += '-'; n = -n; }
  char buffer[64];
  const auto result = std::to_chars(buffer, buffer + sizeof buffer, n, std::chars_format::scientific);
  if (result.ec != std::errc{} || !std::isfinite(n)) throw std::runtime_error("无效 JSON 数字");
  std::string_view scientific(buffer, result.ptr);
  const auto e = scientific.find('e');
  const auto exponent_text = scientific.substr(e + 2);
  int exponent{};
  std::from_chars(exponent_text.data(), exponent_text.data() + exponent_text.size(), exponent);
  if (scientific[e + 1] == '-') exponent = -exponent;
  std::string significant(scientific.substr(0, e));
  std::erase(significant, '.');
  const int point = exponent + 1;
  if (exponent < -6 || exponent >= 21) {
    out += scientific.substr(0, e);
    out += exponent < 0 ? "e-" : "e+";
    out += std::to_string(std::abs(exponent));
  } else if (point <= 0) {
    out += "0.";
    out.append(size_t(-point), '0');
    out += significant;
  } else if (size_t(point) >= significant.size()) {
    out += significant;
    out.append(size_t(point) - significant.size(), '0');
  } else {
    out.append(significant, 0, size_t(point));
    out += '.';
    out.append(significant, size_t(point));
  }
}

void encode_jcs(std::string &out, const Json &json) {
  if (const auto *fields = std::get_if<Object>(&json.value)) {
    using Member = Object::value_type;
    std::vector<std::pair<std::wstring, const Member *>> sorted;
    for (const auto &member : *fields) sorted.emplace_back(wide(member.first), &member);
    std::ranges::sort(sorted, {}, &decltype(sorted)::value_type::first);
    out += '{';
    for (const auto &[key, member] : sorted) {
      if (member != sorted.front().second) out += ',';
      quote_jcs(out, member->first);
      out += ':';
      encode_jcs(out, member->second);
    }
    out += '}';
  } else if (const auto *items = std::get_if<Array>(&json.value)) {
    out += '[';
    for (const auto &item : *items) {
      if (&item != &items->front()) out += ',';
      encode_jcs(out, item);
    }
    out += ']';
  } else if (const auto *s = std::get_if<std::string>(&json.value)) quote_jcs(out, *s);
  else if (const auto *n = std::get_if<double>(&json.value)) number_jcs(out, *n);
  else out += json.dump();
}

std::array<uint8_t, 64> decode_signature(std::string_view s) {
  constexpr std::string_view alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  if (s.size() != 88 || !s.ends_with("==")) throw std::runtime_error("Ed25519 签名格式无效");
  std::array<uint8_t, 64> bytes{};
  uint32_t bits{};
  unsigned count{}, offset{};
  for (char c : s.substr(0, 86)) {
    const auto index = alphabet.find(c);
    if (index == alphabet.npos) throw std::runtime_error("Ed25519 签名格式无效");
    bits = bits << 6 | uint32_t(index);
    count += 6;
    if (count >= 8) { count -= 8; bytes[offset++] = uint8_t(bits >> count); }
  }
  if (bits & 15) throw std::runtime_error("Ed25519 签名格式无效");
  return bytes;
}

uint64_t parse_expiry(std::string_view text) {
  if (text.size() != 20 || text[4] != '-' || text[7] != '-' || text[10] != 'T' ||
      text[13] != ':' || text[16] != ':' || text[19] != 'Z') throw std::runtime_error("清单到期时间格式无效");
  const auto part = [&](size_t start, size_t length) {
    const auto s = text.substr(start, length);
    if (!decimal(s)) throw std::runtime_error("清单到期时间格式无效");
    unsigned value{};
    std::from_chars(s.data(), s.data() + length, value);
    return WORD(value);
  };
  const SYSTEMTIME utc{part(0, 4), part(5, 2), 0, part(8, 2), part(11, 2), part(14, 2), part(17, 2), 0};
  FILETIME time{};
  if (!SystemTimeToFileTime(&utc, &time)) throw std::runtime_error("清单到期时间无效");
  return uint64_t(time.dwHighDateTime) << 32 | time.dwLowDateTime;
}

void validate_release(const Json &release, bool studio) {
  Version(release.get("version").string());
  const auto &path = release.get("path").string();
  if (!valid_update_path(path) ||
      (studio ? studio_artifact(path) == StudioArtifact::unsupported : !path.ends_with(".uf2")))
    throw std::runtime_error("清单制品路径无效");
  release.get("bytes").integer(1, studio ? studio_zip_limit : firmware_limit);
  update_unhex(release.get("sha256").string(), 32);
  update_unhex(release.get("md5").string(), 16);
  release.get(studio ? "forced" : "recommended").boolean();
  if (!studio) {
    Version(release.get("minStudioVersion").string());
    Version(release.get("minDowngradeVersion").string());
    release.get("minProtocol").integer(1);
  }
  for (const auto &line : release.get("changelog").array()) line.string();
}

void validate_releases(const Array &releases, bool studio) {
  std::set<std::string> versions;
  for (const auto &release : releases) {
    validate_release(release, studio);
    if (!versions.insert(release.get("version").string()).second) throw std::runtime_error("清单包含重复版本");
  }
}
}

const char *source_name(UpdateSource source) { return source == UpdateSource::primary ? "primary" : "github"; }

Bytes update_unhex(std::string_view text, size_t size) {
  constexpr std::string_view hex = "0123456789abcdef";
  if (text.size() != size * 2) throw std::runtime_error("哈希长度无效");
  Bytes bytes(size);
  for (size_t i = 0; i < size; ++i) {
    const auto high = hex.find(text[2 * i]), low = hex.find(text[2 * i + 1]);
    if (high == hex.npos || low == hex.npos) throw std::runtime_error("哈希格式无效");
    bytes[i] = uint8_t(high * 16 + low);
  }
  return bytes;
}

std::string canonical_update_json(const Json &json) {
  std::string out;
  encode_jcs(out, json);
  return out;
}

bool valid_update_path(std::string_view path) {
  if (path.empty() || path.size() > 512 || path.find("..") != path.npos) return false;
  for (const auto part : split(path, '/')) {
    if (part.empty() || part == "." || !std::ranges::all_of(part, [](char c) {
      return version_char(c) || c == '_' || c == '.';
    })) return false;
  }
  return true;
}

StudioArtifact studio_artifact(std::string_view path) {
  if (path.size() < 4) return StudioArtifact::unsupported;
  const auto suffix = path.substr(path.size() - 4);
  if (_strnicmp(suffix.data(), ".exe", suffix.size()) == 0) return StudioArtifact::installer;
  if (_strnicmp(suffix.data(), ".zip", suffix.size()) == 0) return StudioArtifact::portable_zip;
  return StudioArtifact::unsupported;
}

bool valid_update_version(std::string_view version) {
  try { static_cast<void>(Version(version)); return true; }
  catch (const std::runtime_error &) { return false; }
}

int compare_update_versions(std::string_view a, std::string_view b) {
  const Version x(a), y(b);
  for (size_t i = 0; i < 3; ++i)
    if (const int order = compare_decimal(x.main[i], y.main[i])) return order;
  if (x.pre.empty() != y.pre.empty()) return x.pre.empty() ? 1 : -1;
  for (size_t i = 0; i < std::min(x.pre.size(), y.pre.size()); ++i) {
    const auto left = x.pre[i], right = y.pre[i];
    const bool left_num = decimal(left), right_num = decimal(right);
    if (left_num != right_num) return left_num ? -1 : 1;
    const int order = left_num ? compare_decimal(left, right) : left.compare(right);
    if (order) return order;
  }
  return (x.pre.size() > y.pre.size()) - (x.pre.size() < y.pre.size());
}

uint64_t update_sequence(const Json &value) {
  const auto seq = value.number();
  if (!(seq >= 0 && seq <= 9007199254740991.0) || seq != std::trunc(seq))
    throw std::runtime_error("无效的清单序号");
  return uint64_t(seq);
}

void require_update_sequence(uint64_t incoming, uint64_t seen) {
  if (incoming < seen) throw std::runtime_error("清单序号已回退");
}

std::string update_timestamp() {
  SYSTEMTIME now{};
  GetSystemTime(&now);
  char text[32]{};
  std::snprintf(text, sizeof text, "%04u-%02u-%02uT%02u:%02u:%02uZ", unsigned(now.wYear),
    unsigned(now.wMonth), unsigned(now.wDay), unsigned(now.wHour), unsigned(now.wMinute), unsigned(now.wSecond));
  return text;
}

VerifiedManifest parse_update_manifest(std::string_view text) {
  const auto key = update_unhex(primary_key, 32);
  return parse_update_manifest(text, std::span<const uint8_t, 32>(key.data(), 32));
}

VerifiedManifest parse_update_manifest(std::string_view text, std::span<const uint8_t, 32> key) {
  if (text.empty() || text.size() > manifest_limit) throw std::runtime_error("清单大小无效");
  const auto envelope = Json::parse(text);
  if (envelope.get("keyId").string() != "primary-2026") throw std::runtime_error("清单 keyId 不受信任");
  const auto &payload = envelope.get("payload");
  const auto canonical = canonical_update_json(payload);
  if (!verify_update_signature(key, decode_signature(envelope.get("sig").string()), canonical))
    throw std::runtime_error("Ed25519 清单验签失败");
  payload.get("schema").integer(1, 1);
  const auto seq = update_sequence(payload.get("seq"));
  const auto expires = parse_expiry(payload.get("expires").string());
  if (expires <= filetime_now()) throw std::runtime_error("清单已过期");
  const auto &studio = payload.get("studio");
  const auto &latest = studio.get("latest").string();
  const auto &releases = studio.get("releases").array();
  Version{latest};
  validate_releases(releases, true);
  if (!std::ranges::any_of(releases, [&](const Json &r) { return r.get("version").string() == latest; }))
    throw std::runtime_error("清单缺少 Studio 最新版本制品");
  for (const auto *board : {"curva-zero", "prime-keys"})
    validate_releases(payload.get("firmware").get(board).array(), false);
  return {seq, expires, sha256({reinterpret_cast<const uint8_t *>(canonical.data()), canonical.size()}), payload};
}

}
