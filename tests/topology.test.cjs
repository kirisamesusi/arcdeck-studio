const { test } = require("node:test");
const assert = require("node:assert/strict");
const { regions, viewBox } = require("../desktop/src/topology.js");
test("game topology keeps all 34 logical channel identities", () => {
  assert.equal(viewBox, "0 0 900 900");
  assert.equal(regions.length, 34);
  assert.deepEqual(
    regions.map((r) => r.name),
    [
      ...Array.from({ length: 8 }, (_, i) => "A" + (i + 1)),
      ...Array.from({ length: 8 }, (_, i) => "B" + (i + 1)),
      "C1",
      "C2",
      ...Array.from({ length: 8 }, (_, i) => "D" + (i + 1)),
      ...Array.from({ length: 8 }, (_, i) => "E" + (i + 1)),
    ],
  );
  assert.ok(
    regions.every(
      (r, i) =>
        r.index === i && r.path.startsWith("M ") && r.path.endsWith(" Z"),
    ),
  );
});
test("orientation matches game: D1 north, A1 upper right, C1 right/C2 left", () => {
  const byName = Object.fromEntries(regions.map((r) => [r.name, r]));
  assert.equal(byName.D1.label[0], 450);
  assert.ok(byName.D1.label[1] < 150);
  assert.ok(byName.A1.label[0] > 450 && byName.A1.label[1] < 450);
  assert.ok(byName.C1.label[0] > 450 && byName.C2.label[0] < 450);
  assert.ok(byName.E1.label[1] < byName.C1.label[1]);
  assert.ok(byName.E5.label[1] > byName.C1.label[1]);
  assert.equal(
    regions.filter((r) => r.path.includes(" A 400 400 ")).length,
    16,
  );
});
