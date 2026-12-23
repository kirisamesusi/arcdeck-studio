const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  portraitZoom,
  cabinetCircle,
  maximizedCabinet,
  cabinetGeometry,
  displaySignature,
  matchCabinetDisplay,
  resolveWindowShell,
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

const portrait = {
  id: 42,
  label: "Panel",
  size: { width: 1080, height: 1920 },
  bounds: { x: -1080, y: -250, width: 1080, height: 1920 },
  workArea: { x: -1080, y: -250, width: 1080, height: 1880 },
};
const landscape = {
  id: 7,
  label: "Desk",
  size: { width: 1920, height: 1080 },
  bounds: { x: 0, y: 0, width: 1920, height: 1080 },
};
const savedSig = displaySignature(portrait);

test("landscape never accepts cabinet requests, even after rotation", () => {
  const display = { ...landscape, id: portrait.id, label: portrait.label };
  assert.deepEqual(
    resolveWindowShell({
      display,
      isFullScreen: true,
      cabinetRequested: true,
      savedSig,
    }),
    { shell: "desktop", shouldFullScreen: false, areaKind: "bounds" },
  );
  assert.equal(matchCabinetDisplay([display], savedSig), null);
  assert.equal(
    matchCabinetDisplay([display, { ...portrait, id: 53 }], savedSig),
    null,
  );
  assert.equal(cabinetGeometry(display.bounds, display.bounds, 1, true), null);
});

test("ordinary portrait windows and unrelated fullscreen do not opt in", () => {
  for (const isFullScreen of [false, true]) {
    const state = resolveWindowShell({
      display: portrait,
      isFullScreen,
      isMaximized: false,
    });
    assert.equal(state.shell, "desktop");
    assert.equal(state.shouldFullScreen, false);
  }
  assert.equal(
    cabinetGeometry(portrait.workArea, portrait.bounds, 0.75, false),
    null,
  );
});

test("portrait maximize keeps desktop shell and legacy caption compensation", () => {
  const state = resolveWindowShell({
    display: portrait,
    isFullScreen: false,
    isMaximized: true,
  });
  assert.deepEqual(state, {
    shell: "desktop",
    shouldFullScreen: false,
    areaKind: "workArea",
  });
  const area = portrait[state.areaKind];
  const content = { ...area, y: area.y + 31, height: area.height - 31 };
  const { diameter, x, bottom, circleX, circleBottom } = cabinetGeometry(
    area,
    content,
    0.75,
    true,
  );
  assert.deepEqual(
    { diameter, x, bottom },
    maximizedCabinet(area, content, 0.75, true),
  );
  assert.equal(circleX, 720);
  assert.ok(Math.abs(circleBottom * 0.75 - 9.4) < 1e-9);
});

test("cabinet fullscreen takes precedence over maximize and uses full bounds", () => {
  const state = resolveWindowShell({
    display: portrait,
    isFullScreen: true,
    isMaximized: true,
    cabinetRequested: true,
  });
  assert.deepEqual(state, {
    shell: "cabinet",
    shouldFullScreen: true,
    areaKind: "bounds",
  });
  const area = portrait[state.areaKind];
  const g = cabinetGeometry(area, area, 0.75, true);
  assert.equal(g.diameter, 1440);
  assert.equal(g.topVisibleH, 625);
  assert.equal(g.beamBottom, 1126);
  assert.equal(g.circleX, 720);
  assert.ok(Math.abs(g.circleBottom - 12.8) < 1e-9);
});

test("CAD bands and 522 mm opening fit the scaled panel, including narrow displays", () => {
  for (const [width, height] of [
    [864, 1536],
    [1440, 2560],
    [2160, 3840],
    [900, 1920],
  ]) {
    const area = { x: -width, y: 125, width, height };
    const zoom = portraitZoom(width, height);
    const g = cabinetGeometry(area, area, zoom, true);
    assert.equal(g.topVisibleH, g.beamTop);
    assert.ok(g.beamTop < g.beamBottom);
    assert.equal(
      g.circleDiameter,
      Math.min(width, (height * 522) / 946) / zoom,
    );
    const radius = g.circleDiameter / 2;
    const center = height / zoom - g.circleBottom - radius;
    assert.ok(center > g.beamBottom && center + radius <= height / zoom);
    assert.ok(g.circleX >= radius && g.circleX + radius <= width / zoom);
    if (width / height === 9 / 16)
      assert.ok(Math.abs((center * zoom) / height - 0.7175) < 0.002);
  }
});

test("a differently named portrait reusing the saved ID cannot steal the cabinet", () => {
  const reused = { ...portrait, label: "Office" };
  const panel = { ...portrait, id: 52 };
  assert.equal(matchCabinetDisplay([reused], savedSig), null);
  assert.equal(matchCabinetDisplay([reused, panel], savedSig), panel);
  assert.equal(matchCabinetDisplay([{ ...landscape, id: portrait.id }, panel], savedSig), panel);
  assert.equal(matchCabinetDisplay([reused, panel, { ...panel, id: 53 }], savedSig), null);
  const unnamed = { ...portrait, label: "" };
  assert.equal(matchCabinetDisplay([unnamed], savedSig), unnamed);
});

test("remembered portrait prefers id, then a unique label and size after hotplug", () => {
  assert.deepEqual(savedSig, {
    id: 42,
    label: "Panel",
    width: 1080,
    height: 1920,
    portrait: true,
  });
  const replugged = { ...portrait, id: 52 };
  const resized = { ...portrait, size: { width: 864, height: 1536 } };
  const other = { ...replugged, label: "Office" };
  assert.equal(matchCabinetDisplay([replugged, resized], savedSig), resized);
  assert.equal(
    matchCabinetDisplay([landscape, replugged], savedSig),
    replugged,
  );
  assert.equal(matchCabinetDisplay([other], savedSig), null);
  assert.equal(matchCabinetDisplay([{ ...resized, id: 52 }], savedSig), null);
  assert.equal(
    matchCabinetDisplay([replugged, { ...portrait, id: 53 }], savedSig),
    null,
  );
  assert.equal(matchCabinetDisplay([portrait], null), null);
  assert.equal(
    resolveWindowShell({ display: replugged, savedSig }).shouldFullScreen,
    true,
  );
  assert.equal(
    resolveWindowShell({ display: other, savedSig }).shouldFullScreen,
    false,
  );
});
