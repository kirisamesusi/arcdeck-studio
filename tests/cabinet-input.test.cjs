"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const States = require("../desktop/src/cabinet-states.js");
const { createCabinetInput, shouldInterceptKeydown } = require("../desktop/src/cabinet-input.js");

const mask = (keys) => keys.reduce((m, k) => m | (1 << (k - 1)), 0);
const flags = (zones) => Array.from({ length: 34 }, (_, i) => zones.includes(i));

// Absolute times, with real frames every <=100 ms unless a test deliberately
// skips them. No sleeps, timers or dependency on the test runner's clock.
function replay(state = "overview", options = {}) {
  let t = 0,
    buttons = 0,
    active = flags([]);
  const events = [],
    changes = [];
  const input = createCabinetInput({
    state,
    ...options,
    now: () => t,
    onAction: (action, payload) => events.push({ t, action, payload }),
    onStateChange: (snapshot) => changes.push(snapshot),
  });
  function frame(keys, zones = []) {
    buttons = mask(keys);
    active = flags(zones);
    input.ingestTelemetry({ buttons, active });
  }
  function until(end) {
    assert.ok(end >= t);
    while (t < end) {
      t = Math.min(t + 100, end);
      input.ingestTelemetry({ buttons, active }, t);
      input.tick(t);
    }
  }
  return {
    input,
    frame,
    until,
    events,
    changes,
    snapshot: input.snapshot,
    actions: () => events.map((e) => e.action),
    hold: () => input.snapshot().activeHold,
    skipTo(end) {
      t = end;
      input.tick(t);
    },
  };
}

function replayTiles(state = "menu", result = 2) {
  const votes = [], pressed = [];
  const r = replay(state, {
    resolveTile(zones) { votes.push(zones); return result; },
    onTouchingTile(index) { pressed.push(index); },
  });
  return { ...r, votes, pressed };
}

test("tile voting collects staggered contacts for 30 ms, locks once and commits on full release", () => {
  const r = replayTiles();
  r.frame([], [8]);
  r.until(12);
  r.frame([], [8, 9]);
  r.until(29);
  r.frame([], [9, 27]);
  assert.deepEqual(r.votes, []);
  r.until(30);
  assert.deepEqual(r.votes, [[8, 9, 27]]);
  assert.deepEqual(r.pressed, [2]);
  r.frame([], [27]);
  r.until(11000);
  r.frame([], [11]);
  assert.deepEqual(r.actions(), []);
  assert.equal(r.votes.length, 1);
  r.frame([]);
  assert.deepEqual(r.pressed, [2, -1]);
  assert.deepEqual(r.actions(), ["tile.tap"]);
  assert.equal(r.events[0].payload.index, 2);
  r.frame([], [9]);
  r.until(11029);
  r.frame([]);
  assert.equal(r.votes.length, 1, "discard noise shorter than the window");
});

test("a miss stays locked through partial release and split PRIME key reports", () => {
  const r = replayTiles("calibration", -1);
  r.frame([], [8, 14]);
  r.until(30);
  r.input.ingestTelemetry({ keys: 0 }, 35);
  r.input.ingestTelemetry({ touch: flags([8]) }, 40);
  r.input.tick(100);
  r.input.ingestTelemetry({ touch: flags([]) }, 110);
  assert.deepEqual(r.votes, [[8, 14]]);
  assert.deepEqual(r.actions(), []);
  assert.ok(r.pressed.every((i) => i === -1));
});

test("only the two tile pages vote, and contacts from the previous page stay blocked individually", () => {
  for (const state of Object.keys(States.STATES)) {
    if (state === "menu" || state === "calibration") continue;
    const r = replayTiles(state);
    r.frame([], [8]);
    r.until(60);
    r.frame([]);
    assert.deepEqual(r.votes, [], state);
  }
  const r = replayTiles("overview");
  r.frame([], [8]);
  r.input.setState("menu");
  r.until(80);
  assert.deepEqual(r.votes, []);
  r.frame([], [8, 9]);
  r.until(110);
  assert.deepEqual(r.votes, [[9]]);
  r.input.setState("calibration");
  assert.deepEqual(r.pressed, [2, -1]);
  r.until(180);
  r.frame([]);
  assert.deepEqual(r.actions(), []);
  r.frame([], [8]);
  r.until(210);
  r.frame([]);
  assert.deepEqual(r.votes, [[9], [8]]);
  assert.deepEqual(r.actions(), ["tile.tap"]);
});

test("fault, disabled and sticky channels cannot vote, confirm or keep a good tap down", () => {
  const r = replayTiles("overview");
  r.frame([], [7]);
  r.until(10000);
  assert.deepEqual(r.snapshot().stickyZones, [7]);
  r.input.setState("menu");
  r.input.setZoneExclusions([8], [9]);
  r.frame([], [7, 8, 9, 10]);
  r.until(10030);
  r.frame([], [7, 8, 9]);
  assert.deepEqual(r.votes, [[10]]);
  assert.equal(r.actions().at(-1), "tile.tap");
  r.input.setZoneExclusions();
  r.until(10100);
  assert.equal(r.votes.length, 1);
  r.frame([]);
  r.frame([], [8]);
  r.until(10130);
  r.input.setZoneExclusions([8]);
  assert.equal(r.pressed.at(-1), -1);
  r.frame([]);
  assert.equal(r.actions().filter((a) => a === "tile.tap").length, 1);
});

test("blur, UI lock, overlay, disconnect and backend changes cancel tile presses until release", () => {
  for (const interrupt of [
    (i, on) => i.setForeground(!on),
    (i, on) => i.setUiLock(on),
    (i, on) => i.setDialogView(on ? States.resolve("dirty-confirm") : null),
    (i, on) => { if (on) i.resetConnection(); },
    (i, on) => i.setTileTouchEnabled(!on),
  ]) {
    const r = replayTiles();
    r.frame([], [9]);
    r.until(30);
    interrupt(r.input, true);
    assert.deepEqual(r.pressed, [2, -1]);
    r.until(100);
    interrupt(r.input, false);
    r.until(160);
    r.frame([]);
    assert.deepEqual(r.actions(), []);
    assert.equal(r.votes.length, 1);
    r.frame([], [9]);
    r.until(190);
    r.frame([]);
    assert.deepEqual(r.actions(), ["tile.tap"]);
  }
});

test("touch expiry clears feedback before a late tick or reconnect can synthesize a tap", () => {
  for (const reconnect of [false, true]) {
    const r = replayTiles();
    r.frame([], [9]);
    r.skipTo(30);
    r.input.ingestTelemetry({ keys: 0 }, 300);
    assert.deepEqual(r.pressed, [2]);
    if (reconnect) r.input.ingestTelemetry({ touch: flags([9]) }, 301);
    else r.skipTo(301);
    assert.deepEqual(r.pressed, [2, -1]);
    r.input.ingestTelemetry({ touch: flags([9]) }, 360);
    r.input.ingestTelemetry({ touch: flags([]) }, 400);
    assert.equal(r.votes.length, 1);
    assert.deepEqual(r.actions(), []);
  }
});

test("cabinet modules also load as browser globals without DOM or require", () => {
  const context = vm.createContext({ window: {} });
  for (const name of ["cabinet-states", "cabinet-input"])
    vm.runInContext(
      fs.readFileSync(require.resolve("../desktop/src/" + name + ".js"), "utf8"),
      context,
    );
  assert.equal(context.window.ArcDeckCabinetStates.STATES.tune.arcMode, "overlay");
  const input = context.window.ArcDeckCabinetInput.createCabinetInput({ now: () => 0 });
  input.ingestTelemetry({ keys: 0, touch: flags([]) });
  assert.equal(input.snapshot().state, "overview");
});

test("all 28 states share immutable key legends and the fixed page/item order", () => {
  const { STATES, PAGES, CALIBRATION_ITEMS } = States;
  assert.deepEqual(PAGES, ["overview", "calibration", "settings", "reader", "update", "advanced"]);
  assert.deepEqual(CALIBRATION_ITEMS, ["field-check", "delay-config", "auto-cal", "zero-drift"]);
  assert.equal(STATES.menu.items, PAGES);
  assert.equal(STATES.calibration.items, CALIBRATION_ITEMS);
  assert.deepEqual(STATES.overview.keys, {});
  assert.equal(STATES.align.storageKey, "portraitAlign.v2");
  assert.equal(Object.keys(STATES).length, 28);
  for (const [name, view] of Object.entries(STATES)) {
    assert.equal(view.topView, name);
    assert.ok(["normal", "hidden", "overlay"].includes(view.arcMode));
    assert.ok(view.page === null || PAGES.includes(view.page));
    for (const field of ["disc", "allowZoneHold", "lockAllKeys", "isAdvanced"])
      assert.equal(typeof view[field], "boolean");
    for (const [key, binding] of Object.entries(view.keys)) {
      assert.match(key, /^[1-8]$/);
      assert.ok(binding.label && (binding.tap || binding.hold || binding.implicitHold));
      assert.ok(Object.isFrozen(binding));
    }
  }
  assert.throws(() => States.resolve("constructor"), RangeError);
});

test("focus loss cancels hold immediately, resume rearms each key and zone independently", () => {
  const r = replay("tune");
  r.frame([4], [33]);
  r.until(2499);
  assert.ok(r.hold());
  r.input.setForeground(false);
  assert.equal(r.changes.at(-1).activeHold, null);
  r.until(6000);
  r.input.setForeground(true);
  r.frame([4], [33]);
  r.until(9000);
  r.frame([2, 4], [33]);
  r.frame([], [33]);
  r.frame([4], [33]);
  r.frame([], [33]);
  assert.deepEqual(r.actions(), ["tune.inc", "tune.applyRam"]);
  r.input.setState("overview");
  r.frame([], [33, 0]);
  r.until(12000);
  assert.equal(r.events.at(-1).payload.zone, 0);
  assert.equal(r.snapshot().state, "tune");
});

test("blur stops repeats and a held key cannot restart on resume", () => {
  const r = replay("jelly");
  r.frame([7]);
  r.until(450);
  assert.deepEqual(r.actions(), ["jelly.dec", "jelly.dec"]);
  r.input.setForeground(false);
  r.until(2000);
  r.input.setForeground(true);
  r.until(3000);
  assert.equal(r.events.length, 2);
  r.frame([]);
  r.frame([7]);
  assert.equal(r.events.length, 3);
});

test("a zone held through refocus cannot navigate even at 10 seconds", () => {
  const r = replay();
  r.frame([], [32]);
  r.until(1700);
  r.input.setForeground(false);
  r.input.setForeground(true);
  r.until(12500);
  assert.deepEqual(r.actions(), []);
  r.frame([]);
  r.frame([], [32]);
  r.until(15500);
  assert.deepEqual(r.actions(), ["tune.open"]);
});

for (const [state, keys, zones, ms] of [
  ["tune", [4], [], 2500],
  ["overview", [], [32], 3000],
  ["field-check", [5], [], 3000],
])
  test(state + " expires after 300 ms without fabricating a tap or finishing a hold", () => {
    const r = replay(state);
    r.frame(keys, zones);
    r.until(ms - 301);
    r.skipTo(ms - 1);
    assert.ok(r.hold());
    r.skipTo(ms);
    assert.equal(r.hold(), null);
    r.until(ms * 3);
    r.frame([]);
    assert.deepEqual(r.actions(), []);
  });

test("reconnection without tick and split PRIME streams cannot extend stale holds", () => {
  for (const [state, keys, touch, live] of [
    ["advanced", 16, flags([]), { touch: flags([]) }],
    ["overview", 0, flags([33]), { keys: 0 }],
  ]) {
    const r = replay(state);
    for (let t = 0; t <= 2000; t += 100) r.input.ingestTelemetry({ keys, touch }, t);
    assert.ok(r.hold());
    for (let t = 2100; t <= 4000; t += 100) r.input.ingestTelemetry(live, t);
    assert.equal(r.hold(), null);
    assert.deepEqual(r.actions(), []);
  }
  const r = replay("jelly");
  r.frame([4]);
  r.until(2300);
  r.input.ingestTelemetry({ buttons: 8 }, 2700);
  r.input.ingestTelemetry({ buttons: 0 }, 2800);
  assert.deepEqual(r.actions(), []);
});

test("overview zone entry is silent until 1500, cancels on release and clears at 3000", () => {
  const r = replay();
  r.frame([], [33]);
  r.until(1499);
  assert.equal(r.hold(), null);
  r.until(1500);
  assert.deepEqual(r.hold(), { kind: "zone", zone: 33, progress: 0, label: "单区微调" });
  r.until(2250);
  assert.equal(r.hold().progress, 0.5);
  r.frame([]);
  assert.equal(r.hold(), null);
  r.frame([], [0]);
  r.until(5249);
  assert.deepEqual(r.actions(), []);
  r.until(5250);
  assert.equal(r.snapshot().state, "tune");
  assert.equal(r.events[0].payload.zone, 0);
  assert.equal(r.hold(), null);
  r.frame([]);
  assert.deepEqual(r.actions(), ["tune.open"]);
});

for (const [a, b, action, target] of [
  [1, 8, "menu.show", "menu"],
  [7, 2, "jelly.open", "jelly"],
  [4, 5, "cabinet.exit", "overview"],
])
  test(a + "+" + b + " at 80 ms is one gesture and cannot leak into the destination", () => {
    const r = replay();
    r.frame([a]);
    r.until(80);
    r.frame([a, b]);
    r.until(1579);
    assert.equal(r.hold(), null);
    r.until(1580);
    assert.equal(r.hold().kind, "combo");
    r.until(3079);
    assert.deepEqual(r.actions(), []);
    r.until(3080);
    assert.equal(r.hold(), null);
    assert.equal(r.snapshot().state, target);
    r.until(6100);
    r.frame([a]);
    r.frame([]);
    assert.deepEqual(r.actions(), [action]);
    if (target === "jelly") {
      r.frame([2]);
      assert.equal(r.events.at(-1).action, "jelly.inc");
    }
  });

test("menu 4/5 reserves 120 ms, no single action on a chord, settings rejects it", () => {
  const r = replay("menu");
  r.frame([5]);
  r.until(80);
  r.frame([4, 5]);
  r.until(3080);
  assert.deepEqual(r.actions(), ["cabinet.exit"]);
  const solo = replay("menu");
  solo.frame([4]);
  solo.until(119);
  assert.deepEqual(solo.actions(), []);
  solo.until(120);
  assert.deepEqual(solo.actions(), ["menu.open"]);
  const s = replay("settings");
  s.frame([4, 5]);
  s.until(4000);
  s.frame([]);
  assert.deepEqual(s.actions(), []);
  const late = replay();
  late.frame([1]);
  late.until(121);
  late.frame([1, 8]);
  late.until(4000);
  assert.deepEqual(late.actions(), []);
});

test("disabled chords staggered by 80 ms do not confirm, go back or change values", () => {
  for (const [a, b] of [
    [4, 5],
    [5, 4],
    [2, 7],
    [7, 2],
  ]) {
    const r = replay("settings");
    r.frame([a]);
    r.until(80);
    r.frame([a, b]);
    r.until(3500);
    r.frame([b]);
    r.frame([]);
    assert.deepEqual(r.actions(), []);
  }
});

for (const state of ["calibration", "settings", "reader", "update", "delay-config"])
  test(state + " changes page on release only and suppresses 1+8", () => {
    assert.equal(States.STATES[state].keys[8].label, "◀ 上一页");
    assert.equal(States.STATES[state].keys[1].label, "下一页 ▶");
    const r = replay(state);
    r.frame([1]);
    r.until(80);
    r.frame([1, 8]);
    r.until(3500);
    r.frame([8]);
    r.frame([]);
    assert.deepEqual(r.actions(), []);
    r.frame([1]);
    r.until(3750);
    assert.deepEqual(r.actions(), []);
    r.frame([]);
    r.frame([8]);
    r.frame([]);
    assert.deepEqual(r.actions(), ["page.next", "page.prev"]);
  });

test("sticky contact survives the 3 s tune transition, dismiss lasts until physical release", () => {
  const r = replay();
  r.frame([], [31]);
  r.until(9999);
  assert.deepEqual(r.actions(), ["tune.open"]);
  r.until(10000);
  assert.equal(r.events.at(-1).action, "sticky.prompt");
  assert.equal(r.events.at(-1).payload.zone, 31);
  assert.deepEqual(r.snapshot().stickyZones, [31]);
  r.frame([5], [31]);
  r.frame([], [31]);
  assert.deepEqual(r.snapshot().dismissedStickyZones, [31]);
  assert.equal(r.snapshot().state, "overview");
  r.until(22000);
  assert.deepEqual(r.actions(), ["tune.open", "sticky.prompt", "sticky.dismiss"]);
  r.frame([]);
  assert.deepEqual(r.snapshot().dismissedStickyZones, []);
  r.frame([], [31]);
  r.until(32000);
  assert.equal(r.events.at(-1).action, "sticky.prompt");
  r.frame([4], [31]);
  assert.equal(r.snapshot().state, "zero-drift-options");
});

test("multiple contacts cancel zone hold, palm and ITO exclusions suppress sticky prompts", () => {
  const r = replay();
  r.frame([], [1]);
  r.until(1600);
  r.frame([], [1, 20]);
  assert.equal(r.hold(), null);
  r.until(4000);
  r.frame([], [1, 9, 17, 23, 33]);
  r.until(16000);
  r.input.setZoneExclusions(new Set([1]), [33]);
  r.frame([], [1, 33]);
  r.until(27000);
  assert.deepEqual(r.actions(), []);
});

test("after releasing the original zone, a fresh touch in tune cannot open a sticky alert", () => {
  const r = replay();
  r.frame([], [5]);
  r.until(3000);
  r.frame([]);
  r.frame([], [5]);
  r.until(14000);
  assert.deepEqual(r.actions(), ["tune.open"]);
});

test("two stuck zones retain independent timers and dismissals", () => {
  const r = replay();
  r.frame([], [2, 25]);
  r.until(10000);
  assert.deepEqual(r.actions(), ["sticky.prompt"]);
  assert.equal(r.snapshot().alertZone, 2);
  r.frame([5], [2, 25]);
  r.frame([], [2, 25]);
  assert.equal(r.snapshot().alertZone, 25);
  assert.deepEqual(r.snapshot().dismissedStickyZones, [2]);
  r.frame([5], [2, 25]);
  r.frame([], [25]);
  assert.deepEqual(r.snapshot().dismissedStickyZones, [25]);
});

for (const state of ["tune", "jelly"])
  test(state + " key 4 applies RAM on release OR saves Flash once", () => {
    const r = replay(state);
    r.frame([4]);
    assert.equal(r.hold().progress, 0);
    r.until(2499);
    assert.deepEqual(r.actions(), []);
    r.frame([]);
    assert.equal(r.hold(), null);
    assert.deepEqual(r.actions(), [state + ".applyRam"]);
    r.frame([4]);
    r.until(4999);
    assert.equal(r.hold(), null);
    r.until(8000);
    r.frame([]);
    assert.deepEqual(r.actions(), [state + ".applyRam", "device.saveFlash"]);
  });

test("capsule rows select vertically and repeat horizontally after chord arbitration", () => {
  assert.deepEqual(States.STATES.settings.groups, ["舞萌 COM 口", "灯光"]);
  assert.deepEqual(States.STATES.reader.groups, ["刷卡检测", "模式与灯光"]);
  assert.deepEqual(States.STATES.update.groups, ["固件更新", "上位机更新"]);
  assert.deepEqual(States.STATES["delay-config"].items,
    ["A 区触摸延迟", "主按键延迟", "延迟归零", "开始节拍器自测", "保存延迟"]);
  for (const state of ["settings", "reader", "update", "delay-config"]) {
    const prefix = state === "delay-config" ? "delay" : state;
    const r = replay(state);
    for (const key of [3, 6]) {
      r.frame([key]);
      r.frame([]);
    }
    for (const key of [2, 7]) {
      r.frame([key]);
      const start = key === 2 ? 0 : 600;
      r.until(start + 120);
      r.until(start + 570);
      r.until(start + 600);
      r.frame([]);
    }
    assert.deepEqual(r.actions(), ["next", "prev", "inc", "inc", "dec", "dec"].map((a) => prefix + "." + a));
  }
});

test("calibration start and delay writes show progress immediately and never accept a tap", () => {
  for (const [state, context, action] of [
    ["zero-drift-options", { writeFlash: false }, "zeroDrift.confirm"],
    ["zero-drift-options", { writeFlash: true }, "zeroDrift.confirm"],
    ["auto-cal-confirm", {}, "autoCal.confirm"],
    ["delay-config", { row: 0 }, "delay.save"],
    ["delay-config", { row: 1 }, "delay.save"],
    ["delay-config", { row: 2 }, "delay.reset"],
    ["delay-config", { row: 3 }, "latency.start"],
    ["delay-config", { row: 4 }, "delay.save"],
    ["delay-config", { row: 0, rowId: "delay.reset" }, "delay.reset"],
    ["delay-config", { row: 1, rowId: "delay.meter" }, "latency.start"],
  ]) {
    const r = replay();
    r.input.setState(state, context);
    assert.equal(r.snapshot().view.page, "calibration");
    assert.equal(r.snapshot().view.disc, false);
    assert.equal(r.snapshot().view.arcMode, "normal");
    r.input.activateKey(4);
    r.frame([4]);
    assert.equal(r.hold().progress, 0);
    r.until(2499);
    r.frame([]);
    assert.deepEqual(r.actions(), []);
    r.frame([4]);
    r.until(4999);
    assert.deepEqual(r.actions(), [action]);
    r.frame([]);
    assert.deepEqual(r.actions(), [action]);
  }
});

test("result confirm follows the selected control when an unsupported axis is omitted", () => {
  const result = (rowId) => States.resolve("latency-meter", { phase: "result", row: 1, rowId }).keys[4];
  assert.equal(result("delay.applyRecommended").tap, "latency.apply");
  assert.equal(result("delay.applyRecommended").hold, "delay.applyRecommended");
  assert.equal(result("delay.exit").tap, "latency.close");
  assert.equal(result("delay.save").holdMs, 2500);
  for (const name of ["firmware-confirm", "studio-confirm"]) {
    const r = replay(name);
    r.frame([4]);
    r.until(2499);
    assert.deepEqual(r.actions(), []);
    r.until(2500);
    assert.deepEqual(r.actions(), [name.split("-")[0] + ".go"]);
  }
});

test("meter result selection preserves the lock and separates preview from writing", () => {
  const r = replay();
  const row = (row) => r.input.setState("latency-meter", { phase: "result", row });
  row(2);
  assert.equal(r.snapshot().view.arcMode, "overlay");
  assert.equal(r.snapshot().view.disc, true);
  r.until(600);
  row(0);
  assert.equal(r.snapshot().lockUntil, 800);
  r.until(800);
  r.frame([4]);
  r.frame([]);
  assert.deepEqual(r.actions(), []);
  r.frame([4]);
  r.until(3300);
  r.frame([]);
  row(2);
  r.frame([4]);
  r.frame([]);
  r.frame([4]);
  r.until(5800);
  r.frame([]);
  assert.deepEqual(r.actions(), ["delay.save", "latency.apply", "delay.applyRecommended"]);
});

test("dirty choices require a fresh 2500 ms hold on both the card and the native overlay", () => {
  for (const overlay of [false, true]) {
    for (const [key, action, label] of [
      [3, "dirty.discard", "长按不保存继续"],
      [4, "dirty.confirm", "长按保存并继续"],
    ]) {
      const r = replay(overlay ? "menu" : "dirty-confirm");
      if (overlay) r.input.setDialogView(States.resolve("dirty-confirm"));
      assert.deepEqual(r.snapshot().view.keys[key], { hold: action, holdMs: 2500, label });
      r.input.activateKey(key);
      r.frame([key]);
      r.until(2499);
      assert.equal(r.hold().progress, 2499 / 2500);
      r.frame([]);
      assert.equal(r.hold(), null);
      r.frame([key]);
      r.until(4998);
      assert.deepEqual(r.actions(), []);
      r.until(4999);
      assert.deepEqual(r.actions(), [action]);
      r.until(7600);
      r.frame([]);
      assert.deepEqual(r.actions(), [action]);
    }
  }
});

test("dangerous confirmations replace taps in both input and legends", () => {
  for (const state of [
    "settings",
    "reader",
    "update",
    "com-uac-confirm",
    "modal-confirm",
  ]) {
    const r = replay(state);
    const safe = r.snapshot().view.keys[4];
    assert.ok(safe.tap);
    r.input.setState(state, { dangerous: true });
    const key = r.snapshot().view.keys[4];
    assert.equal(key.tap, undefined);
    assert.match(key.label, /长按/);
    r.frame([4]);
    r.until(2499);
    r.frame([]);
    assert.deepEqual(r.actions(), []);
    r.frame([4]);
    r.until(4999);
    assert.deepEqual(r.actions(), [key.hold]);
  }
});

for (const [key, action] of [
  [4, "fieldCheck.finish"],
  [5, "fieldCheck.reset"],
])
  test("field-check " + key + " leaves singles to the waterfall and reveals hold at 1500", () => {
    const r = replay("field-check");
    r.frame([key]);
    r.until(100);
    r.frame([]);
    r.frame([key]);
    r.until(1599);
    assert.equal(r.hold(), null);
    r.until(1600);
    assert.equal(r.hold().kind, "key");
    r.until(3099);
    assert.deepEqual(r.actions(), []);
    r.until(3100);
    assert.equal(r.hold(), null);
    r.frame([]);
    assert.deepEqual(r.actions(), [action]);
  });

test("advanced allows only an uninterrupted unlocked 2500 ms exit", () => {
  const r = replay("advanced");
  r.frame([1]);
  r.frame([]);
  r.frame([8]);
  r.frame([]);
  r.frame([5]);
  r.until(2400);
  r.input.setUiLock(true);
  assert.equal(r.hold(), null);
  assert.equal(r.snapshot().view.lockAllKeys, true);
  r.until(6000);
  r.input.setUiLock(false);
  r.until(9000);
  r.frame([]);
  r.frame([5]);
  r.until(11499);
  assert.deepEqual(r.actions(), []);
  r.until(11500);
  assert.deepEqual(r.actions(), ["advanced.exit"]);
});

test("IME/HID interception uses physical codes and respects keyboard-owned contexts", () => {
  const args = {
    shellActive: true,
    state: "overview",
    mappedCodes: new Set(["KeyD"]),
    eventKey: "Process",
    eventCode: "KeyD",
  };
  assert.equal(shouldInterceptKeydown(args), true);
  assert.equal(shouldInterceptKeydown({ ...args, mappedCodes: ["d"], eventKey: "d" }), true);
  for (const patch of [
    { shellActive: false },
    { state: "advanced" },
    { state: "modal-confirm" },
    { uiLock: true },
    { isTextInput: true },
    { eventCode: "KeyA" },
  ])
    assert.equal(shouldInterceptKeydown({ ...args, ...patch }), false);
});

for (const kind of ["zero-drift", "auto-cal"]) {
  test(kind + " waits at least 2 s and requires 800 ms continuously clear", () => {
    const r = replay();
    r.input.startConditionGate(kind);
    r.frame([]);
    r.until(1999);
    assert.deepEqual(r.actions(), []);
    r.until(2000);
    assert.deepEqual(r.actions(), ["gate.ready"]);
    assert.equal(r.snapshot().state, kind + "-sampling");
    assert.deepEqual(Object.keys(r.snapshot().view.keys), ["5"]);
    const late = replay();
    late.input.startConditionGate(kind);
    late.frame([], [0]);
    late.until(1800);
    late.frame([]);
    late.until(2599);
    assert.deepEqual(late.actions(), []);
    late.until(2600);
    assert.deepEqual(late.actions(), ["gate.ready"]);
  });

  test(kind + " sticky gate needs a fresh key 4 after 8 s, retries once then fails", () => {
    const r = replay();
    r.input.startConditionGate(kind);
    r.frame([4], [2, 33]);
    r.until(7999);
    assert.deepEqual(Object.keys(r.snapshot().view.keys), ["5"]);
    assert.deepEqual(r.actions(), []);
    r.until(8000);
    assert.ok(r.snapshot().view.keys[4]);
    assert.deepEqual(r.events[0].payload.zones, [2, 33]);
    r.until(8500);
    r.frame([], [2, 33]);
    r.frame([4], [2, 33]);
    assert.equal(r.snapshot().state, kind + "-sampling");
    assert.equal(r.events.at(-1).payload.forced, true);
    r.frame([], [33]);
    r.until(9000);
    assert.deepEqual(r.actions(), ["gate.stickyWait", "gate.ready"]);
    r.frame([], [2, 33]);
    assert.equal(r.snapshot().state, kind + "-wait");
    r.frame([]);
    r.until(11000);
    r.frame([], [0]);
    assert.deepEqual(r.actions(), [
      "gate.stickyWait",
      "gate.ready",
      "gate.retry",
      "gate.ready",
      "gate.failed",
    ]);
    assert.equal(r.snapshot().gate, null);
  });

  test(kind + " can cancel waiting or sampling without delayed ready", () => {
    for (const duration of [1000, 2100]) {
      const r = replay();
      r.input.startConditionGate(kind);
      r.frame([]);
      r.until(duration);
      r.frame([5]);
      r.frame([]);
      r.until(6000);
      assert.equal(r.snapshot().gate, null);
      assert.equal(r.events.at(-1).action, "gate.cancel");
    }
  });
}

test("mouse activation expires a sticky gate after a 400 ms gap without a tick", () => {
  const r = replay();
  r.input.startConditionGate("auto-cal");
  r.frame([], [7]);
  r.until(8000);
  assert.equal(r.snapshot().view.keys[4].tap, "gate.force");
  r.input.activateKey(4, false, 8400);
  assert.deepEqual(r.actions(), ["gate.stickyWait"]);
  assert.equal(r.snapshot().gate.stickyWait, false);
  assert.equal(r.snapshot().view.keys[4], undefined);
});

test("no gate.ready from missing touch frames, even with fresh key telemetry", () => {
  const r = replay();
  r.input.startConditionGate("zero-drift");
  r.frame([]);
  for (let t = 100; t <= 4000; t += 100) r.input.ingestTelemetry({ keys: 0 }, t);
  assert.deepEqual(r.actions(), []);
});

test("sampling cancellation wins over a simultaneous rising edge", () => {
  const r = replay();
  r.input.startConditionGate("auto-cal");
  r.frame([]);
  r.until(2000);
  r.frame([5], [8]);
  assert.deepEqual(r.actions(), ["gate.ready", "gate.cancel"]);
  assert.equal(r.snapshot().gate, null);
});

test("cancel at the exact quiet deadline never starts sampling", () => {
  const r = replay();
  r.input.startConditionGate("zero-drift");
  r.frame([]);
  r.until(1999);
  r.input.ingestTelemetry({ buttons: mask([5]), active: flags([]) }, 2000);
  assert.deepEqual(r.actions(), ["gate.cancel"]);
});

test("a lost touch stream invalidates sampling and requires new quiet evidence", () => {
  const r = replay();
  r.input.startConditionGate("zero-drift");
  r.frame([]);
  r.until(2000);
  r.skipTo(2301);
  assert.deepEqual(r.actions(), ["gate.ready", "gate.retry"]);
  r.skipTo(6000);
  r.frame([]);
  r.until(6799);
  assert.equal(r.snapshot().state, "zero-drift-wait");
  r.until(6800);
  assert.equal(r.snapshot().state, "zero-drift-sampling");
});

for (const state of ["auto-cal-result", "zero-drift-result", "latency-meter"])
  test(state + " result ignores beat 11 including a key held through the 800 ms lock", () => {
    for (const key of [4, 5]) {
      const r = replay();
      r.input.setState(state, { phase: "result" });
      r.until(799);
      r.frame([key]);
      r.until(1000);
      r.frame([]);
      assert.deepEqual(r.actions(), []);
      const expected = r.snapshot().view.keys[key].tap;
      r.frame([key]);
      r.frame([]);
      assert.equal(r.events[0].action, expected);
    }
  });

test("meter running disables navigation and explicit lock expires at exactly 800 ms", () => {
  const r = replay("latency-meter");
  r.input.setState("latency-meter", { phase: "running" });
  r.frame([4]);
  r.frame([]);
  r.input.setState("latency-meter", { phase: "result" });
  r.until(100);
  r.input.lockConfirmKeys(800, 100);
  r.until(899);
  r.frame([5]);
  r.frame([]);
  r.until(900);
  assert.deepEqual(r.actions(), []);
  r.frame([4]);
  r.frame([]);
  assert.deepEqual(r.actions(), ["latency.apply"]);
});
