const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  portraitZoom,
  cabinetCircle,
  maximizedCabinet,
} = require("../desktop/src/display-layout.cjs");
test("portrait circle follows the 9:16 bottom-centered cabinet reference", () => {
  assert.deepEqual(cabinetCircle(1080, 1920), {
    diameter: 1080,
    x: 540,
    y: 1380,
  });
  assert.deepEqual(cabinetCircle(1440, 2560), {
    diameter: 1440,
    x: 720,
    y: 1840,
  });
  assert.deepEqual(cabinetCircle(1200, 1600), {
    diameter: 900,
    x: 600,
    y: 1150,
  });
});

test("maximized alignment compensates native caption and monitor origin", () => {
  const area = { x: 1920, y: 0, width: 1080, height: 1880 };
  const content = { x: 1920, y: 31, width: 1080, height: 1849 };
  const layout = maximizedCabinet(area, content, 0.75, true);
  assert.deepEqual(layout, { diameter: 1410, x: 720, bottom: 0 });
  const screenY =
    content.y +
    (content.height / 0.75 - layout.bottom - layout.diameter / 2) * 0.75;
  assert.equal(screenY, area.y + area.height - 1057.5 / 2);
  assert.equal(maximizedCabinet(area, content, 0.75, false), null);
});
test("portrait zoom uses logical monitor width once and is bounded", () => {
  assert.equal(portraitZoom(1080, 1920), 0.75);
  assert.equal(portraitZoom(864, 1536), 0.6); // 1080p panel at 125% Windows scaling.
  assert.equal(portraitZoom(1440, 2560), 1);
  assert.equal(portraitZoom(1920, 1080), 1);
  assert.equal(portraitZoom(400, 800), 0.5);
  assert.equal(portraitZoom(0, 1920), 1);
});
