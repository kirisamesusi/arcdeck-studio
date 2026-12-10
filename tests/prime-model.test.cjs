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

// ---- PRIME Touch V9 / firmware 2.55 ----

test("BUILTIN_MANIFEST whitelists 2.55 and distinguishes it from same-size 2.47", () => {
  const r = P.BUILTIN_MANIFEST.releases.find((x) => x.version === "2.55");
  assert.ok(r);
  assert.equal(r.internalVer, "");
  assert.equal(r.filename, "PrimeTouch2.55.bin");
  assert.equal(r.size, 83428);
  assert.equal(r.md5, "bcef69603ab6313e8b3ba6265f5cb828");
  assert.equal(r.sha256, "14d7bb0bd25ca314493dbdb61ff436ca17c71da8a2818c1bd6c0a49a9394054e");
  assert.doesNotThrow(() => P.validateManifest(P.BUILTIN_MANIFEST));
  const ok = P.verifyFirmware({ name: r.filename, size: r.size, md5: r.md5, sha256: r.sha256 });
  assert.equal(ok.ok, true);
  assert.equal(ok.release.version, "2.55");
  const r47 = P.BUILTIN_MANIFEST.releases.find((x) => x.version === "2.47");
  const mixed = P.verifyFirmware({ name: "x.bin", size: 83428, md5: r.md5, sha256: r47.sha256 });
  assert.equal(mixed.ok, false);
});

test("FACTORY_V9 carries the measured V9 ACC table and keeps FACTORY at 2.47", () => {
  assert.equal(P.FACTORY_255, P.FACTORY_V9);
  assert.equal(P.FACTORY_V9.accLut.length, 34);
  assert.deepEqual(P.FACTORY_V9.accLut.slice(0, 8), [[4, 8], [4, 8], [2, 7], [3, 8], [3, 7], [2, 7], [3, 7], [3, 7]]);
  assert.deepEqual(P.FACTORY_V9.accLut.slice(8, 16), [[5, 8], [6, 8], [3, 6], [2, 6], [2, 6], [3, 6], [7, 8], [5, 8]]);
  assert.deepEqual(P.FACTORY_V9.accLut.slice(16, 18), [[4, 7], [5, 7]]);
  assert.deepEqual(P.FACTORY_V9.accLut.slice(18, 26), [[3, 7], [2, 6], [2, 6], [2, 6], [2, 6], [2, 6], [2, 6], [2, 7]]);
  assert.deepEqual(P.FACTORY_V9.accLut.slice(26), [[4, 7], [5, 7], [3, 5], [3, 5], [3, 5], [3, 5], [3, 7], [5, 7]]);
  assert.doesNotThrow(() => P.validateAdvanced("accLut", P.FACTORY_V9.accLut.map((p) => [...p]), "4.28"));
  assert.deepEqual(P.FACTORY.accLut[2], [4, 8]);
  assert.deepEqual([...P.FACTORY_V9.thresholds], [...P.FACTORY.thresholds]);
  assert.ok(Object.isFrozen(P.FACTORY_V9.accLut[0]));
});

test("DEFAULT_AUTO_TUNE_PRESET matches V9 item for item", () => {
  const D = P.DEFAULT_AUTO_TUNE_PRESET;
  assert.equal(D.calibrationSeconds, 5);
  assert.deepEqual({ ...D.marginPctByGroup }, { A: 55, B: 35, C: 15, D: 50, E: 40 });
  assert.equal(D.edgeRecheck, true);
  assert.equal(D.edgeMarginPct, 10);
  assert.deepEqual({ ...D.baselineTarget }, { step: 1, idleDiv: 200, touchDiv: 5000 });
  assert.equal(D.rcpLevel, 19);
  assert.equal(D.uniform, false);
  assert.equal(D.uniformThreshold, 60);
  assert.equal(D.uniformReadback, true);
  assert.equal(D.autoApply, true);
  assert.equal(D.saveToFlash, true);
  for (const g of "ABCDE") {
    assert.deepEqual({ ...D.fixedGains[g] }, { enabled: true, gain: 10 });
    assert.deepEqual([...D.accRanges[g]], [0, 8]);
  }
  assert.deepEqual({ ...D.filterShifts }, { A: 3, B: 4, C: 3, D: 3, E: 4 });
  assert.ok(Object.isFrozen(D) && Object.isFrozen(D.fixedGains.A));
});

test("group helpers map 34 zones onto A..E", () => {
  assert.deepEqual(
    Object.fromEntries(Object.entries(P.GROUP_RANGES).map(([k, v]) => [k, [...v]])),
    { A: [0, 7], B: [8, 15], C: [16, 17], D: [18, 25], E: [26, 33] },
  );
  const expect = (i) => (i < 8 ? "A" : i < 16 ? "B" : i < 18 ? "C" : i < 26 ? "D" : "E");
  for (let i = 0; i < 34; i++) assert.equal(P.zoneGroup(i), expect(i));
  assert.throws(() => P.zoneGroup(34));
  assert.throws(() => P.zoneGroup(-1));
  assert.deepEqual([...P.EDGE_RECHECK_ZONES], Array.from({ length: 16 }, (_, i) => i));
});

test("thresholdFromMargin follows pyRound and clamps", () => {
  assert.equal(P.thresholdFromMargin(100, 55), 45);
  assert.equal(P.thresholdFromMargin(100, 0), 100);
  assert.equal(P.thresholdFromMargin(100, 99), 1);
  assert.equal(P.thresholdFromMargin(100, 150), 1); // margin clamped to 99
  assert.equal(P.thresholdFromMargin(100, -5), 100); // margin clamped to 0
  assert.equal(P.thresholdFromMargin(0, 15), 1);
  assert.equal(P.thresholdFromMargin(-10, 15), 1);
  assert.equal(P.thresholdFromMargin(1000, 0), 255);
  // 25 * 50 / 100 = 12.5 -> 12 (half to even); 27 * 50 / 100 = 13.5 -> 14
  assert.equal(P.thresholdFromMargin(25, 50), 12);
  assert.equal(P.thresholdFromMargin(27, 50), 14);
  assert.equal(P.thresholdFromMargin(25.9, 50.9), 12);
});

test("solveZoneV9 locks a fixed gain and still solves the gate from idle noise", () => {
  const idle = [3, 4, 5, 5, 6, 6, 7, 7, 8, 9];
  const press = Array(20).fill(80);
  const auto = P.solve(idle, press, { targetOut: 100 });
  const r = P.solveZoneV9(idle, press, { fixedGain: 10, marginPct: 55 });
  assert.equal(r.fixedGain, true);
  assert.equal(r.gain, 10);
  // gate = max(2, trunc(idle p95 = 9) + 1) = 10, same noise rule as solve()
  assert.equal(r.gate, 10);
  assert.equal(r.info.pressOut, 70);
  assert.equal(r.info.idleOut, 0);
  assert.equal(r.info.pressMean, 70);
  // 70 * 45 / 100 = 31.5 -> 32 (half to even)
  assert.equal(r.threshold, 32);
  assert.equal(r.reachable, true);
  assert.notEqual(auto.gain, 10);
  // fixed gain clamps to 10..255
  assert.equal(P.solveZoneV9(idle, press, { fixedGain: 3 }).gain, 10);
  assert.equal(P.solveZoneV9(idle, press, { fixedGain: 999 }).gain, 255);
  // gate limit honoured
  assert.ok(P.solveZoneV9([50, 70], press, { fixedGain: 10, gateMax: 32 }).gate <= 32);
  // no fixed gain -> auto-gain path compatible with solve()
  const a = P.solveZoneV9(idle, press, { targetOut: 100, marginPct: 15 });
  assert.equal(a.fixedGain, false);
  assert.equal(a.gate, auto.gate);
  assert.equal(a.gain, auto.gain);
  assert.equal(P.solveZoneV9([], press, { fixedGain: 10 }), null);
  assert.equal(P.solveZoneV9(idle, [], { fixedGain: 10 }), null);
});

test("solveZoneV9 flags unreachable zones under a fixed gain", () => {
  const r = P.solveZoneV9([10, 20, 30], [12, 13, 14], { fixedGain: 10, marginPct: 40 });
  assert.equal(r.reachable, false);
  assert.equal(r.threshold, 1);
  const saturated = P.solveZoneV9([80], [100], { fixedGain: 255 });
  assert.equal(saturated.info.pressMean, 255);
  assert.equal(saturated.reachable, false);
  assert.equal(P.solveZoneV9([5], [0], { fixedGain: 10, gateMax: 0 }).gate, 0);
});

test("crosstalkSustainedLevel is p95 of the 5-frame rolling median", () => {
  assert.equal(P.crosstalkSustainedLevel([]), 0);
  assert.equal(P.crosstalkSustainedLevel([7]), 7);
  assert.equal(P.crosstalkSustainedLevel([1, 2, 3, 20]), 20);
  assert.equal(P.crosstalkSustainedLevel([-5, -2, -1]), 0);
  // a single spike never survives a 5-frame median
  assert.equal(P.crosstalkSustainedLevel([0, 0, 0, 0, 90, 0, 0, 0, 0]), 0);
  // a sustained plateau does
  assert.equal(P.crosstalkSustainedLevel([0, 0, 20, 20, 20, 20, 20, 0, 0]), 20);
  const series = Array.from({ length: 40 }, (_, i) => i);
  // medians = 2..37 (36 values) -> p95 index min(int(36*0.95)=34, 35) -> 36
  assert.equal(P.crosstalkSustainedLevel(series), 36);
  assert.equal(P.crosstalkSustainedLevel(series, 1, 0.5), 20);
});

test("constrainThresholdToCrosstalk raises above crosstalk but stays below half the press", () => {
  // required = 10 + max(2, round(1.5)=2) = 12, safe = 50
  assert.equal(P.constrainThresholdToCrosstalk(8, 10, 100), 12);
  // required = 40 + round(6) = 46, safe = 50
  assert.equal(P.constrainThresholdToCrosstalk(20, 40, 100), 46);
  // required = 60 + 9 = 69 > safe 50 -> limited to 50
  assert.equal(P.constrainThresholdToCrosstalk(20, 60, 100), 50);
  // never lowers an already higher threshold
  assert.equal(P.constrainThresholdToCrosstalk(70, 10, 100), 70);
  // safe limit floors 0.5 * 33 = 16.5 -> 16
  assert.equal(P.constrainThresholdToCrosstalk(5, 30, 33), 16);
  // 15 % of 30 = 4.5 -> pyRound 4; required 34
  assert.equal(P.constrainThresholdToCrosstalk(5, 30, 200), 34);
  assert.equal(P.constrainThresholdToCrosstalk(0, 0, 0), 1);
  assert.equal(P.constrainThresholdToCrosstalk(300, 0, 0), 255);
  assert.equal(P.constrainThresholdToCrosstalk(1, 0, 100), 1);
  assert.equal(P.constrainThresholdToCrosstalk(1, 10, 0), 12);
});

test("applyEdgeRecheck keeps the threshold that both centre and edge trigger", () => {
  assert.equal(P.applyEdgeRecheck(45, 40), 36); // 40 * 0.9 = 36 < 45
  assert.equal(P.applyEdgeRecheck(30, 80), 30); // edge stronger: keep current
  assert.equal(P.applyEdgeRecheck(45, 40, 50), 20);
  assert.equal(P.applyEdgeRecheck(45, 0), 45); // no edge data
  assert.equal(P.applyEdgeRecheck(45, NaN), 45);
  assert.equal(P.applyEdgeRecheck(0, 40), 1);
});

test("medianFixedGainsFromParams returns per-group gain medians", () => {
  // V9 selects the upper middle value, including 30 from C's [20, 30].
  assert.deepEqual(P.medianFixedGainsFromParams(P.FACTORY.gains), { A: 15, B: 35, C: 30, D: 20, E: 20 });
  assert.deepEqual(P.medianFixedGainsFromParams({ gains: Array(34).fill(5) }), {
    A: 10, B: 10, C: 10, D: 10, E: 10,
  });
  assert.throws(() => P.medianFixedGainsFromParams([1, 2, 3]));
  assert.throws(() => P.medianFixedGainsFromParams(Array(34)));
});

test("applyGroupOffset shifts one group, clamps to ranges and rejects bad deltas", () => {
  const params = {
    thresholds: [...P.FACTORY.thresholds],
    gates: [...P.FACTORY.gates],
    gains: [...P.FACTORY.gains],
    zoneFilters: Array(34).fill(3),
  };
  const out = P.applyGroupOffset(params, "C", { gateDelta: 59, gainDelta: -24, filterDelta: 8 }, "4.28");
  assert.deepEqual(out.gates.slice(16, 18), [60, 60]);
  assert.deepEqual(out.gains.slice(16, 18), [10, 10]);
  assert.deepEqual(out.zoneFilters.slice(16, 18), [8, 8]);
  assert.deepEqual(out.gates.slice(0, 16), params.gates.slice(0, 16));
  assert.deepEqual(out.gates.slice(18), params.gates.slice(18));
  assert.deepEqual(params.gates, [...P.FACTORY.gates]); // input untouched
  // legacy firmware gate limit
  assert.equal(P.applyGroupOffset(params, "A", { gateDelta: 59 }, "4.21").gates[0], 32);
  // filter level 1 does not exist: snap in the move direction
  assert.equal(P.applyGroupOffset(params, "B", { filterDelta: -2 }).zoneFilters[8], 0);
  const zero = { ...params, zoneFilters: Array(34).fill(0) };
  assert.equal(P.applyGroupOffset(zero, "B", { filterDelta: 1 }).zoneFilters[8], 2);
  const readback = { zoneFilter: Array(34).fill(3) };
  assert.equal(P.applyGroupOffset(readback, "B", { filterDelta: 1 }).zoneFilter[8], 4);
  assert.equal(P.applyGroupOffset(params, "E", { thresholdDelta: -100 }).thresholds[33], 1);
  assert.throws(() => P.applyGroupOffset(params, "A", { gateDelta: -32 }), /-31/);
  assert.throws(() => P.applyGroupOffset(params, "A", { gainDelta: 25 }), /24/);
  assert.throws(() => P.applyGroupOffset(params, "A", { filterDelta: 9 }), /8/);
  assert.throws(() => P.applyGroupOffset(params, "F", {}), /A～E/);
});

test("validateAutoTunePreset imports V9 snake_case presets with defaults", () => {
  const v9 = {
    format: "PRIME一键校准预设",
    version: 1,
    calibration_seconds: 5.0,
    margin_pct_by_group: { A: 50, B: 30, C: 15, D: 50, E: 40 },
    edge_recheck: false,
    edge_margin_pct: 12,
    baseline_target: { step: 1, idle: 200, touch: 5000 },
    rcp_level: 0,
    uniform: true,
    uniform_threshold: 70,
    filter_shifts: { A: 3, B: 4, C: 3, D: 3, E: 4 },
  };
  const p = P.validateAutoTunePreset(v9);
  assert.deepEqual(p.marginPctByGroup, { A: 50, B: 30, C: 15, D: 50, E: 40 });
  assert.equal(p.edgeRecheck, false);
  assert.equal(p.edgeMarginPct, 12);
  assert.deepEqual(p.baselineTarget, { step: 1, idleDiv: 200, touchDiv: 5000 });
  assert.equal(p.rcpLevel, 19); // V9 index 0 -> RECIPE_LEVELS[0]
  assert.equal(p.uniform, true);
  assert.equal(p.uniformThreshold, 70);
  // Old presets keep automatic gain, while ACC falls back to its default.
  for (const g of "ABCDE") {
    assert.deepEqual(p.fixedGains[g], { enabled: false, gain: 20 });
    assert.deepEqual(p.accRanges[g], [0, 8]);
  }
  const d = P.validateAutoTunePreset(P.DEFAULT_AUTO_TUNE_PRESET);
  assert.deepEqual(JSON.parse(JSON.stringify(d)), JSON.parse(JSON.stringify(P.DEFAULT_AUTO_TUNE_PRESET)));
  const w = P.validateAutoTunePreset({
    format: "PRIME一键校准预设",
    preset: { fixed_gains: { B: { enabled: true, gain: 25 } }, rcpLevel: 35 },
  });
  assert.deepEqual(w.fixedGains.B, { enabled: true, gain: 25 });
  assert.deepEqual(w.fixedGains.A, { enabled: false, gain: 20 });
  assert.deepEqual(P.validateAutoTunePreset({ edgeRecheck: false }).fixedGains.C,
    { enabled: false, gain: 10 });
  assert.equal(w.rcpLevel, 35);
  assert.throws(() => P.validateAutoTunePreset(null));
  assert.throws(() => P.validateAutoTunePreset({ format: "other" }));
  assert.throws(() => P.validateAutoTunePreset({ version: 2 }));
  assert.throws(() => P.validateAutoTunePreset({ preset: [] }));
  assert.throws(() => P.validateAutoTunePreset({ margin_pct_by_group: { A: 100 } }), /0～99/);
  assert.throws(() => P.validateAutoTunePreset({ fixed_gains: { A: { gain: 5 } } }), /10～255/);
  assert.throws(() => P.validateAutoTunePreset({ acc_ranges: { A: [5, 2] } }));
  assert.throws(() => P.validateAutoTunePreset({ filter_shifts: { A: 1 } }));
  assert.throws(() => P.validateAutoTunePreset({ rcp_level: 99 }));
  assert.throws(() => P.validateAutoTunePreset({ calibration_seconds: 0 }));
});

test("V9 applies each group's margin before A/B edge recheck", () => {
  const thresholds = Array.from({ length: P.ZONES }, (_, i) =>
    P.solveZoneV9([4], [105], {
      fixedGain: 10,
      marginPct: P.DEFAULT_AUTO_TUNE_PRESET.marginPctByGroup[P.zoneGroup(i)],
    }).threshold,
  );
  assert.deepEqual([0, 8, 16, 18, 26].map((i) => thresholds[i]), [45, 65, 85, 50, 60]);
  for (const i of P.EDGE_RECHECK_ZONES) thresholds[i] = P.applyEdgeRecheck(thresholds[i], 40);
  assert.deepEqual([0, 7, 8, 15, 16, 18, 26].map((i) => thresholds[i]), [36, 36, 36, 36, 85, 50, 60]);
});

test("PRIME mock handles Flash verification, retry, exhaustion, and advanced readback", async () => {
  const { create } = require("../desktop/src/mock-host.js");
  for (const scenario of ["", "prime-save-retry", "prime-save-fail", "prime-advanced-unsupported"]) {
    const host = create({ backend: "prime-touch-only", scenario, emit() {} });
    try {
      await host.handle("connect", ["PRIME:1"]);
      if (scenario === "prime-advanced-unsupported") {
        const advanced = await host.handle("prime-advanced-read", []);
        assert.equal(advanced.baseTune, null);
        assert.deepEqual(advanced.aDelay, Array(8).fill(null));
        assert.equal(advanced.accLut.length, P.ZONES);
        assert.equal(advanced.zoneFilter.length, P.ZONES);
        continue;
      }
      const set = (key, value) => host.handle("prime-advanced-apply", [{ key, value }]);
      await set("baseTune", { idleDiv: 200, touchDiv: 5000, quietPct: 0 });
      await set("aDelay", [10, null, null, null, null, null, null, 20]);
      const advanced = await host.handle("prime-advanced-read", []);
      assert.equal(advanced.baseTune.touchDiv, 5000);
      assert.deepEqual(advanced.aDelay, [10, 0, 0, 0, 0, 0, 0, null]);
      const apply = (zones, save = false) => host.handle("prime-zone-apply", [{ zones, save }]);
      assert.equal((await apply([{ index: 0, threshold: 80, gate: null, gain: null }])).dirty, true);
      if (scenario === "prime-save-fail") {
        await assert.rejects(host.handle("prime-save", []), /连续 3 次不一致/);
        assert.equal((await host.handle("prime-read", [])).dirty, true);
        await assert.rejects(apply([{ index: 0, threshold: 80 }], true), /连续 3 次不一致/);
      } else {
        assert.equal(await host.handle("prime-save", []), true);
        const applied = await apply([{ index: 1, threshold: null, gate: 60, gain: 25 }], true);
        assert.deepEqual([applied.gates[1], applied.gains[1], applied.dirty], [60, 25, false]);
        await apply([{ index: 0, threshold: 90 }]);
        await set("baseTune", { idleDiv: 100, touchDiv: 1000, quietPct: 0 });
        assert.equal((await host.handle("prime-reload", [])).thresholds[0], 80);
        assert.equal((await host.handle("prime-advanced-read", [])).baseTune.touchDiv, 5000);
      }
    } finally {
      host.dispose();
    }
  }
});

test("PRIME mock flash completion carries verified version and cooldown", async () => {
  const { create } = require("../desktop/src/mock-host.js");
  const queued = [], events = [];
  const host = create({
    backend: "prime-touch-only",
    emit: (name, event) => events.push([name, event]),
    timers: { setTimeout: (fn) => queued.push(fn), clearTimeout() {}, clearInterval() {} },
  });
  await host.handle("connect", ["PRIME:1"]);
  const image = await host.handle("prime-firmware-choose", []);
  assert.deepEqual(await host.handle("prime-firmware-flash", [image]), { started: true });
  for (const run of queued) run();
  const [name, done] = events.at(-1);
  assert.equal(name, "prime-flash-progress");
  assert.deepEqual(
    [done.stage, done.percent, done.runningVersion, done.versionVerified, done.coolDownSec],
    ["done", 100, "4.28", true, 10],
  );
  host.dispose();
});
