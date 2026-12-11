const { test } = require("node:test");
const assert = require("node:assert/strict");
const M = require("../desktop/src/ui-model.js");
test("legacy display scale and all 999 values round-trip without floor drift", () => {
  assert.equal(M.thresholdDisplay(2000), 122);
  assert.equal(M.thresholdDisplay(0), 1);
  assert.equal(M.thresholdDisplay(65535), 0);
  for (let d = 1; d <= 999; d++)
    assert.equal(M.thresholdDisplay(M.thresholdRaw(d)), d);
  assert.throws(() => M.thresholdRaw(0));
  assert.throws(() => M.thresholdRaw(1000));
  assert.throws(() => M.thresholdRaw(1.5));
});
test("live intensity never displays negative or over-range samples", () => {
  assert.equal(M.intensity(13990, 14000), 0);
  assert.equal(M.intensity(14000, 14000), 0);
  assert.equal(M.intensity(65535, 0), 999);
});
test("typing an occupied channel swaps both mappings while preserving the permutation", () => {
  const start = Array.from({ length: 34 }, (_, i) => i),
    next = M.swapMapping(start, 0, 1);
  assert.equal(next[0], 1);
  assert.equal(next[1], 0);
  assert.equal(new Set(next).size, 34);
  assert.deepEqual(
    start,
    Array.from({ length: 34 }, (_, i) => i),
  );
  assert.deepEqual(M.swapMapping(next, 0, 0), start);
  assert.throws(() => M.swapMapping(start, 0, 34));
});
test("presence prioritizes explicit reports and never infers absent idle inputs as attached", () => {
  const p = M.preferences();
  assert.equal(M.presence(null, 0, p), 0);
  assert.equal(M.presence(null, 4, p), 4);
  assert.equal(M.presence(1023, 0, p), 1023);
  assert.equal(M.presence(0, 0x3fff, p), 0);
  p.presenceMode = "manual";
  p.manualMask = 7;
  assert.equal(M.presence(1023, 0, p), 7);
  assert.equal(M.countBits(1023 & 255), 8);
  assert.equal(M.countBits(1023 >> 8), 2);
});
test("keyboard listener maps U I O and F1/F2 to actual HID usages", () => {
  assert.deepEqual(
    ["KeyU", "KeyI", "KeyO", "F1", "F2"].map(M.keyUsage),
    [24, 12, 18, 58, 59],
  );
  assert.equal(M.keyName(24), "U");
  assert.equal(M.keyUsage("ShiftLeft"), null);
});
test("overview statistics: 34-bit trigger bitmask and the zone they describe", () => {
  const active = Array(34).fill(false);
  assert.equal(M.triggerMask(active), "0x000000000");
  active[0] = active[9] = true;
  assert.equal(M.triggerMask(active), "0x000000201");
  active[31] = true; // bit 31 must not turn the mask negative
  assert.equal(M.triggerMask(active), "0x080000201");
  active[32] = active[33] = true;
  assert.equal(M.triggerMask(active), "0x380000201");
  assert.equal(M.triggerMask(Array(34).fill(true)), "0x3FFFFFFFF");
  assert.equal(M.triggerMask(null), "0x000000000");
  // The selected zone wins; otherwise the strongest one; nothing → null.
  const levels = Array(34).fill(0);
  assert.equal(M.focusZone(null, levels), null);
  levels[5] = 40;
  levels[20] = 90;
  assert.equal(M.focusZone(null, levels), 20);
  assert.equal(M.focusZone(5, levels), 5);
  assert.equal(M.focusZone(0, null), 0);
  assert.equal(M.focusZone(null, null), null);
});

test("Curva self-calibration: idle stats, wrong-zone detection, gap guard, and 3-profile solver", () => {
  const idleRows = Array.from({ length: 34 }, (_, i) =>
    Array.from({ length: 20 }, (_, k) => 14000 + i * 50 + (k % 5) * 10),
  );
  const stats = M.curvaIdleStats(idleRows);
  assert.equal(stats.base[0], 14020);
  assert.equal(stats.noiseMax[0], 40); // peak-to-peak (14040 - 14000)
  assert.ok(stats.onMargin[0] >= 200);

  // Downward dip during idle is captured in peak-to-peak noiseMax
  const dipRows = idleRows.map((arr, i) =>
    i === 0 ? [...Array(19).fill(14000), 13700] : arr,
  );
  assert.equal(M.curvaIdleStats(dipRows).noiseMax[0], 300);
  // Firmware baseline glitch stuck low after calibrate is captured via idleFwDeltas
  const fwDeltas = Array.from({ length: 34 }, (_, i) =>
    Array(20).fill(i === 2 ? 400 : 10),
  );
  const glitchStats = M.curvaIdleStats(idleRows, fwDeltas);
  assert.equal(glitchStats.noiseMax[2], 400);
  assert.equal(M.curvaIdleUnstableZone(glitchStats), 2);
  assert.equal(M.curvaIdleUnstableZone(stats), null);

  // Idle frame
  const idleFrame = stats.base.map((b) => b + 15);
  assert.equal(M.classifyCurvaFrame(idleFrame, stats, 5).kind, "idle");

  // Gradual ramp absorbed by firmware baseline (raw +800 vs idle, only +160 vs fw baseline)
  const rampRaw = [...stats.base];
  const rampFwBase = [...stats.base];
  rampRaw[10] += 800;
  rampFwBase[10] += 640;
  assert.equal(
    M.classifyCurvaFrame(rampRaw, stats, 10, { fwBaseMapped: rampFwBase }).kind,
    "idle",
  );

  // Clean target press on zone 5 with mild crosstalk (+250) on neighbor 6
  const targetFrame = [...stats.base];
  targetFrame[5] += 2800;
  targetFrame[6] += 250;
  assert.equal(M.classifyCurvaFrame(targetFrame, stats, 5).kind, "target");

  // Wrong zone pressed while target is idle
  const wrongFrame = [...stats.base];
  wrongFrame[4] += 2600;
  const w1 = M.classifyCurvaFrame(wrongFrame, stats, 5);
  assert.equal(w1.kind, "wrong");
  assert.equal(w1.reason, "other-zone");
  assert.equal(w1.wrongZone, 4);

  // Neighbor much stronger than target (> dominanceGap)
  const bleedFrame = [...stats.base];
  bleedFrame[4] += 2600;
  bleedFrame[5] += 500;
  const w2 = M.classifyCurvaFrame(bleedFrame, stats, 5);
  assert.equal(w2.kind, "wrong");
  assert.equal(w2.reason, "stronger-other");
  assert.equal(w2.wrongZone, 4);

  // Hold progress + gap reset
  const samples = [];
  for (let t = 0; t <= 1120; t += 40) samples.push({ t, v: 2600 });
  const win = M.curvaPressWindow(samples, stats.onMargin[5]);
  assert.ok(win && win.length >= 20);
  const gapped = [
    { t: 0, v: 2600 },
    { t: 40, v: 2600 },
    { t: 500, v: 2600 },
    { t: 1100, v: 2600 },
  ];
  assert.equal(M.curvaPressWindow(gapped, stats.onMargin[5]), null);
  assert.equal(M.curvaPressHoldProgress(gapped, stats.onMargin[5]).elapsedMs, 0);

  // Measurement quality gate & 3 feel profiles
  assert.equal(M.curvaMeasureZone(14000, 20, [2600, 2600], { zone: 0 }), null); // too few samples
  assert.equal(M.curvaMeasureZone(14000, 20, Array(20).fill(300), { zone: 0 }), null); // too weak
  // B/C/E weak press (500) or shaky press dipping below absorption window (p10 < 650) is rejected
  assert.equal(M.curvaMeasureZone(14000, 10, Array(20).fill(500), { zone: 10 }), null);
  assert.equal(M.curvaMeasureZone(14000, 10, Array(20).fill(500), { zone: 16 }), null);
  const shakyBE = [...Array(4).fill(520), ...Array(16).fill(780)];
  assert.equal(M.curvaMeasureZone(14000, 10, shakyBE, { zone: 10 }), null);
  // Excessive noise whose minSafeRaw > thresholdRaw(999) is rejected
  assert.equal(M.curvaMeasureZone(14000, 8500, Array(20).fill(50000), { zone: 0 }), null);

  const measured = M.curvaMeasureZone(14000, 40, win, { zone: 5 });
  assert.ok(measured);
  const sens = M.curvaSolveThreshold(measured, "sensitive");
  const std = M.curvaSolveThreshold(measured, "standard");
  const firm = M.curvaSolveThreshold(measured, "firm");
  assert.ok(sens.display < std.display && std.display < firm.display);
  assert.equal(M.thresholdDisplay(std.raw), std.display);
  assert.ok(std.raw >= measured.minSafeRaw && std.raw < measured.pressMed);
  // Quantization never rounds below minSafeRaw
  const lowMeasured = M.curvaMeasureZone(14000, 10, Array(20).fill(700), { zone: 0 });
  assert.ok(lowMeasured);
  assert.ok(M.curvaSolveThreshold(lowMeasured, "sensitive").raw >= lowMeasured.minSafeRaw);
});
test("Curva global sensitivity presets (-5..+5) shift custom baselines by ±10 and preserve disabled zones", () => {
  const base = Array(34).fill(122);
  base[0] = 90;
  base[5] = 0; // disabled
  base[10] = 15; // near lower clamp
  const std = M.curvaPresetThresholds(base, 0);
  assert.equal(M.curvaMatchPreset(std, base), 0);
  assert.equal(std[5], 65535);
  const higher = M.curvaPresetThresholds(base, 3);
  assert.equal(M.thresholdDisplay(higher[0]), 60); // 90 - 30
  assert.equal(M.thresholdDisplay(higher[1]), 92); // 122 - 30
  assert.equal(higher[5], 65535);
  assert.equal(M.thresholdDisplay(higher[10]), 1); // clamped >= 1
  assert.equal(M.curvaMatchPreset(higher, base), 3);
  const lower = M.curvaPresetThresholds(base, -2);
  assert.equal(M.thresholdDisplay(lower[0]), 110); // 90 + 20
  assert.equal(M.curvaMatchPreset(lower, base), -2);
  // Single custom edit returns null
  const custom = [...std];
  custom[3] = M.thresholdRaw(140);
  assert.equal(M.curvaMatchPreset(custom, base), null);
});
test("Curva preset match prefers the picked level when clamped thresholds make levels ambiguous", () => {
  // Every enabled zone sits at 1, so levels 0..+5 all produce identical values.
  const base = Array(34).fill(1);
  base[7] = 0; // disabled zone
  const plus5 = M.curvaPresetThresholds(base, 5);
  assert.equal(M.curvaMatchPreset(plus5, base), 0); // order alone is ambiguous
  assert.equal(M.curvaMatchPreset(plus5, base, 5), 5);
  // A preferred level that does not match falls back to the normal search.
  assert.equal(M.curvaMatchPreset(plus5, base, -3), 0);
  assert.equal(M.curvaMatchPreset(plus5, base, 99), 0);
  // Re-enabling the zone at the picked level writes base − 50 (clamped), not base.
  const stored = Array(34).fill(122);
  stored[3] = 30;
  assert.equal(M.thresholdDisplay(M.curvaZoneToggleRaw(stored, 0, false, 5)), 72);
  assert.equal(M.thresholdDisplay(M.curvaZoneToggleRaw(stored, 3, false, 5)), 1);
});
test("metronome latency math computes signed beat offsets, trims outliers, and recommends clamping", () => {
  assert.equal(M.metronomeBeatOffset(1025, 1000, 600), 25);
  assert.equal(M.metronomeBeatOffset(1580, 1000, 600), -20);
  // Touch faster than button by 22 ms (with outliers trimmed)
  const touchFast = M.metronomeSummarize(
    [-120, -10, -12, -11, -9, -10, -11, -10, -12, 95],
    [-90, 11, 12, 10, 12, 11, 13, 12, 11, 130],
  );
  assert.equal(touchFast.faster, "touch");
  assert.equal(touchFast.recommendedTouchDelayMs, 22);
  assert.equal(touchFast.recommendedButtonDelayMs, 0);
  // Button faster than touch by 16 ms
  const btnFast = M.metronomeSummarize(
    [18, 20, 19, 21, 20, 19, 20, 21, 18, 20],
    [4, 3, 5, 4, 4, 3, 4, 5, 4, 4],
  );
  assert.equal(btnFast.faster, "button");
  assert.equal(btnFast.recommendedTouchDelayMs, 0);
  assert.equal(btnFast.recommendedButtonDelayMs, 16);
  // Within ±2 ms is treated as aligned
  const aligned = M.metronomeSummarize(
    Array(10).fill(5),
    Array(10).fill(6),
  );
  assert.equal(aligned.faster, "aligned");
  assert.equal(aligned.recommendedTouchDelayMs, 0);
  assert.equal(aligned.recommendedButtonDelayMs, 0);
  // Cross-path cadence bias (e.g. 20 ms button stream vs 10 ms touch stream = +5 ms bias)
  const biasComp = M.metronomeSummarize(
    Array(10).fill(10),
    Array(10).fill(15),
    { buttonCadenceBiasMs: 5 },
  );
  assert.equal(biasComp.faster, "aligned");
  assert.equal(biasComp.recommendedTouchDelayMs, 0);
});

// ---- Curva ITO 稳星 (docs/CURVA_ITO_ULTIMATE_SPEC.md v2.0) ----
// 20 idle frames. Every zone wobbles by offsets [0,2,4,2]; zone 5 has one
// +300 spike (frame 10), zone 6 sits above 58000, zone 7 drops to 0 once.
function itoIdleFrames(patch = () => null) {
  return Array.from({ length: 20 }, (_, k) =>
    Array.from({ length: 34 }, (_, i) => {
      const p = patch(i, k);
      if (p !== null) return p;
      const v = 14000 + i * 50 + [0, 2, 4, 2][k % 4];
      if (i === 5 && k === 10) return v + 300;
      if (i === 6) return 60000;
      if (i === 7 && k === 3) return 0;
      return v;
    }),
  );
}
const T400 = Array(34).fill(400);

test("Curva ITO touch modes: three persisted modes with ITO 稳星 as the default", () => {
  assert.equal(M.CURVA_TOUCH_MODES.length, 3);
  assert.deepEqual(
    M.CURVA_TOUCH_MODES.map((m) => [m.mode, m.label]),
    [
      [0, "经典 v1.6.1"],
      [1, "经典增强 v1.7+1.8"],
      [2, "ITO 稳星（推荐）"],
    ],
  );
  assert.equal(M.CURVA_TOUCH_MODE_DEFAULT, 2);
  assert.deepEqual(
    M.CURVA_TOUCH_MODES.filter((m) => m.recommended).map((m) => m.mode),
    [2],
  );
  assert.ok(Object.isFrozen(M.CURVA_TOUCH_MODES) && Object.isFrozen(M.CURVA_TOUCH_MODES[2]));
  assert.deepEqual(
    [0, 7, 8, 15, 16, 17, 18, 25, 26, 33, 34, -1].map(M.curvaZoneName),
    ["A1", "A8", "B1", "B8", "C1", "C2", "D1", "D8", "E1", "E8", "?", "?"],
  );
});

test("evaluateCurvaIdle: MAD sigma, p99, worst 16-frame range vs T/2 and saturation flags", () => {
  const thresholds = [...T400];
  thresholds[9] = 65535; // disabled zone has no T/2 ratio
  const s = M.evaluateCurvaIdle(itoIdleFrames(), thresholds);
  assert.equal(s.frames, 20);
  // Clean zone: mean 14002, MAD = 1 → sigma 1.48, p99 2, range 4 = 2% of T/2.
  assert.equal(s.mean[0], 14002);
  assert.equal(s.sigma[0], 1.48);
  assert.equal(s.p99[0], 2);
  assert.equal(s.range16[0], 4);
  assert.equal(s.rangeRatio[0], 0.02);
  assert.equal(s.saturated[0], false);
  // A single +300 spike leaves the robust sigma alone but shows in p99/range.
  assert.equal(s.sigma[5], 1.48);
  assert.equal(s.p99[5], 302);
  assert.equal(s.range16[5], 304);
  assert.equal(s.rangeRatio[5], 1.52);
  assert.equal(s.saturation[6], "high");
  assert.equal(s.saturation[7], "zero");
  assert.equal(s.saturated[6] && s.saturated[7], true);
  assert.equal(s.rangeRatio[9], null);
  assert.equal(M.evaluateCurvaIdle(itoIdleFrames()).rangeRatio[0], null);
  // Fewer than 16 frames, a short frame, NaN or a 33-zone threshold list are rejected.
  assert.throws(() => M.evaluateCurvaIdle(itoIdleFrames().slice(0, 15), T400));
  const short = itoIdleFrames();
  short[2] = short[2].slice(0, 33);
  assert.throws(() => M.evaluateCurvaIdle(short, T400));
  assert.throws(() =>
    M.evaluateCurvaIdle(itoIdleFrames((i, k) => (i === 1 && k === 1 ? NaN : null))),
  );
  assert.throws(() => M.evaluateCurvaIdle(itoIdleFrames(), Array(33).fill(400)));
});

// Light-press stats and crosstalk captures shared by L2 and the health card.
function itoL2Fixture() {
  const idle = M.evaluateCurvaIdle(itoIdleFrames(), T400);
  const press = Array(34).fill(null);
  press[0] = { p50: 3000, p05: 2600 }; // A1
  press[8] = [900, 1000, ...Array(18).fill(2000)]; // B1 raw deltas: p50 2000, p05 1000
  press[5] = { p50: 1000, p05: 900 }; // A6 noisy (floor 930) → low SNR
  press[6] = { p50: 3000, p05: 2600 }; // A7 saturated idle
  press[2] = { p50: 100, p05: 90 }; // A3 target below the 64 floor
  press[3] = { p50: 3000, p05: 1000 }; // A4 target capped by weak p05
  press[4] = [3000, 3000]; // too few samples
  const peaks = Array(34).fill(null);
  peaks[0] = Array(34).fill(0);
  peaks[0][0] = 3000;
  peaks[0][8] = 2200; // 73% → red line, above B1 T_on
  peaks[0][1] = 1500; // 50%
  peaks[0][2] = 600; // 20% → below report level
  peaks[8] = Array(34).fill(0); // no diagonal → falls back to B1 press p50 2000
  peaks[8][9] = 700; // 35%
  peaks[2] = Array(34).fill(0);
  peaks[2][2] = 1000;
  peaks[2][3] = 700; // exactly 70% is not over the red line
  return { idle, press, peaks, plan: M.computeCurvaL2Plan(idle, press, peaks) };
}

test("computeCurvaL2Plan: A/D 45% and B/C/E 35% of light press, bounded by noise_p99 and press_p05", () => {
  const { plan, idle } = itoL2Fixture();
  const z = plan.zones;
  assert.equal(z[0].ratio, 0.45);
  assert.equal(z[8].ratio, 0.35);
  // A1: 45% × 3000 = 1350 ≤ 85% × 2600; release line 0.65 T.
  assert.equal(plan.thresholds[0], 1350);
  assert.equal(z[0].ok, true);
  assert.equal(z[0].releaseLine, 877.5);
  assert.equal(z[0].marginP05, 1.93);
  assert.ok(z[0].snr > 2000);
  // B1 from raw deltas: 35% × 2000 = 700.
  assert.equal(z[8].p50, 2000);
  assert.equal(z[8].p05, 1000);
  assert.equal(plan.thresholds[8], 700);
  // A3 lifted to the 64 floor; A4 capped at 85% of p05.
  assert.equal(plan.thresholds[2], 64);
  assert.equal(plan.thresholds[3], 850);
  // A6: release line must clear 2 × p99 (302) → floor 930 > maxT 765.
  assert.equal(z[5].minT, 930);
  assert.equal(z[5].T, 930);
  assert.equal(z[5].ok, false);
  assert.equal(z[5].reason, "low-snr");
  assert.equal(z[6].reason, "saturated");
  assert.equal(plan.thresholds[6], null);
  assert.equal(z[1].reason, "no-press");
  assert.equal(z[4].reason, "no-press");
  assert.equal(plan.okCount, 4);
  assert.throws(() => M.computeCurvaL2Plan(idle, Array(33).fill(null)));
  assert.throws(() => M.computeCurvaL2Plan({}, Array(34).fill(null)));
  const badPeaks = Array(34).fill(null);
  badPeaks[0] = [1, 2, 3];
  assert.throws(() => M.computeCurvaL2Plan(idle, Array(34).fill(null), badPeaks));
});

test("computeCurvaL2Plan: diagnostic crosstalk arrows sorted by rise with >70% red line", () => {
  const { plan, idle, press } = itoL2Fixture();
  assert.deepEqual(
    plan.arrows.map((a) => [a.src, a.dst, a.ratioPct, a.redline]),
    [
      [0, 8, 73, true],
      [2, 3, 70, false],
      [0, 1, 50, false],
      [8, 9, 35, false],
    ],
  );
  assert.equal(plan.arrows[0].label, "A1 → B1 抬升 73%");
  assert.equal(plan.arrows[0].wouldTrigger, true); // 2200 > B1 T_on 700
  assert.equal(plan.arrows[2].wouldTrigger, false); // A2 has no T_on
  assert.equal(plan.redlineCount, 1);
  assert.deepEqual(M.computeCurvaL2Plan(idle, press).arrows, []);
});

test("computeCurvaL1FastPlan: ±25% refresh, noise floor wins, d/T margin and weak zones", () => {
  const idle = M.evaluateCurvaIdle(itoIdleFrames(), T400);
  const current = Array(34).fill(1000);
  current[5] = 500;
  current[10] = 2000;
  current[11] = 65535;
  const taps = Array(34).fill(null);
  taps[0] = Array(10).fill(2000); // A1: 45% → 900
  taps[8] = Array(5).fill(5000); // B1: 1750 wanted, +25% step → 1250
  taps[9] = Array(5).fill(1100); // B2: 385 wanted, −25% step → 750
  taps[10] = Array(4).fill(1000); // B3 from 2000: −25% → 1500 but taps only reach 0.67 T
  taps[12] = Array(5).fill(70); // B5: p05 too weak for the 64 floor
  taps[13] = [3000, 3000]; // too few taps
  const plan = M.computeCurvaL1FastPlan(idle, taps, current);
  const z = plan.zones;
  assert.deepEqual(
    [0, 8, 9, 10, 12].map((i) => [plan.thresholds[i], z[i].status]),
    [
      [900, "lowered"],
      [1250, "raised"],
      [750, "lowered"],
      [1500, "lowered"],
      [750, "low-snr"],
    ],
  );
  assert.equal(z[0].marginBefore, 2);
  assert.equal(z[0].marginAfter, 2.22);
  assert.equal(z[0].releaseLine, 585);
  assert.equal(z[9].marginAfter, 1.47);
  assert.equal(z[10].marginAfter, 0.67);
  assert.deepEqual(plan.weakZones, [10, 12]);
  // Noise floor (930 on A6) beats the step limit even without taps.
  assert.equal(plan.thresholds[5], 930);
  assert.equal(z[5].status, "raised-noise");
  assert.equal(z[1].status, "untested");
  assert.equal(z[13].status, "untested");
  assert.equal(plan.thresholds[13], 1000);
  assert.equal(z[6].status, "saturated");
  assert.equal(z[7].status, "saturated");
  assert.equal(plan.thresholds[6], 1000);
  assert.equal(z[11].status, "disabled");
  assert.equal(plan.thresholds[11], 65535);
  assert.equal(plan.changedCount, 6);
  assert.deepEqual(current.slice(0, 2), [1000, 1000]); // input untouched
  assert.throws(() => M.computeCurvaL1FastPlan(idle, taps, Array(34).fill(0)));
  assert.throws(() => M.computeCurvaL1FastPlan(idle, Array(33).fill(null), current));
});

test("buildCurvaHealthCard: contact / saturation / crosstalk verdicts, frame gaps and healthy zones", () => {
  const { idle, plan } = itoL2Fixture();
  const d = Array(34).fill(0);
  d[0] = 200;
  const status = {
    mode: 2,
    haveBase: true,
    calibrating: false,
    faultZones: [4, 99],
    gap8ms: 12,
    gap100ms: 2,
    base: Array(34).fill(14000),
    d,
    refBase: Array(34).fill(14000),
  };
  const card = M.buildCurvaHealthCard(status, idle, plan.arrows);
  const z = card.zones;
  assert.equal(z[0].level, "green");
  assert.equal(z[0].label, "健康");
  assert.equal(z[0].dRatio, 0.5);
  // Local instability (fault mask or 16-frame range > T/2) → contact.
  assert.equal(z[4].level, "red");
  assert.equal(z[4].label, "导电布接触/虚焊");
  assert.equal(z[4].fault, true);
  assert.equal(z[5].level, "red");
  assert.equal(z[5].kind, "contact");
  // Saturated idle wins over everything else on that zone.
  assert.equal(z[6].label, "走线饱和");
  assert.equal(z[7].label, "走线饱和");
  assert.equal(z[7].saturation, "zero");
  // Victim of a >70% rise is red; 50..70% is yellow; 35% stays green.
  assert.equal(z[8].level, "red");
  assert.equal(z[8].label, "跨线串扰需理线");
  assert.equal(z[8].crosstalkPct, 73);
  assert.equal(z[8].crosstalkFrom, 0);
  assert.equal(z[1].level, "yellow");
  assert.equal(z[1].kind, "crosstalk");
  assert.equal(z[3].level, "yellow"); // 70% is not the red line
  assert.equal(z[9].level, "green");
  assert.equal(card.global.floatingGround, false);
  assert.equal(card.global.gap100ms, 2);
  assert.equal(card.global.level, "red");
  assert.equal(card.global.notes.length, 2);
  assert.ok(card.global.notes[0].detail.includes(">100ms"));
  assert.equal(card.level, "red");
  assert.deepEqual(card.summary, { red: 5, yellow: 2, green: 27, disabled: 0, pending: 0 });
  // Only firmware status: saturation from base, missing baseline flagged globally.
  const bare = M.buildCurvaHealthCard({
    ...status,
    haveBase: false,
    faultZones: [],
    gap8ms: 0,
    gap100ms: 0,
    base: Object.assign(Array(34).fill(14000), { 20: 60000, 21: 0 }),
  });
  assert.equal(bare.zones[20].label, "走线饱和");
  assert.equal(bare.zones[21].saturation, "zero");
  assert.equal(bare.global.haveBase, false);
  assert.equal(bare.global.level, "red");
  const empty = M.buildCurvaHealthCard(null);
  assert.equal(empty.level, "green");
  assert.equal(empty.global.haveBase, null);
});

test("buildCurvaHealthCard: many zones noisy together means floating ground / gloves, not contacts", () => {
  // 14 zones wobble by [0,40,80,120]: range 120 = 60% of T/2, T/sigma ≈ 6.7.
  const idle = M.evaluateCurvaIdle(
    itoIdleFrames(
      (i, k) => 14000 + i * 50 + (i < 14 ? [0, 40, 80, 120] : [0, 2, 4, 2])[k % 4],
    ),
    T400,
  );
  const card = M.buildCurvaHealthCard({ mode: 2, haveBase: true, faultZones: [] }, idle, []);
  assert.equal(card.global.floatingGround, true);
  assert.equal(card.global.noisyZones, 14);
  assert.equal(card.zones[0].kind, "float");
  assert.equal(card.zones[0].label, "浮地50Hz/换手套");
  assert.equal(card.zones[0].level, "yellow");
  assert.equal(card.zones[20].label, "健康");
  assert.equal(card.global.kind, "float");
  assert.equal(card.level, "yellow");
  assert.deepEqual(card.summary, { red: 0, yellow: 14, green: 20, disabled: 0, pending: 0 });
});

test("exportCurvaDiagnosticsJson: reproducible JSON with mode label and no NaN leaks", () => {
  const { idle, plan } = itoL2Fixture();
  const status = {
    mode: 2,
    haveBase: true,
    calibrating: false,
    faultZones: [],
    gap8ms: 0,
    gap100ms: 0,
    base: Array(34).fill(14000),
    d: Array(34).fill(0),
    refBase: Array(34).fill(14000),
  };
  const healthCard = M.buildCurvaHealthCard(status, idle, plan.arrows);
  const report = {
    status,
    idleStats: idle,
    l2Plan: plan,
    healthCard,
    device: { serial: "X", drift: NaN },
  };
  const at = { generatedAt: "2026-12-09T00:00:00.000Z" };
  const text = M.exportCurvaDiagnosticsJson(report, at);
  assert.equal(text, M.exportCurvaDiagnosticsJson(report, at));
  const doc = JSON.parse(text);
  assert.equal(doc.schema, "arcdeck.curva-ito.diagnostics");
  assert.equal(doc.version, 1);
  assert.equal(doc.generatedAt, "2026-12-09T00:00:00.000Z");
  assert.equal(doc.mode.label, "ITO 稳星（推荐）");
  assert.equal(doc.device.drift, null);
  assert.equal(doc.l2.arrows[0].label, "A1 → B1 抬升 73%");
  assert.equal(doc.health.zones[8].label, "跨线串扰需理线");
  assert.equal(doc.idle.sigma.length, 34);
  assert.equal(doc.l1, null);
  assert.equal(JSON.parse(M.exportCurvaDiagnosticsJson({ status: { mode: "toString" } })).mode, null);
  assert.equal(JSON.parse(M.exportCurvaDiagnosticsJson(null)).status, null);
});

test("mock host: Curva ITO status, persisted mode switch and zero-drift with fault zones", async () => {
  const MockHost = require("../desktop/src/mock-host.js");
  const timers = {
    setInterval: () => 1,
    clearInterval() {},
    setTimeout: () => 1,
    clearTimeout() {},
  };
  const open = async (opts) => {
    const host = MockHost.create({ emit: () => {}, timers, ...opts });
    await host.handle("connect", ["MOCK1"]);
    return { host, act: (name, arg) => host.handle("action", [name, arg]) };
  };
  const { host, act } = await open({ backend: "curva" });
  let st = await act("curva-ito-status");
  assert.equal(st.mode, 2);
  assert.equal(st.haveBase, true);
  assert.equal(st.calibrating, false);
  assert.deepEqual(st.faultZones, []);
  assert.deepEqual([st.gap8ms, st.gap100ms], [0, 0]);
  for (const k of ["base", "d", "refBase"]) assert.equal(st[k].length, 34);
  st = await act("curva-ito-mode", { mode: 0, save: true });
  assert.equal(st.mode, 0);
  assert.equal((await act("curva-ito-status")).mode, 0);
  await assert.rejects(act("curva-ito-mode", { mode: 3 }));
  await assert.rejects(act("curva-ito-mode", { mode: 1, save: "yes" }));
  await assert.rejects(act("curva-zero-drift", { saveRef: 1 }));
  // Clean calibration: new base committed and saved as Flash reference.
  const ok = await act("curva-zero-drift", { saveRef: true });
  assert.equal(ok.ok, true);
  assert.equal(ok.savedRef, true);
  assert.deepEqual(ok.faultZones, []);
  assert.notDeepEqual(ok.newBase, ok.oldBase);
  st = await act("curva-ito-status");
  assert.deepEqual(st.base, ok.newBase);
  assert.deepEqual(st.refBase, ok.newBase);
  // A hand left on A8 fails that zone and keeps the old base.
  host.hint("press", 7);
  const fail = await act("curva-zero-drift", {});
  assert.equal(fail.ok, false);
  assert.deepEqual(fail.faultZones, [7]);
  assert.deepEqual(fail.newBase, fail.oldBase);
  assert.equal(fail.savedRef, false);
  assert.deepEqual((await act("curva-ito-status")).faultZones, [7]);
  host.hint("press", null);
  host.hint("curva-ito", { gap8ms: 4, gap100ms: 3 });
  st = await act("curva-ito-status");
  assert.deepEqual([st.gap8ms, st.gap100ms], [4, 3]);
  host.dispose();
  // Scenario: a panel with two bad zones never passes zero-drift.
  const faulty = await open({ backend: "curva", scenario: "curva-fault" });
  const r = await faulty.act("curva-zero-drift");
  assert.equal(r.ok, false);
  assert.deepEqual(r.faultZones, [3, 12]);
  faulty.host.dispose();
  const nobase = await open({ backend: "curva", scenario: "curva-nobase" });
  assert.equal((await nobase.act("curva-ito-status")).haveBase, false);
  assert.equal((await nobase.act("curva-zero-drift")).ok, true);
  assert.equal((await nobase.act("curva-ito-status")).haveBase, true);
  nobase.host.dispose();
  // PRIME boards have no Curva ITO engine.
  const prime = await open({ backend: "prime-combo" });
  await assert.rejects(prime.act("curva-ito-status"));
  prime.host.dispose();
});

// ---- Spec v2.0 field contract: ids/keys, per-zone idle view, severity, marginRatio, grade ----
// n flat idle frames at 10000; `zone(i, k)` may override zone i at frame k.
function curvaFlatFrames(n, zone = () => undefined) {
  return Array.from({ length: n }, (_, k) =>
    Array.from({ length: 34 }, (_, i) => zone(i, k) ?? 10000),
  );
}

test("CURVA_TOUCH_MODES: spec id/key/name alongside legacy mode/label", () => {
  assert.deepEqual(
    M.CURVA_TOUCH_MODES.map(({ id, key, name }) => ({ id, key, name })),
    [
      { id: 0, key: "classic", name: "经典 Curva (v1.6.1)" },
      { id: 1, key: "classic-plus", name: "经典增强 (v1.7+1.8)" },
      { id: 2, key: "ito-steady", name: "ITO 稳星（推荐）" },
    ],
  );
  for (const m of M.CURVA_TOUCH_MODES) assert.equal(m.id, m.mode);
  assert.equal(M.CURVA_TOUCH_MODES[M.CURVA_TOUCH_MODE_DEFAULT].key, "ito-steady");
});

test("evaluateCurvaIdle zones[]: { mean, sigma, p99, range, rangeRatio, saturated, zeroed }", () => {
  const frames = curvaFlatFrames(20, (i, k) =>
    i === 0 ? (k % 2 ? 10010 : 10000)
    : i === 1 ? 60000
    : i === 2 ? 0
    : i === 3 && k === 7 ? 10500
    : undefined,
  );
  const s = M.evaluateCurvaIdle(frames, Array(34).fill(100));
  assert.equal(s.zones.length, 34);
  assert.deepEqual(s.zones[0], {
    index: 0, name: "A1", mean: 10005, sigma: 7.41, p99: 5,
    range: 10, rangeRatio: 0.2, saturated: false, zeroed: false,
  });
  assert.deepEqual([s.zones[1].saturated, s.zones[1].zeroed], [true, false]);
  assert.deepEqual([s.zones[2].saturated, s.zones[2].zeroed], [false, true]);
  // MAD sigma ignores a lone spike; p99 / range / rangeRatio = range / (T/2) do not.
  assert.deepEqual(
    [s.zones[3].sigma, s.zones[3].p99, s.zones[3].range, s.zones[3].rangeRatio],
    [0, 500, 500, 10],
  );
  assert.equal(M.evaluateCurvaIdle(frames).zones[0].rangeRatio, null);
});

test("computeCurvaL2Plan: zone.threshold within 1..65534 and arrow severity ok/warn/danger", () => {
  const idle = M.evaluateCurvaIdle(curvaFlatFrames(16));
  const press = Array(34).fill(null);
  press[0] = { p50: 1000, p05: 900 }; // A1 45%
  press[8] = { p50: 1000, p05: 900 }; // B1 35%
  press[9] = { p50: 200000, p05: 199000 }; // clamps to 65534
  const xt = Array(34).fill(null);
  xt[0] = Array(34).fill(0);
  Object.assign(xt[0], { 0: 1000, 1: 750, 2: 600, 3: 400, 4: 200 });
  xt[8] = Array(34).fill(0); // no diagonal -> B1 press p50
  xt[8][9] = 500;
  const plan = M.computeCurvaL2Plan(idle, press, xt);
  assert.deepEqual(
    [0, 8, 9].map((i) => plan.zones[i].threshold),
    [450, 350, 65534],
  );
  for (const t of plan.thresholds)
    if (t !== null) assert.ok(Number.isInteger(t) && t >= 1 && t <= 65534);
  assert.deepEqual(
    plan.arrows.map(({ src, dst, peak, ratioPct, severity }) => ({ src, dst, peak, ratioPct, severity })),
    [
      { src: 0, dst: 1, peak: 750, ratioPct: 75, severity: "danger" },
      { src: 0, dst: 2, peak: 600, ratioPct: 60, severity: "warn" },
      { src: 8, dst: 9, peak: 500, ratioPct: 50, severity: "warn" },
      { src: 0, dst: 3, peak: 400, ratioPct: 40, severity: "ok" },
    ],
  );
  // Diagnostic only: crosstalk never moves thresholds.
  assert.deepEqual(plan.thresholds, M.computeCurvaL2Plan(idle, press).thresholds);
  xt[0][1] = 700; // exactly 70% stays warn
  assert.equal(M.computeCurvaL2Plan(idle, press, xt).arrows[0].severity, "warn");
});

test("computeCurvaL1FastPlan: per-zone and top-level marginRatio = tap d (p50) / new T", () => {
  const idle = M.evaluateCurvaIdle(curvaFlatFrames(16), Array(34).fill(100));
  const cur = Array(34).fill(400);
  cur[33] = 65535;
  const taps = Array(34).fill(null);
  taps[0] = [1000, 1000, 1000]; // → 450
  taps[8] = [2000, 2000, 2000]; // → 500 (+25% cap)
  taps[10] = [350, 350, 350]; // → 300 (−25% floor), weak
  taps[2] = [1000, 1000]; // too few
  taps[33] = [1000, 1000, 1000]; // disabled
  const plan = M.computeCurvaL1FastPlan(idle, taps, cur);
  assert.equal(plan.thresholds.length, 34);
  assert.equal(plan.marginRatio.length, 34);
  assert.deepEqual(
    [0, 8, 10, 2, 33].map((i) => [plan.thresholds[i], plan.marginRatio[i]]),
    [[450, 2.22], [500, 4], [300, 1.17], [400, null], [65535, null]],
  );
  assert.deepEqual(plan.marginRatio, plan.zones.map((z) => z.marginRatio));
  assert.deepEqual(plan.weakZones, [10]);
  assert.equal(plan.changedCount, 3);
});

test("buildCurvaHealthCard: index/grade/faulted/saturated and plain-language verdicts", () => {
  const idle = M.evaluateCurvaIdle(
    curvaFlatFrames(16, (i, k) =>
      i === 1 ? 60000 : i === 4 ? (k % 2 ? 10100 : 10000) : undefined,
    ),
    Array(34).fill(100),
  );
  const arrows = [
    { src: 5, dst: 6, ratioPct: 80, label: "A6 → A7 抬升 80%" },
    { src: 5, dst: 7, ratioPct: 55, label: "A6 → A8 抬升 55%" },
  ];
  const card = M.buildCurvaHealthCard({ faultZones: [3], haveBase: true, mode: 2 }, idle, arrows);
  const pick = ({ index, grade, snr, rangeRatio, saturated, faulted, crosstalkPct, verdict }) =>
    ({ index, grade, snr, rangeRatio, saturated, faulted, crosstalkPct, verdict });
  assert.deepEqual(pick(card.zones[0]), {
    index: 0, grade: "green", snr: 100, rangeRatio: 0, saturated: false,
    faulted: false, crosstalkPct: null, verdict: "健康",
  });
  assert.deepEqual(
    [1, 3, 4, 6, 7].map((i) => [card.zones[i].grade, card.zones[i].verdict]),
    [
      ["red", "走线寄生电容逼近饱和"],
      ["red", "检查导电布接触或焊点"],
      ["red", "检查导电布接触或焊点"],
      ["red", "跨线串扰超限请理线"],
      ["yellow", "跨线串扰超限请理线"],
    ],
  );
  assert.equal(card.zones[1].saturated, true);
  assert.equal(card.zones[3].faulted, true);
  assert.equal(card.zones[4].rangeRatio, 2);
  assert.equal(card.zones[6].crosstalkPct, 80);
  assert.deepEqual(card.summary, { red: 4, yellow: 1, green: 29, disabled: 0, pending: 0 });
  for (const z of card.zones) assert.equal(z.grade, z.level);
  // Panel-wide noise → floating ground / thick gloves.
  const hum = M.evaluateCurvaIdle(
    curvaFlatFrames(16, (_, k) => (k % 2 ? 10040 : 10000)),
    Array(34).fill(100),
  );
  const fl = M.buildCurvaHealthCard(null, hum);
  assert.equal(fl.global.floatingGround, true);
  assert.ok(fl.zones.every((z) => z.verdict === "疑似两脚浮地或手套偏厚" && z.grade === "red"));
  assert.ok(M.buildCurvaHealthCard(null).zones.every((z) => z.verdict === "健康" && z.grade === "green"));
});

test("exportCurvaDiagnosticsJson: mode carries spec id/key/name", () => {
  const doc = JSON.parse(
    M.exportCurvaDiagnosticsJson({ status: { mode: 0 } }, { generatedAt: "t" }),
  );
  assert.deepEqual(
    doc.mode,
    { id: 0, key: "classic", name: "经典 Curva (v1.6.1)", mode: 0, label: "经典 v1.6.1" },
  );
});
