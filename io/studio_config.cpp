#include "studio_config.hpp"

#include <algorithm>
#include <charconv>
#include <set>
#include <sstream>

namespace arcdeck {
namespace {
constexpr std::array modes{"sleep", "solid", "breathe", "gradient"};
constexpr std::array keys{"key", "role", "activeHigh", "debounceMs"};

Array values(std::span<const uint8_t> bytes, size_t start, size_t count, size_t stride) {
  Array out;
  for (size_t i = 0; i < count; ++i) out.emplace_back(le(bytes, start + i * stride, stride));
  return out;
}

void append_values(Bytes &out, const Json &data, size_t count, size_t width, uint32_t max) {
  if (data.array().size() != count) throw std::runtime_error("配置数组长度无效");
  for (const auto &item : data.array()) append_le(out, item.integer(0, max), width);
}

std::string color(std::span<const uint8_t> data) {
  const char *hex = "0123456789abcdef";
  std::string result = "#";
  for (auto b : data) { result += hex[b >> 4]; result += hex[b & 15]; }
  return result;
}

std::string section_key(std::string v) {
  for (char &c : v) if (c >= 'A' && c <= 'Z') c += 'a' - 'A';
  return v;
}

std::string trim(std::string_view value) {
  const auto start = value.find_first_not_of(" \r\n\t");
  if (start == std::string::npos) return {};
  return std::string(value.substr(start, value.find_last_not_of(" \r\n\t") - start + 1));
}

std::string name(size_t i) {
  if (i < 16) return std::string(1, i < 8 ? 'A' : 'B') + std::to_string(i % 8 + 1);
  if (i < 18) return "C" + std::to_string(i - 15);
  return std::string(1, i < 26 ? 'D' : 'E') + std::to_string((i - 18) % 8 + 1);
}

std::string key_name(size_t i) {
  return i < 8 ? "Main" + std::to_string(i + 1) : "Function" + std::to_string(i - 7);
}

unsigned scale(unsigned raw) {
  return raw == 65535 ? 0 : std::min(998u, raw * 999 / 16384) + 1;
}

Json latency(const Json &metadata) {
  const auto &value = metadata.get("latency");
  if (value.null()) return Object{{"touch", 0}, {"button", 0}};
  return Object{{"touch", value.get("touch").integer(0, 9)}, {"button", value.get("button").integer(0, 9)}};
}

Json prime_preset(const Json &config) {
  for (const auto *key : {"thresholds", "gates", "gains"}) {
    const auto &array = config.get(key).array();
    const std::string_view field(key);
    if (array.size() != 34) throw std::runtime_error("PRIME 预设必须包含 34 路参数");
    for (const auto &value : array) value.integer(field == "gains" ? 10 : 0, field == "gates" ? 60 : 255);
  }
  return Object{{"thresholds", config.get("thresholds")}, {"gates", config.get("gates")}, {"gains", config.get("gains")}};
}

std::string product(const std::string &backend) {
  if (backend == "curva") return "arcdeck-curva-v1";
  if (backend == "prime-combo" || backend == "prime-touch-only") return "arcdeck-prime-v1";
  if (backend == "prime-keys-only") return "arcdeck-prime-keys-v1";
  throw std::runtime_error("请先连接要导入或导出配置的设备");
}

using Ini = std::map<std::string, std::map<std::string, std::string>>;
Ini read_ini(std::string_view text) {
  Ini config;
  std::istringstream input{std::string(text)};
  std::string section, line;
  while (std::getline(input, line)) {
    line = trim(line);
    if (line.empty() || line[0] == ';' || line[0] == '#') continue;
    if (line.size() > 2 && line.front() == '[' && line.back() == ']') {
      section = section_key(trim(std::string_view(line).substr(1, line.size() - 2)));
      if (!config.try_emplace(section).second) throw std::runtime_error("INI 包含重复分组");
      continue;
    }
    const auto at = line.find('=');
    if (section.empty() || at == std::string::npos ||
        !config[section].try_emplace(section_key(trim(std::string_view(line).substr(0, at))),
                                     trim(std::string_view(line).substr(at + 1))).second)
      throw std::runtime_error("INI 包含无效或重复字段");
  }
  return config;
}

std::string ini_value(const Ini &ini, const char *section, const std::string &key) {
  const auto group = ini.find(section);
  if (group != ini.end()) {
    const auto value = group->second.find(section_key(key));
    if (value != group->second.end()) return value->second;
  }
  throw std::runtime_error("INI 缺少字段 " + key);
}

unsigned ini_number(const Ini &ini, const char *section, const std::string &key, unsigned min, unsigned max) {
  const auto text = ini_value(ini, section, key);
  const auto end = text.data() + text.size();
  unsigned number{};
  const auto result = std::from_chars(text.data(), end, number);
  if (result.ec != std::errc{} || result.ptr != end || number < min || number > max)
    throw std::runtime_error("INI 字段超出范围 " + key);
  return number;
}
}

Bytes encode_config(const Json &config) {
  Bytes data;
  append_values(data, config.get("threshold"), 34, 2, 65535);
  append_values(data, config.get("map"), 34, 1, 33);
  if (std::set<uint8_t>(data.begin() + 68, data.end()).size() != 34)
    throw std::runtime_error("34 路触摸映射必须各不相同");
  append_values(data, config.get("key"), 14, 1, 221);
  append_le(data, config.get("role").integer(1, 2), 1);
  append_le(data, config.get("activeHigh").integer(0, 16383), 2);
  append_le(data, config.get("debounceMs").integer(0, 20), 1);
  append_le(data, config.get("psocFormat").integer(0, 1), 1);
  return data;
}

Json decode_config(std::span<const uint8_t> data) {
  if (data.size() != 121) throw std::runtime_error("配置长度不匹配");
  Json config = Object{{"threshold", values(data, 0, 34, 2)}, {"map", values(data, 68, 34, 1)},
    {"key", values(data, 102, 14, 1)}, {"role", data[116]}, {"activeHigh", le(data, 117, 2)},
    {"debounceMs", data[119]}, {"psocFormat", data[120]}};
  static_cast<void>(encode_config(config));
  return config;
}

Json decode_snapshot(std::span<const uint8_t> bytes) {
  if (bytes.size() != 164) throw std::runtime_error("设备状态长度无效");
  const auto flags = bytes[22];
  const auto age = le(bytes, 16, 4), frames = le(bytes, 4, 4);
  Array active;
  for (size_t i = 0; i < 34; ++i) active.emplace_back(bool(bytes[159 + i / 8] & (1 << (i % 8))));
  return Object{{"uptime", le(bytes, 0, 4)}, {"frames", frames}, {"errors", le(bytes, 8, 4)},
    {"overflow", le(bytes, 12, 4)}, {"age", age}, {"buttons", le(bytes, 20, 2)},
    {"calibrated", bool(flags & 1)}, {"maintenance", bool(flags & 2)}, {"dirty", bool(flags & 4)},
    {"game", bool(flags & 8)}, {"raw", values(bytes, 23, 34, 2)}, {"baseline", values(bytes, 91, 34, 2)},
    {"active", std::move(active)}, {"psocOnline", frames > 0 && age <= 100}};
}

Json preferences(const Json &value) {
  Json result = Object{{"presenceMode", "auto"}, {"manualMask", 1023}, {"lightOnConnect", true},
    {"lightColor", "#579bff"}, {"lightBrightness", 50}, {"lightBrightnessScale", 100},
    {"lightIdleMinutes", 3}, {"lightIdleMode", "sleep"}, {"lightingConfigured", false}};
  if (value.null()) return result;
  const bool legacy_brightness =
      value.get("lightBrightnessScale").null() && !value.get("lightBrightness").null();
  for (const auto &[key, item] : value.object())
    if (result.object().contains(key)) result[key] = item;
  if (legacy_brightness) {
    const auto raw = result.get("lightBrightness").integer(0, 100);
    if (raw >= 1 && raw <= 20) result["lightBrightness"] = raw * 5;
  }
  result.get("lightBrightnessScale").integer(100, 100);
  const auto mode = result.get("presenceMode").string();
  if (mode != "auto" && mode != "manual") throw std::runtime_error("按键显示设置无效");
  result.get("manualMask").integer(0, 16383);
  result.get("lightingConfigured").boolean();
  static_cast<void>(encode_lighting(result));
  return result;
}

Bytes encode_lighting(const Json &prefs) {
  const auto &mode = prefs.get("lightIdleMode").string();
  const auto it = std::find(modes.begin(), modes.end(), mode);
  const auto &rgb = prefs.get("lightColor").string();
  if (it == modes.end() || rgb.size() != 7 || rgb[0] != '#' ||
      rgb.find_first_not_of("0123456789abcdefABCDEF", 1) != std::string::npos)
    throw std::runtime_error("灯光模式或颜色无效");
  Bytes bytes{1, uint8_t(prefs.get("lightOnConnect").boolean()), uint8_t(it - modes.begin()),
    uint8_t(prefs.get("lightBrightness").integer(0, 100)), uint8_t(prefs.get("lightIdleMinutes").integer(1, 30))};
  for (size_t i = 1; i < 7; i += 2) {
    unsigned byte{};
    std::from_chars(rgb.data() + i, rgb.data() + i + 2, byte, 16);
    bytes.push_back(uint8_t(byte));
  }
  return bytes;
}

Json decode_lighting(std::span<const uint8_t> data) {
  if (data.size() != 10 || data[0] != 1 || data[1] > 1 || data[2] > 3 ||
      data[3] > 100 || data[4] < 1 || data[4] > 30 ||
      data[8] > 3 || data[9] > 1)
    throw std::runtime_error("设备灯光策略格式无效");
  return Object{{"supported", true}, {"lightOnConnect", bool(data[1])}, {"lightIdleMode", modes[data[2]]},
    {"lightBrightness", data[3]}, {"lightIdleMinutes", data[4]}, {"lightColor", color(data.subspan(5, 3))},
    {"state", data[8]}, {"dirty", bool(data[9])}};
}

std::string serialize_config(const Json &config, const Json &metadata, const std::string &format,
                             const std::string &backend) {
  const auto target = product(backend);
  Json doc = Object{{"schema", 1}, {"product", target}};
  if (target == "arcdeck-prime-v1" && format == "prime-json") {
    doc["prime"] = prime_preset(config);
    return doc.dump() + "\n";
  }
  if (backend == "prime-keys-only" && format == "keys-json") {
    static_cast<void>(encode_config(config));
    Object selected;
    for (auto key : keys) selected[key] = config.get(key);
    doc["keys"] = std::move(selected);
    return doc.dump() + "\n";
  }
  if (backend != "curva") throw std::runtime_error("配置文件格式与当前硬件不匹配");
  const auto data = encode_config(config);
  const auto delay = latency(metadata);
  if (format == "json") {
    doc["config"] = config;
    doc["legacy"] = Object{{"latency", delay}};
    return doc.dump() + "\n";
  }
  const bool legacy = format == "legacy-ini";
  if (!legacy && format != "ini") throw std::runtime_error("配置文件格式无效");
  std::ostringstream out;
  out << "[Curva Settings]\r\nVersion=" << (legacy ? "v0.8b" : "1") << "\r\n\r\n[Thresholds]\r\n";
  for (size_t i = 0; i < 34; ++i) {
    const auto raw = le(data, 2 * i, 2);
    if (legacy && raw == 65535) throw std::runtime_error("旧版 INI 无法保存停用分区");
    out << name(i) << '=' << scale(raw) << "\r\n";
  }
  out << "\r\n[TouchSheet]\r\n";
  for (uint8_t i = 0; i < 34; ++i)
    out << "Channel" << unsigned(i) << '=' << name(std::find(data.begin() + 68, data.begin() + 102, i) - (data.begin() + 68)) << "\r\n";
  out << "\r\n[Latency]\r\nTouchLatency=" << delay.get("touch").integer()
      << "\r\nButtonLatency=" << delay.get("button").integer() << "\r\n";
  if (!legacy) {
    out << "\r\n[ArcDeck Studio]\r\nSchema=1\r\nProduct=" << target << "\r\n\r\n[RawThresholds]\r\n";
    for (size_t i = 0; i < 34; ++i) out << name(i) << '=' << le(data, 2 * i, 2) << "\r\n";
    out << "\r\n[Device]\r\nRole=" << unsigned(data[116]) << "\r\nActiveHigh=" << le(data, 117, 2)
        << "\r\nDebounceMs=" << unsigned(data[119]) << "\r\nPsocFormat=" << unsigned(data[120]) << "\r\n\r\n[Keys]\r\n";
    for (size_t i = 0; i < 14; ++i) out << key_name(i) << '=' << unsigned(data[102 + i]) << "\r\n";
  }
  return out.str();
}

Json parse_config(std::string_view source, const Json &base, const std::string &backend) {
  const auto target = product(backend);
  if (source.starts_with("\xef\xbb\xbf")) source.remove_prefix(3);
  const auto text = trim(source);
  if (text.starts_with('{')) {
    const auto doc = Json::parse(text);
    if (doc.get("schema").integer() != 1 || doc.get("product").string() != target)
      throw std::runtime_error("配置文件版本或型号与当前硬件不符");
    if (target == "arcdeck-prime-v1")
      return Object{{"prime", prime_preset(doc.get("prime"))}, {"format", "prime-json"}, {"note", "PRIME 预设已载入"}};
    if (backend == "prime-keys-only") {
      auto next = base;
      for (auto key : keys) next[key] = doc.get("keys").get(key);
      static_cast<void>(encode_config(next));
      return Object{{"config", std::move(next)}, {"format", "keys-json"}, {"note", "按键配置已载入"}};
    }
    const auto config = doc.get("config");
    static_cast<void>(encode_config(config));
    return Object{{"config", config}, {"metadata", Object{{"latency", latency(doc.get("legacy"))}}},
                  {"format", "json"}, {"note", "完整配置已载入"}};
  }
  if (backend != "curva") throw std::runtime_error("当前硬件只支持 ArcDeck JSON 配置");
  const auto ini = read_ini(text);
  const bool full = ini.contains("arcdeck studio");
  if (full && (ini_value(ini, "arcdeck studio", "product") != target ||
               ini_number(ini, "arcdeck studio", "schema", 1, 1) != 1))
    throw std::runtime_error("INI 型号或版本不匹配");
  if (!full && (ini.contains("rawthresholds") || ini.contains("device") || ini.contains("keys")))
    throw std::runtime_error("INI 扩展参数缺少 ArcDeck Studio 型号和版本标记");
  for (const auto *section : {"thresholds", "touchsheet"})
    if (!ini.contains(section) || ini.at(section).size() != 34)
      throw std::runtime_error("INI 必须包含完整的 34 路 Thresholds 和 TouchSheet");
  Json config = base;
  Array threshold, mapping(34);
  for (size_t i = 0; i < 34; ++i) {
    const auto zone = name(i);
    const auto display = ini_number(ini, "thresholds", zone, full ? 0 : 1, 999);
    const auto raw = full ? ini_number(ini, "rawthresholds", zone, 0, 65535)
                         : display == 1 ? 16 : ((display - 1) * 16384 + 998) / 999;
    if (full && scale(raw) != display) throw std::runtime_error("INI 原始阈值与显示值不一致");
    threshold.emplace_back(raw);
    const auto channel = section_key(ini_value(ini, "touchsheet", "Channel" + std::to_string(i)));
    for (size_t j = 0; j < 34; ++j)
      if (channel == section_key(name(j)) && mapping[j].null()) mapping[j] = i;
  }
  config["threshold"] = std::move(threshold);
  config["map"] = std::move(mapping);
  if (full) {
    if (ini.at("rawthresholds").size() != 34 || !ini.contains("keys") || ini.at("keys").size() != 14)
      throw std::runtime_error("INI 缺少完整原始阈值或按键参数");
    Array key;
    for (size_t i = 0; i < 14; ++i) key.emplace_back(ini_number(ini, "keys", key_name(i), 0, 221));
    config["key"] = std::move(key);
    config["role"] = ini_number(ini, "device", "role", 1, 2);
    config["activeHigh"] = ini_number(ini, "device", "activeHigh", 0, 16383);
    config["debounceMs"] = ini_number(ini, "device", "debounceMs", 0, 20);
    config["psocFormat"] = ini_number(ini, "device", "psocFormat", 0, 1);
  }
  static_cast<void>(encode_config(config));
  Json meta = Object{{"latency", ini.contains("latency")
    ? Json(Object{{"touch", ini_number(ini, "latency", "TouchLatency", 0, 9)},
                  {"button", ini_number(ini, "latency", "ButtonLatency", 0, 9)}})
    : latency({})}};
  return Object{{"config", std::move(config)}, {"format", full ? "ini" : "legacy-ini"},
                {"metadata", std::move(meta)}, {"note", "已载入配置，应用参数后生效"}};
}

}
