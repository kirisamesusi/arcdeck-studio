#include "studio_prime.hpp"

#include <array>
#include <map>
#include <set>
#include <thread>

namespace arcdeck {
namespace {
uint8_t byte(const Json &value, uint32_t low = 0, uint32_t high = 255) {
  return uint8_t(value.integer(low, high));
}

uint8_t filter(const Json &value) {
  const auto shift = byte(value, 0, 8);
  if (shift == 1) throw std::runtime_error("PRIME 滤波档位无效");
  return shift;
}

void equal(const Json &actual, const Json &expected) {
  if (actual.dump() != expected.dump()) throw std::runtime_error("PRIME 参数读回与写入值不一致");
}

// Single-register advanced parameters. They are only read back during a save
// when they were written in this session (see PrimeControls::modified_).
struct AdvancedField {
  const char *key;
  uint8_t opcode;
  Bytes query, write_prefix;
  size_t from, size;
};

const std::array<AdvancedField, 5> &advanced_fields() {
  static const std::array<AdvancedField, 5> fields{{
    {"reportRateHz", 0x50, {}, {}, 1, 2},
    {"filterShift", 0x51, {}, {}, 1, 1},
    {"adaptive", 0x55, {0xff}, {}, 1, 1},
    {"recipe", 0x4f, {0}, {0}, 2, 1},
    {"baseTune", 0x59, {}, {}, 1, 5},
  }};
  return fields;
}

// Marks an A-zone delay the firmware cannot report and Studio did not change.
constexpr uint8_t unreadable_delay = 0xff;
}

const char *PrimeControls::persisted_name(Persisted state) {
  switch (state) {
    case Persisted::saved: return "saved";
    case Persisted::dirty: return "dirty";
    default: return "unknown";
  }
}

PrimeControls::PrimeControls(PrimeChannel &channel)
  : PrimeControls([&channel](uint8_t opcode, std::span<const uint8_t> payload) {
      return channel.exchange(opcode, payload);
    }) {}

PrimeControls::PrimeControls(Exchange exchange, std::chrono::milliseconds retry_delay)
  : exchange_(std::move(exchange)), retry_delay_(retry_delay) {}

Bytes PrimeControls::run(uint8_t opcode, std::span<const uint8_t> payload, bool allow_unsupported) {
  auto result = exchange_(opcode, payload);
  if (!result.empty() && result[0] == 0x80) {
    if (!prime_reply_complete(opcode, result)) throw std::runtime_error("PRIME 命令应答长度不匹配");
    return result;
  }
  if (!result.empty() && result[0] == 0x82) {
    if (allow_unsupported) return {};
    throw std::runtime_error("此 PRIME 固件不支持该命令");
  }
  throw std::runtime_error("PRIME 拒绝了参数");
}

Bytes PrimeControls::run(uint8_t opcode, std::initializer_list<uint8_t> payload) {
  return run(opcode, std::span(payload.begin(), payload.size()));
}

std::string PrimeControls::version() {
  if (!major_) {
    const auto reply = run(0x21);
    major_ = reply[1];
    minor_ = reply[2];
  }
  return std::to_string(major_) + "." + std::to_string(minor_);
}

Bytes PrimeControls::read_table(uint8_t opcode, bool allow_unsupported) {
  auto response = run(opcode, {}, allow_unsupported);
  if (!response.empty()) response.erase(response.begin());
  return response;
}

Bytes PrimeControls::read_acc_lut(bool allow_unsupported) {
  Bytes lut;
  for (uint8_t half = 0; half < 2; ++half) {
    const std::array payload{half};
    const auto response = run(0x57, payload, allow_unsupported && half == 0);
    if (response.empty()) return {};
    if (response[1] != half) throw std::runtime_error("PRIME ACC LUT 返回了不同分区");
    lut.insert(lut.end(), response.begin() + 2, response.end());
  }
  return lut;
}

// The eight A-zone delays as 16 little-endian bytes, or empty when the firmware
// has no 0x5B readback and Studio has not changed any delay. A delay written in
// this session is always read back (per zone through 0x5A when 0x5B omits it).
Bytes PrimeControls::read_a_delays(bool allow_unsupported) {
  const bool touched = modified_.contains("aDelay");
  const auto reply = run(0x5b, {}, allow_unsupported || touched);
  if (reply.empty() && !touched) return {};
  Bytes delays;
  for (uint8_t i = 0; i < 8; ++i) {
    const size_t offset = 1 + 2 * size_t(i);
    if (offset + 2 <= reply.size()) {
      delays.insert(delays.end(), reply.begin() + offset, reply.begin() + offset + 2);
    } else if (touched) {
      const auto single = run(0x5a, {i});
      if (single[1] != i) throw std::runtime_error("PRIME A 区延迟返回了不同分区");
      delays.insert(delays.end(), single.begin() + 2, single.begin() + 4);
    } else {
      delays.insert(delays.end(), {unreadable_delay, unreadable_delay});
    }
  }
  return delays;
}

PrimeControls::ZoneSettings PrimeControls::read_zones() {
  return {read_table(0x41), read_table(0x49), read_table(0x4a)};
}

Json PrimeControls::ZoneSettings::json(const std::string &fw, Persisted state) const {
  return Object{{"fw", fw}, {"thresholds", json_bytes(thresholds)}, {"gates", json_bytes(gates)},
    {"gains", json_bytes(gains)}, {"dirty", state == Persisted::dirty},
    {"persistedState", persisted_name(state)}};
}

Json PrimeControls::read() {
  const auto fw = version();
  return read_zones().json(fw, persisted_);
}

void PrimeControls::mark_saved() {
  persisted_ = Persisted::saved;
  modified_.clear();
}

void PrimeControls::save_and_verify(const ZoneSettings &zones) {
  struct Settings {
    ZoneSettings zones;
    uint8_t agc{};
    Bytes baseline, zone_filter, acc_lut, a_delay;
    std::map<std::string, Bytes, std::less<>> advanced;
    bool operator==(const Settings &) const = default;
  };
  // Optional tables are best-effort on the RAM snapshot unless Studio changed
  // them; once captured, the post-RELOAD readback must reproduce them exactly.
  const auto optional = [&](bool verifying, std::string_view key, auto read) -> Bytes {
    if (verifying || modified_.contains(key)) return read(false);
    try { return read(true); } catch (const std::runtime_error &) { return {}; }
  };
  const auto capture = [&](ZoneSettings zone_values, const Settings *expected) {
    const bool verifying = expected != nullptr;
    Settings settings;
    settings.zones = std::move(zone_values);
    settings.agc = run(0x4d, {0xff})[1] != 0;
    // Pre-4.2 firmware interprets a parameterless 0x4b as a write.
    if (supports(2)) {
      const auto baseline = run(0x4b);
      settings.baseline = {uint8_t(baseline[1] != 0), baseline[2]};
    }
    if (verifying ? !expected->zone_filter.empty() : supports(20))
      settings.zone_filter = optional(verifying, "zoneFilter", [&](bool allow) { return read_table(0x54, allow); });
    if (verifying ? !expected->acc_lut.empty() : supports(28))
      settings.acc_lut = optional(verifying, "accLut", [&](bool allow) { return read_acc_lut(allow); });
    if (verifying ? !expected->a_delay.empty() : supports(28) || modified_.contains("aDelay"))
      settings.a_delay = optional(verifying, "aDelay", [&](bool allow) { return read_a_delays(allow); });
    for (const auto &field : advanced_fields()) {
      if (verifying ? !expected->advanced.contains(field.key) : !modified_.contains(field.key)) continue;
      const auto reply = run(field.opcode, field.query);
      const auto first = reply.begin() + ptrdiff_t(field.from);
      settings.advanced[field.key] = Bytes(first, first + ptrdiff_t(field.size));
    }
    return settings;
  };

  const auto expected = capture(zones, nullptr);
  constexpr unsigned max_attempts = 3;
  // Until the reloaded Flash copy matches, RAM must be treated as unsaved.
  persisted_ = Persisted::dirty;
  for (unsigned attempt = 1; ; ++attempt) {
    run(0x44);
    // Reload the persisted values before comparing them with the RAM snapshot.
    run(0x45);
    const auto actual = capture(read_zones(), &expected);
    if (actual == expected) {
      mark_saved();
      return;
    }
    if (attempt == max_attempts)
      throw std::runtime_error("PRIME 保存后回读连续 3 次不一致，已停止擦写 Flash，请检查连接后重新读取参数");
    std::this_thread::sleep_for(retry_delay_);

    for (uint8_t i = 0; i < 34; ++i) {
      if (actual.zones.thresholds[i] != zones.thresholds[i])
        run(0x43, {i, zones.thresholds[i]});
      if (actual.zones.gates[i] != zones.gates[i] || actual.zones.gains[i] != zones.gains[i])
        run(0x48, {i, zones.gates[i], zones.gains[i]});
      if (!expected.zone_filter.empty() && actual.zone_filter[i] != expected.zone_filter[i])
        run(0x53, {i, expected.zone_filter[i]});
      const size_t offset = 2 * i;
      if (!expected.acc_lut.empty() && (actual.acc_lut[offset] != expected.acc_lut[offset] ||
                                       actual.acc_lut[offset + 1] != expected.acc_lut[offset + 1]))
        run(0x56, {i, expected.acc_lut[offset], expected.acc_lut[offset + 1]});
      if (i < 8 && !expected.a_delay.empty()) {
        const auto lo = expected.a_delay[offset], hi = expected.a_delay[offset + 1];
        if ((lo != unreadable_delay || hi != unreadable_delay) &&
            (actual.a_delay[offset] != lo || actual.a_delay[offset + 1] != hi))
          run(0x5a, {i, lo, hi});
      }
    }
    if (actual.agc != expected.agc) run(0x4d, {expected.agc});
    if (actual.baseline != expected.baseline) run(0x4b, expected.baseline);
    for (const auto &field : advanced_fields()) {
      const auto wanted = expected.advanced.find(field.key);
      if (wanted == expected.advanced.end() || actual.advanced.at(field.key) == wanted->second) continue;
      auto payload = field.write_prefix;
      payload.insert(payload.end(), wanted->second.begin(), wanted->second.end());
      run(field.opcode, payload);
    }
  }
}

Json PrimeControls::set_zones(const Json &edit) {
  const auto fw = version();
  struct Zone {
    uint8_t index;
    const Json &source;
  };
  std::set<uint8_t> used;
  std::vector<Zone> zones;
  for (const auto &zone : edit.get("zones").array()) {
    const auto index = byte(zone.get("index"), 0, 33);
    if (!used.insert(index).second) throw std::runtime_error("PRIME 分区重复");
    const auto &threshold = zone.get("threshold"), &gate = zone.get("gate"), &gain = zone.get("gain");
    if (gate.null() != gain.null() || (threshold.null() && gate.null()))
      throw std::runtime_error("PRIME 死区与增益必须成对设置");
    if (!threshold.null()) byte(threshold);
    if (!gate.null()) { byte(gate, 0, supports(22) ? 60 : 32); byte(gain, 10); }
    zones.push_back({index, zone});
  }
  if (zones.empty()) throw std::runtime_error("请选择要更新的 PRIME 分区");
  const bool save = edit.get("save").boolean();
  for (const auto &[index, zone] : zones) {
    if (!zone.get("threshold").null()) {
      run(0x43, {index, byte(zone.get("threshold"))});
      persisted_ = Persisted::dirty;
    }
    if (!zone.get("gate").null()) {
      run(0x48, {index, byte(zone.get("gate")), byte(zone.get("gain"))});
      persisted_ = Persisted::dirty;
    }
  }
  const auto settings = read_zones();
  auto actual = settings.json(fw, persisted_);
  for (const auto &[index, zone] : zones) {
    for (const auto key : {"threshold", "gate", "gain"})
      if (!zone.get(key).null()) equal(actual.get(std::string(key) + "s").at(index), zone.get(key));
  }
  if (save) {
    save_and_verify(settings);
    actual["dirty"] = persisted_ == Persisted::dirty;
    actual["persistedState"] = persisted_name(persisted_);
  }
  return actual;
}

Json PrimeControls::advanced() {
  const auto fw = version();
  const auto rate = run(0x50), filtering = run(0x51), adaptive = run(0x55, {0xff}), agc = run(0x4d, {0xff});
  const auto recipe = run(0x4f, {0}), baseline = run(0x4b);
  // Optional registers degrade field by field: an old or partial firmware that
  // rejects one of them must never take the other readable fields down with it.
  const auto optional = [](auto read) {
    try { return read(); } catch (const std::runtime_error &) { return decltype(read()){}; }
  };
  const auto base = optional([&] { return run(0x59, {}, true); });
  Json lut = Array{};
  Array zones, delay(8);
  if (supports(28)) {
    const auto response = optional([&] { return read_acc_lut(true); });
    if (response.size() == 68) {
      Array pairs;
      for (size_t i = 0; i < response.size(); i += 2) pairs.emplace_back(Array{response[i], response[i + 1]});
      lut = std::move(pairs);
    } else lut = Json{};
    const auto delays = optional([&] { return run(0x5b, {}, true); });
    if (!delays.empty()) delay = a_delays(delays);
  }
  if (supports(20)) {
    const auto response = optional([&] { return read_table(0x54, true); });
    if (!response.empty()) zones = json_bytes(response);
  }
  Json base_tune;
  if (!base.empty())
    base_tune = Object{{"idleDiv", le(base, 1, 2)}, {"touchDiv", le(base, 3, 2)}, {"quietPct", base[5]}};
  return Object{{"fw", fw}, {"reportRateHz", le(rate, 1, 2)}, {"filterShift", filtering[1]},
    {"adaptive", bool(adaptive[1])}, {"agc", bool(agc[1])}, {"recipe", recipe[2]},
    {"baseline", Object{{"enabled", bool(baseline[1])}, {"step", baseline[2]}}},
    {"baseTune", std::move(base_tune)},
    {"accLut", std::move(lut)}, {"aDelay", std::move(delay)}, {"zoneFilter", std::move(zones)},
    {"dirty", persisted_ == Persisted::dirty}, {"persistedState", persisted_name(persisted_)}};
}

Json PrimeControls::set_advanced(const Json &edit) {
  version();
  const auto &key = edit.get("key").string();
  const auto &value = edit.get("value");
  std::vector<std::pair<uint8_t, Bytes>> commands;
  const auto add = [&](uint8_t opcode, Bytes bytes) { commands.emplace_back(opcode, std::move(bytes)); };
  if (key == "aDelay") {
    if (!supports(28) || value.array().size() != 8) throw std::runtime_error("A 区延迟需要 4.28+ 与 8 个分区");
    for (uint8_t i = 0; i < 8; ++i) {
      if (value.at(i).null()) continue;
      Bytes payload{i};
      append_le(payload, value.at(i).integer(0, 1000), 2);
      add(0x5a, std::move(payload));
    }
  } else if (key == "accLut") {
    if (!supports(28) || value.array().size() != 34) throw std::runtime_error("ACC LUT 需要 4.28+ 与 34 个分区");
    for (uint8_t i = 0; i < 34; ++i) {
      const auto &pair = value.at(i);
      if (pair.array().size() != 2) throw std::runtime_error("ACC LUT 参数无效");
      const auto lo = byte(pair.at(0)), hi = byte(pair.at(1), lo);
      add(0x56, {i, lo, hi});
    }
  } else if (key == "zoneFilter") {
    if (!supports(20) || value.array().size() != 34) throw std::runtime_error("单区滤波需要 4.20+ 与 34 个分区");
    for (uint8_t i = 0; i < 34; ++i) add(0x53, {i, filter(value.at(i))});
  } else if (key == "filterShift") {
    add(0x51, {filter(value)});
  } else if (key == "reportRateHz") {
    const auto hz = value.integer(0, 1000);
    if (hz && hz < 60) throw std::runtime_error("PRIME 报点率须为 0 或 60～1000 Hz");
    Bytes payload;
    append_le(payload, hz, 2);
    add(0x50, std::move(payload));
  } else if (key == "recipe") {
    const auto recipe = byte(value);
    if (recipe != 19 && recipe != 35 && recipe != 21) throw std::runtime_error("PRIME 灵敏度档位无效");
    // In 2.47 the code is register 0 of bank 0, after the bank selector.
    add(0x4f, {0, recipe});
  } else if (key == "adaptive" || key == "agc") {
    add(key == "adaptive" ? 0x55 : 0x4d, {uint8_t(value.boolean())});
  } else if (key == "baseline") {
    add(0x4b, {uint8_t(value.get("enabled").boolean()), byte(value.get("step"), 1)});
  } else if (key == "baseTune") {
    Bytes payload;
    append_le(payload, value.get("idleDiv").integer(1, 9999), 2);
    append_le(payload, value.get("touchDiv").integer(1, 9999), 2);
    payload.push_back(byte(value.get("quietPct"), 0, 100));
    add(0x59, std::move(payload));
  } else throw std::runtime_error("未知的 PRIME 高级参数");
  for (const auto &[op, payload] : commands) {
    run(op, payload);
    persisted_ = Persisted::dirty;
    // Only a register the firmware accepted needs (and can get) a save readback.
    modified_.insert(key);
  }
  const auto result = advanced();
  if (key == "aDelay") {
    for (uint8_t i = 0; i < 8; ++i) if (!value.at(i).null()) {
      const auto &readback = result.get(key).at(i);
      if (!readback.null()) equal(readback, value.at(i));
      else {
        const auto reply = run(0x5a, {i});
        if (reply[1] != i) throw std::runtime_error("PRIME A 区延迟返回了不同分区");
        equal(le(reply, 2, 2), value.at(i));
      }
    }
  } else equal(result.get(key), value);
  return result;
}

Json PrimeControls::handle(std::string_view op, const Json &arg) {
  if (op == "prime-read") return read();
  if (op == "prime-zone-apply") return set_zones(arg);
  if (op == "prime-save") { version(); save_and_verify(read_zones()); return true; }
  // RELOAD copies Flash into RAM, so the two are known to match afterwards.
  if (op == "prime-reload") { run(0x45); mark_saved(); return read(); }
  // PrimeChannel::exchange routes 0x46 through stream(), which manages monitor_ and stream_.
  if (op == "prime-stream") { run(0x46, {uint8_t(arg.boolean())}); return true; }
  if (op == "prime-raw") {
    const auto raw = run(0x47);
    const auto now = std::chrono::system_clock::now().time_since_epoch();
    return Object{{"raw", json_bytes(std::span(raw).subspan(1))},
                  {"t", double(std::chrono::duration_cast<std::chrono::milliseconds>(now).count())}};
  }
  if (op == "prime-advanced-read") return advanced();
  if (op == "prime-advanced-apply") return set_advanced(arg);
  throw std::runtime_error("未知的 PRIME 操作");
}

}
