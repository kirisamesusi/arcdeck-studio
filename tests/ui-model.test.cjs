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
