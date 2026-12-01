"use strict";
// Track 2 audit regressions (F2, F5, F6, F7, F9, F17, F18, F19, F20):
// models, wire codecs and flash validation.
const test = require("node:test");
const assert = require("node:assert/strict");
const Deck = require("../desktop/src/deck-model.js");
const M = require("../desktop/src/ui-model.js");
const P = require("../desktop/src/prime-model.js");
const C = require("../desktop/src/color-model.js");
const Caps = require("../desktop/src/capabilities.js");
const { encodeLighting, decodeLighting } = require("../desktop/src/lighting-wire.cjs");
const { Parser, encode, defaults } = require("../desktop/src/protocol.cjs");
const { encodeNfcStatus, decodeNfcStatus } = require("../desktop/src/nfc-wire.cjs");
const {
  parseConfigFile,
  serializeConfigFile,
  PRODUCT,
  PRIME_PRODUCT,
} = require("../desktop/src/config-file.cjs");
const {
  installedTargetKind,
  encodeMeta,
  INSTALLED_READ,
  TARGET_KIND,
  CAP,
} = require("../desktop/src/uf2.cjs");

const fast = { setTimeout: (fn) => setImmediate(fn) };

// ---- F2 / F19: role switch & probing ----
const board = (n, extra = {}) => ({
  path: "COM" + (10 + n),
  serial: String(n).repeat(16),
  role: 1,
  declaresPrime: false,
  pinned: false,
  ...extra,
});
// Minimal Transport; `hooks[op]` runs after the op has been recorded.
function roleApi(list, { hooks = {}, info } = {}) {
  const boards = list.map((b) => ({ ...b })), // device side; callers' objects stay untouched
    calls = [];
  let config = null,
    current = null;
  return {
    calls,
    capabilities: { roleRestart: false, rolePreflight: !!hooks.preflight },
    on: () => () => {},
    async call(op, ...args) {
      calls.push([op, ...args]);
      let result;
      switch (op) {
        case "inventory":
          result = { boards: boards.map((b) => ({ ...b })), primes: [] };
          break;
        case "migrate-binding":
          result = args[0]?.check ? { ok: true } : true;
          if (args[0]?.check) hooks.preflight?.();
          break;
        case "connect": {
          current = boards.find((x) => x.path === args[0]);
          config = { role: current.role };
          result = { info: info === undefined ? { serial: current.serial } : info };
          break;
        }
        case "disconnect":
          result = true;
          break;
        case "action":
          if (args[0] === "read") result = { ...config };
          else if (args[0] === "apply") result = config = { ...args[1] };
          else if (args[0] === "save") {
            current.role = config.role;
            result = true;
          }
          break;
      }
      hooks[op === "action" ? "action:" + args[0] : op]?.();
      return result;
    },
  };
}
const wrote = (api) =>
  api.calls.some((c) => c[0] === "action" && ["apply", "save"].includes(c[1]));

test("F2: closing the wizard during inventory / preflight / connect / read never writes flash", async () => {
  for (const stage of ["inventory", "preflight", "connect", "action:read"]) {
    let cancel = false;
    const boards = [board(1), board(2)];
    const api = roleApi(boards, { hooks: { [stage]: () => (cancel = true), preflight: stage === "preflight" ? () => (cancel = true) : () => {} } });
    await assert.rejects(
      Deck.switchRole(api, boards[1], 2, { timers: fast, cancelled: () => cancel }),
      /已取消角色切换/,
      stage,
    );
    assert.ok(!wrote(api), stage + ": apply/save must not run");
    if (api.calls.some((c) => c[0] === "connect"))
      assert.equal(api.calls.at(-1)[0], "disconnect", stage + ": connection released");
  }
  // Without cancellation the same flow completes.
  const boards = [board(1), board(2)];
  const ok = roleApi(boards);
  const result = await Deck.switchRole(ok, boards[1], 2, { timers: fast, waitMs: 3000 });
  assert.equal(result.board.role, 2);
});

test("F19: sameSerial — case-insensitive, never matches empty serials", async () => {
  const a = board(1, { serial: "ABCDEF0123456789" }),
    b = board(2);
  // The same board listed with a lowercase serial is not an occupant of 2P.
  assert.equal(
    Deck.roleSwitchBlocker({ boards: [{ ...a, role: 2, path: "COM99", serial: a.serial.toLowerCase() }] }, a, 2),
    "",
  );
  // Two serial-less boards are different boards: the occupant blocks.
  const x = board(3, { serial: "" }),
    y = board(4, { serial: "", role: 2 });
  assert.match(Deck.roleSwitchBlocker({ boards: [x, y] }, x, 2), /2P 已有手台在线/);
  // A serial-less board cannot be re-identified after re-enumeration.
  await assert.rejects(Deck.switchRole(roleApi([x]), x, 2, { timers: fast }), /没有序列号/);
  // Connection info without serial (or a different one) never passes.
  for (const info of [{}, null, { serial: "" }, { serial: "F".repeat(16) }]) {
    const boards = [a, b];
    const api = roleApi(boards, { info });
    await assert.rejects(Deck.switchRole(api, b, 2, { timers: fast }), /序列号不一致/);
    assert.ok(!wrote(api));
  }
  // Lowercase info serial matches.
  const boards = [a, b];
  const lower = roleApi(boards, { info: { serial: a.serial.toLowerCase() } });
  assert.equal((await Deck.switchRole(lower, a, 2, { timers: fast, waitMs: 3000 })).board.role, 2);
});

test("F19: probe ignores frames that arrive while opening and a cancelled hit", async () => {
  const listeners = new Set();
  const a = board(1),
    b = board(2);
  let cancel = false;
  const api = (mode) => ({
    on(_name, fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    async call(op, path) {
      if (op === "connect" && mode === "stale" && path === a.path)
        listeners.forEach((fn) => fn({ buttons: 1 })); // previous board's tail
      if (op === "connect" && mode === "cancel" && path === b.path)
        setImmediate(() => {
          listeners.forEach((fn) => fn({ buttons: 1 }));
          cancel = true;
        });
      return true;
    },
  });
  assert.equal(await Deck.identifyBoard(api("stale"), [a], { timers: fast, rounds: 1, listenMs: 300 }), null);
  assert.equal(
    await Deck.identifyBoard(api("cancel"), [b], { timers: fast, rounds: 1, cancelled: () => cancel }),
    null,
  );
  cancel = false;
  // A genuine press after opening is still found.
  const live = {
    on: api().on,
    async call(op) {
      if (op === "connect") setImmediate(() => listeners.forEach((fn) => fn({ buttons: 1 })));
      return true;
    },
  };
  assert.equal(await Deck.identifyBoard(live, [a], { timers: fast, rounds: 1 }), a);
});

// ---- F5: lighting brightness round-trip ----
test("F5: decoded 1..20 % brightness re-encodes unchanged; legacy prefs still migrate", () => {
  for (const pct of [1, 3, 4, 10, 20, 21, 100]) {
    const bytes = Buffer.from([1, 1, 2, pct, 3, 0x57, 0x9b, 0xff, 0, 0]);
    const decoded = decodeLighting(bytes);
    assert.equal(decoded.lightBrightnessScale, 100);
    assert.equal(encodeLighting(decoded)[3], pct);
    // device.cjs read-back check: encode({ ...arg, ...actual }) === payload
    const arg = { ...M.preferences(), lightIdleMode: "breathe", lightBrightness: pct };
    assert.ok(encodeLighting({ ...arg, ...decoded }).equals(encodeLighting(arg)));
  }
  // Old persisted preference files (no scale, 1..20 steps) are still ×5.
  assert.equal(M.validatePreferences({ lightBrightness: 10 }).lightBrightness, 50);
});

// ---- F6: CRC before consuming ----
test("F6: a noise header with a plausible length does not swallow the real frame inside it", () => {
  const got = [],
    p = new Parser((x) => got.push(x));
  const fake = Buffer.from([0x43, 0x56, 1, 9, 9, 20, 0]); // claims 20 payload bytes
  const real = encode(4, 7, [1, 2, 3]);
  const after = encode(2, 8, [9]);
  p.push(Buffer.concat([fake, real, Buffer.alloc(30), after]), 1);
  assert.deepEqual(
    got.map((x) => [x.cmd, x.seq, [...x.data]]),
    [
      [4, 7, [1, 2, 3]],
      [2, 8, [9]],
    ],
  );
  assert.equal(p.errors, 1);
  // A corrupted frame still counts exactly once and the next one survives.
  const q = [],
    parser = new Parser((x) => q.push(x));
  const bad = encode(4, 1, [67, 86, 0, 255]);
  bad[bad.length - 1] ^= 1;
  parser.push(Buffer.concat([bad, real]), 1);
  assert.equal(parser.errors, 1);
  assert.equal(q.length, 1);
});

// ---- F7: CURRENT.UF2 block numbering & truncation ----
const CURVA = {
  targetKind: TARGET_KIND.CURVA_RP2040_MAIN,
  capFlags: CAP.TOUCH_PSOC | CAP.KEYS_14 | CAP.LED_WS2812 | CAP.IO_HID,
  targetId: "arcdeck-curva-zero-v1",
  version: "0.2.0",
};
function dump(image, edit = () => {}, total) {
  const blocks = Math.ceil(image.length / 256),
    out = Buffer.alloc(blocks * 512);
  for (let i = 0; i < blocks; i++) {
    const p = out.subarray(i * 512, (i + 1) * 512);
    p.writeUInt32LE(0x0a324655, 0);
    p.writeUInt32LE(0x9e5d5157, 4);
    p.writeUInt32LE(0x2000, 8);
    p.writeUInt32LE(0x10000000 + i * 256, 12);
    p.writeUInt32LE(256, 16);
    p.writeUInt32LE(i, 20);
    p.writeUInt32LE(total ?? blocks, 24);
    p.writeUInt32LE(0xe48bff56, 28);
    image.copy(p, 32, i * 256, Math.min(image.length, (i + 1) * 256));
    p.writeUInt32LE(0x0ab16f30, 508);
    edit(p, i);
  }
  return out;
}
const image = (at, size = 4096) => {
  const b = Buffer.alloc(size, 0x5a);
  encodeMeta(CURVA).copy(b, at);
  return b;
};

test("F7: a 512-byte aligned cut or bad block numbering never passes for an unknown board", () => {
  const whole = dump(image(2048));
  assert.equal(installedTargetKind(whole), 1);
  // Cut before the meta: used to return 0 ("ask"), now refused.
  assert.throws(() => installedTargetKind(whole.subarray(0, 4 * 512)), /不完整/);
  assert.throws(() => installedTargetKind(dump(Buffer.alloc(4096, 0xff)).subarray(0, 512)), /不完整/);
  for (const edit of [
    (p, i) => i === 3 && p.writeUInt32LE(7, 20), // blockNo out of order
    (p, i) => i === 3 && p.writeUInt32LE(99, 24), // numBlocks differs
    (p) => p.writeUInt32LE(0, 24), // totalBlocks = 0
  ])
    assert.throws(() => installedTargetKind(dump(image(2048), edit)), /格式无效/);
  // Real 2 MiB dumps (8192 blocks) only need the first INSTALLED_READ bytes.
  const big = dump(image(2048, INSTALLED_READ / 2), () => {}, 8192);
  assert.equal(big.length, INSTALLED_READ);
  assert.equal(installedTargetKind(big), 1);
  assert.throws(() => installedTargetKind(big.subarray(0, INSTALLED_READ - 512)), /不完整/);
});

// ---- F9 ----
test("F9: A-zone delay requires PRIME firmware 4.28+", () => {
  const value = [0, 0, 0, 0, 0, 0, 0, 0];
  assert.throws(() => P.validateAdvanced("aDelay", value, "4.27"), /4\.28/);
  assert.throws(() => P.validateAdvanced("aDelay", value, undefined), /4\.28/);
  assert.deepEqual(P.validateAdvanced("aDelay", value, "4.28"), value);
});

// ---- F17 ----
const status = (card) => ({
  module: "ready",
  mode: "aime",
  pollPref: "auto",
  studioScan: false,
  eventSeq: 1,
  cardPresent: true,
  gameActive: false,
  card: { hasBalance: false, balance: null, currency: null, ...card },
});
test("F17: ASCII card ids are checked before encoding; encode mirrors decode's card rules", () => {
  // U+0141 would be truncated by Buffer "ascii" to 0x41 ("A").
  assert.throws(
    () => encodeNfcStatus(status({ type: "tunion", id: "310500001234567890Ł" })),
    /ASCII/,
  );
  assert.throws(() => encodeNfcStatus(status({ type: "tunion", id: "31050000123456789é" })), /ASCII/);
  for (const card of [
    { type: "aic", id: "01020304" }, // aic needs 8 bytes
    { type: "tunion", id: "310500001234567890" }, // 18 chars
    { type: "suica", id: "0101031200000000", hasBalance: true, balance: 5, currency: "CNY" },
    { type: "aic", id: "012E4CD8B1A3F097", hasBalance: true, balance: 5, currency: "JPY" },
    { type: "unknown", id: "00".repeat(11) },
  ])
    assert.throws(() => encodeNfcStatus(status(card)), /不一致/, card.type);
  // Every frame encode accepts, decode accepts too.
  for (const card of [
    { type: "aic", id: "012E4CD8B1A3F097" },
    { type: "aime_mifare", id: "04A2B9C1D23F80" },
    { type: "tunion", id: "3105000012345678901", hasBalance: true, balance: -5, currency: "CNY" },
    { type: "suica", id: "0101031200000000", hasBalance: true, balance: 5, currency: "JPY" },
    { type: "unknown", id: "5A3C91E7" },
  ])
    assert.equal(decodeNfcStatus(encodeNfcStatus(status(card))).card.type, card.type);
});

// ---- F18 ----
test("F18: imported JSON keeps only validated fields; prototype keys never index dictionaries", () => {
  const cfg = JSON.stringify(defaults()).slice(0, -1) + ',"extra":1,"__proto__":{"polluted":true}}';
  const parsed = parseConfigFile(`{"product":"${PRODUCT}","schema":1,"config":${cfg}}`, defaults());
  assert.deepEqual(parsed.config, defaults());
  assert.deepEqual(Object.keys(parsed.config).sort(), Object.keys(defaults()).sort());
  assert.equal(Object.getPrototypeOf(parsed.config), Object.prototype);
  assert.ok(!Object.hasOwn(parsed.config, "__proto__"));
  assert.equal(parsed.config.polluted, undefined);
  const params = {
    thresholds: [...P.FACTORY.thresholds],
    gates: [...P.FACTORY.gates],
    gains: [...P.FACTORY.gains],
  };
  const prime = JSON.stringify(params).slice(0, -1) + ',"extra":1,"__proto__":{"polluted":true}}';
  const primeParsed = parseConfigFile(
    `{"product":"${PRIME_PRODUCT}","schema":1,"prime":${prime}}`,
    defaults(),
    "prime-combo",
  );
  assert.deepEqual(primeParsed.prime, params);
  assert.deepEqual(Object.keys(primeParsed.prime), ["thresholds", "gates", "gains"]);
  assert.equal(Object.getPrototypeOf(primeParsed.prime), Object.prototype);
  // Prototype keys as backend / level / profile / key code.
  for (const key of ["toString", "constructor", "__proto__", "hasOwnProperty"]) {
    assert.throws(() => parseConfigFile("{}", defaults(), key), /未连接/);
    assert.throws(() => serializeConfigFile(defaults(), null, "json", key), /不支持/);
    assert.throws(() => P.presetThresholds(key), /-5/);
    assert.equal(M.keyUsage(key), null);
    assert.equal(M.keyName(key), "键码 " + key);
    assert.deepEqual([...Caps.capabilities(key)].sort(), ["idle", "web"]);
  }
  const measured = M.curvaMeasureZone(1000, 40, Array(20).fill(3000));
  assert.deepEqual(M.curvaSolveThreshold(measured, "toString"), M.curvaSolveThreshold(measured, "standard"));
  // Regular lookups are unchanged.
  assert.equal(M.keyUsage("Enter"), 40);
  assert.equal(M.keyName(0), "未绑定");
  assert.equal(P.presetThresholds(0).length, 34);
  assert.ok(Caps.capabilities("curva").has("touch-curva"));
});

// ---- F20 ----
test("F20: pressWindow restarts on sample gaps; empty zones refused; non-finite hue normalised", () => {
  const samples = [];
  for (let t = 0; t <= 600; t += 40) samples.push({ t, v: 60 });
  for (let t = 1000; t <= 1200; t += 40) samples.push({ t, v: 60 });
  // Without the gap reset the 400 ms hole would complete a 1050 ms window.
  assert.equal(P.pressWindow(samples, 10), null);
  assert.ok(P.pressWindow(samples, 10, { maxGapMs: 1000 }).length > 0);
  for (let t = 1240; t <= 2400; t += 40) samples.push({ t, v: 60 });
  const w = P.pressWindow(samples, 10);
  assert.ok(w.length > 15 && w.every((v) => v === 60));

  assert.throws(() => P.validateZones([{ index: 0 }], "4.28"), /未包含/);
  assert.throws(() => P.validateZones([{ index: 3, threshold: 5 }, { index: 4 }], "4.28"), /未包含/);
  assert.doesNotThrow(() => P.validateZones([{ index: 0, threshold: 5 }], "4.28"));
  assert.doesNotThrow(() => P.validateZones([{ index: 0, gate: 5, gain: 20 }], "4.28"));

  for (const hue of [NaN, Infinity, -Infinity, undefined, null, "120"])
    assert.equal(C.fromHex("#808080", hue).h, 0, String(hue));
  assert.equal(C.fromHex("#808080", 240).h, 240);
});
