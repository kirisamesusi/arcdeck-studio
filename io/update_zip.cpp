#include "update_zip.hpp"
#include "miniz/miniz_tinfl.h"

#include <algorithm>
#include <set>

namespace arcdeck {
namespace {
constexpr size_t expanded_limit = 256 * 1024 * 1024;
constexpr size_t entry_limit = 8192;
constexpr std::wstring_view wrapper = L"ArcDeckStudio-win64";

[[noreturn]] void bad_zip() { throw UpdateFailure("invalid-zip", "更新 ZIP 格式或路径不安全"); }

struct Entry {
  std::wstring name;
  size_t local, packed, expanded, data, end;
  uint32_t crc;
  uint16_t flags, method;
  bool directory;
};

struct WindowsLess {
  bool operator()(const std::wstring &a, const std::wstring &b) const {
    return CompareStringOrdinal(a.data(), int(a.size()), b.data(), int(b.size()), TRUE) == CSTR_LESS_THAN;
  }
};

bool reserved_name(std::wstring_view part) {
  const auto dot = part.find(L'.');
  std::wstring base(part.substr(0, dot));
  while (!base.empty() && base.back() == L' ') base.pop_back();
  for (auto &c : base) if (c >= L'a' && c <= L'z') c -= L'a' - L'A';
  if (base == L"CON" || base == L"PRN" || base == L"AUX" || base == L"NUL" ||
      base == L"CONIN$" || base == L"CONOUT$") return true;
  return base.size() == 4 && (base.starts_with(L"COM") || base.starts_with(L"LPT")) &&
    std::wstring_view(L"0123456789¹²³").find(base.back()) != std::wstring_view::npos;
}

std::wstring archive_name(std::string_view raw, bool directory) {
  if (directory) raw.remove_suffix(1);
  const auto name = wide(raw);
  if (name.empty() || name.size() > 220 || name.find_first_of(L"\\:<>\"|?*") != name.npos) bad_zip();
  for (const auto c : name) if (c < 32) bad_zip();
  for (size_t start = 0;;) {
    const auto end = name.find(L'/', start);
    const auto part = std::wstring_view(name).substr(start, end == name.npos ? end : end - start);
    if (part.empty() || part.back() == L'.' || part.back() == L' ' || reserved_name(part)) bad_zip();
    if (end == name.npos) break;
    start = end + 1;
  }
  return name;
}

void verify_extra(std::span<const uint8_t> extra) {
  while (!extra.empty()) {
    if (extra.size() < 4) bad_zip();
    const auto id = le(extra, 0, 2), size = le(extra, 2, 2);
    if (size > extra.size() - 4 || id == 1) bad_zip(); // ZIP64 is outside the archive size limits.
    extra = extra.subspan(4 + size);
  }
}

std::vector<Entry> zip_entries(std::span<const uint8_t> zip) {
  if (zip.size() < 22 || zip.size() > studio_zip_limit) bad_zip();
  size_t eocd = zip.size() - 22;
  while (le(zip, eocd, 4) != 0x06054b50 || eocd + 22 + le(zip, eocd + 20, 2) != zip.size()) {
    if (!eocd || zip.size() - 22 - eocd >= 65535) bad_zip();
    --eocd;
  }
  const size_t count = le(zip, eocd + 10, 2), central = le(zip, eocd + 16, 4);
  if (!count || count > entry_limit || le(zip, eocd + 4, 4) || le(zip, eocd + 8, 2) != count ||
      central >= eocd || le(zip, eocd + 12, 4) != eocd - central) bad_zip();

  std::vector<Entry> entries;
  std::set<std::wstring, WindowsLess> names;
  size_t expanded = 0, cursor = central;
  for (size_t i = 0; i < count; ++i) {
    if (eocd - cursor < 46 || le(zip, cursor, 4) != 0x02014b50) bad_zip();
    const auto header = zip.subspan(cursor);
    const size_t name_len = le(header, 28, 2), extra = le(header, 30, 2), comment = le(header, 32, 2);
    if (!name_len || 46 + name_len + extra + comment > eocd - cursor || le(header, 34, 2)) bad_zip();
    const std::string_view name(reinterpret_cast<const char *>(header.data() + 46), name_len);
    const auto attrs = le(header, 38, 4), unix_type = (attrs >> 16) & 0170000;
    const bool dir = name.ends_with('/');
    if ((unix_type && unix_type != (dir ? 0040000u : 0100000u)) ||
        (attrs & FILE_ATTRIBUTE_REPARSE_POINT) || ((attrs & FILE_ATTRIBUTE_DIRECTORY) && !dir)) bad_zip();
    Entry entry{archive_name(name, dir), le(header, 42, 4), le(header, 20, 4), le(header, 24, 4),
      0, 0, le(header, 16, 4), uint16_t(le(header, 8, 2)), uint16_t(le(header, 10, 2)), dir};
    if ((entry.flags & ~0x080eu) || (entry.method != 0 && entry.method != 8) ||
        (entry.method == 0 && entry.packed != entry.expanded) ||
        (dir && (entry.expanded || entry.crc)) || entry.expanded > expanded_limit - expanded ||
        !names.insert(entry.name).second) bad_zip();
    verify_extra(header.subspan(46 + name_len, extra));
    expanded += entry.expanded;
    cursor += 46 + name_len + extra + comment;

    if (entry.local >= central || central - entry.local < 30) bad_zip();
    const auto local = zip.subspan(entry.local, central - entry.local);
    const size_t local_extra = le(local, 28, 2), data = 30 + name_len + local_extra;
    if (le(local, 0, 4) != 0x04034b50 || le(local, 6, 2) != entry.flags ||
        le(local, 8, 2) != entry.method || le(local, 26, 2) != name_len ||
        data > local.size() || entry.packed > local.size() - data ||
        std::string_view(reinterpret_cast<const char *>(local.data() + 30), name_len) != name) bad_zip();
    verify_extra(local.subspan(30 + name_len, local_extra));
    const bool descriptor = (entry.flags & 8) != 0;
    const auto matches = [&](uint32_t value, size_t field) {
      return le(local, field, 4) == value || (descriptor && le(local, field, 4) == 0);
    };
    if (!matches(entry.crc, 14) || !matches(uint32_t(entry.packed), 18) || !matches(uint32_t(entry.expanded), 22))
      bad_zip();
    entry.data = entry.local + data;
    entry.end = entry.data + entry.packed;
    if (descriptor) {
      const auto tail = zip.subspan(entry.end, central - entry.end);
      const size_t offset = tail.size() >= 4 && le(tail, 0, 4) == 0x08074b50 ? 4 : 0;
      if (tail.size() < offset + 12 || le(tail, offset, 4) != entry.crc ||
          le(tail, offset + 4, 4) != entry.packed || le(tail, offset + 8, 4) != entry.expanded) bad_zip();
      entry.end += offset + 12;
    }
    entries.push_back(std::move(entry));
  }
  if (cursor != eocd) bad_zip();
  std::ranges::sort(entries, {}, &Entry::local);
  size_t previous_end = 0;
  for (const auto &entry : entries) {
    if (entry.local < previous_end) bad_zip();
    previous_end = entry.end;
  }
  return entries;
}

Path create_parents(const Path &root, const Path &relative) {
  Path out = root;
  for (const auto &component : relative) {
    out /= component;
    if (!CreateDirectoryW(out.c_str(), nullptr) && GetLastError() != ERROR_ALREADY_EXISTS) bad_zip();
    if (!plain_update_path(out, true)) bad_zip();
  }
  return out;
}
}

Path update_sibling(const Path &directory, std::wstring_view suffix) {
  return directory.parent_path() / (directory.filename().wstring() + std::wstring(suffix));
}

bool plain_update_path(const Path &path, bool directory) {
  const auto attrs = GetFileAttributesW(path.c_str());
  return attrs != INVALID_FILE_ATTRIBUTES && !(attrs & FILE_ATTRIBUTE_REPARSE_POINT) &&
    bool(attrs & FILE_ATTRIBUTE_DIRECTORY) == directory;
}

void extract_update_zip(std::span<const uint8_t> zip, const Path &destination, std::stop_token stop) {
  const auto entries = zip_entries(zip);
  const auto prefix = std::wstring(wrapper) + L"/";
  const bool wrapped = std::ranges::all_of(entries, [&](const Entry &entry) {
    return (entry.directory && entry.name == wrapper) || entry.name.starts_with(prefix);
  });
  if (!plain_update_path(destination, true) || !std::filesystem::is_empty(destination)) bad_zip();
  for (const auto &entry : entries) {
    update_cancel_point(stop);
    if (wrapped && entry.name == wrapper) continue;
    const Path relative(wrapped ? entry.name.substr(prefix.size()) : entry.name);
    auto data = zip.subspan(entry.data, entry.packed);
    Bytes inflated;
    if (entry.method == 8) {
      inflated.resize(std::max<size_t>(1, entry.expanded));
      size_t input = data.size(), output = entry.expanded;
      tinfl_decompressor stream;
      tinfl_init(&stream);
      if (tinfl_decompress(&stream, data.data(), &input, inflated.data(), inflated.data(), &output,
                          TINFL_FLAG_USING_NON_WRAPPING_OUTPUT_BUF) != TINFL_STATUS_DONE ||
          input != data.size() || output != entry.expanded) bad_zip();
      data = std::span(inflated).first(output);
    }
    if (update_crc32(data) != entry.crc) bad_zip();
    if (entry.directory) create_parents(destination, relative);
    else {
      const auto file = create_parents(destination, relative.parent_path()) / relative.filename();
      Handle handle(CreateFileW(file.c_str(), GENERIC_WRITE, 0, nullptr, CREATE_NEW, FILE_ATTRIBUTE_NORMAL, nullptr));
      DWORD written{};
      if (!handle.valid() || !WriteFile(handle, data.data(), DWORD(data.size()), &written, nullptr) ||
          written != data.size() || !FlushFileBuffers(handle)) bad_zip();
    }
  }
}

}
