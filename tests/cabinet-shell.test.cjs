"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const read = (name) => fs.readFileSync(path.join(__dirname, "../desktop/src", name), "utf8");
const states = require("../desktop/src/cabinet-states.js");
const input = require("../desktop/src/cabinet-input.js");
const topology = require("../desktop/src/topology.js");
const shell = read("cabinet-shell.js");
const views = read("cabinet-views.js");
const css = read("cabinet.css").replace(/\/\*[\s\S]*?\*\//g, "");
const html = read("index.html").replace(/<!--[\s\S]*?-->/g, "");
const matches = (source, re) => Array.from(source.matchAll(re), (m) => m[1]);

// Split only outside :is(...), attribute selectors, colour functions and strings.
function split(value, delimiter) {
  let depth = 0, quote, start = 0;
  const parts = [];
  for (let i = 0; i < value.length; i++) {
    const c = value[i];
    if (c === "\\") i++;
    else if (quote) {
      if (quote === c) quote = null;
    } else if (c === '"' || c === "'") quote = c;
    else if ("([".includes(c)) depth++;
    else if (")]".includes(c)) depth--;
    else if (!depth && delimiter.test(c)) {
      parts.push(value.slice(start, i).trim());
      start = i + 1;
    }
  }
  assert.ok(!depth && !quote, value);
  return [...parts, value.slice(start).trim()];
}

function checkRule(body) {
  for (const declaration of split(body, /;/).filter(Boolean)) {
    const colon = declaration.indexOf(":");
    assert.ok(colon > 0, declaration);
    const name = declaration.slice(0, colon).trim().toLowerCase();
    const value = declaration.slice(colon + 1).replace(/\s*!important\s*$/i, "").trim();
    assert.doesNotMatch(name, /(?:^|-)backdrop-filter$/);
    if (/^font(-family)?$/.test(name) && value !== "inherit")
      assert.match(value, /["']Noto Sans SC["']\s*,\s*["']Microsoft YaHei["']\s*,\s*sans-serif$/i);
    if (!/^(?:-webkit-)?box-shadow$/.test(name) || value === "none") continue;
    for (const item of split(value, /,/)) {
      const tokens = split(item, /\s/).filter(Boolean);
      if (tokens.includes("inset")) continue;
      const lengths = tokens.filter((t) => /^[+-]?(?:\d|\.\d)|^(?:calc|min|max|clamp)\(/i.test(t));
      assert.ok(lengths.length >= 2, item);
      assert.match(lengths[2] ?? "0", /^[+-]?(?:0+(?:\.0*)?|\.0+)(?:[a-z]+)?$/i, item);
      // A variable in the blur slot is unverifiable. A final colour token is OK.
      if (lengths.length === 2) assert.ok(tokens.length <= 3, item);
    }
  }
}
function selectors(source) {
  const result = [], stack = [];
  let start = 0;
  for (const { index } of source.matchAll(/[{}]/g)) {
    const text = source.slice(start, index).trim();
    start = index + 1;
    const parent = stack.at(-1);
    if (source[index] === "}") {
      assert.ok(stack.pop(), "unexpected }");
      if (parent === "rule") checkRule(text);
      else assert.equal(text, "");
    } else if (/^@media\b/i.test(text)) stack.push("media");
    else if (/^@(?:-webkit-)?keyframes\b/i.test(text)) stack.push("frames");
    else {
      assert.notEqual(parent, "rule", text);
      for (const selector of split(text, /,/)) {
        if (parent === "frames") assert.match(selector, /^(from|to|\d+(?:\.\d+)?%)$/);
        else {
          assert.ok(selector.startsWith('html[data-shell="cabinet"]'), selector);
          result.push(selector);
        }
      }
      stack.push("rule");
    }
  }
  assert.equal(stack.length, 0);
  assert.equal(source.slice(start).trim(), "");
  return result;
}

test("cabinet CSS scopes each selector, including media rules, and uses crisp shadows and CJK fallbacks", () => {
  assert.ok(selectors(css).length > 0);
  assert.doesNotMatch(css, /\bbackdrop-filter\s*:/i);
  assert.match(css, /\[data-cab-disc="false"\][^{]*\.touch-stage[^{]*\{[^}]*display:\s*none/);
  const scoped = 'html[data-shell="cabinet"] .a';
  assert.throws(() => selectors("@media screen {" + scoped + ", body {color:red}}"));
  assert.throws(() => checkRule("box-shadow: inset 0 0 3px red, rgb(1, 2, 3) 0 0 2px"));
  assert.throws(() => checkRule('font: 12px "Noto Sans SC", sans-serif'));
});

test("cabinet scripts respect CSP without inline styles or dynamic compilation", () => {
  for (const name of ["states", "input", "views", "shell"]) {
    const source = read("cabinet-" + name + ".js");
    assert.doesNotMatch(source, /\bstyle\s*=\s*\\?["'`]|\bsetAttribute\s*\(\s*["'`]style["'`]|\b(?:eval\s*\(|new\s+Function\b)|\bstyle\.cssText\s*=/i, name);
  }
});

test("styles and classic scripts load once, in dependency order", () => {
  const links = matches(html, /<link\b(?=[^>]*\brel=["']stylesheet["'])[^>]*\bhref=["']([^"']+)["']/gi);
  assert.deepEqual(links, ["style.css", "cabinet.css"]);
  const scripts = matches(html, /(<script\b[^>]*>)/gi);
  const chain = ["cabinet-states.js", "cabinet-input.js", "renderer.js", "cabinet-views.js", "cabinet-shell.js"];
  const src = scripts.map((tag) => tag.match(/\bsrc=["']([^"']+)["']/i)?.[1]);
  assert.deepEqual(src.slice(-chain.length), chain);
  assert.deepEqual(src.filter((name) => chain.includes(name)), chain);
  for (const tag of scripts.slice(-chain.length)) assert.doesNotMatch(tag, /\b(?:async|defer|module)\b/i);
});

test("all state bindings, combo actions and input notifications have handlers", () => {
  const cases = new Set(matches(shell, /\bcase\s+["']([^"']+)["']\s*:/g));
  const actions = new Set(matches(read("cabinet-input.js"), /\bonAction\(["']([^"']+)["']/g));
  function visit(obj) {
    for (const [name, value] of Object.entries(obj)) {
      if (["tap", "hold", "implicitHold"].includes(name)) actions.add(value);
      else if (value && typeof value === "object") visit(value);
    }
  }
  visit(states);
  for (const name of Object.keys(states.STATES)) {
    const token = new RegExp('(?:["\\x27]' + name + '["\\x27]|\\b' + name + '\\s*:)');
    assert.match(views, token, name);
    // Only auto-cal uses the telemetry gate. Zero drift starts the native timer directly.
    if (name.endsWith("-wait")) {
      const m = mount();
      m.click("menu.show");
      m.click("menu.pick", { index: 1 });
      m.click("calibration.pick", { index: states.CALIBRATION_ITEMS.indexOf(name.slice(0, -5)) });
      const confirm = name === "zero-drift-wait" ? "zero-drift-options" : "auto-cal-confirm";
      m.key(4);
      assert.equal(m.state().stateName, confirm);
      m.hold(null, 2500, 8);
      assert.equal(m.state().stateName, name);
      if (name === "zero-drift-wait") assert.deepEqual(m.calls, ["countdown"]);
      m.exit();
    } else assert.ok(token.test(shell), name);
  }
  for (const action of actions) {
    // The input engine consumes force and emits gate.ready with the active kind.
    if (action === "gate.force") assert.match(read("cabinet-input.js"), /action === "gate\.force"[^}]*sample\(t, true\)/);
    else assert.ok(cases.has(action), action);
  }
});

test("view callbacks, including factory-generated actions, reach the shell", () => {
  const sent = [
    ...matches(views, /\b(?:onUiAction|act)\(\s*["']([\w.-]+)["'](?!\s*\+)/g),
    ...matches(views, /\b(?:pillAction|pillSeg|pillStepper)\([^,]+,\s*["']([\w.]+)["']/g),
    ...["settings", "reader", "update"].map((page) => page + ".group"),
    ...matches(views, /\bwin\(["'](\w+)["']/g).map((id) => "win." + id),
    ...matches(views, /\b(?:yes|no):\s*\[["']([\w.]+)["']/g),
    ...matches(views, /\b(?:tiles|tabs)\([^\n]*?,\s*["']([\w]+\.(?:pick|group))["']/g),
  ];
  assert.ok(sent.includes("menu.pick") && sent.includes("win.close") && sent.includes("dirty.confirm"));
  for (const name of ["delay.applyRecommended", "delay.step", "delay.save", "light.timeout", "light.brightness",
    "light.toggle", "reader.poll", "reader.mode", "update.flashOnline", "com.adapt"])
    assert.ok(sent.includes(name), name);
  const handlers = new Set(matches(shell, /(?:\bcase\s+|action === )["']([^"']+)["']/g));
  for (const action of sent) assert.ok(handlers.has(action), action);
});

test("view classes have actual CSS selectors and native references exist", () => {
  const defined = new Set(matches(selectors(css).join("\n"), /\.(cab-[\w-]+)/g));
  const classes = matches(views, /(?:\bclass:\s*|\bdiv\(|,\s*|\bclassList\.add\()["'](cab-[\w-]+(?: cab-[\w-]+)*)["']/g)
    .flatMap((names) => names.split(" "));
  assert.ok(classes.includes("cab-arc-key") && classes.includes("cab-top"));
  for (const name of classes) assert.ok(defined.has(name), name);
  for (const id of matches(shell + views, /\$\(["']([\w-]+)["']\)/g))
    assert.ok(html.includes('id="' + id + '"'), id);
});

// Only layout is synthetic. Build real buttons, badges and click handlers,
// then hit-test the actual topology against fixed slots in a 1420 px disc.
function tileDOM(onUiAction) {
  class Element {
    children = [];
    dataset = {};
    attrs = new Map();
    style = { setProperty() {} };
    classes = new Set();
    classList = { toggle: (name, on) => on ? this.classes.add(name) : this.classes.delete(name) };
    setAttribute(name, value) {
      this.attrs.set(name, value);
      if (name === "class") this.classes = new Set(value.split(" "));
    }
    getAttribute(name) { return this.attrs.get(name); }
    removeAttribute(name) { this.attrs.delete(name); }
    toggleAttribute(name, on) { if (on) this.setAttribute(name, ""); else this.removeAttribute(name); }
    addEventListener(name, fn) { this[name] = fn; }
    append(...children) {
      for (const child of children) {
        if (typeof child === "string") this.textContent = child;
        else { child.parentElement = this; this.children.push(child); }
      }
    }
    replaceChildren(...children) { this.children = []; this.append(...children); }
    querySelectorAll(selector) {
      return this.children.flatMap((el) => el.classes.has(selector.slice(1)) ? [el] : el.querySelectorAll(selector));
    }
  }
  const document = {
    body: new Element(), documentElement: new Element(), querySelector: () => null,
    getElementById: () => null, createElement: () => new Element(), createElementNS: () => new Element(),
  };
  const window = { ArcDeckCabinetStates: states };
  vm.runInNewContext(views, { window, document });
  const dom = window.ArcDeckCabinetViews.createCabinetDOM({ onUiAction });
  const { circle, content } = dom.elements;
  circle.getBoundingClientRect = () => ({ left: 10, top: 1127, width: 1420, height: 1420 });
  const buttons = () => content.querySelectorAll(".cab-menu-tile");
  function paint(ctx) {
    if (!["menu", "calibration"].includes(ctx.stateName)) return;
    dom.renderCircleContent(ctx);
    dom.renderTopBody(ctx);
    const cols = ctx.stateName === "menu" ? 3 : 2;
    const width = (936 - (cols - 1) * 28) / cols;
    buttons().forEach((button, i) => {
      const left = 248 + (i % cols) * (width + 28);
      const top = 1509 + Math.floor(i / cols) * 344;
      button.parentElement.getBoundingClientRect = () =>
        ({ left, top, width, height: 316, right: left + width, bottom: top + 316 });
    });
  }
  return { ...dom, buttons, paint };
}

test("all arc fills stay inside local viewports, including the lower 4 and 5 keys", () => {
  const dom = tileDOM();
  dom.renderArcKeys(states.resolve("settings"));
  const plates = dom.elements.circle.querySelectorAll(".cab-arc-key");
  assert.equal(plates.length, 8);
  for (const plate of plates) {
    const [fill] = plate.querySelectorAll(".cab-arc-fill");
    const svg = fill.parentElement;
    const [x, y, w, h] = ["x", "y", "width", "height"].map((attr) => Number(svg.getAttribute(attr)));
    assert.ok(x > 0 && y > 0 && w < 500 && h < 500);
    assert.equal(svg.getAttribute("viewBox"), `0 0 ${w} ${h}`);
    assert.equal(Number(fill.getAttribute("width")), w);
    assert.equal(Number(fill.getAttribute("height")), h);
    const mid = Number(plate.getAttribute("data-key")) * 45 - 22.5;
    for (const angle of [mid - 18, mid, mid + 18]) {
      for (const r of [634, 680]) {
        const px = 710 + r * Math.sin(angle * Math.PI / 180);
        const py = 710 - r * Math.cos(angle * Math.PI / 180);
        assert.ok(x < px && px < x + w && y < py && py < y + h);
      }
    }
  }
  assert.match(css, /\.cab-arc-key:focus,\s*html\[data-shell="cabinet"\] \.cab-arc-key:focus-visible\s*\{\s*outline: none/);
});

test("info cards list each dirty title after the keybar, and only show clean when connected", () => {
  const dom = tileDOM();
  const top = dom.elements.top;
  const dirtyItems = ["触摸灵敏度", "灯光设置"];
  for (const stateName of ["menu", "calibration", "delay-config", "settings", "reader", "update", "advanced", "dirty-confirm"]) {
    dom.renderTopBody({ stateName, snapshot: { connected: true, dirtyItems } });
    const [list] = top.querySelectorAll(".cab-dirty-list");
    assert.ok(list.parentElement.children.at(-2).classes.has("cab-keybar"));
    assert.equal(list.querySelectorAll(".cab-dirty-label")[0].textContent, "未保存的修改");
    assert.deepEqual(list.querySelectorAll(".cab-dirty-chip").map((el) => el.textContent), dirtyItems);
    assert.match(list.querySelectorAll(".cab-dirty-hint")[0].textContent, /长按 4 键 2\.5s 保存/);
    assert.equal(top.querySelectorAll(".cab-dirty-clean").length, 0);
  }
  dom.renderTopBody({ stateName: "menu", snapshot: { connected: true, dirtyItems: [] } });
  assert.equal(top.querySelectorAll(".cab-dirty-list").length, 0);
  assert.equal(top.querySelectorAll(".cab-dirty-clean")[0].textContent, "✓ 当前所有设置均已保存");
  dom.renderTopBody({ stateName: "menu", snapshot: { connected: false, dirtyItems: [] } });
  assert.equal(top.querySelectorAll(".cab-dirty-clean").length, 0);
});

// Exercise the real controller and input engine with a deterministic clock.
// The DOM boundary records each actual listener, cancellation and view call.
function mount({ withTiles = false } = {}) {
  const calls = [], frames = new Map(), nodes = new Map();
  let enter, receive, click, state, tiles, time = 0, serial = 0;
  const snap = {
    page: "overview", connected: true, backend: "curva", epoch: 1,
    faultZones: [], disabledZones: [], mappedCodes: ["KeyD"], primeThresholds: [],
  };
  const listeners = new Set();
  class Target extends EventTarget {
    addEventListener(name, fn, options) {
      super.addEventListener(name, fn, options);
      const entry = { name, fn };
      listeners.add(entry);
      options.signal.addEventListener("abort", () => listeners.delete(entry));
    }
  }
  const node = (id) => {
    if (!nodes.has(id)) nodes.set(id, {
      id, dataset: {}, isConnected: true, matches: () => false,
      closest() { return this; },
      setAttribute() {}, removeAttribute() {}, dispatchEvent() {},
      click() { calls.push(id); },
    });
    return nodes.get(id);
  };
  const document = Object.assign(new Target(), {
    documentElement: { dataset: {} }, body: {}, getElementById: node,
    hasFocus: () => true, querySelector: () => null,
  });
  const actions = {
    getDialogState() {
      const dialog = [...nodes.values()].filter((el) => el.open).at(-1);
      return dialog ? { id: dialog.id, dialog } : null;
    },
    capturePreset: () => ({}),
    setPage(page) { snap.page = page; },
    openZeroDrift() {
      const dialog = node("curva-zero-drift-dialog");
      dialog.open = true;
      node("curva-zd-result").hidden = true;
      node("curva-zd-start").click = () => {
        calls.push("countdown");
        dialog.dataset.phase = "counting";
      };
      node("curva-zd-cancel").click = () => { dialog.open = false; };
    },
    toast(message) { calls.push(message); },
    beginTune() {}, finishTune() {}, getZoneSensitivity: () => 10,
    selectZone: (zone) => calls.push(zone),
  };
  const bridge = {
    actions, getSnapshot: (owned) => {
      const top = actions.getDialogState();
      return { ...snap, uiLocked: top ? top.id !== owned : snap.uiLocked };
    }, onCabinetEnter(fn) { enter = fn; },
    subscribe(fn) { receive = fn; return () => calls.push("unsubscribe"); },
  };
  const controls = [];
  const noop = () => {};
  const window = Object.assign(new Target(), {
    __arcdeckCabinetBridge: bridge, ArcDeckCabinetStates: states, ArcDeckCabinetInput: input,
    ArcDeckTopology: topology,
    localStorage: { getItem: () => '{"topY":0,"circleY":0,"circleScale":1}' },
    ArcDeckCabinetViews: { createCabinetDOM({ onUiAction }) {
      click = onUiAction;
      if (withTiles) tiles = tileDOM(onUiAction);
      return {
        elements: { content: { contains: () => true } },
        applyGeometry: noop, renderTopBar({ activeHold }) { state.activeHold = activeHold; },
        renderArcKeys: noop, renderZoneHoldRing: noop,
        renderEdgeArcs: noop, renderTopBody: noop, updateLiveLevels(s) { state.liveKeys = s.functionKeys; },
        renderCircleContent(ctx) { state = ctx; tiles?.paint(ctx); },
        resolveTileFromZones: (zones, regions) => tiles.resolveTileFromZones(zones, regions),
        setTouchingTile: (index) => tiles.setTouchingTile(index),
        getFocusables: () => controls, destroy: () => calls.push("destroy"),
      };
    } },
  });
  vm.runInNewContext(shell, {
    window, document, AbortController, Event, queueMicrotask, performance: { now: () => time },
    MutationObserver: class { observe() {} disconnect() { calls.push("disconnect"); } },
    requestAnimationFrame(fn) { frames.set(++serial, fn); return serial; },
    cancelAnimationFrame(id) { assert.ok(frames.delete(id)); },
  });
  enter({ shell: "cabinet" });
  return {
    document, window, frames, calls, listeners, snap, controls, node, receive, click, actions, tiles,
    pointer(type, target) {
      const event = new Event(type, { cancelable: true });
      Object.defineProperty(event, "target", { value: target });
      return document.dispatchEvent(Object.assign(event, { button: 0, isPrimary: true }));
    },
    touch(...zones) { receive("telemetry", { active: Array.from({ length: 34 }, (_, i) => zones.includes(i)) }); },
    tick(ms) {
      const [[id, frame]] = frames;
      frames.delete(id);
      frame(time += ms);
    },
    tap(...zones) { this.touch(...zones); this.tick(30); this.touch(); },
    state: () => state, key: (key) => click("arc.click", { key }),
    exit: () => receive("window-state", { shell: "desktop" }),
    hold(zone, ms, buttons = 0) {
      const active = Array.from({ length: 34 }, (_, i) => i === zone);
      for (const end = time + ms; time <= end; time += 100)
        receive("telemetry", { active, buttons });
    },
  };
}

function menu(backend = "curva") {
  const m = mount({ withTiles: true });
  m.snap.backend = backend;
  m.click("menu.show");
  return m;
}

test("menu and calibration use the first tap to select and a fresh tap to open", () => {
  const m = menu();
  for (const [page, size, zone, destination] of [
    ["menu", 6, 8, "calibration"], ["calibration", 4, 9, "delay-config"],
  ]) {
    const buttons = m.tiles.buttons();
    assert.equal(buttons.length, size);
    assert.equal(m.state().cursor, 0);
    m.touch(zone);
    m.tick(29);
    assert.ok(!buttons[1].classes.has("is-touching"));
    m.tick(1);
    assert.ok(buttons[1].classes.has("is-touching"));
    m.hold(zone, 1500);
    assert.equal(m.state().stateName, page);
    assert.equal(m.state().cursor, 0);
    m.touch();
    assert.ok(!buttons[1].classes.has("is-touching"));
    assert.equal(m.state().stateName, page);
    assert.equal(m.state().cursor, 1);
    assert.equal(buttons[1].getAttribute("aria-current"), "true");
    assert.equal(buttons[0].getAttribute("aria-current"), undefined);
    assert.equal(buttons[1].querySelectorAll(".cab-tile-badge")[0].textContent, "▶ 已选 · 再拍进入");
    m.tap(zone);
    assert.equal(m.state().stateName, destination);
  }
  m.exit();
});

test("a touch follows both advanced and unsaved confirmation paths, with no taps inside dialogs", () => {
  const m = menu();
  m.tap(10);
  assert.equal(m.state().cursor, 5);
  m.tap(10);
  assert.equal(m.state().stateName, "advanced-confirm");
  m.tap(10);
  assert.equal(m.state().stateName, "advanced-confirm");
  m.key(5);
  m.snap.dirty = true;
  m.tap(8);
  assert.equal(m.state().cursor, 1);
  m.tap(8);
  assert.equal(m.state().stateName, "dirty-confirm");
  m.tap(8);
  assert.equal(m.state().stateName, "dirty-confirm");
  m.key(5);
  assert.equal(m.state().cursor, 1);
  m.snap.dirty = false;
  m.tap(8);
  m.snap.dirty = true;
  m.tap(13);
  m.tap(13);
  assert.equal(m.state().stateName, "dirty-confirm");
  m.exit();
});

test("physical keys, arc clicks, mouse tiles and PRIME touch share the cursor", () => {
  const m = menu("prime-combo");
  m.tap(8);
  m.receive("telemetry", { keys: 8 });
  m.receive("telemetry", { keys: 0 });
  assert.equal(m.state().stateName, "calibration");
  assert.equal(m.tiles.buttons().length, 3);
  m.key(5);
  m.key(6);
  assert.equal(m.state().cursor, 0);
  m.hold(null, 0, 4);
  m.hold(null, 0);
  m.key(3);
  assert.equal(m.state().cursor, 2);
  m.tap(9);
  assert.equal(m.state().stateName, "settings");
  m.tap(8);
  assert.equal(m.state().stateName, "settings");
  m.key(5);
  m.tiles.buttons()[1].click();
  assert.equal(m.state().stateName, "calibration");
  m.exit();
});

test("tied, missed and unmapped touches stay silent, while a strict majority selects", () => {
  const m = menu();
  assert.equal(m.tiles.resolveTileFromZones([8, 9], topology.regions), -1);
  assert.equal(m.tiles.resolveTileFromZones([9], undefined), -1);
  m.touch(8, 9);
  m.tick(30);
  m.touch(8);
  m.tick(60);
  m.touch();
  m.tap(0);
  assert.equal(m.state().stateName, "menu");
  assert.equal(m.state().cursor, 0);
  assert.deepEqual(m.calls, []);
  m.tap(8, 9, 27);
  assert.equal(m.state().cursor, 2);
  m.exit();
});

test("old, faulty and disabled contacts never leak into a menu vote", () => {
  const m = mount({ withTiles: true });
  m.snap.disabledZones = [8];
  m.snap.faultZones = [15];
  m.touch(10);
  m.click("menu.show");
  m.tick(60);
  m.touch();
  m.tap(8, 15);
  assert.equal(m.state().cursor, 0);
  m.tap(8, 15, 9);
  assert.equal(m.state().cursor, 2);
  m.exit();
});

test("release rechecks device and safety flags even before the next scheduled refresh", () => {
  for (const change of [
    { faultZones: [8] }, { disabledZones: [8] }, { uiLocked: true },
    { connected: false }, { backend: "prime-keys-only" }, { epoch: 2 },
  ]) {
    const m = menu();
    m.key(3);
    m.touch(8);
    m.tick(30);
    Object.assign(m.snap, change);
    m.touch();
    assert.equal(m.state().stateName, "menu");
    assert.equal(m.state().cursor, 1);
    m.exit();
  }
});

test("a held tile loses its pressed class immediately on blur, expiry, UI lock or navigation", async () => {
  for (const reason of ["blur", "stale", "lock", "navigate"]) {
    const m = menu();
    const button = m.tiles.buttons()[1];
    m.touch(8);
    m.tick(30);
    assert.ok(button.classes.has("is-touching"));
    if (reason === "blur") m.window.dispatchEvent(new Event("blur"));
    if (reason === "stale") m.tick(271);
    if (reason === "navigate") m.key(5);
    if (reason === "lock") {
      m.snap.uiLocked = true;
      m.receive("state");
      await Promise.resolve();
    }
    assert.ok(!button.classes.has("is-touching"), reason);
    m.touch();
    assert.equal(m.state().cursor, 0);
    assert.equal(m.state().stateName, reason === "navigate" ? "overview" : "menu");
    m.exit();
  }
});

test("keys-only PRIME ignores even injected touch frames and updates badges on backend change", async () => {
  const m = menu("prime-keys-only");
  const badge = () => m.tiles.buttons()[0].querySelectorAll(".cab-tile-badge")[0].textContent;
  assert.equal(badge(), "▶ 已选 · 4 进入");
  m.tap(8);
  assert.equal(m.state().cursor, 0);
  m.key(3);
  m.key(4);
  assert.equal(m.state().stateName, "calibration");
  assert.equal(badge(), "▶ 已选 · 4 进入");
  m.touch(9);
  m.snap.backend = "prime-combo";
  m.receive("capabilities");
  await Promise.resolve();
  assert.equal(badge(), "▶ 已选 · 再拍进入");
  m.tick(60);
  m.touch();
  assert.equal(m.state().cursor, 0);
  m.tap(9);
  assert.equal(m.state().cursor, 1);
  m.exit();
});

test("desktop transition aborts listeners, cancels the latest frame and disposes exactly once", async () => {
  const m = mount();
  const root = m.document.documentElement;
  assert.equal(root.dataset.shell, "cabinet");
  for (const name of ["keydown", "beforeinput", "blur", "focus", "visibilitychange"])
    assert.ok([...m.listeners].some((entry) => entry.name === name), name);
  const [[id, frame]] = m.frames;
  m.frames.delete(id);
  frame(500);
  m.exit();
  await Promise.resolve();
  assert.ok(!("shell" in root.dataset));
  assert.equal(m.listeners.size, 0);
  assert.equal(m.frames.size, 0);
  assert.deepEqual(m.calls.sort(), ["destroy", "disconnect", "unsubscribe"]);
});

test("sticky zone crosses tune at 3 s, alerts at 10 s and dismisses until released", () => {
  const m = mount();
  m.hold(7, 3000);
  assert.equal(m.state().stateName, "tune");
  m.hold(7, 6900);
  assert.equal(m.state().stateName, "sticky-alert");
  assert.equal(m.state().stickyZone, 7);
  m.click("sticky.dismiss");
  m.hold(7, 11000);
  assert.equal(m.state().stateName, "tune");
  m.exit();
});

test("tune refuses unapplied drafts and retains its original value across a sticky alert", async () => {
  for (const backend of ["curva", "prime-combo"]) {
    const m = mount();
    m.snap.backend = backend;
    let draft = 75, value = 10;
    m.actions.capturePreset = () => draft === value ? {} : null;
    m.actions.setZoneSensitivityRam = (_, next) => { draft = value = next; return true; };
    m.actions.revertZoneSensitivity = (zone, original) => {
      m.calls.push([zone, original]);
      draft = value = original;
      return true;
    };
    m.hold(7, 3000);
    assert.equal(m.state().stateName, "overview");
    assert.match(m.calls[0], /应用或保存/);
    assert.equal(draft, 75);
    draft = value;
    m.hold(null, 0);
    m.hold(7, 3000);
    m.key(2);
    assert.equal(value, 11);
    m.hold(7, 6900);
    assert.equal(m.state().stateName, "sticky-alert");
    m.key(5);
    assert.equal(m.state().stateName, "tune");
    m.key(5);
    await new Promise(setImmediate);
    assert.deepEqual(m.calls.at(-1), [7, 10]);
    assert.equal(value, 10);
    assert.equal(m.state().stateName, "overview");
    m.exit();
  }
});

test("zone navigation wraps in both directions and stops when all 34 are excluded", async () => {
  const m = mount();
  m.snap.disabledZones = [33];
  m.snap.faultZones = [32];
  m.hold(0, 3000);
  m.key(6);
  m.key(3);
  assert.deepEqual(m.calls, [0, 31, 0]);
  m.snap.disabledZones = Array.from({ length: 34 }, (_, i) => i);
  m.receive("state");
  await Promise.resolve();
  m.key(3);
  assert.equal(m.state().stateName, "overview");
  m.exit();
});

test("a shrinking form keeps the highlighted target actionable", async () => {
  const m = mount();
  m.controls.push(m.node("first"), m.node("second"));
  m.click("menu.show");
  m.click("menu.pick", { index: 2 });
  m.key(3);
  m.controls.pop();
  m.receive("state");
  await Promise.resolve();
  m.key(4);
  assert.deepEqual(m.calls, ["first"]);
  m.exit();
});

test("discard card clicks and short mouse holds cannot advance, a full hold advances once", async () => {
  const m = mount();
  m.snap.dirty = true;
  m.actions.exitCabinetMode = () => m.calls.push("exit");
  m.click("win.exit");
  const card = tileDOM(m.click);
  card.renderCircleContent(m.state());
  const [row] = card.elements.content.querySelectorAll(".cab-align-readout");
  const button = row.children[1];
  assert.equal(button.textContent, "长按不保存继续");
  assert.match(row.parentElement.children[1].textContent, /可长按 4 保存，长按 3 不保存继续，按 5 取消/);
  button.click();
  m.key(3);
  const el = m.node("discard");
  el.dataset.key = button.getAttribute("data-key");
  m.pointer("pointerdown", el);
  m.tick(2499);
  assert.equal(m.state().activeHold.key, 3);
  assert.equal(m.state().activeHold.progress, 2499 / 2500);
  m.pointer("pointerup", el);
  button.click();
  m.tick(1);
  assert.equal(m.state().stateName, "dirty-confirm");
  assert.deepEqual(m.calls, []);
  m.pointer("pointerdown", el);
  m.tick(1250);
  await Promise.resolve();
  assert.equal(m.state().activeHold.progress, 0.5, "periodic snapshot keeps the pointer progress visible");
  m.tick(1249);
  assert.deepEqual(m.calls, []);
  m.tick(1);
  m.pointer("pointerup", el);
  assert.equal(m.pointer("click", el), false);
  assert.deepEqual(m.calls, ["exit"]);
  m.exit();
});

test("native unsaved buttons block direct clicks and share the hold timer with their keys", async () => {
  for (const [id, key] of [["unsaved-discard", 3], ["unsaved-save", 4]]) {
    const m = mount();
    const el = m.node(id);
    m.node("unsaved-dialog").open = true;
    m.receive("state");
    await Promise.resolve();
    assert.equal(m.pointer("click", el), false);
    m.pointer("pointerdown", el);
    m.tick(2499);
    assert.equal(m.state().activeHold.key, key);
    m.pointer("pointercancel", el);
    m.tick(1);
    assert.deepEqual(m.calls, []);
    m.pointer("pointerdown", el);
    m.tick(2500);
    assert.deepEqual(m.calls, [id]);
    m.exit();
  }
});

test("save and exit chains exactly once, only after a successful write on the same connection", async () => {
  for (const outcome of ["success", "failure", "disconnect", "unmount"]) {
    const m = mount();
    let finish;
    m.snap.dirty = true;
    m.actions.saveChanges = () => new Promise((resolve) => { finish = resolve; });
    m.actions.exitCabinetMode = () => m.calls.push("exit");
    m.click("win.exit");
    m.click("dirty.confirm");
    assert.equal(finish, undefined, "short clicks cannot save");
    m.hold(null, 2500, 8);
    assert.equal(typeof finish, "function");
    if (outcome === "disconnect") {
      m.snap.epoch++;
      m.snap.connected = false;
      m.receive("connection");
    }
    if (outcome === "unmount") m.exit();
    finish(outcome !== "failure");
    await new Promise(setImmediate);
    assert.equal(m.calls.filter((v) => v === "exit").length, Number(outcome === "success"));
    if (outcome === "failure") assert.equal(m.state().stateName, "dirty-confirm");
    if (outcome === "disconnect") assert.equal(m.state().stateName, "overview");
    if (outcome !== "unmount") m.exit();
  }
});

test("COM click is intercepted once and native approval needs a fresh hardware hold", async () => {
  const m = mount();
  const adapt = m.node("adapt-com"), dialog = m.node("com-confirm");
  let previews = 0;
  adapt.click = () => {
    const event = new Event("click", { cancelable: true });
    Object.defineProperty(event, "target", { value: adapt });
    if (m.document.dispatchEvent(event)) {
      previews++;
      dialog.open = true;
      m.receive("state");
    }
  };
  m.click("menu.pick", { index: 2 });
  adapt.click();
  assert.equal(m.state().stateName, "com-uac-confirm");
  assert.equal(previews, 0);
  m.key(4);
  await Promise.resolve();
  assert.equal(previews, 1);
  assert.equal(m.state().stateName, "modal-confirm");
  m.key(4);
  assert.deepEqual(m.calls, []);
  m.hold(null, 2500, 8);
  assert.deepEqual(m.calls, ["com-confirm-apply"]);
  dialog.open = false;
  m.receive("state");
  await Promise.resolve();
  assert.equal(m.state().stateName, "settings");
  m.exit();
});

test("advanced editing lock disarms exit until key 5 is released and held again", async () => {
  const m = mount();
  m.click("menu.pick", { index: 5 });
  m.key(4);
  m.hold(null, 2000, 16);
  m.snap.uiLocked = true;
  m.receive("state");
  await Promise.resolve();
  m.hold(null, 1000, 16);
  m.snap.uiLocked = false;
  m.receive("state");
  await Promise.resolve();
  m.hold(null, 3000, 16);
  assert.equal(m.state().stateName, "advanced");
  m.hold(null, 0);
  m.hold(null, 2500, 16);
  assert.equal(m.state().stateName, "menu");
  m.exit();
});

test("overview forwards all six upper bits immediately, including release and remapping", async () => {
  const m = mount();
  m.snap.functionKeys = Array.from({ length: 6 }, (_, i) => ({ keyName: "F" + (i + 1), pressed: false }));
  m.receive("state");
  await Promise.resolve();
  for (let bit = 0; bit < 6; bit++) {
    m.receive("telemetry", { buttons: 1 << (bit + 8) });
    assert.deepEqual(m.state().liveKeys.map((key) => key.pressed), m.snap.functionKeys.map((_, i) => i === bit));
    assert.equal(m.state().liveKeys[bit].keyName, "F" + (bit + 1));
  }
  m.receive("telemetry", { buttons: 0 });
  assert.ok(m.state().liveKeys.every((key) => !key.pressed));
  m.exit();
});

test("eight swatches match their CSS and keep-on controls native timeout and effect", () => {
  const colors = JSON.parse(views.match(/const SWATCHES = (\[.*\]);/)[1]);
  assert.equal(new Set(colors).size, 8);
  colors.forEach((color, i) => {
    const selector = '.cab-pill-swatch[data-swatch="' + i + '"]';
    assert.equal(css.split(selector)[1].match(/--cab-swatch:\s*(#[a-f0-9]+)/i)[1], color.toLowerCase());
  });
  assert.match(views, /setMuted\(effectRow, !awake\)/);
  assert.match(views, /setMuted\(timeoutRow, awake\)/);
  const m = mount();
  m.snap.lighting = { keepOn: false, brightness: 99 };
  m.actions.setLighting = (patch) => Object.assign(m.snap.lighting, patch);
  m.click("menu.pick", { index: 2 });
  m.click("settings.group", { index: 1 });
  for (const color of colors) {
    m.click("light.color", { color });
    assert.equal(m.snap.lighting.color, color);
  }
  m.click("light.brightness", { delta: 5 });
  assert.equal(m.snap.lighting.brightness, 100);
  m.click("light.toggle", { field: "keepOn" });
  m.click("light.effect", { effect: "gradient" });
  assert.equal(m.snap.lighting.keepOn, true);
  assert.equal(m.snap.lighting.idleEffect, "gradient");
  m.click("light.toggle", { field: "keepOn" });
  m.click("light.timeout", { minutes: 10 });
  assert.equal(m.snap.lighting.keepOn, false);
  assert.equal(m.snap.lighting.timeout, 10);
  m.exit();
});

test("key 4 leaves both color rows alone and key 5 cancels a mouse-opened picker", async () => {
  for (const [page, prefix, open] of [["settings", "light", "openColorPicker"], ["reader", "readerLight", "openReaderColorPicker"]]) {
    const m = mount();
    const picker = m.node("color-picker"), row = m.node(prefix + ".color");
    row.dataset.cabRow = row.id;
    row.querySelector = () => ({ click: () => m.click(prefix + ".picker") });
    m.controls.push(row);
    m.actions[open] = () => { picker.open = true; m.calls.push("open"); };
    m.node("color-cancel").click = () => { picker.open = false; m.calls.push("cancel"); };
    m.click("menu.pick", { index: states.PAGES.indexOf(page) });
    m.key(4);
    assert.deepEqual(m.calls, []);
    m.click(prefix + ".picker");
    await Promise.resolve();
    assert.equal(picker.open, true);
    m.hold(null, 0, 16);
    await Promise.resolve();
    assert.deepEqual(m.calls, ["open", "cancel"]);
    assert.equal(m.state().stateName, page);
    m.exit();
  }
});

test("native unsaved choices own the keys above firmware and restore the underlying dialog", async () => {
  for (const [mask, choice] of [[4, "discard"], [8, "save"], [16, "cancel"]]) {
    const m = mount();
    m.click("menu.pick", { index: states.PAGES.indexOf("update") });
    const fw = m.node("fw-flash-confirm"), unsaved = m.node("unsaved-dialog");
    fw.open = true;
    await Promise.resolve();
    unsaved.open = true;
    m.receive("state");
    await Promise.resolve();
    m.node("unsaved-" + choice).click = () => { unsaved.open = false; m.calls.push(choice); };
    m.hold(null, 2400, mask);
    if (choice !== "cancel") {
      assert.deepEqual(m.calls, []);
      m.hold(null, 0, mask);
    }
    await Promise.resolve();
    assert.deepEqual(m.calls, [choice]);
    assert.equal(fw.open, true);
    m.hold(null, 0);
    m.hold(null, 0, 16);
    assert.equal(m.calls.at(-1), "fw-confirm-cancel");
    m.exit();
  }
});

test("busy rows retain focus by rowId, reject writes and survive a cooldown ending mid-hold", async () => {
  const m = mount();
  m.snap.updates = { studioCanInstall: true };
  m.actions.startStudioUpdate = () => m.calls.push("install");
  const install = m.node("update.installStudio");
  install.dataset.cabRow = install.id;
  m.controls.push(m.node("group"), install);
  m.click("menu.pick", { index: states.PAGES.indexOf("update") });
  m.key(3);
  for (const aria of [false, true]) {
    install.disabled = !aria;
    install.getAttribute = (key) => key === "aria-disabled" && aria ? "true" : null;
    m.receive("state");
    await Promise.resolve();
    assert.equal(m.state().cursor, 1);
    m.key(2);
    m.hold(null, 2500, 8);
    m.hold(null, 0);
    assert.deepEqual(m.calls, []);
  }
  install.getAttribute = () => null;
  m.hold(null, 1800, 8);
  const replacement = m.node("rebuilt");
  replacement.dataset.cabRow = install.id;
  m.controls.splice(1, 1, m.node("update.checkStudio"), replacement);
  m.receive("state");
  await Promise.resolve();
  assert.equal(m.state().cursor, 2);
  m.hold(null, 600, 8);
  assert.deepEqual(m.calls, ["install"]);
  m.exit();
});

test("delay writes and calibration check new dirty edits before starting", async () => {
  const m = mount();
  m.actions.saveDelay = () => m.calls.push("save");
  m.click("menu.pick", { index: 1 });
  const save = m.node("delay.save");
  save.dataset.cabRow = save.id;
  m.controls.push(save);
  m.click("calibration.pick", { index: 1 });
  m.snap.dirty = true;
  m.hold(null, 2500, 8);
  assert.equal(m.state().stateName, "dirty-confirm");
  m.key(5);
  assert.equal(m.state().stateName, "delay-config");
  assert.deepEqual(m.calls, []);
  m.hold(null, 0);
  m.hold(null, 2500, 8);
  m.key(3);
  assert.equal(m.state().stateName, "dirty-confirm");
  assert.deepEqual(m.calls, []);
  m.hold(null, 0);
  m.hold(null, 2500, 4);
  assert.deepEqual(m.calls, ["save"]);
  m.key(5);
  m.snap.dirty = false;
  m.click("calibration.pick", { index: 2 });
  m.snap.dirty = true;
  m.hold(null, 0);
  m.hold(null, 2500, 8);
  assert.equal(m.state().stateName, "dirty-confirm");
  m.key(5);
  assert.equal(m.state().stateName, "auto-cal-confirm");
  m.exit();
});

test("reader light rows share the 2/7 controls with clicks and keep their own lighting draft", () => {
  const m = mount();
  const colors = JSON.parse(views.match(/const SWATCHES = (\[.*\]);/)[1]);
  const light = m.snap.readerLighting = {
    color: colors[0], brightness: 98, flashOnScan: false, keepOn: true, idleEffect: "solid", timeout: 5,
  };
  m.actions.setReaderLighting = (patch) => Object.assign(light, patch);
  m.actions.openReaderColorPicker = () => m.calls.push("picker");
  function row(id, button, choices = []) {
    const el = m.node("readerLight." + id);
    el.dataset.cabRow = el.id;
    el.querySelector = button;
    el.querySelectorAll = () => choices;
    m.controls.push(el);
  }
  function options(id, field, payload, values) {
    row(id, () => null, values.map((value) => ({
      getAttribute: () => String(light[field] === value),
      click: () => m.click("readerLight." + id, { [payload]: value }),
    })));
  }
  options("color", "color", "color", colors);
  row("brightness", (selector) => ({
    click: () => m.click("readerLight.brightness", { delta: selector.includes('="-1"') ? -5 : 5 }),
  }));
  for (const field of ["flashOnScan", "keepOn"])
    row(field, () => ({ click: () => m.click("readerLight.toggle", { field }) }));
  options("effect", "idleEffect", "effect", ["solid", "breathe", "gradient"]);
  options("timeout", "timeout", "minutes", [1, 3, 5, 10, 30]);
  m.click("menu.pick", { index: 3 });
  m.click("reader.group", { index: 1 });
  m.key(7);
  assert.equal(light.color, colors.at(-1));
  for (const color of colors) {
    m.key(2);
    assert.equal(light.color, color);
  }
  m.click("readerLight.picker");
  assert.deepEqual(m.calls, ["picker"]);
  m.key(3);
  m.key(2);
  assert.equal(light.brightness, 100);
  m.key(7);
  assert.equal(light.brightness, 95);
  m.key(3);
  m.key(7);
  assert.equal(light.flashOnScan, true);
  m.key(3);
  m.key(3);
  m.key(7);
  assert.equal(light.idleEffect, "gradient");
  m.key(6);
  m.key(2);
  assert.equal(light.keepOn, false);
  m.key(3);
  m.key(3);
  m.key(2);
  assert.equal(light.timeout, 10);
  m.exit();
});

test("reader save and direct Studio install require a full key 4 hold and fire once", () => {
  for (const [page, id] of [["reader", "readerLight.save"], ["update", "update.installStudio"]]) {
    const m = mount();
    m.snap.updates = { studioCanInstall: true };
    m.actions.saveReaderLighting = () => m.calls.push("reader");
    m.actions.startStudioUpdate = () => m.calls.push("update");
    const row = m.node(id);
    row.dataset.cabRow = id;
    m.controls.push(row);
    m.click("menu.pick", { index: states.PAGES.indexOf(page) });
    m.click(page + ".group", { index: 1 });
    m.click(id);
    m.key(4);
    m.hold(null, 2300, 8);
    m.hold(null, 0); // release frame at 2400 ms
    m.hold(null, 2400, 8);
    assert.deepEqual(m.calls, []);
    m.hold(null, 0, 8); // still down at 2500 ms
    assert.deepEqual(m.calls, [page]);
    m.hold(null, 3000, 8);
    assert.deepEqual(m.calls, [page]);
    m.exit();
  }
});

test("Studio check is immediate, details stay inline and an unavailable offer cannot install", () => {
  const m = mount();
  m.snap.updates = { studioCanInstall: true, studioSummary: "新版", studioNotes: ["修复显示"] };
  m.actions.checkStudioUpdate = () => m.calls.push("check");
  const row = m.node("update.installStudio");
  row.dataset.cabRow = row.id;
  m.controls.push(row);
  m.click("menu.pick", { index: 4 });
  m.click("update.group", { index: 1 });
  m.click("update.checkStudio");
  m.click("update.openStudio");
  assert.deepEqual(m.calls, ["check", "新版 · 修复显示"]);
  m.hold(null, 2000, 8);
  m.snap.updates.studioCanInstall = false;
  m.hold(null, 500, 8);
  assert.equal(m.calls.at(-1), "当前没有可安装的更新。");
  m.exit();
});

test("reader groups and PRIME test move the original nodes and restore placeholders on navigation and disposal", () => {
  for (const [id, page] of [["reader-stage", "reader"], ["prime-fullscreen-test", "overview"]]) {
    assert.ok(html.indexOf('id="page-' + page + '"') < html.indexOf('id="' + id + '"'));
    assert.ok(views.includes('portal.mount($("' + id + '")'));
  }
  assert.match(views, /function clearContent\(\) \{\s*portal.restoreWithin\(content\)/);
  assert.match(views, /function destroy\(\)[^}]*portal.restoreAll\(\)/);
  const m = mount();
  m.actions.setReaderMode = (mode) => m.calls.push(mode);
  m.actions.setReaderPollPref = (value) => m.calls.push(value);
  m.actions.probeReader = () => m.calls.push("probe");
  m.click("menu.pick", { index: 3 });
  m.click("reader.poll", { value: "felica" });
  m.click("reader.probe");
  m.click("reader.group", { index: 1 });
  assert.equal(m.state().groupIndex, 1);
  m.click("reader.mode", { value: "passthrough" });
  assert.deepEqual(m.calls, ["felica", "probe", "passthrough"]);
  m.exit();
});

test("delay-config routes by row identity and requires a fresh 2500 ms hold after changing rows", () => {
  const m = mount();
  m.actions.saveDelay = () => m.calls.push("save");
  m.actions.resetDelay = () => m.calls.push("reset");
  m.click("menu.pick", { index: 1 });
  for (const id of ["delay.button", "delay.reset", "delay.save"]) {
    const row = m.node(id);
    row.dataset.cabRow = id;
    m.controls.push(row);
  }
  m.click("calibration.pick", { index: 1 });
  assert.equal(m.state().stateName, "delay-config");
  m.key(3);
  m.hold(null, 2300, 8);
  m.hold(null, 0);
  m.key(3);
  m.hold(null, 2500, 8);
  m.hold(null, 0);
  m.key(6);
  m.hold(null, 2500, 8);
  assert.deepEqual(m.calls, ["save", "reset"]);
  m.exit();
});

test("package-release.mjs bundles all cabinet frontend assets", () => {
  const pkg = fs.readFileSync(path.join(__dirname, "../scripts/package-release.mjs"), "utf8");
  for (const asset of [
    "cabinet.css",
    "cabinet-states.js",
    "cabinet-input.js",
    "cabinet-views.js",
    "cabinet-shell.js",
  ]) {
    assert.ok(pkg.includes(`"${asset}"`), `package-release.mjs must bundle ${asset}`);
  }
});

test("cabinet-views hides local UF2 row while #fw-local-section is hidden and caps dirty chips", () => {
  const rendererSrc = fs.readFileSync(path.join(__dirname, "../desktop/src/renderer.js"), "utf8");
  assert.match(views, /file\.hidden\s*=\s*\$\("fw-local-section"\)\.hidden;/);
  assert.match(views, /dirtyItems\.slice\(0,\s*6\)/);
  assert.match(rendererSrc, /function showCabinetDialog\(dialog\)/);
  assert.match(rendererSrc, /showCabinetDialog\(dialog\)/);
  assert.match(rendererSrc, /dirtyDetails\s*=\s*items\.flatMap/);
});
