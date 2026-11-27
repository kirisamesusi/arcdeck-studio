"use strict";
const test = require("node:test"),
  assert = require("node:assert/strict");
const C = require("../desktop/src/color-model.js");
test("palette color conversion preserves RGB colors and achromatic hue", () => {
  for (let r = 0; r <= 255; r += 17)
    for (let g = 0; g <= 255; g += 17)
      for (let b = 0; b <= 255; b += 17) {
        const hex =
          "#" + [r, g, b].map((x) => x.toString(16).padStart(2, "0")).join("");
        assert.equal(C.toHex(C.fromHex(hex)), hex);
      }
  assert.equal(C.fromHex("#808080", 240).h, 240);
  assert.equal(C.fromHex("#000000", 120).h, 120);
  assert.equal(C.toHex({ h: 360, s: 1, v: 1 }), "#ff0000");
  assert.equal(C.toHex({ h: 120, s: 1, v: 1 }), "#00ff00");
  assert.equal(C.toHex({ h: 240, s: 1, v: 1 }), "#0000ff");
});
test("palette dragging clamps outside bounds to the correct edge colors", () => {
  assert.equal(C.toHex({ h: 0, ...C.point(-10, -10, 400, 200) }), "#ffffff");
  assert.equal(C.toHex({ h: 0, ...C.point(500, -10, 400, 200) }), "#ff0000");
  assert.equal(C.toHex({ h: 240, ...C.point(200, 300, 400, 200) }), "#000000");
  assert.deepEqual(C.point(200, 100, 400, 200), { s: 0.5, v: 0.5 });
});
