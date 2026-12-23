"use strict";
// Browser end-to-end smoke of the real index.html + renderer.js over the mock
// Transport (no hardware, no preload; development aid, never packaged):
//
//   cd desktop && npm run e2e
//
// 1. every backend (curva / prime-combo / prime-keys-only / prime-touch-only):
//    §6.2 visibility, no enabled control left inside a hidden capability,
//    SVG <foreignObject> editors, inline-editor focus and overview statistics;
// 2. two boards on 1P (double Curva, double Prime): banner → wizard → the
//    board re-enumerates as 2P; with a third board on 2P the wizard refuses;
// 3. DIY loose parts: two kits paired in a row by "摸板识别" (touch picks stay
//    with their own Prime Keys) and a first PRIME board that cannot be opened.
const { app, BrowserWindow } = require("electron");
const assert = require("node:assert/strict");
const path = require("node:path");

const PAGE = path.join(__dirname, "index.html");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// Expected visibility per backend: [curva, prime-combo, keys-only, touch-only].
const BACKENDS = ["curva", "prime-combo", "prime-keys-only", "prime-touch-only"];
const MATRIX = {
  "curva-calibrate-auto": [1, 0, 0, 0],
  "prime-optimise": [0, 1, 0, 1],
  "prime-preset-bar": [1, 1, 0, 1],
  topology: [1, 1, 0, 1],
  "key-matrix": [0, 0, 1, 0],
  "stats-raw": [1, 0, 0, 0],
  "stats-baseline": [1, 0, 0, 0],
  "stats-level": [0, 1, 0, 1],
  "stats-mask": [0, 1, 0, 0],
  "threshold-table": [1, 1, 0, 1],
  "advanced-diagnostics": [1, 0, 0, 0],
  waveform: [1, 0, 0, 0],
  "export-csv": [1, 0, 0, 0],
  "presence-mode": [1, 1, 1, 0],
  "curva-preset-map": [1, 0, 0, 0],
  "psoc-link-controls": [1, 0, 0, 0],
  "psoc-format": [1, 0, 0, 0],
  "prime-advanced-card": [0, 1, 0, 1],
  "choose-firmware": [1, 1, 1, 0],
  "delay-card": [1, 1, 1, 1],
  "delay-touch-input": [1, 1, 0, 1],
  "delay-button-input": [1, 1, 1, 0],
  "open-latency-meter": [1, 1, 0, 0],
  "light-color": [1, 1, 1, 0],
};
const HELPERS = `window.__e2e = {
  shown(id) {
    const el = document.getElementById(id);
    if (!el) throw Error("#" + id + " missing");
    return !el.closest("[data-cap][hidden]");
  },
  leaked: () =>
    [...document.querySelectorAll("[data-cap][hidden] :is(input, select, textarea, button), [data-cap][hidden]:is(input, select, textarea, button)")]
      .filter((el) => !el.disabled)
      .map((el) => el.id || el.className),
  editors: (cls) => document.querySelectorAll("foreignObject.threshold-editor:not([hidden]) ." + cls).length,
  select(value) {
    const ports = document.getElementById("ports");
    ports.value = value;
    ports.dispatchEvent(new Event("change"));
    return ports.value;
  },
  text: (id) => document.getElementById(id).textContent,
  value: (id) => document.getElementById(id).value,
  disabled: (id) => document.getElementById(id).disabled,
};
// A hidden test window still counts as visible, so the PRIME stream runs.
Object.defineProperty(document, "hidden", { configurable: true, get: () => false });
true`;

let win;
async function open(query) {
  await win.loadFile(PAGE, { query: { transport: "mock", ...query } });
  await js(HELPERS);
  // The start-up run() (preferences + first refresh) holds `busy` until done.
  await until("document.getElementById('ports').options.length > 1 && !busy", "port list");
}
const js = (code) => win.webContents.executeJavaScript(code);
async function until(expr, what, ms = 8000) {
  const end = Date.now() + ms;
  for (;;) {
    if (await js(`!!(${expr})`)) return;
    if (Date.now() > end) throw Error(`timed out waiting for ${what}: ${expr}`);
    await sleep(50);
  }
}
async function connect(port, backend) {
  assert.equal(await js(`__e2e.select(${JSON.stringify(port)})`), port);
  await js("document.getElementById('connect').click()");
  await until(`document.body.dataset.backend === ${JSON.stringify(backend)} && !busy`, backend);
}

async function cabinetBridge() {
  await open({ backend: "curva" });
  await connect("MOCK1", "curva");
  const snapshot = () => js("window.__arcdeckCabinetBridge.getSnapshot()");
  const act = (expr) => js("window.__arcdeckCabinetBridge.actions." + expr);
  const initial = await snapshot();
  assert.deepEqual(initial.dirtyItems, []);
  assert.equal(initial.functionKeys.length, 6);
  assert.deepEqual(initial.functionKeys.map((key) => key.keyName),
    await js("draft.key.slice(8, 14).map(M.keyName)"));
  assert.equal(initial.reader.connected, true);
  assert.equal(initial.updates.fwCanFlash, !(await js("__e2e.disabled('fw-online-flash')")));
  assert.equal(initial.updates.fwCanRetry, false);
  assert.equal(initial.updates.studioPercent, null);
  assert.equal(initial.readerLighting.saving, false);
  assert.equal(initial.readerLighting.error, "");
  await act("setDelay('touch', 501)");
  await act("setDelay('button', -1)");
  assert.deepEqual((await snapshot()).dirtyItems, ["按键与触摸延迟"]);
  assert.deepEqual((await snapshot()).delays, {
    touchMs: 500, buttonMs: 0, supported: true, touchSupported: true, buttonSupported: true, dirty: true, otherDirty: false,
  });
  assert.equal(await js("__e2e.value('delay-touch-range')"), "500");
  await act("saveDelay()");
  await until("!busy && rpDelay.touchDelayMs === 500", "save delay");
  await act("resetDelay()");
  await until("!busy && rpDelay.touchDelayMs === 0", "reset delay");
  await act("setLighting({color:'#abcdef', brightness:37, onConnect:false, idleEffect:'breathe'})");
  assert.equal(await js("__e2e.disabled('light-timeout')"), true);
  assert.equal((await snapshot()).lighting.keepOn, true);
  await act("setLighting({keepOn:false, timeout:10})");
  assert.deepEqual((await snapshot()).lighting, {
    color: "#abcdef", brightness: 37, onConnect: false, keepOn: false,
    idleEffect: "breathe", timeout: 10, supported: true, saving: false, error: "",
  });
  assert.equal(await js("__e2e.text('brightness-value')"), "37%");
  assert.equal(await js("__e2e.disabled('light-timeout')"), false);
  await act("setLighting(" + JSON.stringify(initial.lighting) + ")");
  await act("setPage('reader')");
  await until("!__e2e.disabled('reader-poll-pref')", "reader ready");
  await act("setReaderPollPref('felica')");
  await until("reader.status.pollPref === 'felica'", "reader preference");
  await act("setReaderMode('passthrough')");
  await until("reader.status.mode === 'passthrough'", "reader mode");
  assert.equal(await js("__e2e.disabled('reader-poll-pref')"), true);
  await act("setReaderPollPref('typea')");
  assert.equal((await snapshot()).reader.pollPref, "felica");
  await act("setReaderMode('aime')");
  await until("reader.status.mode === 'aime'", "reader mode restored");
}

async function cabinetDelayPage() {
  // The optical fixture leaves physical buttons fully under test control.
  await open({ backend: "curva", scenario: "curva-optical" });
  await connect("MOCK1", "curva");
  await js(`
    document.hasFocus = () => true;
    startCabinet({ shell: "cabinet" });
    if (document.documentElement.dataset.cabState === "align")
      document.querySelector(".cab-align-card button:last-child").click();
    document.querySelector(".cab-topbar > button").click();
    document.querySelector('[data-cab-page="calibration"].cab-menu-tile').click();
    document.querySelectorAll(".cab-menu-tile")[1].click();
    window.__e2e.arc = (key) => document.querySelector('.cab-arc-key[data-key="' + key + '"]');
    window.__e2e.tap = (key) => __e2e.arc(key).dispatchEvent(new MouseEvent("click", { bubbles: true }));
    true;
  `);
  const state = () => js("document.documentElement.dataset.cabState");
  assert.equal(await state(), "delay-config");
  await js("__e2e.tap(3); __e2e.tap(2); __e2e.tap(4)");
  assert.equal(await js("__e2e.value('delay-button-input')"), "1");
  assert.equal(await js("rpDelay.buttonDelayMs"), 0);
  await js(`
    __e2e.tap(3); __e2e.tap(3);
    api.hint("curva-buttons", 8);
  `);
  await until("meter.active", "cabinet hold starts metronome");
  await js("api.hint('curva-buttons', 0)");
  await until("last.buttons === 0", "meter key released");
  assert.equal(await state(), "latency-meter");
  assert.equal(await js("__e2e.text('meter-prompt')"), "请勿触碰机台，3 秒后开始…");
  await until("meter.phase === 'touch'", "real three-second countdown");
  await js(`
    meter.touchOffsets = Array(10).fill(-30);
    meter.buttonOffsets = Array(10).fill(0);
    finishLatencyMeter();
  `);
  await until("!!__e2e.arc(4)", "meter result keys");
  assert.deepEqual(await js(`Array.from(document.querySelectorAll(".cab-delay-result-value"), el => el.textContent)`),
    ["-30 ms", "30 ms", "0 ms"]);
  assert.equal(await js(`((el) => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight)
    (document.querySelector(".cab-delay-result-card"))`), true);
  await js("__e2e.tap(5)");
  assert.equal(await state(), "latency-meter");
  await sleep(850);
  await js("__e2e.tap(4)");
  assert.equal(await js("__e2e.value('delay-touch-input')"), "30");
  assert.equal(await js("rpDelay.touchDelayMs"), 0);
  await js("api.hint('curva-buttons', 8)");
  await until("!busy && rpDelay.touchDelayMs === 30", "long press applies and saves recommendation");
  await js("api.hint('curva-buttons', 0)");
  await until("last.buttons === 0", "recommendation key released");
  await js(`
    document.querySelector('.cab-delay-result-card [data-cab-step="-1"]').click();
    __e2e.tap(5);
  `);
  assert.equal(await state(), "delay-config");
  assert.equal(await js("__e2e.value('delay-touch-input')"), "29");
  await js("__e2e.tap(5)");
  assert.equal(await state(), "calibration");
  await js("cabinetEmit('window-state', {shell:'desktop'})");
}

async function cabinetControls() {
  const start = async (backend) => {
    await open({ backend, ...(backend === "curva" ? { scenario: "curva-optical" } : {}) });
    await connect("MOCK1", backend);
    await js(`
      document.hasFocus = () => true;
      startCabinet({ shell: "cabinet" });
      if (document.documentElement.dataset.cabState === "align")
        document.querySelector(".cab-align-card button:last-child").click();
      Object.assign(__e2e, {
        tap: (key) => document.querySelector('.cab-arc-key[data-key="' + key + '"]').dispatchEvent(new MouseEvent("click", { bubbles: true })),
        pick: (name) => document.querySelector('.cab-menu-tile[data-cab-page="' + name + '"]').click(),
        row: (name) => document.querySelector('[data-cab-row="' + name + '"]'),
        focus: () => document.querySelector(".cab-circle-content [data-cab-focus]")?.dataset.cabRow,
        home(id) {
          const el = $(id), parent = el.parentNode, next = el.nextSibling;
          this.restored = () => $(id) === el && el.parentNode === parent && el.nextSibling === next;
        },
      });
      true;
    `);
  };
  const exit = () => js("cabinetEmit('window-state', {shell:'desktop'})");
  await start("curva");
  assert.equal(await js("document.querySelectorAll('.cab-fn-key').length"), 6);
  assert.equal(await js(`cabinetEmit("telemetry", {buttons: 0x3f00});
    document.querySelectorAll(".cab-fn-key.is-on").length`), 6);
  assert.equal(await js(`cabinetEmit("telemetry", {buttons: 0});
    document.querySelectorAll(".cab-fn-key.is-on").length`), 0);
  await js(`document.querySelector(".cab-topbar > button").click(); __e2e.pick("settings")`);
  assert.equal(await js("__e2e.focus()"), "group");
  assert.equal(await js(`document.querySelector(".cab-keybar + .cab-dirty-clean")?.textContent`), "✓ 当前所有设置均已保存");
  await js("__e2e.tap(2); __e2e.tap(3)");
  assert.equal(await js("__e2e.focus()"), "light.color");
  assert.equal(await js(`(() => {
    const key = document.querySelector('.cab-arc-key[data-key="4"]');
    key.focus();
    const ok = getComputedStyle(key).outlineStyle === "none" && key.getBBox().height < 500;
    __e2e.tap(4);
    return ok && document.activeElement !== key;
  })()`), true, "4 has a local bounding box and releases focus on click");
  assert.equal(await js("$('color-picker').open"), false);
  await js(`__e2e.row("light.color").querySelector(".cab-pill-opt").click()`);
  await until("$('color-picker').open", "mouse opens picker");
  await js(`
    $("light-brightness").value = 51;
    window.__closeChoice = confirmUnsaved("close");
    true;
  `);
  await until("$('unsaved-dialog').open", "native close guard above picker");
  await until(`document.querySelector(".cab-keybar + .cab-dirty-list .cab-dirty-chip")`, "unsaved preference on the info card");
  assert.deepEqual(await js(`[...document.querySelectorAll(".cab-dirty-chip")].map(el => el.textContent)`),
    await js("__arcdeckCabinetBridge.getSnapshot().dirtyItems"));
  await js("$('unsaved-discard').click()");
  assert.equal(await js("$('unsaved-dialog').open"), true, "a click cannot discard native edits");
  assert.equal(await js("__arcdeckCabinetBridge.getSnapshot('unsaved-dialog').uiLocked"), false);
  assert.equal(await js("__arcdeckCabinetBridge.getSnapshot('color-picker').uiLocked"), true);
  await js("cabinetEmit('telemetry', {buttons: 16})");
  await until("!$('unsaved-dialog').open", "key 5 cancels only the close guard");
  assert.equal(await js("window.__closeChoice"), "cancel");
  assert.equal(await js("$('color-picker').open"), true);
  await js("cabinetEmit('telemetry', {buttons: 0}); $('light-brightness').value = 50");
  await js("cabinetEmit('telemetry', {buttons: 16})");
  await until("!$('color-picker').open", "cabinet key 5 closes picker");
  await js("cabinetEmit('telemetry', {buttons: 0})");
  assert.equal(await js("__e2e.focus()"), "light.color");
  assert.equal(await js("document.querySelectorAll('.cab-pill-swatch').length"), 8);
  for (let i = 0; i < 8; i++) {
    assert.equal(await js(`const swatch${i} = document.querySelector('[data-swatch="${i}"]');
      swatch${i}.click();
      getComputedStyle(swatch${i}).getPropertyValue("--cab-swatch").trim() === $("light-color").value`), true);
  }
  await js("__e2e.tap(2)");
  assert.equal(await js("__e2e.value('light-color')"), "#579bff");
  await js("__e2e.tap(3); __e2e.tap(2)");
  assert.equal(await js("__e2e.value('light-brightness')"), "55");
  await js("__e2e.tap(3); __e2e.tap(3)");
  assert.equal(await js("__e2e.focus()"), "light.keepOn");
  for (let i = 0; i < 2; i++) {
    const before = await js("$('light-keep-on').checked");
    await js("__e2e.tap(7)");
    assert.deepEqual(await js(`[$("light-keep-on").checked, $("light-timeout").disabled,
      __e2e.row("light.timeout").classList.contains("is-muted"),
      __e2e.row("light.effect").classList.contains("is-muted")]`), [!before, !before, !before, before]);
    await js("__e2e.tap(3); __e2e.tap(2)");
    assert.equal(await js("__e2e.focus()"), before ? "light.timeout" : "light.effect");
    await js("__e2e.tap(6)");
  }
  await js("__e2e.tap(5); __e2e.home('reader-stage'); __e2e.pick('reader')");
  assert.equal(await js("!!document.querySelector('.cab-reader-pad-slot #reader-stage')"), true);
  await until("!$('reader-poll-pref').disabled && !__e2e.row('reader.poll').classList.contains('is-muted')", "reader controls");
  await js("__e2e.tap(3); __e2e.tap(2)");
  await until("reader.status.pollPref === 'felica'", "cabinet polling preference");
  await js(`__e2e.row('group').querySelector('[data-cab-group="1"]').click()`);
  assert.equal(await js("__e2e.restored() && !!document.querySelector('#page-reader #reader-stage')"), true);
  await until("!__e2e.row('reader.mode').classList.contains('is-muted')", "reader modes");
  await js("__e2e.tap(3); __e2e.tap(2)");
  await until("reader.status.mode === 'passthrough'", "cabinet reader mode");
  assert.equal(await js("__e2e.focus()"), "reader.mode");
  await js("__e2e.tap(5); __e2e.pick('reader'); __e2e.tap(5)");
  assert.equal(await js("__e2e.restored()"), true);
  await js("__e2e.pick('reader')");
  await exit();
  assert.equal(await js("__e2e.restored()"), true);

  await start("prime-combo");
  await js(`__e2e.home("prime-fullscreen-test");
    document.querySelector(".cab-topbar > button").click(); __e2e.pick("advanced"); __e2e.tap(4)`);
  assert.equal(await js("!!document.querySelector('.cab-circle-content #prime-fullscreen-test')"), true);
  await until("!__arcdeckCabinetBridge.getSnapshot().uiLocked", "advanced ready");
  // PRIME's demo player presses a different key every 600 ms. Start the
  // pointer hold after its key 5 release so hardware cannot interrupt it.
  await until("last.buttons === 16", "PRIME demo key 5");
  await until("last.buttons !== 16", "PRIME demo key 5 released");
  await js(`document.querySelector('.cab-window [data-key="5"]').dispatchEvent(
    new PointerEvent("pointerdown", { bubbles: true, button: 0, isPrimary: true }))`);
  await until("document.documentElement.dataset.cabState === 'menu'", "advanced hold exit");
  assert.equal(await js("__e2e.restored()"), true);
  await js("__e2e.pick('advanced'); __e2e.tap(4)");
  await exit();
  assert.equal(await js("__e2e.restored() && !!document.querySelector('#page-overview #prime-fullscreen-test')"), true);
}

async function backends() {
  for (const [k, backend] of BACKENDS.entries()) {
    await open({ backend });
    await connect(backend === "prime-touch-only" ? "PRIME:1" : "MOCK1", backend);
    for (const [id, expected] of Object.entries(MATRIX))
      assert.equal(await js(`__e2e.shown(${JSON.stringify(id)})`), !!expected[k], `#${id} on ${backend}`);
    const curva = backend === "curva",
      touchPrime = backend === "prime-combo" || backend === "prime-touch-only";
    assert.equal(await js("__e2e.editors('zone-threshold')"), curva ? 34 : 0, backend);
    assert.equal(await js("__e2e.editors('zone-prime-threshold')"), touchPrime ? 34 : 0, backend);
    assert.deepEqual(await js("__e2e.leaked()"), [], `enabled controls in hidden capabilities on ${backend}`);
    if (curva || touchPrime) {
      const editor = curva ? "zone-threshold-0" : "zone-prime-0";
      await until(`!__e2e.disabled(${JSON.stringify(editor)})`, editor + " enabled");
      await js(`document.querySelector('[data-index="0"]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))`);
      assert.equal(await js("document.activeElement?.id"), editor, `focus on ${backend}`);
      assert.equal(await js("__e2e.text('stats-zone')"), await js("ArcDeckTopology.regions[0].name"));
    }
    if (curva) {
      assert.deepEqual(await js("[config.map[0], config.map[7], config.map[18]]"), [32, 2, 0]);
      await until("/^\\d+$/.test(__e2e.text('stats-raw')) && /^\\d+$/.test(__e2e.text('stats-baseline'))", "Raw + Baseline");
      assert.match(await js("__e2e.text('stats-trigger')"), /共 \d+ 区/);
    }
    if (touchPrime) {
      await js("api.hint('press', 9)");
      if (backend === "prime-combo") {
        await until("(parseInt(__e2e.text('stats-mask').slice(-8), 16) >>> 9) & 1", "bit 9 in the PRIME trigger mask");
        assert.match(await js("__e2e.text('stats-mask')"), /^0x[0-9A-F]{9}$/);
      } else {
        await until("/共 [1-9]\\d* 区/.test(__e2e.text('stats-trigger'))", "PRIME touch-only trigger count");
      }
      assert.match(await js("__e2e.text('stats-level')"), /^\d+$/);
      await js("api.hint('press', null)");
    }
    // Leaving for another backend hides and disables this one's controls again.
    await js("document.getElementById('disconnect').click()");
    await until("document.body.dataset.backend === 'none' && !busy", "disconnect");
    assert.deepEqual(await js("__e2e.leaked()"), [], `leaked after disconnecting ${backend}`);
  }
}

async function curvaRepair() {
  // Exercise repair from an existing identity mapping, not the new default.
  await open({ backend: "curva", scenario: "curva-old-fw" });
  await connect("MOCK1", "curva");
  await until("last && config && !__e2e.disabled('apply-psoc-baud')", "PSoC read-back");
  assert.equal(await js("$('curva-zd-rebuild-choice').hidden"), true);
  assert.equal(await js("activeMask()"), 0x3fff, "known legacy 8+2 misreport");
  assert.equal(await js("$('curva-optical-lab').hidden && $('curva-optical-toggle').disabled"), true);
  // Exercise the real view, not just model helpers: missing ≠ saturated.
  assert.deepEqual(await js(`(() => {
    const sample = structuredClone(last);
    sample.raw.fill(49000);
    sample.baseline.fill(0);
    sample.calibrated = false;
    render(sample);
    const missing = [__e2e.text("sensor-intensity-0"), __e2e.text("delta-0"), __e2e.text("stat-link")];
    sample.calibrated = true;
    sample.baseline[config.map[1]] = 14000;
    render(sample);
    return [...missing, __e2e.text("sensor-intensity-0"), __e2e.text("sensor-intensity-1")];
  })()`), ["—", "—", "已连接 · 待校准", "—", "999"]);
  const before = await js("api.call('action', 'read')");
  assert.equal(before.map[0], 0);
  await js(`document.querySelector('button[data-page="config"]').click();
    $("threshold-0").value = "187";
    $("threshold-0").dispatchEvent(new Event("change"));
    $("curva-preset-map").click()`);
  await until("!busy && draft.map[0] === 32", "mapping preset");
  assert.deepEqual(await js("[draft.map[7], draft.map[18], $('threshold-0').value]"), [2, 0, "187"]);
  assert.deepEqual(await js("api.call('action', 'read')"), before, "preset must only stage a draft");
  assert.deepEqual(await js("[draft.map[17], draft.map[32]]"), [10, 9]);
  await js("$('map-17').value = '9'; $('map-17').dispatchEvent(new Event('change'))");
  assert.deepEqual(await js("[draft.map[17], draft.map[32]]"), [9, 10], "historical wiring opt-in");
  await js("$('curva-preset-map').click()");
  await until("!busy && draft.map[17] === 10", "current wiring draft");
  await js(`document.querySelector('button[data-page="advanced"]').click();
    $("psoc-format").value = "1";
    $("psoc-baud").value = "230400";
    $("apply-psoc-baud").click()`);
  await until("!busy && /核对通过/.test(__e2e.text('psoc-link-status'))", "paired save");
  assert.deepEqual(await js("api.call('action', 'read')"), { ...before, psocFormat: 1 });
  assert.deepEqual(await js("[draft.map[0], $('threshold-0').value]"), [32, "187"]);
  await js(`document.querySelector('button[data-page="config"]').click(); $("apply-config").click()`);
  await until("!busy && config.map[0] === 32 && last.dirty", "explicit mapping apply");
  await js(`document.querySelector('button[data-page="advanced"]').click();
    $("psoc-baud").value = "222222"; $("psoc-format").value = "0"; $("apply-psoc-baud").click()`);
  await until("!busy && /主配置有未保存/.test(__e2e.text('psoc-link-status'))", "dirty guard");
  assert.equal((await js("api.call('action', 'psoc-link-read')")).baud, 230400);
  assert.match(await js("__e2e.text('psoc-link-status')"), /先将格式选回新格式/);
  await js(`$("psoc-format").value = "1"; $("psoc-format").dispatchEvent(new Event("change"));
    document.querySelector('button[data-page="config"]').click(); $("save-config").click()`);
  await until("!busy && !last.dirty", "explicit mapping save");
  await js(`$("read-config").click()`);
  await until("!busy && __e2e.value('map-0') === '32'", "saved mapping");
  assert.equal(await js("__e2e.value('threshold-0')"), "187");
  assert.equal(await js("__e2e.value('psoc-baud')"), "230400");
}

async function curvaReplacement() {
  await open({ backend: "curva", scenario: "curva-rebuild" });
  await connect("MOCK1", "curva");
  await until("last && !busy && !__e2e.disabled('curva-zero-drift-btn')", "panel snapshot");
  assert.equal(await js("last.active.filter(Boolean).length"), 11);
  assert.equal(await js("__e2e.text('presence-hint')"), "实时检测在位 8 主键 / 6 功能键");
  const seen = () => js("__e2e.text('stat-inputs')");
  assert.equal(await seen(), "本次按过 0 主键 / 0 功能键");
  for (const [bits, all] of [[0x2001, false], [0, false], [0x2001, false],
                             [0, false], [0x3fff, true], [0, true]]) {
    await js(`api.hint("curva-buttons", ${bits})`);
    await until(`last.buttons === ${bits}`, "button snapshot");
    assert.deepEqual(await js("__arcdeckCabinetBridge.getSnapshot().functionKeys.map(k => k.pressed)"),
      Array.from({ length: 6 }, (_, i) => !!(bits & (1 << (i + 8)))));
    assert.equal(await seen(), all
      ? "本次按过 8 主键 / 6 功能键" : "本次按过 1 主键 / 1 功能键");
  }
  await js("$('disconnect').click()");
  await until("!connected && !busy", "disconnect");
  await connect("MOCK1", "curva");
  await until("last && !busy && !__e2e.disabled('curva-zero-drift-btn')", "new connection");
  assert.equal(await seen(), "本次按过 0 主键 / 0 功能键");

  await js("$('curva-zero-drift-btn').click(); $('curva-zd-start').click()");
  await until("$('curva-zero-drift-dialog').dataset.phase === 'fail'", "ordinary busy guard");
  assert.match(await js("__e2e.text('curva-zd-result-text')"), /忙碌.*勾选重建/);
  await js("$('curva-zd-save-ref').click(); $('curva-zd-rebuild').click()");
  assert.equal(await js("$('curva-zd-save-ref').checked"), false, "no inherited Flash opt-in");
  await js("$('curva-zd-start').click()");
  assert.equal(await js("$('curva-zero-drift-dialog').dataset.phase"), "counting");
  assert.equal(await js("$('curva-zd-rebuild').disabled && $('curva-zd-save-ref').disabled"), true);
  await until("$('curva-zero-drift-dialog').dataset.phase === 'ok' && !last.active.some(Boolean)", "RAM rebuild");
  assert.match(await js("__e2e.text('curva-zd-result-text')"), /仅本次上电/);
  assert.equal(await js("$('curva-zd-rebuild').checked"), false);
  assert.equal((await js("api.call('action','curva-ito-status')")).refBase[18], 41544);
  await js("$('curva-zd-rebuild').click(); $('curva-zd-save-ref').click(); $('curva-zd-start').click(); $('curva-zd-cancel').click()");
  await until("!curvaZd && !$('curva-zero-drift-dialog').open", "cancel countdown");
  await js("$('curva-zero-drift-btn').click()");
  assert.equal(await js("$('curva-zd-rebuild').checked || $('curva-zd-save-ref').checked"), false);
  await js("$('curva-zd-rebuild').click(); $('curva-zd-save-ref').click(); $('curva-zd-start').click()");
  await until("$('curva-zero-drift-dialog').dataset.phase === 'ok'", "explicit Flash save");
  assert.match(await js("__e2e.text('curva-zd-result-text')"), /保存至 Flash/);
  assert.equal((await js("api.call('action','curva-ito-status')")).refBase[18], 46840);
  assert.equal(await js("document.querySelector('footer > span:first-of-type').textContent"), await js("M.STUDIO_VERSION"));
}

async function curvaOpticalLab() {
  await open({ backend: "curva", scenario: "curva-optical" });
  await connect("MOCK1", "curva");
  await until("last && !busy && !$('curva-optical-lab').hidden", "optical lab");
  const original = await js("api.call('action','read')");
  assert.equal(await js("$('curva-optical-toggle').disabled"), true);
  await js("$('curva-optical-ready').click(); $('curva-optical-toggle').click()");
  await until("curvaOptical?.selected === 1 && !busy", "explicit single-key start");
  await js("api.hint('curva-optical',{floating:1})");
  await until("curvaOptical?.floating === 1", "unknown open input");
  assert.match(await js("__e2e.text('curva-optical-state')"), /未验证/);
  assert.equal(await js("$('button-divider-0').hasAttribute('hidden')"), false);
  await js("api.hint('curva-optical',{ready:1, down:1, verified:1, present:1, floating:0})");
  await until("curvaOptical?.present === 1", "candidate optical");
  assert.match(await js("__e2e.text('curva-optical-state')"), /候选/);
  assert.match(await js("__e2e.text('presence-hint')"), /光眼在位 0/);
  await js("api.hint('curva-optical',{present:0,floating:1})");
  await until("$('button-divider-0').hasAttribute('hidden')", "single removed");
  assert.equal(await js("activeMask()"), 0x3ffe);
  assert.equal(await js("getComputedStyle($('button-divider-0')).display"), "none");
  await js("api.hint('curva-optical',{present:1,floating:0})");
  await until("curvaOptical?.restored === 1 && activeMask()===0x3fff", "witnessed reconnection");
  assert.match(await js("__e2e.text('curva-optical-state')"), /断开和恢复，在位 1/);
  assert.match(await js("__e2e.text('presence-hint')"), /光眼在位 1/);
  await js("api.hint('curva-optical',{paused:true,present:0})");
  await until("curvaOptical?.paused && activeMask()===0x3fff", "paused");
  await js("api.hint('curva-optical',{paused:false,present:1,floating:0})");
  await until("curvaOptical?.present === 1 && !$('button-divider-0').hasAttribute('hidden')", "reattach");
  await js("$('curva-optical-toggle').click()");
  await until("!curvaOptical?.selected && !busy", "stop");
  await js("prefs={...prefs,presenceMode:'manual', manualMask:0}; showPreferences(); renderPresence(); controls()");
  assert.equal(await js("activeMask()"), 0x3f00);
  assert.equal(await js("Array.from({length:6}, (_,i)=>!$('function-'+i).classList.contains('absent') && !$('bind-'+i).disabled).every(Boolean)"), true);
  for (let i = 0; i < 6; i++) {
    await js("api.hint('curva-buttons'," + (1 << (i+8)) + ")");
    await until("$('function-" + i + "').classList.contains('on')", "function press");
    await js("api.hint('curva-buttons',0)");
    await until("!document.querySelector('.function-key.on')", "function release");
  }
  assert.deepEqual(await js("api.call('action','read')"), original, "the lab does not apply any config");
  await js("$('curva-optical-ready').click(); $('curva-optical-toggle').click()");
  await until("curvaOptical?.selected && !busy", "re-arm");
  await js("$('disconnect').click()");
  await until("!connected && !busy", "optical disconnect");
  await connect("MOCK1", "curva");
  await until("last && !busy", "fresh optical connection");
  assert.equal(await js("!!curvaOptical?.selected || $('curva-optical-ready').checked"), false);
}
async function dualOneP() {
  for (const backend of ["curva", "prime-combo"]) {
    await open({ backend, scenario: "dual-1p" });
    await until("!document.getElementById('role-conflict-banner').hidden", "dual-1P banner");
    await js("document.getElementById('open-role-wizard').click()");
    await until("document.getElementById('role-wizard').open", "wizard");
    await js("document.querySelectorAll('#role-wizard-list .wizard-item')[1].click()");
    await until("!__e2e.disabled('role-wizard-apply')", "apply enabled");
    await js("document.getElementById('role-wizard-apply').click()");
    await until("/已切换为 2P/.test(__e2e.text('role-wizard-status'))", `${backend} re-enumerated as 2P`, 20000);
    await js("document.getElementById('role-wizard').close()");
    await until("document.getElementById('role-conflict-banner').hidden", "banner gone");
  }
  // A third board already holds 2P: nothing may be written.
  await open({ backend: "curva", scenario: "dual-1p-2p" });
  await until("!document.getElementById('role-conflict-banner').hidden", "dual-1P banner");
  assert.match(await js("__e2e.text('role-conflict-detail')"), /2P 已有手台在线/);
  await js("document.getElementById('open-role-wizard').click()");
  for (const i of [0, 1]) {
    await js(`document.querySelectorAll('#role-wizard-list .wizard-item')[${i}].click()`);
    assert.equal(await js("__e2e.disabled('role-wizard-apply')"), true);
  }
  await js("document.getElementById('role-wizard').close()");
}

async function diy() {
  const location = (n) => `PCIROOT(0)#USB(1)#USB(${3 + n})`; // PRIME:n
  await open({ backend: "prime-combo", scenario: "diy-hub" });
  await until("!document.getElementById('pairing-banner').hidden", "pairing banner");
  const touch = async (keys, expected) => {
    await js(`__e2e.select('${keys}')`);
    await js("document.getElementById('pairing-touch').click()");
    await until(`!busy && __e2e.value('deck-binding') === '${expected}'`, `touch source of ${keys}`, 20000);
  };
  // Kit 1: Keys MOCK1 + PRIME:2; kit 2: Keys MOCK2 + PRIME:1.
  await touch("MOCK1", location(2));
  await js("__e2e.select('MOCK2')");
  assert.equal(await js("__e2e.value('deck-binding')"), "auto", "kit 1's touch board offered to kit 2");
  await js("api.hint('touch-board', 'PRIME:1')");
  await touch("MOCK2", location(1));
  await js("__e2e.select('MOCK1')");
  assert.equal(await js("__e2e.value('deck-binding')"), location(2));
  await js("__e2e.select('MOCK2')");
  assert.equal(await js("__e2e.value('deck-binding')"), location(1));
  // First PRIME board held by the game: skipped, the touched one still found.
  await open({ backend: "prime-combo", scenario: "diy-hub-busy" });
  await until("!document.getElementById('pairing-banner').hidden", "pairing banner");
  await touch("MOCK1", location(2));
}

app.whenReady().then(async () => {
  win = new BrowserWindow({
    show: false,
    width: 1440,
    height: 1100,
    webPreferences: { backgroundThrottling: false },
  });
  try {
    await cabinetBridge();
    await cabinetControls();
    await cabinetDelayPage();
    await backends();
    await curvaRepair();
    await curvaReplacement();
    await curvaOpticalLab();
    await dualOneP();
    await diy();
    console.log("E2E PASS: cabinet bridge, four backends (visibility, disabled, focus, statistics), Curva receive + presets, panel rebuild, optical lab, 8+6 inputs, dual-1P wizard, DIY pairing");
    app.exit(0);
  } catch (error) {
    console.error(error);
    app.exit(1);
  }
});
