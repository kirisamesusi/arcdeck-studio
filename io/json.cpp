#include "json.hpp"
#include "device_io.hpp"

#include <charconv>
#include <cmath>
#include <type_traits>

namespace arcdeck {
namespace {
[[noreturn]] void invalid() { throw std::runtime_error("JSON 参数无效"); }

template<class T>
const T &as(const Json &json) {
  if (const auto *value = std::get_if<T>(&json.value)) return *value;
  invalid();
}

class Parser {
  std::string_view text_;
  size_t pos_{};

  char peek() const { return pos_ < text_.size() ? text_[pos_] : '\0'; }
  char next() { if (pos_ == text_.size()) invalid(); return text_[pos_++]; }
  bool take(char c) { if (peek() != c) return false; ++pos_; return true; }
  void require(char c) { if (!take(c)) invalid(); }
  void spaces() {
    while (peek() == ' ' || peek() == '\r' || peek() == '\n' || peek() == '\t') ++pos_;
  }
  void literal(std::string_view word) {
    if (!text_.substr(pos_).starts_with(word)) invalid();
    pos_ += word.size();
  }
  wchar_t hex4() {
    if (text_.size() - pos_ < 4) invalid();
    unsigned value{};
    const auto end = text_.data() + pos_ + 4;
    const auto result = std::from_chars(text_.data() + pos_, end, value, 16);
    if (result.ec != std::errc{} || result.ptr != end) invalid();
    pos_ += 4;
    return wchar_t(value);
  }
  // Copies one well-formed UTF-8 sequence starting with `lead` (>= 0x80):
  // stray continuation bytes, overlong forms, UTF-16 surrogates and code
  // points above U+10FFFF are parse errors, so no invalid UTF-8 ever reaches
  // a Json string (and from there the WebView2 UTF-16 conversion).
  void utf8_sequence(std::string &result, unsigned char lead) {
    unsigned extra{};
    uint32_t point{};
    if (lead >= 0xc2 && lead <= 0xdf) { extra = 1; point = lead & 0x1fu; }
    else if (lead >= 0xe0 && lead <= 0xef) { extra = 2; point = lead & 0x0fu; }
    else if (lead >= 0xf0 && lead <= 0xf4) { extra = 3; point = lead & 0x07u; }
    else invalid();
    result += char(lead);
    for (unsigned i = 0; i < extra; ++i) {
      const auto c = static_cast<unsigned char>(next());
      if ((c & 0xc0) != 0x80) invalid();
      point = (point << 6) | (c & 0x3fu);
      result += char(c);
    }
    if ((extra == 2 && point < 0x800) || (extra == 3 && (point < 0x10000 || point > 0x10ffff)) ||
        (point >= 0xd800 && point <= 0xdfff))
      invalid();
  }
  std::string string() {
    require('"');
    std::string result;
    for (char c; (c = next()) != '"';) {
      if (static_cast<unsigned char>(c) < 32) invalid();
      if (static_cast<unsigned char>(c) >= 0x80) { utf8_sequence(result, static_cast<unsigned char>(c)); continue; }
      if (c != '\\') { result += c; continue; }
      c = next();
      switch (c) {
        case '"': case '\\': case '/': result += c; break;
        case 'b': result += '\b'; break;
        case 'f': result += '\f'; break;
        case 'n': result += '\n'; break;
        case 'r': result += '\r'; break;
        case 't': result += '\t'; break;
        case 'u': {
          std::wstring units(1, hex4());
          if (units[0] >= 0xd800 && units[0] <= 0xdbff) {
            literal("\\u");
            units += hex4();
          }
          result += utf8(units);
          break;
        }
        default: invalid();
      }
    }
    return result;
  }
  void digits() {
    const auto start = pos_;
    while (peek() >= '0' && peek() <= '9') ++pos_;
    if (start == pos_) invalid();
  }
  Json number() {
    const auto start = pos_;
    take('-');
    if (!take('0')) digits();
    if (take('.')) digits();
    if (take('e') || take('E')) {
      if (!take('+')) take('-');
      digits();
    }
    double value{};
    const auto end = text_.data() + pos_;
    const auto result = std::from_chars(text_.data() + start, end, value);
    if (result.ec != std::errc{} || result.ptr != end || !std::isfinite(value)) invalid();
    return value;
  }
  Json read(unsigned depth) {
    if (depth > 32) invalid();
    spaces();
    switch (peek()) {
      case 'n': literal("null"); return {};
      case 't': literal("true"); return true;
      case 'f': literal("false"); return false;
      case '"': return string();
      case '[': {
        ++pos_; spaces();
        Array items;
        if (!take(']')) {
          do { items.push_back(read(depth + 1)); spaces(); } while (take(','));
          require(']');
        }
        return items;
      }
      case '{': {
        ++pos_; spaces();
        Object fields;
        if (!take('}')) {
          do {
            spaces();
            auto key = string();
            spaces(); require(':');
            if (!fields.emplace(std::move(key), read(depth + 1)).second) invalid();
            spaces();
          } while (take(','));
          require('}');
        }
        return fields;
      }
      default: return number();
    }
  }
public:
  explicit Parser(std::string_view text) : text_(text) {}
  Json parse() {
    auto result = read(0);
    spaces();
    if (pos_ != text_.size()) invalid();
    return result;
  }
};

void quote(std::string &out, std::string_view value) {
  constexpr char hex[] = "0123456789abcdef";
  out += '"';
  for (unsigned char c : value) {
    if (c == '"' || c == '\\') { out += '\\'; out += char(c); }
    else if (c < 32) { out += "\\u00"; out += hex[c >> 4]; out += hex[c & 15]; }
    else out += char(c);
  }
  out += '"';
}

void encode(std::string &out, const Json &json) {
  std::visit([&]<class T>(const T &item) {
    if constexpr (std::is_same_v<T, std::nullptr_t>) out += "null";
    else if constexpr (std::is_same_v<T, bool>) out += item ? "true" : "false";
    else if constexpr (std::is_same_v<T, double>) {
      char buffer[64];
      const auto result = std::to_chars(buffer, buffer + sizeof buffer, item);
      if (result.ec != std::errc{} || !std::isfinite(item)) invalid();
      out.append(buffer, result.ptr);
    } else if constexpr (std::is_same_v<T, std::string>) quote(out, item);
    else {
      constexpr bool array = std::is_same_v<T, Array>;
      out += array ? '[' : '{';
      bool first = true;
      for (const auto &member : item) {
        if (!first) out += ',';
        first = false;
        if constexpr (array) encode(out, member);
        else { quote(out, member.first); out += ':'; encode(out, member.second); }
      }
      out += array ? ']' : '}';
    }
  }, json.value);
}
}

const Array &Json::array() const { return as<Array>(*this); }
const Object &Json::object() const { return as<Object>(*this); }
const std::string &Json::string() const { return as<std::string>(*this); }
bool Json::boolean() const { return as<bool>(*this); }
double Json::number() const { return as<double>(*this); }
uint32_t Json::integer(uint32_t min, uint32_t max) const {
  const auto n = number();
  if (!(n >= min && n <= max) || std::trunc(n) != n) invalid();
  return uint32_t(n);
}
const Json &Json::get(std::string_view key) const {
  static const Json empty;
  if (const auto *obj = std::get_if<Object>(&value)) {
    const auto it = obj->find(key);
    if (it != obj->end()) return it->second;
  }
  return empty;
}
const Json &Json::at(size_t index) const {
  static const Json empty;
  const auto &items = array();
  return index < items.size() ? items[index] : empty;
}
std::string Json::dump() const {
  std::string out;
  encode(out, *this);
  return out;
}
Json Json::parse(std::string_view text) {
  if (text.starts_with("\xef\xbb\xbf")) text.remove_prefix(3);
  return Parser(text).parse();
}

}
