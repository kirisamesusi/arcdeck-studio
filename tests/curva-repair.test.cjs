"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const M = require("../desktop/src/ui-model.js");
const { parseConfigFile } = require("../desktop/src/config-file.cjs");
const { Device } = require("../desktop/src/device.cjs");
const Mock = require("../desktop/src/mock-host.js");
const { defaults, decodeSnapshot } = require("../desktop/src/protocol.cjs");

async function board(t) {
  const device = new Device();
  t.after(() => device.disconnect());
  await device.connect("SIMULATOR");
  return { device, action: device.action.bind(device), sim: device.transport };
}

test("Curva: firmware default and preset invert TouchSheet exactly, full import still imports thresholds", () => {
  const text = fs.readFileSync(path.join(__dirname, "../docs/reference/curva-legacy.ini"), "utf8");
  const original = defaults();
  const { config } = parseConfigFile(text, original);
  assert.deepEqual(config.map, M.CURVA_LEGACY_MAP);
  const source = fs.readFileSync(path.join(__dirname, "../firmware/src/core.c"), "utf8");
  const firmware = source.match(/curva_zero_map\[CHANNELS\]\s*=\s*\{([^}]+)\}/);
  assert.deepEqual(firmware[1].split(",").map(Number), config.map);
  assert.deepEqual(defaults("arcdeck-curva-zero-v1").map, config.map);
  assert.deepEqual(defaults("arcdeck-prime-keys-v1").map, original.map);
  assert.equal(new Set(config.map).size, 34);
  assert.deepEqual([config.map[0], config.map[7], config.map[18]], [32, 2, 0]);
  assert.notDeepEqual(config.threshold, original.threshold);
  assert.deepEqual(original.map, Array.from({ length: 34 }, (_, i) => i));
});

test("Curva: simulator and browser report RAW on the correct physical channel", async (t) => {
  const { action, sim } = await board(t);
  const config = await action("read");
  assert.deepEqual(config.map, M.CURVA_LEGACY_MAP);
  assert.deepEqual(sim.saved.map, config.map);
  function check(frame, map) {
    const zone = frame.active.indexOf(true);
    assert.notEqual(zone, -1);
    const physical = frame.raw.findIndex((raw, i) => raw - frame.baseline[i] > 2000);
    assert.equal(physical, map[zone]);
  }
  check(await action("snapshot"), config.map);
  const host = Mock.create({ backend: "curva", emit() {} });
  t.after(host.dispose);
  const connect = () => host.handle("connect", ["MOCK1"]);
  assert.deepEqual((await connect()).config.map, config.map);
  check(await host.handle("action", ["snapshot"]), config.map);
  for (const map of [defaults().map, defaults().map.reverse()]) {
    await host.handle("action", ["apply", { ...config, map }]);
    await host.handle("action", ["save"]);
    await host.handle("disconnect", []);
    assert.deepEqual((await connect()).config.map, map);
    check(await host.handle("action", ["snapshot"]), map);
  }
});

test("Curva: legacy and Prime mock connections retain their own defaults", async (t) => {
  for (const backend of ["curva", "prime-combo", "prime-keys-only"]) {
    const scenario = backend === "curva" ? "curva-old-fw" : "";
    const host = Mock.create({ backend, scenario, emit() {} });
    t.after(host.dispose);
    const state = await host.handle("connect", ["MOCK1"]);
    assert.deepEqual(state.config.map, defaults().map, backend);
  }
});

test("Curva: no fake 999 with empty or partial baseline; true saturation still displays", () => {
  const s = { calibrated: false, raw: [49000, 65535, 48000], baseline: [0, 14000, 65535] };
  assert.equal(M.curvaSnapshotDelta(s, 1), null);
  s.calibrated = true;
  for (const i of [0, 2, 3, undefined]) assert.equal(M.curvaSnapshotDelta(s, i), null);
  assert.equal(M.curvaDeltaDisplay(M.curvaSnapshotDelta(s, 1)), 999);
  s.baseline[0] = 47000;
  assert.equal(M.curvaSnapshotDelta(s, 0), 2000);
});

test("Curva: independent link dirty flag needs a capability bit, including legacy snapshots", () => {
  const b = Buffer.alloc(164);
  for (const [flags, linkDirty] of [[0, null], [16, null], [36, false], [48, true]]) {
    b[22] = flags;
    const s = decodeSnapshot(b);
    assert.equal(s.linkDirty, linkDirty);
    assert.equal(s.dirty, !!(flags & 4));
  }
});

test("Curva: update both settings, read back both, preserve custom RAM and Flash fields", async (t) => {
  const { action, sim } = await board(t);
  const before = await action("read");
  before.map = [...M.CURVA_LEGACY_MAP];
  before.threshold[0] = 1723;
  await action("apply", before);
  await action("save");
  const expected = { ...before, psocFormat: 1 };
  for (const baud of [222222, 230400]) {
    const result = await M.saveCurvaReceive(action, 1, baud);
    assert.deepEqual(result.config, expected);
    assert.deepEqual(sim.saved, expected);
    assert.equal(result.baud, baud);
    assert.equal(sim.savedPsocBaud, baud);
    assert.equal(result.state.dirty, false);
    assert.equal(result.state.linkDirty, false);
    assert.equal(sim.maintenance, false);
  }
});

test("Curva: no main config write on rate-only save; old firmware dirty status remains unknown", async (t) => {
  const { action } = await board(t);
  const legacy = async (name, arg) => {
    assert.ok(!["apply", "save"].includes(name));
    const result = await action(name, arg);
    if (name === "snapshot") result.linkDirty = null;
    return result;
  };
  const result = await M.saveCurvaReceive(legacy, 0, 222222);
  assert.equal(result.state.linkDirty, null);
  assert.equal(result.baud, 222222);
});

test("Curva: busy, bad selector, dirty RAM and missing capability never write", async (t) => {
  const { action, sim, device } = await board(t);
  const before = structuredClone(sim.saved);
  const readOnly = async (name, arg) => {
    assert.ok(["read", "psoc-link-read", "snapshot"].includes(name));
    return action(name, arg);
  };
  await assert.rejects(M.saveCurvaReceive(readOnly, 1, 22222), /无效/);
  await assert.rejects(M.saveCurvaReceive(async (name) => {
    const value = await readOnly(name);
    if (name === "snapshot") value.game = true;
    return value;
  }, 1, 222222), /游戏会话/);
  await action("apply", { ...before, debounceMs: 19 });
  await assert.rejects(M.saveCurvaReceive(readOnly, 1, 222222), /未保存/);
  device.info.psocLink = 0;
  await assert.rejects(M.saveCurvaReceive(readOnly, 1, 222222), /无法核对/);
  assert.deepEqual(sim.saved, before);
  assert.equal(sim.config.debounceMs, 19);
  assert.equal(sim.dirty, true);
});

test("Curva: non-format read-back mismatch is rejected BEFORE saving", async (t) => {
  const { action, sim } = await board(t);
  const before = structuredClone(sim.saved);
  await assert.rejects(M.saveCurvaReceive(async (name, arg) => {
    const result = await action(name, arg);
    if (name === "apply") result.threshold[0]++;
    return result;
  }, 1, 222222), /主配置读回不一致/);
  assert.deepEqual(sim.saved, before);
  assert.equal(sim.dirty, true);
  assert.equal((await action("psoc-link-read")).baud, 230400);
});

test("Curva: format save failure leaves rate untouched; rate save failure reports partial success", async (t) => {
  const { action, device, sim } = await board(t);
  const request = device.request.bind(device);
  let fail = 6;
  device.request = async (cmd, ...args) => {
    if (cmd === fail) throw Error("Flash 故障");
    return request(cmd, ...args);
  };
  await assert.rejects(M.saveCurvaReceive(action, 1, 222222), /格式已应用但保存未确认，速率未写入/);
  assert.equal(sim.saved.psocFormat, 0);
  assert.equal((await action("psoc-link-read")).baud, 230400);
  assert.equal(sim.maintenance, false);
  fail = 16;
  await action("apply", sim.saved);
  await action("save");
  await assert.rejects(M.saveCurvaReceive(action, 1, 222222), /格式已保存，速率保存未确认/);
  assert.equal(sim.saved.psocFormat, 1);
  assert.equal((await action("snapshot")).linkDirty, true);
  assert.equal(sim.maintenance, false);
  fail = null;
  assert.equal((await M.saveCurvaReceive(action, 1, 222222)).state.linkDirty, false);
});

test("Curva: stale final read-back or dirty flag after both ACKs cannot report success", async (t) => {
  const { action } = await board(t);
  for (const field of ["baud", "dirty", "linkDirty"]) {
    let committed = false;
    await assert.rejects(M.saveCurvaReceive(async (name, arg) => {
      const result = await action(name, arg);
      if (name === "psoc-link-apply") committed = true;
      if (committed && name === "psoc-link-read" && field === "baud") result.baud = 230400;
      if (committed && name === "snapshot" && field !== "baud") result[field] = true;
      return result;
    }, 1, 222222), /最终核对失败/);
  }
});
