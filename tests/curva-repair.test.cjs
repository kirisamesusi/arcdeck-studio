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

test("Curva: current harness swaps only C2/E7, historical TouchSheet import stays exact", () => {
  const text = fs.readFileSync(path.join(__dirname, "../docs/reference/curva-legacy.ini"), "utf8");
  const original = defaults();
  const { config } = parseConfigFile(text, original);
  assert.deepEqual(config.map, M.CURVA_LEGACY_MAP);
  const source = fs.readFileSync(path.join(__dirname, "../firmware/src/core.c"), "utf8");
  const firmware = source.match(/curva_zero_map\[CHANNELS\]\s*=\s*\{([^}]+)\}/);
  const current = M.CURVA_ZERO_MAP;
  assert.deepEqual([config.map[17], config.map[32]], [9, 10]);
  assert.deepEqual([current[17], current[32]], [10, 9]);
  assert.deepEqual(current.flatMap((v, i) => v !== config.map[i] ? [i] : []), [17, 32]);
  assert.deepEqual(M.swapMapping(current, 17, 9), config.map);
  assert.deepEqual(firmware[1].split(",").map(Number), current);
  assert.deepEqual(defaults("arcdeck-curva-zero-v1").map, current);
  assert.deepEqual(defaults("arcdeck-prime-keys-v1").map, original.map);
  assert.equal(new Set(config.map).size, 34);
  assert.deepEqual([config.map[0], config.map[7], config.map[18]], [32, 2, 0]);
  assert.notDeepEqual(config.threshold, original.threshold);
  assert.deepEqual(original.map, Array.from({ length: 34 }, (_, i) => i));
});

test("Curva: simulator and browser report RAW on the correct physical channel", async (t) => {
  const { action, sim } = await board(t);
  const config = await action("read");
  assert.deepEqual(config.map, M.CURVA_ZERO_MAP);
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

test("Curva: 8+6 is support, not evidence of attached switches; honor manual display", async (t) => {
  const prefs = M.preferences();
  const old = { product: "Curva RP2040-Zero", psocLink: 1, inputPresenceMask: 1023 };
  assert.equal(M.inputSupportMask("curva", old), 0x3fff);
  assert.equal(M.inputSupportMask("prime-combo", old), 1023);
  assert.equal(M.inputSupportMask("curva", { ...old, product: "unknown" }), 1023);
  assert.equal(M.inputSupportMask("curva", { ...old, psocLink: 0 }), 1023);
  assert.equal(M.inputSupportMask("curva", {}), null);
  assert.equal(M.inputSupportMask("curva", { ...old, inputPresenceMask: 3 }), 3);
  assert.deepEqual(M.curvaInputSummary(0x3fff, 0, prefs), {
    count: "本次按过 0 主键 / 0 功能键", hint: "支持 8 主键 / 6 功能键，未按过的键待验证",
  });
  assert.equal(M.curvaInputSummary(0x3fff, 0x3fff, prefs).count, "本次按过 8 主键 / 6 功能键");
  const manual = { ...prefs, presenceMode: "manual", manualMask: 0x101 };
  assert.deepEqual(M.curvaInputSummary(0x3fff, 0x2000, manual), {
    count: "本次按过 0 主键 / 1 功能键", hint: "手动显示 1 主键 / 6 功能键",
  });
  assert.equal(M.presence(0x3fff, 0x2000, manual), 0x101);
  const { device } = await board(t);
  assert.equal(device.info.inputPresenceMask, 0x3fff);
  for (const backend of ["curva", "prime-keys-only", "prime-combo"]) {
    const host = Mock.create({ backend, emit() {} });
    t.after(host.dispose);
    const state = await host.handle("connect", ["MOCK1"]);
    assert.equal(state.info.inputPresenceMask, backend === "curva" ? 0x3fff : 1023);
  }
});

test("Curva: replacement mock, explicit rebuild, per-zone failure, RAM and Flash are independent", async (t) => {
  const host = Mock.create({ backend: "curva", scenario: "curva-rebuild", emit() {} });
  t.after(host.dispose);
  const state = await host.handle("connect", ["MOCK1"]);
  const action = (name, arg) => host.handle("action", [name, arg]);
  const run = (arg) => action("curva-zero-drift", arg);
  const current = () => action("curva-ito-status");
  const initial = await action("snapshot");
  assert.equal(state.capabilities.curvaRebuild, true);
  assert.equal(initial.active.filter(Boolean).length, 11);
  assert.deepEqual([initial.raw[0], initial.baseline[0], initial.buttons], [46840, 41544, 0]);
  await assert.rejects(run({ saveRef: true }), /忙碌/);
  await assert.rejects(run({ rebuild: 1 }), /参数无效/);
  host.hint("curva-buttons", 1 << 13);
  await assert.rejects(run({ rebuild: true }), /忙碌/);
  host.hint("curva-buttons", 0);
  const faultCodes = Array(34).fill(0);
  faultCodes[18] = 2;
  host.hint("curva-ito", { faultCodes });
  const failed = await run({ rebuild: true, saveRef: true });
  assert.deepEqual([failed.ok, failed.savedRef, failed.faultZones], [false, false, [18]]);
  assert.equal(failed.faultCodes[18], 2);
  assert.deepEqual(failed.oldBase, failed.newBase);
  assert.deepEqual((await current()).refBase, failed.oldBase);
  host.hint("curva-ito", { faultCodes: null });
  const ram = await run({ rebuild: true });
  assert.deepEqual([ram.ok, ram.savedRef, ram.oldBase[18], ram.newBase[18]], [true, false, 41544, 46840]);
  assert.equal((await action("snapshot")).active.some(Boolean), false);
  assert.equal((await current()).refBase[18], 41544);
  assert.match(M.curvaZeroDriftOutcome(ram, { rebuild: true }).message, /仅本次上电/);
  assert.match(M.curvaZeroDriftOutcome(ram, { rebuild: true, saveRef: true }).message, /Flash 保存失败/);
  const saved = await run({ rebuild: true, saveRef: true });
  assert.equal(saved.savedRef, true);
  assert.equal((await current()).refBase[18], 46840);
  assert.deepEqual(await action("read"), state.config);
  for (const mode of [0, 1]) {
    await action("curva-ito-mode", { mode });
    await assert.rejects(run({ rebuild: true }), /不支持重建/);
  }
});

test("Curva: no speculative rebuild on an older host/board pair", async (t) => {
  const host = Mock.create({ backend: "curva", scenario: "curva-old-fw", emit() {} });
  t.after(host.dispose);
  const state = await host.handle("connect", ["MOCK1"]);
  assert.equal(state.capabilities.curvaRebuild, false);
  await assert.rejects(host.handle("action", ["curva-zero-drift", { rebuild: true }]), /不支持重建/);
  assert.equal((await host.handle("action", ["curva-zero-drift", { saveRef: false }])).ok, true);
});

test("Curva: only qualified, floating, released optical channels hide; six function keys are fixed", () => {
  const auto = M.preferences(), manual = { ...auto, presenceMode: "manual", manualMask: 3 };
  const lab = { selected: 255, verified: 0, present: 0, floating: 255, paused: false };
  assert.equal(M.curvaVisibleKeys(255, auto, lab, 0), 0x3fff);
  assert.match(M.curvaOpticalText(lab), /无法判断接线/);
  for (let i = 0; i < 8; i++) {
    const bit = 1 << i;
    const unplugged = { ...lab, verified: bit };
    assert.equal(M.curvaVisibleKeys(255, auto, unplugged, 0), 0x3fff ^ bit);
    assert.equal(M.curvaVisibleKeys(255, auto, unplugged, bit), 0x3fff);
    assert.equal(M.curvaVisibleKeys(255, auto, null, 0), 0x3fff);
    assert.equal(M.curvaVisibleKeys(255, auto, { ...unplugged, paused: true }, 0), 0x3fff);
    assert.equal(M.curvaVisibleKeys(3, manual, unplugged, 0), 0x3f03);
    assert.equal(M.curvaVisibleKeys(0, auto, null, 0), 0x3f00);
  }
});

test("Curva: session-only optical lab, explicit consent and no legacy or PRIME probes", async (t) => {
  for (const [backend, scenario] of [["curva", "curva-old-fw"], ["curva", ""], ["prime-combo", "curva-optical"],
      ["curva", "curva-optical"]]) {
    const mock = Mock.create({ backend, scenario, emit() {} });
    t.after(mock.dispose);
    const connect = () => mock.handle("connect", ["MOCK1"]);
    const { capabilities, config } = await connect();
    const check = (arg) => mock.handle("action", ["curva-optical", arg]);
    const snapshot = () => mock.handle("action", ["snapshot"]);
    if (backend !== "curva" || scenario !== "curva-optical") {
      assert(!capabilities.curvaOpticalLab);
      await assert.rejects(check({ mask: 1, rested: true }), /不支持/);
      continue;
    }
    assert(capabilities.curvaOpticalLab);
    assert.equal((await snapshot()).curvaOptical, null);
    for (const arg of [{ mask: 1 }, { mask: 1, rested: 1 }, { mask: 3, rested: true },
        { mask: 256, rested: true }]) await assert.rejects(check(arg), /松开/);
    mock.hint("curva-buttons", 1);
    await assert.rejects(check({ mask: 1, rested: true }), /忙碌/);
    mock.hint("curva-buttons", 0);
    assert.equal((await check({ mask: 1, rested: true })).selected, 1);
    assert.equal((await check({ mask: 0 })).selected, 0);
    assert.equal((await check({ mask: 255, rested: true })).selected, 255);
    await mock.handle("disconnect", []);
    assert.deepEqual((await connect()).config, config);
    assert.equal((await snapshot()).curvaOptical, null);
  }
});

test("Curva: slow 81 us floating input cannot be called connected on a press/release alone", () => {
  const weak = { selected: 1, ready: 1, down: 1, verified: 1, present: 1, floating: 0, paused: false };
  let s = null;
  for (let n = 0; n < 64; n++) {
    s = M.curvaOpticalEvidence(s, weak);
    assert.match(M.curvaOpticalText(s), /候选/);
    assert.equal(s.restored, 0);
  }
  const open = { ...weak, present: 0, floating: 1 };
  const detached = M.curvaOpticalEvidence(s, open);
  assert.equal(detached.restored, 0);
  assert.equal(M.curvaOpticalEvidence(detached, weak).restored, 1);
  const paused = M.curvaOpticalEvidence(detached, { ...open, paused: true });
  assert.equal(M.curvaOpticalEvidence(paused, weak).restored, 0);
  const unknown = M.curvaOpticalEvidence(s, { ...open, verified: 0 });
  assert.equal(M.curvaOpticalEvidence(unknown, weak).restored, 0);
  assert.equal(M.curvaOpticalEvidence(detached, null), null);
  assert.equal(M.curvaOpticalEvidence(detached, { ...weak, selected: 255 }).restored, 0);
});
