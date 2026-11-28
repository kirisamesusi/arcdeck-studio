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
    await backends();
    await dualOneP();
    await diy();
    console.log("E2E PASS: four backends (visibility, disabled, focus, statistics), dual-1P wizard, DIY pairing");
    app.exit(0);
  } catch (error) {
    console.error(error);
    app.exit(1);
  }
});
