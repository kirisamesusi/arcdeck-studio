"use strict";
// Curva live main-key presence (cmd1 capMask bit 6, snapshot
// buttonPresenceMask) + A1..A8 split into an outer key band (button-on,
// mint) and an inner touch sector (touch-on, sky) that never paint each other.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const M = require("../desktop/src/ui-model.js");
const Mock = require("../desktop/src/mock-host.js");
const Topology = require("../desktop/src/topology.js");
const { decodeSnapshot, CAP_CURVA_BUTTON_PRESENCE } = require("../desktop/src/protocol.cjs");

const root = path.join(__dirname, "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
const CSS = read("desktop/src/style.css");
const RENDERER = read("desktop/src/renderer.js");

// ---- protocol: same reserved-bit decode as io/studio_config.cpp ----

test("decodeSnapshot: buttonPresenceMask only with capMask & 64, decoded from reserved bits", () => {
  assert.equal(CAP_CURVA_BUTTON_PRESENCE, 64);
  const b = Buffer.alloc(164);
  b[22] = 0x80 | 1; // A8 plugged + calibrated
  b[163] = (0b010101 << 2) | 0b11; // A1/A3/A5 plugged + zones 32/33 active
  const legacy = decodeSnapshot(b);
  assert.equal("buttonPresenceMask" in legacy, false, "legacy firmware: field omitted");
  assert.equal("buttonPresenceMask" in decodeSnapshot(b, 32 | 8), false, "other caps only");
  const s = decodeSnapshot(b, 64 | 32);
  assert.equal(s.buttonPresenceMask, 0x3f00 | 0x80 | 0x15);
  // Reserved bits never leak into the existing fields.
  assert.equal(s.calibrated, true);
  assert.equal(s.linkDirty, null);
  assert.deepEqual(s.active.slice(32), [true, true]);
  assert.equal(s.active.slice(0, 32).some(Boolean), false);
  b[22] = 0xc0;
  b[163] = 0xff;
  assert.equal(decodeSnapshot(b, 64).buttonPresenceMask, 0x3fff);
  b[22] = 0;
  b[163] = 0b11;
  assert.equal(decodeSnapshot(b, 64).buttonPresenceMask, 0x3f00, "no key plugged");
  // Contract parity with the native host.
  assert.match(read("io/studio_config.cpp"),
    /0x3f00 \| \(flags & 0xc0\) \| \(bytes\[163\] >> 2\)/);
});

// ---- ui-model: live presence drives A1..A8, legacy fallback intact ----

test("curvaButtonPresence: integer mask → 0x3f00 | A-bits, anything else → null (legacy)", () => {
  assert.equal(M.curvaButtonPresence({ buttonPresenceMask: 0x3f05 }), 0x3f05);
  // Function keys are forced present even if a host forgot bit 8..13.
  assert.equal(M.curvaButtonPresence({ buttonPresenceMask: 0x05 }), 0x3f05);
  assert.equal(M.curvaButtonPresence({ buttonPresenceMask: 0 }), 0x3f00);
  for (const s of [null, undefined, {}, { buttons: 0x3fff }, { buttonPresenceMask: "16383" },
    { buttonPresenceMask: null }, { buttonPresenceMask: 1.5 }])
    assert.equal(M.curvaButtonPresence(s), null);
});

test("curvaVisibleKeys: live mask is authoritative over manual and optical lab", () => {
  const auto = M.preferences(),
    manual = { ...auto, presenceMode: "manual", manualMask: 3 },
    unplugged = { selected: 255, verified: 1, present: 0, floating: 1, paused: false };
  for (let live = 0; live < 256; live += 17) {
    const want = 0x3f00 | live;
    assert.equal(M.curvaVisibleKeys(255, auto, null, 0, 0x3f00 | live), want);
    assert.equal(M.curvaVisibleKeys(3, manual, unplugged, 0, 0x3f00 | live), want);
    assert.equal(M.curvaVisibleKeys(0, auto, unplugged, 0xff, live), want);
  }
  // Hot-plug: a key unplugged at idle disappears, plugging it back restores it.
  assert.equal(M.curvaVisibleKeys(255, auto, null, 0, M.curvaButtonPresence({ buttonPresenceMask: 0x3ffe })), 0x3ffe);
  assert.equal(M.curvaVisibleKeys(255, auto, null, 0, M.curvaButtonPresence({ buttonPresenceMask: 0x3fff })), 0x3fff);
});

test("curvaVisibleKeys: no buttonPresenceMask keeps the legacy inputPresenceMask / lab path", () => {
  const auto = M.preferences(),
    manual = { ...auto, presenceMode: "manual", manualMask: 3 },
    lab = { selected: 255, verified: 0, present: 0, floating: 255, paused: false };
  for (const live of [null, undefined]) {
    assert.equal(M.curvaVisibleKeys(255, auto, lab, 0, live), 0x3fff);
    assert.equal(M.curvaVisibleKeys(255, auto, { ...lab, verified: 4 }, 0, live), 0x3fff ^ 4);
    assert.equal(M.curvaVisibleKeys(3, manual, { ...lab, verified: 4 }, 0, live), 0x3f03);
    assert.equal(M.curvaVisibleKeys(0, auto, null, 0, live), 0x3f00);
  }
  // Same as the pre-existing four-argument call.
  assert.equal(M.curvaVisibleKeys(255, auto, { ...lab, verified: 4 }, 0), 0x3fff ^ 4);
  const old = { product: "Curva RP2040-Zero", psocLink: 1, inputPresenceMask: 1023 };
  assert.equal(M.curvaVisibleKeys(M.presence(M.inputSupportMask("curva", old), 0, auto), auto, null, 0,
    M.curvaButtonPresence({ buttons: 0 })), 0x3fff);
});

test("six function keys are always present and assignable, whatever the live A mask", () => {
  const auto = M.preferences(),
    manualNone = { ...auto, presenceMode: "manual", manualMask: 0 };
  for (const live of [0, 0x3f00, 0x3f5a, 0x3fff, null])
    for (const prefs of [auto, manualNone])
      assert.equal(M.curvaVisibleKeys(0, prefs, null, 0, live) & 0x3f00, 0x3f00);
  // The binding buttons depend only on the link / busy state, never on presence.
  assert.match(RENDERER, /querySelectorAll\("\.key-bind"\)\s*\.forEach\(\(el\) => \(el\.disabled = !rp \|\| busy\)\);/);
  // Tiles are "absent" only when their bit 8..13 is clear (never on Curva).
  assert.match(RENDERER, /tile\.classList\.toggle\("absent", !\(mask & \(1 << \(i \+ 8\)\)\)\);/);
  assert.match(RENDERER, /tile\.classList\.toggle\("on", !!\(fresh && last\.buttons & \(1 << \(i \+ 8\)\)\)\);/);
});

test("curvaInputSummary: live presence wins the hint, legacy hints unchanged", () => {
  const auto = M.preferences();
  assert.equal(M.curvaInputSummary(0x3fff, 0, auto, 0x3f05).hint, "实时检测在位 2 主键 / 6 功能键");
  assert.equal(M.curvaInputSummary(0x3fff, 0, auto).hint, "支持 8 主键 / 6 功能键，未按过的键待验证");
  assert.equal(M.curvaInputSummary(null, 0, auto, null).hint, "未报告支持数量，未按过的键待验证");
});

// ---- topology: outer key band geometry ----

test("topology: A1..A8 carry a key band between the divider radius and the inset outer edge", () => {
  const { inner, outer } = Topology.buttonRingRadii;
  assert.deepEqual([inner, outer], [380, 397]);
  const A = Topology.regions.slice(0, 8);
  assert.ok(A.every((r) => typeof r.buttonRing === "string"));
  assert.ok(Topology.regions.slice(8).every((r) => r.buttonRing === undefined));
  for (const [i, r] of A.entries()) {
    assert.match(r.buttonRing, /^M [\d. ]+ A 397 397 0 0 1 [\d. ]+ L [\d. ]+ A 380 380 0 0 0 [\d. ]+ Z$/);
    const pts = r.buttonRing.match(/-?\d+(?:\.\d+)?/g).map(Number);
    // M x y | A 397 397 0 0 1 x y | L x y | A 380 380 0 0 0 x y
    const corners = [[pts[0], pts[1]], [pts[7], pts[8]], [pts[9], pts[10]], [pts[16], pts[17]]];
    const radius = ([x, y]) => Math.hypot(x - 450, y - 450);
    const angle = ([x, y]) => ((Math.atan2(x - 450, 450 - y) * 180) / Math.PI + 360) % 360;
    assert.ok(Math.abs(radius(corners[0]) - 397) < 0.01 && Math.abs(radius(corners[1]) - 397) < 0.01);
    assert.ok(Math.abs(radius(corners[2]) - 380) < 0.01 && Math.abs(radius(corners[3]) - 380) < 0.01);
    // Strictly inside the sector's 8.5°..36.5° span (inset by the stroke).
    for (const c of corners) {
      const a = (angle(c) - i * 45 + 360) % 360;
      assert.ok(a > 8.5 && a < 36.5, `A${i + 1} corner at ${a}°`);
    }
  }
});

// ---- style.css: touch and key never paint each other ----

function cssRules(css) {
  const src = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const rules = [];
  let i = 0;
  const block = (from) => {
    let depth = 0;
    for (let j = from; j < src.length; j++) {
      if (src[j] === "{") depth++;
      else if (src[j] === "}" && --depth === 0) return j;
    }
    return src.length;
  };
  while (i < src.length) {
    const open = src.indexOf("{", i);
    if (open < 0) break;
    const head = src.slice(i, open).trim();
    const close = block(open);
    if (!head.startsWith("@")) {
      const decls = Object.fromEntries(
        src.slice(open + 1, close).split(";").map((d) => d.split(":"))
          .filter((p) => p.length >= 2).map(([k, ...v]) => [k.trim(), v.join(":").trim()]),
      );
      for (const sel of head.split(",")) rules.push({ sel: sel.trim().replace(/\s+/g, " "), decls });
    }
    i = close + 1;
  }
  return rules;
}
const RULES = cssRules(CSS);
const SENSOR = /^(html\[data-theme="dark"\] )?\.sensor((?:\.[\w-]+)*) (path\.[\w-]+|text)$/;
// Computed `prop` of `target` in a .sensor with `classes` (top-level rules).
function computed(target, classes, prop, dark = false) {
  let best = null;
  RULES.forEach((rule, order) => {
    const m = SENSOR.exec(rule.sel);
    if (!m || !(prop in rule.decls) || m[3] !== target || (m[1] && !dark)) return;
    const need = m[2].split(".").filter(Boolean);
    if (!need.every((c) => classes.includes(c))) return;
    const spec = [(m[1] ? 1 : 0) + 1 + need.length + (target === "text" ? 0 : 1), (m[1] ? 1 : 0) + 1];
    const key = spec[0] * 1e6 + spec[1] * 1e4 + order;
    if (!best || key > best.key) best = { key, value: rule.decls[prop] };
  });
  return best?.value;
}

test("style.css: A sector split — zone answers touch only, button-ring answers key only", () => {
  const BASE = "#4a3f66";
  for (const dark of [false, true])
    for (const extra of [[], ["is-disabled"], ["is-isolated"], ["is-untrusted"]]) {
      const fill = (target, ...cls) => computed(target, [...cls, ...extra], "fill", dark);
      assert.equal(fill("path.zone"), BASE);
      assert.equal(fill("path.button-ring"), BASE);
      // Touch only: inner sky, outer band untouched.
      assert.equal(fill("path.zone", "touch-on"), "var(--sky)");
      assert.equal(fill("path.button-ring", "touch-on"), BASE);
      // Key only: outer band mint, inner sector untouched.
      assert.equal(fill("path.zone", "button-on"), BASE);
      assert.equal(fill("path.button-ring", "button-on"), "var(--mint)");
      // Both: neither covers the other.
      assert.equal(fill("path.zone", "touch-on", "button-on"), "var(--sky)");
      assert.equal(fill("path.button-ring", "touch-on", "button-on"), "var(--mint)");
      // Selection highlights the whole sector; live colours still win per surface.
      assert.equal(fill("path.zone", "selected"), "var(--lavender)");
      assert.equal(fill("path.button-ring", "selected"), "var(--lavender)");
      assert.equal(fill("path.zone", "selected", "button-on"), "var(--lavender)");
      assert.equal(fill("path.button-ring", "selected", "button-on"), "var(--mint)");
      assert.equal(fill("path.zone", "selected", "touch-on", "button-on"), "var(--sky)");
      assert.equal(fill("path.button-ring", "selected", "touch-on", "button-on"), "var(--mint)");
      // Labels live on the touch surface: a key press alone keeps them light.
      assert.equal(fill("text", "button-on"), undefined);
      assert.match(fill("text", "touch-on"), /var\(--(ink|dm-ink-candy)\)/);
    }
  // No rule ever lets a key paint the zone or a touch paint the band.
  for (const { sel, decls } of RULES) {
    if (!("fill" in decls)) continue;
    assert.doesNotMatch(sel, /\.button-on[^ ]* path\.zone$/, sel);
    assert.doesNotMatch(sel, /\.touch-on[^ ]* path\.button-ring$/, sel);
  }
  // The band never draws over the sector outline and never eats clicks.
  const ring = RULES.find((r) => r.sel === ".sensor path.button-ring").decls;
  assert.equal(ring.stroke, "none");
  assert.equal(ring["pointer-events"], "none");
  assert.match(CSS, /\.sensor path\.zone,\s*\.sensor path\.button-ring \{\s*transition: none;/);
  assert.match(CSS, /\[hidden\] \{\s*display: none !important;/);
});

// ---- renderer wiring ----

test("renderer: ring + divider created hidden per A key and toggled together by presence", () => {
  assert.match(RENDERER,
    /d: r\.buttonRing,\s*class: "button-ring",\s*id: "button-ring-" \+ i,\s*hidden: "",/);
  // Ring before divider so the dashed line sits on the seam.
  assert.ok(RENDERER.indexOf('class: "button-ring"') < RENDERER.indexOf('class: "button-divider"'));
  assert.match(RENDERER,
    /const split = !!\(connected && mask & \(1 << i\)\);\s*\$\("button-divider-" \+ i\)\.toggleAttribute\("hidden", !split\);\s*\$\("button-ring-" \+ i\)\.toggleAttribute\("hidden", !split\);/);
  // activeMask feeds the live firmware mask (null on legacy) into the model.
  assert.match(RENDERER, /M\.curvaVisibleKeys\(mask, prefs, liveOptics\(\), last\?\.buttons \?\? 0, liveButtonPresence\(\)\)/);
  assert.match(RENDERER, /function liveButtonPresence\(\) \{\s*return connected && backend === "curva" \? M\.curvaButtonPresence\(last\) : null;/);
  // button-on still needs the key's presence bit, so it never targets a hidden band.
  assert.match(RENDERER, /i < 8 &&\s*!!\(mask & \(1 << i\)\) &&\s*!!\(s\.buttons & \(1 << i\)\)/);
  // The TEST overlay clone drops every [id] element: no band, no divider —
  // the cloned disc is a pure touch view.
  assert.match(RENDERER, /copy\.querySelectorAll\("foreignObject, \[id\]"\)\.forEach\(\(el\) => el\.remove\(\)\);/);
  // `last` (and its buttonPresenceMask) never survives a reconnect.
  assert.match(RENDERER, /observedPresence = 0;\s*received = 0;\s*last = null;/);
});

// ---- mock host: models capMask & 64 ----

function dividersShown(snapshot, prefs = M.preferences()) {
  const mask = M.curvaVisibleKeys(0xff, prefs, null, snapshot.buttons, M.curvaButtonPresence(snapshot));
  return Array.from({ length: 8 }, (_, i) => !!(mask & (1 << i)));
}

test("mock host: live presence hot-plug drives the A dividers / key bands", async (t) => {
  const host = Mock.create({ backend: "curva", emit() {} });
  t.after(host.dispose);
  await host.handle("connect", ["MOCK1"]);
  const snap = () => host.handle("action", ["snapshot"]);
  let s = await snap();
  assert.equal(s.buttonPresenceMask, 0x3fff, "all keys plugged by default");
  assert.deepEqual(dividersShown(s), Array(8).fill(true));
  host.hint("curva-presence", 0b00000101);
  s = await snap();
  assert.equal(s.buttonPresenceMask, 0x3f05);
  assert.deepEqual(dividersShown(s), [true, false, true, false, false, false, false, false]);
  assert.equal(s.buttons & 0xfa, 0, "unplugged keys never report a press");
  // Even a manual "show nothing" choice yields to the live hardware mask.
  assert.deepEqual(dividersShown(s, { ...M.preferences(), presenceMode: "manual", manualMask: 0 }),
    [true, false, true, false, false, false, false, false]);
  host.hint("curva-presence", 0);
  s = await snap();
  assert.equal(s.buttonPresenceMask, 0x3f00);
  assert.deepEqual(dividersShown(s), Array(8).fill(false));
  host.hint("curva-presence", 0x1ff); // out of range: ignored
  host.hint("curva-presence", 0x80);
  assert.equal((await snap()).buttonPresenceMask, 0x3f80, "hot-plug A8");
});

test("mock host: legacy firmware, optical lab and PRIME omit buttonPresenceMask", async (t) => {
  for (const [backend, scenario] of [["curva", "curva-old-fw"], ["curva", "curva-optical"],
      ["prime-combo", ""], ["prime-keys-only", ""]]) {
    const host = Mock.create({ backend, scenario, emit() {} });
    t.after(host.dispose);
    await host.handle("connect", ["MOCK1"]);
    host.hint("curva-presence", 0);
    const s = await host.handle("action", ["snapshot"]);
    assert.equal("buttonPresenceMask" in s, false, `${backend}/${scenario}`);
    assert.equal(M.curvaButtonPresence(s), null);
  }
});
