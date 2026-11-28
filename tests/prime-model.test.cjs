"use strict";
// PRIME Touch shaping, ZoneOptimiser.solve, presets and firmware whitelist
// (handoff §5.3 / §5.5). The reference below is an independent, literal
// transcription of the §5.3 pseudo-code (Python semantics).
const test = require("node:test");
const assert = require("node:assert/strict");
const P = require("../desktop/src/prime-model.js");

function pyRoundRef(x) {
  // Python 3 round(): banker's rounding on exact .5 ties.
  const r = Math.round(x);
  return Math.abs(x % 1) === 0.5 && r % 2 !== 0 ? r - 1 : r;
}
const shapedRef = (raw, gate, gain) =>
  raw <= gate ? 0 : Math.floor(((raw - gate) * gain + Math.floor(10 / 2)) / 10);
const clampRef = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
function solveRef(idle, press, { gateMax = 60, idleMargin = 1, targetOut = null, threshold = 0 } = {}) {
  idle = [...idle].sort((a, b) => a - b);
  press = [...press].sort((a, b) => a - b);
  const pct = (s, q) => s[Math.min(Math.trunc(s.length * q), s.length - 1)];
  const idleMax = idle[idle.length - 1],
    idleP95 = pct(idle, 0.95),
    pressMed = pct(press, 0.5),
    pressP90 = pct(press, 0.9);
  let gate = clampRef(Math.max(2, Math.trunc(idleP95) + idleMargin), 0, gateMax);
  let usable = pressMed - gate;
  if (usable <= 0) usable = pressP90 - gate;
  if (usable <= 0) {
    gate = clampRef(Math.trunc(idleMax) + Math.max(1, idleMargin), 1, gateMax);
    usable = pressMed - gate;
    if (usable <= 0) usable = pressP90 - gate;
  }
  if (usable <= 0) return null;
  const target = targetOut !== null ? targetOut : Math.trunc(threshold * 1.5);
  const ideal = pyRoundRef((target / usable) * 10);
  let gain = clampRef(ideal, 10, 255);
  if (targetOut !== null && pressMed > gate) {
    let bestErr = null,
      bestGate = gate,
      bestGain = gain;
    outer: for (let g = gate; g <= Math.min(gateMax, gate + 4); g++)
      for (let k = ideal - 3; k <= ideal + 3; k++) {
        if (k < 10 || k > 255) continue;
        const err = Math.abs(shapedRef(pressMed, g, k) - targetOut);
        if (bestErr === null || err < bestErr) {
          bestErr = err;
          bestGate = g;
          bestGain = k;
        }
        if (err === 0) break outer;
      }
    gate = bestGate;
    gain = bestGain;
  }
  return { gate, gain };
}
// Deterministic PRNG so failures are reproducible.
function rng(seed) {
  return () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
}

test("constants match the PrimeTouch 2.47 control centre", () => {
  assert.equal(P.GAIN_SCALE, 10);
  assert.equal(P.GAIN_MIN, 10);
  assert.equal(P.GAIN_MAX, 255);
  assert.equal(P.GATE_MAX, 60);
  assert.equal(P.GATE_MAX_LEGACY, 32);
  assert.equal(P.OPT_IDLE_SECONDS, 8.0);
  assert.equal(P.OPT_PRESS_WINDOW_MS, 900);
  assert.equal(P.UNIFORM_TARGET_OUT, 100);
  assert.equal(P.UNIFORM_IDLE_MARGIN, 1);
  for (const k of ["thresholds", "gates", "gains", "accLut"])
    assert.equal(P.FACTORY[k].length, 34, k);
  assert.deepEqual(P.FACTORY.thresholds.slice(0, 4), [54, 42, 54, 54]);
  assert.deepEqual(P.FACTORY.gates.slice(-3), [15, 33, 14]);
  assert.deepEqual(P.FACTORY.gains.slice(9, 11), [50, 35]);
  assert.deepEqual(P.FACTORY.accLut[0], [4, 8]);
  assert.deepEqual(P.FILTER_LEVELS.map(([v]) => v), [0, 2, 3, 4, 5, 6, 7, 8]);
  assert.deepEqual(P.RECIPE_LEVELS.map(([v]) => v), [19, 35, 21]);
  assert.equal(P.gateMax("4.21"), 32);
  assert.equal(P.gateMax("4.22"), 60);
  assert.equal(P.gateMax("4.28"), 60);
  assert.ok(P.versionAtLeast("4.28", 4, 3) === true); // minor is an integer
});

test("_shaped fixed-point formula with half-up rounding", () => {
  assert.equal(P.shaped(10, 10, 25), 0); // raw <= gate
  assert.equal(P.shaped(9, 10, 25), 0);
  assert.equal(P.shaped(50, 10, 25), 100); // (40*25+5)//10
  assert.equal(P.shaped(50, 7, 23), 99); // (43*23+5)//10 = 994//10
  assert.equal(P.shaped(11, 10, 15), 2); // (15+5)//10
  assert.equal(P.shaped(11, 10, 14), 1); // (14+5)//10
  // No saturation inside the optimiser mirror; the UI clamps to uint8.
  assert.equal(P.shaped(255, 0, 255), 6503);
  assert.equal(P.displayLevel(255, 0, 255), 255);
  for (let raw = 0; raw < 300; raw += 7)
    for (let gate = 0; gate <= 60; gate += 5)
      for (const gain of [10, 17, 99, 255])
        assert.equal(P.shaped(raw, gate, gain), shapedRef(raw, gate, gain));
});

test("percentile picks min(int(len*q), len-1) of the sorted samples", () => {
  const s = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  assert.equal(P.pct(s, 0.5), 6);
  assert.equal(P.pct(s, 0.95), 10);
  assert.equal(P.pct(s, 0.9), 10);
  assert.equal(P.pct([4], 0.95), 4);
});

test("Python round() semantics: ties to even", () => {
  for (const [x, r] of [
    [0.5, 0],
    [1.5, 2],
    [2.5, 2],
    [23.5, 24],
    [24.5, 24],
    [23.2558, 23],
    [7.6923, 8],
  ])
    assert.equal(P.pyRound(x), r, String(x));
});

test("ZoneOptimiser.solve: worked example with joint search hitting the target", () => {
  const idle = [3, 4, 5, 4, 3, 5, 6, 4, 3, 4],
    press = [50, 52, 48, 51, 49];
  // gate0 = max(2, p95=6 + 1) = 7, usable = 50 - 7 = 43,
  // ideal = round(100/43*10) = 23 → search finds _shaped(50,10,25) = 100.
  const r = P.solve(idle, press, { targetOut: 100, idleMargin: 1, gateMax: 60 });
  assert.equal(r.gate, 10);
  assert.equal(r.gain, 25);
  assert.equal(r.info.idleMax, 6);
  assert.equal(r.info.idleP95, 6);
  assert.equal(r.info.pressMed, 50);
  assert.equal(r.info.usable, 43);
  assert.equal(r.info.target, 100);
  assert.equal(r.info.pressOut, 100);
  assert.equal(r.info.idleOut, 0);
  assert.equal(r.info.snr, Infinity);
});

test("ZoneOptimiser.solve: fallbacks, threshold target and failure", () => {
  // press median not above the first gate → press_p90 is used
  const r1 = P.solve([1, 1, 1, 1, 9], [2, 2, 2, 2, 2, 2, 2, 2, 30, 30], {
    targetOut: 100,
  });
  assert.deepEqual({ gate: r1.gate, gain: r1.gain }, solveRef([1, 1, 1, 1, 9], [2, 2, 2, 2, 2, 2, 2, 2, 30, 30], { targetOut: 100 }));
  assert.equal(r1.info.usable, 30 - 10);
  // nothing usable at all → null
  assert.equal(P.solve([20, 21, 22], [5, 6, 7], { targetOut: 100 }), null);
  // gate never exceeds the firmware limit
  const legacy = P.solve([40, 41, 45], [90, 95, 100], { targetOut: 100, gateMax: 32 });
  assert.ok(legacy.gate <= 32);
  // threshold-derived target (no target_out): no joint search
  const t = P.solve([3, 3, 4], [43, 44, 45], { threshold: 54 });
  assert.equal(t.info.target, 81); // int(54 * 1.5)
  assert.equal(t.gate, 5);
  assert.equal(t.gain, P.pyRound((81 / (44 - 5)) * 10));
  assert.equal(P.solve([], [1]), null);
});

test("ZoneOptimiser.solve agrees with the literal §5.3 transcription on random data", () => {
  const rand = rng(20261128);
  for (let n = 0; n < 2000; n++) {
    const noise = 1 + Math.floor(rand() * 30),
      signal = Math.floor(rand() * 220),
      idle = Array.from({ length: 50 + Math.floor(rand() * 200) }, () =>
        Math.floor(rand() * noise),
      ),
      press = Array.from({ length: 10 + Math.floor(rand() * 30) }, () =>
        Math.floor(signal + rand() * 12),
      );
    const opts = {
      gateMax: rand() < 0.2 ? 32 : 60,
      idleMargin: rand() < 0.5 ? 1 : 3,
      targetOut: rand() < 0.8 ? 100 : null,
      threshold: 30 + Math.floor(rand() * 60),
    };
    const ours = P.solve(idle, press, opts),
      ref = solveRef(idle, press, opts);
    if (ref === null) assert.equal(ours, null);
    else assert.deepEqual({ gate: ours.gate, gain: ours.gain }, ref, JSON.stringify({ n, opts }));
  }
});

test("pressWindow keeps only the steady 900 ms after settling and ignores spikes", () => {
  const samples = [];
  for (let t = 0; t < 3000; t += 40)
    samples.push({ t, v: t < 200 ? 3 : t < 240 ? 80 : t < 400 ? 3 : 60 });
  const w = P.pressWindow(samples, 10);
  assert.ok(w.length > 15);
  assert.ok(w.every((v) => v === 60));
  assert.equal(P.pressWindow(samples.slice(0, 20), 10), null);
});

test("ZoneOptimiser frame classification detects idle, target hold, and wrong-zone presses", () => {
  const idleMaxes = Array(34).fill(6);
  const idleRaw = Array(34).fill(8);
  assert.equal(P.classifyOptimiserFrame(idleRaw, idleMaxes, 12).kind, "idle");

  // Clean target press on B5 (index 12) with mild neighbor crosstalk (+6 raw on E5)
  const targetRaw = Array(34).fill(6);
  targetRaw[12] = 52;
  targetRaw[30] = 12;
  assert.equal(P.classifyOptimiserFrame(targetRaw, idleMaxes, 12).kind, "target");

  // Wrong zone pressed while target is idle
  const wrongRaw = Array(34).fill(6);
  wrongRaw[11] = 48;
  const w1 = P.classifyOptimiserFrame(wrongRaw, idleMaxes, 12);
  assert.equal(w1.kind, "wrong");
  assert.equal(w1.reason, "other-zone");
  assert.equal(w1.wrongZone, 11);

  // Neighbor strongly pressed and bleeding weakly onto target (> dominance gap)
  const bleedRaw = Array(34).fill(6);
  bleedRaw[11] = 55;
  bleedRaw[12] = 14;
  const w2 = P.classifyOptimiserFrame(bleedRaw, idleMaxes, 12);
  assert.equal(w2.kind, "wrong");
  assert.equal(w2.reason, "stronger-other");
  assert.equal(w2.wrongZone, 11);
});

test("ZoneOptimiser pressHoldProgress and calibrationSatisfied enforce 1 s hold and signal quality", () => {
  const samples = [
    { t: 0, v: 5 },
    { t: 40, v: 40 },
    { t: 200, v: 41 },
    { t: 360, v: 42 },
    { t: 540, v: 42 },
  ];
  const mid = P.pressHoldProgress(samples, 10);
  assert.equal(mid.elapsedMs, 500);
  assert.equal(mid.totalMs, P.OPT_PRESS_SETTLE_MS + P.OPT_PRESS_WINDOW_MS);
  assert.ok(mid.ratio > 0.45 && mid.ratio < 0.55);
  assert.equal(P.pressHoldProgress([...samples, { t: 580, v: 8 }], 10).elapsedMs, 0);
  // A sampling stall larger than OPT_MAX_SAMPLE_GAP_MS breaks the hold run
  const gapped = [...samples, { t: 540 + P.OPT_MAX_SAMPLE_GAP_MS + 100, v: 42 }];
  assert.equal(P.pressHoldProgress(gapped, 10).elapsedMs, 0);

  const idle = Array(20).fill(5);
  const strongPress = Array(22).fill(48);
  const good = P.solve(idle, strongPress, { gateMax: 60, targetOut: 100, idleMargin: 1 });
  assert.equal(P.calibrationSatisfied(good, strongPress), true);
  // Too few samples (e.g. USB stall) is rejected
  assert.equal(P.calibrationSatisfied(good, [48, 48]), false);
  // Flaky press where pressMed <= gate (pressOut === 0) is rejected
  const flakyPress = [4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 20, 20];
  const flaky = P.solve(idle, flakyPress, { gateMax: 60, targetOut: 100, idleMargin: 1 });
  assert.equal(P.calibrationSatisfied(flaky, flakyPress), false);
  assert.equal(P.calibrationSatisfied(null, strongPress), false);
});

test("-5..+5 presets scale the factory thresholds with Python rounding", () => {
  assert.deepEqual(Object.keys(P.PRESET_FACTORS).map(Number).sort((a, b) => a - b), [
    -5, -4, -3, -2, -1, 0, 1, 2, 3, 4, 5,
  ]);
  assert.deepEqual(P.presetThresholds(0), [...P.FACTORY.thresholds]);
  const hard = P.presetThresholds(-5),
    easy = P.presetThresholds(5);
  assert.equal(hard[0], 81); // 54 * 1.5
  assert.equal(easy[0], 27); // 54 * 0.5
  assert.equal(easy[5], 24); // 47 * 0.5 = 23.5 → 24 (even)
  assert.equal(easy[16], 24); // 49 * 0.5 = 24.5 → 24 (even)
  assert.equal(P.presetThresholds(-1)[1], 46); // 42 * 1.1 = 46.2
  for (let level = -5; level <= 5; level++) {
    const factor = P.PRESET_FACTORS[level];
    assert.deepEqual(
      P.presetThresholds(level),
      P.FACTORY.thresholds.map((v) => Math.max(1, Math.min(255, pyRoundRef(v * (1.0 + factor))))),
    );
  }
  // harder = higher threshold
  for (let i = 0; i < 34; i++) assert.ok(hard[i] > easy[i]);
  assert.throws(() => P.presetThresholds(6), /-5/);
});

test("34-zone threshold/gate/gain validation follows the firmware gate limit", () => {
  assert.doesNotThrow(() =>
    P.validateZones([{ index: 0, threshold: 255, gate: 60, gain: 255 }], "4.28"),
  );
  assert.throws(() => P.validateZones([{ index: 0, gate: 33, gain: 20 }], "4.21"), /0～32/);
  assert.throws(() => P.validateZones([{ index: 0, gate: 10 }], "4.28"), /同时/);
  assert.throws(() => P.validateZones([{ index: 34, threshold: 1 }], "4.28"), /序号/);
  assert.throws(
    () => P.validateZones([{ index: 1, threshold: 1 }, { index: 1, threshold: 2 }], "4.28"),
    /重复/,
  );
  assert.throws(() => P.validateZones([{ index: 0, gate: 10, gain: 9 }], "4.28"), /增益/);
  const factory = {
    thresholds: [...P.FACTORY.thresholds],
    gates: [...P.FACTORY.gates],
    gains: [...P.FACTORY.gains],
  };
  assert.doesNotThrow(() => P.validateParams(factory)); // preset file, fw unknown
  assert.throws(() => P.validateParams(factory, "4.21")); // gate 33 > 32
});

test("advanced parameters: ACC LUT, A-zone delay, report rate, filters, BaseTune", () => {
  const lut = P.FACTORY.accLut.map((p) => [...p]);
  assert.doesNotThrow(() => P.validateAdvanced("accLut", lut, "4.28"));
  assert.throws(() => P.validateAdvanced("accLut", lut, "4.27"), /4\.28/);
  lut[0] = [9, 3];
  assert.throws(() => P.validateAdvanced("accLut", lut, "4.28"), /lo ≤ hi/);
  assert.doesNotThrow(() => P.validateAdvanced("aDelay", [0, 1000, 5, 5, 5, 5, 5, null], "4.28"));
  assert.throws(() => P.validateAdvanced("aDelay", [1001, 0, 0, 0, 0, 0, 0, 0], "4.28"));
  assert.doesNotThrow(() => P.validateAdvanced("reportRateHz", 0, "4.28"));
  assert.throws(() => P.validateAdvanced("reportRateHz", 30, "4.28"));
  assert.doesNotThrow(() => P.validateAdvanced("filterShift", 3, "4.28"));
  assert.throws(() => P.validateAdvanced("filterShift", 1, "4.28"));
  assert.throws(() => P.validateAdvanced("zoneFilter", Array(34).fill(3), "4.19"), /4\.20/);
  assert.doesNotThrow(() => P.validateAdvanced("recipe", 35, "4.28"));
  assert.doesNotThrow(() =>
    P.validateAdvanced("baseTune", { idleDiv: 4, touchDiv: 64, quietPct: 0 }, "4.28"),
  );
  // Same 1..9999 divisor bound as the native 0x59 writer (io/studio_prime.cpp)
  assert.equal(P.BASE_TUNE_DIV_MAX, 9999);
  assert.doesNotThrow(() =>
    P.validateAdvanced("baseTune", { idleDiv: 9999, touchDiv: 1, quietPct: 100 }, "4.28"),
  );
  for (const bad of [
    { idleDiv: 10000, touchDiv: 64, quietPct: 0 },
    { idleDiv: 4, touchDiv: 65535, quietPct: 0 },
    { idleDiv: 0, touchDiv: 64, quietPct: 0 },
    { idleDiv: 4, touchDiv: 64, quietPct: 101 },
  ])
    assert.throws(() => P.validateAdvanced("baseTune", bad, "4.28"), /1～9999/);
  assert.doesNotThrow(() => P.validateAdvanced("agc", false, "4.28"));
  assert.throws(() => P.validateAdvanced("pwm", 1, "4.28"), /未知/);
});

test("CMD_TP_A_DELAY_ALL (0x5B) accepts 16- and 17-byte replies", () => {
  // retcode + 8 × u16 little-endian
  const full = [
    0,
    ...Array.from({ length: 8 }, (_, i) => {
      const v = i * 100 + 1;
      return [v & 0xff, v >> 8];
    }).flat(),
  ];
  assert.equal(full.length, 17);
  assert.deepEqual(P.parseADelayAll(full), [1, 101, 201, 301, 401, 501, 601, 701]);
  const short = full.slice(0, 16);
  assert.deepEqual(P.parseADelayAll(short), [1, 101, 201, 301, 401, 501, 601, null]);
  assert.throws(() => P.parseADelayAll(full.slice(0, 15)));
});

test("PRIME .bin firmware: MD5 + SHA-256 whitelist blocks anything else", () => {
  const r = P.BUILTIN_MANIFEST.releases[0];
  const good = { name: r.filename, size: r.size, md5: r.md5, sha256: r.sha256 };
  const ok = P.verifyFirmware(good);
  assert.equal(ok.ok, true);
  assert.equal(ok.release.version, "2.47");
  for (const bad of [
    { ...good, md5: "0".repeat(32) },
    { ...good, sha256: "f".repeat(64) },
    { ...good, size: r.size + 4 },
    { ...good, name: "PrimeTouch.hex" },
    { ...good, size: 0 },
    { ...good, md5: undefined },
  ]) {
    const v = P.verifyFirmware(bad);
    assert.equal(v.ok, false, JSON.stringify(bad));
    assert.equal(v.message, "固件 MD5 校验未通过，为防止变砖已禁止写入");
  }
  // A tampered online manifest cannot widen the whitelist by schema abuse...
  assert.throws(() => P.validateManifest({ schema: 2, device: "prime-touch-stm32", releases: [] }));
  assert.throws(() =>
    P.validateManifest({ schema: 1, device: "prime-touch-stm32", releases: [{ ...r, md5: "xyz" }] }),
  );
  // ...and invalid manifests are skipped, not trusted.
  assert.equal(
    P.verifyFirmware({ ...good, md5: "1".repeat(32) }, [
      { schema: 1, device: "other", releases: [{ ...r, md5: "1".repeat(32) }] },
    ]).ok,
    false,
  );
});

test("PRIME firmware features flag aDelay alongside accLut at >= 4.28", () => {
  assert.equal(P.features("4.28").aDelay, true);
  assert.equal(P.features("4.29").aDelay, true);
  assert.equal(P.features("4.27").aDelay, false);
  assert.equal(P.features("4.20").aDelay, false);
  assert.equal(P.features("4.28").accLut, true);
  assert.equal(P.features("4.20").zoneFilter, true);
});
