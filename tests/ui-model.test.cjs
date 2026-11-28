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
