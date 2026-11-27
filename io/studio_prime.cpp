#include "studio_prime.hpp"

#include <chrono>
#include <set>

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
}

Bytes PrimeControls::run(uint8_t opcode, std::span<const uint8_t> payload) {
  auto result = channel_.exchange(opcode, payload);
  if (result.empty() || result[0] != 0x80)
    throw std::runtime_error(result.size() && result[0] == 0x82
      ? "此 PRIME 固件不支持该命令" : "PRIME 拒绝了参数");
  return result;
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

Json PrimeControls::read() {
  const auto fw = version();
  const auto thresholds = run(0x41), gates = run(0x49), gains = run(0x4a);
  return Object{{"fw", fw}, {"thresholds", json_bytes(std::span(thresholds).subspan(1))},
    {"gates", json_bytes(std::span(gates).subspan(1))}, {"gains", json_bytes(std::span(gains).subspan(1))},
    {"dirty", dirty_}};
}

Json PrimeControls::set_zones(const Json &edit) {
  version();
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
    dirty_ = true;
    if (!zone.get("threshold").null()) run(0x43, {index, byte(zone.get("threshold"))});
    if (!zone.get("gate").null()) run(0x48, {index, byte(zone.get("gate")), byte(zone.get("gain"))});
  }
  auto actual = read();
  for (const auto &[index, zone] : zones) {
    for (const auto key : {"threshold", "gate", "gain"})
      if (!zone.get(key).null()) equal(actual.get(std::string(key) + "s").at(index), zone.get(key));
  }
  if (save) {
    run(0x44);
    actual["dirty"] = dirty_ = false;
  }
  return actual;
}

Json PrimeControls::advanced() {
  const auto fw = version();
  const auto rate = run(0x50), filtering = run(0x51), adaptive = run(0x55, {0xff}), agc = run(0x4d, {0xff});
  const auto recipe = run(0x4f, {0}), baseline = run(0x4b), base = run(0x59);
  Array lut, zones, delay(8);
  if (supports(28)) {
    for (uint8_t half = 0; half < 2; ++half) {
      const auto response = run(0x57, {half});
      if (response[1] != half) throw std::runtime_error("PRIME ACC LUT 返回了不同分区");
      for (size_t i = 2; i < response.size(); i += 2) lut.emplace_back(Array{response[i], response[i + 1]});
    }
    delay = a_delays(run(0x5b));
  }
  if (supports(20)) {
    const auto response = run(0x54);
    zones = json_bytes(std::span(response).subspan(1));
  }
  return Object{{"fw", fw}, {"reportRateHz", le(rate, 1, 2)}, {"filterShift", filtering[1]},
    {"adaptive", bool(adaptive[1])}, {"agc", bool(agc[1])}, {"recipe", recipe[2]},
    {"baseline", Object{{"enabled", bool(baseline[1])}, {"step", baseline[2]}}},
    {"baseTune", Object{{"idleDiv", le(base, 1, 2)}, {"touchDiv", le(base, 3, 2)}, {"quietPct", base[5]}}},
    {"accLut", std::move(lut)}, {"aDelay", std::move(delay)}, {"zoneFilter", std::move(zones)}};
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
    dirty_ = true;
    run(op, payload);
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
  if (op == "prime-save") { run(0x44); dirty_ = false; return true; }
  if (op == "prime-reload") { run(0x45); dirty_ = false; return read(); }
  if (op == "prime-stream") { channel_.stream(arg.boolean()); return true; }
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
