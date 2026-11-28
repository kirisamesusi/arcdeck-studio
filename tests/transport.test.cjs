"use strict";
// Unified front-end Transport (handoff §6.5, docs/TRANSPORT.md): WebView2
// envelope, adapter selection order, events, errors, timeouts and the
// registration hook reserved for a WebSerial/WebHID tuning page.
const test = require("node:test");
const assert = require("node:assert/strict");
const T = require("../desktop/src/transport.js");
const MockHost = require("../desktop/src/mock-host.js");
const P = require("../desktop/src/prime-model.js");

// Fake window.chrome.webview: `respond(req)` returns {ok,result|error} or
// undefined (no reply). Replies arrive asynchronously, as JSON strings or
// objects (both are accepted by the adapter).
function fakeWebview(respond, { asString = true } = {}) {
  const listeners = [],
    sent = [];
  const deliver = (m) =>
    setImmediate(() =>
      listeners.forEach((fn) => fn({ data: asString ? JSON.stringify(m) : m })),
    );
  return {
    sent,
    addEventListener(type, fn) {
      assert.equal(type, "message");
      listeners.push(fn);
    },
    postMessage(m) {
      sent.push(structuredClone(m));
      const r = respond(m);
      if (r) deliver({ v: 1, t: "res", id: m.id, ...r });
    },
    push: (op, data) => deliver({ v: 1, t: "evt", op, data }),
    raw: deliver,
  };
}
const env = (extra = {}) => ({ location: { search: "" }, console, ...extra });
function hostHandler(req) {
  switch (req.op) {
    case "hello":
      return { ok: true, result: { v: 1, host: "test", capabilities: { desktop: true, prime: true } } };
    case "inventory":
      return { ok: true, result: { boards: [{ path: "HID#1" }], primes: [] } };
    case "connect":
      return { ok: false, error: { message: "端口被占用", code: "E_BUSY" } };
    default:
      return undefined;
  }
}

test("WebView2 adapter: hello handshake, request envelope and capabilities", async () => {
  const wv = fakeWebview(hostHandler);
  const t = T.create({ env: env({ chrome: { webview: wv } }) });
  await t.ready;
  assert.equal(t.kind, "webview2");
  assert.equal(t.capabilities.desktop, true);
  assert.equal(t.capabilities.prime, true);
  assert.deepEqual(await t.call("inventory"), { boards: [{ path: "HID#1" }], primes: [] });
  const [hello, inventory] = wv.sent;
  assert.deepEqual(hello, {
    v: 1,
    t: "req",
    id: 1,
    op: "hello",
    args: [{ v: 1, client: "arcdeck-studio" }],
  });
  assert.deepEqual(inventory, { v: 1, t: "req", id: 2, op: "inventory", args: [] });
});

test("WebView2 adapter: host errors keep their message and code", async () => {
  const t = T.create({ env: env({ chrome: { webview: fakeWebview(hostHandler, { asString: false }) } }) });
  await assert.rejects(t.call("connect", "COM5"), (e) => {
    assert.equal(e.message, "端口被占用");
    assert.equal(e.code, "E_BUSY");
    return true;
  });
});

test("WebView2 adapter: host push events reach listeners; junk is ignored", async () => {
  const wv = fakeWebview(hostHandler);
  const t = T.create({ env: env({ chrome: { webview: wv } }) });
  await t.ready;
  const got = [];
  const off = t.on("snapshot", (s) => got.push(s));
  wv.push("snapshot", { buttons: 4 });
  wv.push("not-an-event", { x: 1 });
  wv.raw({ v: 2, t: "evt", op: "snapshot", data: { buttons: 8 } });
  wv.raw("{not json");
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(got, [{ buttons: 4 }]);
  off();
  wv.push("snapshot", { buttons: 1 });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(got.length, 1);
  assert.throws(() => t.on("bogus", () => {}), /未知事件/);
});

test("WebView2 adapter: unknown ops never reach the host; timeouts reject", async () => {
  const timers = [];
  const fake = {
    setTimeout: (fn, ms) => timers.push({ fn, ms }) - 1,
    clearTimeout: (i) => timers[i] && (timers[i].fn = null),
  };
  const wv = fakeWebview(hostHandler);
  const t = T.create({ env: env({ chrome: { webview: wv } }), timers: fake });
  await t.ready;
  const before = wv.sent.length;
  await assert.rejects(t.call("rm-rf"), /未知操作/);
  assert.equal(wv.sent.length, before);
  const slow = t.call("action", "read");
  const flash = t.call("install-firmware");
  await new Promise((r) => setImmediate(r));
  const [a, b] = timers.slice(-2);
  assert.equal(a.ms, 30000);
  assert.equal(b.ms, 15 * 60000); // dialogs / long device work
  a.fn();
  b.fn();
  await assert.rejects(slow, /宿主应答超时：action/);
  await assert.rejects(flash, /宿主应答超时：install-firmware/);
});

test("adapter selection: WebView2 first, Electron bridge as compatibility", async () => {
  const electron = {
    handlers: new Map(),
    on(name, fn) {
      this.handlers.set(name, fn);
    },
    call: async (op, ...args) => ({ op, args }),
  };
  const both = T.create({ env: env({ chrome: { webview: fakeWebview(hostHandler) }, arcdeckHost: electron }) });
  await both.ready;
  assert.equal(both.kind, "webview2");
  const legacy = T.create({ env: env({ arcdeckHost: electron }) });
  await legacy.ready;
  assert.equal(legacy.kind, "electron");
  assert.deepEqual(await legacy.call("action", "read"), { op: "action", args: ["read"] });
  for (const name of T.EVENTS) assert.ok(electron.handlers.has(name), name);
  const got = [];
  legacy.on("connection", (s) => got.push(s));
  electron.handlers.get("connection")({ connected: true });
  assert.deepEqual(got, [{ connected: true }]);
});

test("registered adapters (future WebSerial + WebHID page) and the unavailable fallback", async () => {
  assert.throws(() => T.register("bad", {}), /适配器无效/);
  T.register("webserial", {
    detect: (e) => !!e.navigator?.serial,
    create: () => ({
      capabilities: { desktop: false, prime: false, web: true },
      call: async (op) => "web:" + op,
    }),
  });
  const web = T.create({ env: env({ navigator: { serial: {} } }) });
  await web.ready;
  assert.equal(web.kind, "webserial");
  assert.equal(web.capabilities.desktop, false);
  assert.equal(await web.call("ports"), "web:ports");
  const none = T.create({ env: env() });
  await none.ready;
  assert.equal(none.kind, "unavailable");
  assert.deepEqual(await none.call("inventory"), { boards: [], primes: [], unavailable: true });
  await assert.rejects(none.call("connect", "COM3"), new RegExp(T.UNAVAILABLE));
});

// The mock host simulates every backend through the same Transport.
const quietTimers = {
  setTimeout: () => 0,
  clearTimeout: () => {},
  setInterval: () => 0,
  clearInterval: () => {},
};
function mock(backend, scenario = "") {
  return T.create({
    env: env({
      ArcDeckMockHost: MockHost,
      location: { search: `?transport=mock&backend=${backend}&scenario=${scenario}` },
    }),
    timers: quietTimers,
  });
}

test("mock transport: four backends report the right state", async () => {
  const expected = {
    curva: { info: true, prime: false },
    "prime-combo": { info: true, prime: true },
    "prime-keys-only": { info: true, prime: false },
    "prime-touch-only": { info: false, prime: true },
  };
  for (const [backend, want] of Object.entries(expected)) {
    const t = mock(backend);
    await t.ready;
    assert.equal(t.kind, "mock");
    assert.equal(t.capabilities.prime, want.prime, backend);
    const inv = await t.call("inventory");
    const path = want.info ? inv.boards[0].path : "PRIME:1";
    const s = await t.call("connect", path);
    assert.equal(s.backend, backend);
    assert.equal(!!s.info, want.info, backend);
    assert.equal(!!s.prime, want.prime, backend);
    if (want.prime) {
      const p = await t.call("prime-read");
      assert.deepEqual(p.thresholds, [...P.FACTORY.thresholds]);
    } else await assert.rejects(t.call("prime-read"));
    if (backend !== "curva") await assert.rejects(t.call("action", "calibrate"));
    await t.call("disconnect");
  }
});

test("mock transport: two 1P + one 2P — the 2P wizard is refused before any write", async () => {
  const Deck = require("../desktop/src/deck-model.js");
  for (const backend of ["curva", "prime-combo"]) {
    const t = mock(backend, "dual-1p-2p");
    await t.ready;
    assert.equal(t.capabilities.rolePreflight, true);
    const inv = await t.call("inventory");
    const [group] = Deck.roleConflicts(inv);
    assert.equal(group.role, 1);
    assert.equal(group.boards.length, 2);
    for (const b of group.boards) {
      assert.match(Deck.roleSwitchBlocker(inv, b, 2), /2P 已有手台在线/);
      await assert.rejects(
        t.call("migrate-binding", { serial: b.serial, from: 1, to: 2, check: true }),
        /2P 已有其他手台在线/,
      );
    }
    await assert.rejects(Deck.switchRole(t, group.boards[0], 2), /2P 已有手台在线/);
    assert.deepEqual(
      (await t.call("inventory")).boards.map((b) => b.role),
      [1, 1, 2],
    );
  }
  // dual-1p (no third board): the preflight passes
  const ok = mock("curva", "dual-1p");
  const pair = (await ok.call("inventory")).boards;
  assert.deepEqual(
    await ok.call("migrate-binding", { serial: pair[1].serial, from: 1, to: 2, check: true }),
    { ok: true, migrate: false },
  );
});

test("mock transport: DIY hub — loose Keys need pairing and each PRIME opens on its own", async () => {
  const Deck = require("../desktop/src/deck-model.js");
  const t = mock("prime-combo", "diy-hub");
  const inv = await t.call("inventory");
  const guide = Deck.pairingGuide(inv);
  assert.equal(guide.needed, true);
  assert.equal(guide.keys.length, 2);
  assert.match(guide.reason, /同一个 USB Hub/);
  assert.deepEqual(inv.primes.map((p) => p.path), ["PRIME:1", "PRIME:2"]);
  const keys = await t.call("connect", inv.boards[0].path);
  assert.equal(keys.backend, "prime-keys-only");
  assert.equal(keys.prime, null);
  const touch = await t.call("connect", "PRIME:2");
  assert.equal(touch.backend, "prime-touch-only");
  assert.equal(touch.info, null);
  assert.equal(touch.prime.port, "COM10");
  assert.equal((await t.call("prime-read")).thresholds.length, 34);
  await assert.rejects(t.call("action", "read"), /RP2040/);
  await t.call("disconnect");
});

test("mock transport: touch-to-identify finds the PRIME board the player touches", async () => {
  const Deck = require("../desktop/src/deck-model.js");
  const t = T.create({
    env: env({
      ArcDeckMockHost: MockHost,
      location: { search: "?transport=mock&backend=prime-combo&scenario=diy-hub" },
    }),
    timers: globalThis, // real 40 ms level stream
  });
  const { primes } = await t.call("inventory");
  const found = await Deck.identifyTouch(t, primes, { listenMs: 1500, rounds: 1 });
  assert.equal(found?.path, "PRIME:2");
  // The first board is held by the game: it is skipped, the touched one found.
  const busy = T.create({
    env: env({
      ArcDeckMockHost: MockHost,
      location: { search: "?transport=mock&backend=prime-combo&scenario=diy-hub-busy" },
    }),
    timers: globalThis,
  });
  const failed = [];
  const again = await Deck.identifyTouch(busy, (await busy.call("inventory")).primes, {
    listenMs: 1500,
    rounds: 1,
    onError: (p, e) => failed.push([p.path, e.message]),
  });
  assert.equal(again?.path, "PRIME:2");
  assert.deepEqual(failed, [["PRIME:1", "PRIME 游戏串口正在使用，请先退出游戏"]]);
});

test("mock transport: one-click 2P re-enumerates the board as 2P (double Curva, double Prime)", async () => {
  const Deck = require("../desktop/src/deck-model.js");
  // Saved roles take effect on the next tick and MUST survive disconnect (clearTimeout is real).
  const soon = {
    ...quietTimers,
    setTimeout: (fn) => setImmediate(fn),
    clearTimeout: (id) => clearImmediate(id),
  };
  for (const backend of ["curva", "prime-combo"]) {
    const t = T.create({
      env: env({
        ArcDeckMockHost: MockHost,
        location: { search: `?transport=mock&backend=${backend}&scenario=dual-1p` },
      }),
      timers: soon,
    });
    const [group] = Deck.roleConflicts(await t.call("inventory"));
    const steps = [];
    const result = await Deck.switchRole(t, group.boards[1], 2, {
      timers: { setTimeout: (fn) => setImmediate(fn) },
      onState: (s) => steps.push(s.step),
    });
    assert.deepEqual(steps, ["check", "write", "replug", "migrate", "done"], backend);
    assert.equal(result.board.serial, group.boards[1].serial);
    assert.equal(result.board.role, 2);
    assert.deepEqual(Deck.roleConflicts(await t.call("inventory")), [], backend);
  }
});

test("mock transport: PRIME firmware with a wrong MD5 is blocked before flashing", async () => {
  const t = mock("prime-combo", "bad-md5");
  const file = await t.call("prime-firmware-choose");
  const verdict = P.verifyFirmware(file);
  assert.equal(verdict.ok, false);
  assert.equal(verdict.message, P.FIRMWARE_BLOCKED);
  const good = await mock("prime-combo").call("prime-firmware-choose");
  assert.equal(P.verifyFirmware(good).ok, true);
});

test("PRIME flash entry: a wrong MD5 never reaches ISP or erase, even if the page sends it", async () => {
  const host = (scenario) =>
    MockHost.create({ backend: "prime-combo", scenario, emit: () => {}, timers: quietTimers });
  const request = (file, extra = {}) => [
    { token: file.token, size: file.size, md5: file.md5, sha256: file.sha256, ...extra },
  ];
  const bad = host("bad-md5");
  await bad.handle("connect", ["MOCK1"]);
  const file = await bad.handle("prime-firmware-choose", []);
  await assert.rejects(bad.handle("prime-firmware-flash", request(file)), /MD5 校验未通过/);
  assert.deepEqual(bad.hidLog, []);
  // A whitelisted pick with tampered hashes, a stale token or a replay is
  // refused too; only the untouched pick is flashed (ISP → erase → write).
  const good = host("");
  await good.handle("connect", ["MOCK1"]);
  let pick = await good.handle("prime-firmware-choose", []);
  await assert.rejects(good.handle("prime-firmware-flash", request(pick, { md5: "0".repeat(32) })), /MD5/);
  await assert.rejects(good.handle("prime-firmware-flash", request(pick)), /重新选择/); // token used up
  pick = await good.handle("prime-firmware-choose", []);
  await assert.rejects(good.handle("prime-firmware-flash", request(pick, { token: "forged" })), /重新选择/);
  assert.deepEqual(good.hidLog, []);
  pick = await good.handle("prime-firmware-choose", []);
  assert.deepEqual(await good.handle("prime-firmware-flash", request(pick)), { started: true });
  assert.deepEqual(good.hidLog.slice(0, 2), ["isp", "erase"]);
});

test("compatibility (Electron) host declares the BOOTSEL CURRENT.UF2 check", async () => {
  const electron = { on() {}, call: async () => null };
  const t = T.create({ env: env({ arcdeckHost: electron }) });
  await t.ready;
  assert.equal(t.capabilities.bootselVerify, true);
  // Hosts without it (mock / unavailable) get no BOOTSEL write button.
  for (const other of [mock("curva"), T.create({ env: env() })]) {
    await other.ready;
    assert.ok(!other.capabilities.bootselVerify, other.kind);
  }
});

/* DEV_PREVIEW_START */
test("dev preview switching swaps between real WebView2 and all four mock backends cleanly", async () => {
  const wv = fakeWebview((req) =>
    req.op === "toggle-maximize" ? { ok: true, result: true } : hostHandler(req),
  );
  const activeTimers = new Map();
  let nextTimerId = 1;
  const trackedTimers = {
    setTimeout(fn) {
      const id = nextTimerId++;
      activeTimers.set(id, fn);
      return id;
    },
    clearTimeout(id) {
      activeTimers.delete(id);
    },
    setInterval(fn) {
      const id = nextTimerId++;
      activeTimers.set(id, fn);
      return id;
    },
    clearInterval(id) {
      activeTimers.delete(id);
    },
  };
  const t = T.create({
    env: env({ chrome: { webview: wv }, ArcDeckMockHost: MockHost }),
    timers: trackedTimers,
  });
  await t.ready;
  assert.equal(t.kind, "webview2");
  const snapshots = [],
    winStates = [];
  t.on("snapshot", (s) => snapshots.push(s));
  t.on("window-state", (s) => winStates.push(s));

  for (const [mode, path] of [
    ["curva", "MOCK1"],
    ["prime-combo", "MOCK1"],
    ["prime-keys-only", "MOCK1"],
    ["prime-touch-only", "PRIME:1"],
  ]) {
    await t.setPreview(mode);
    assert.equal(t.kind, "mock", mode);
    const s = await t.call("connect", path);
    assert.equal(s.backend, mode);
    // Window maximize stays routed to the real native host during preview.
    assert.equal(await t.call("toggle-maximize"), true, `maximize in ${mode}`);
    // Pending mock role-save & flash timeouts must be cleared when switching away (dispose).
    if (mode === "curva") {
      const cfg = await t.call("action", "read");
      await t.call("action", "apply", { ...cfg, role: 2 });
      await t.call("action", "save");
    }
    if (mode === "prime-combo") {
      const img = await t.call("prime-firmware-choose");
      await t.call("prime-firmware-flash", {
        token: img.token,
        size: img.size,
        md5: img.md5,
        sha256: img.sha256,
      });
    }
    // Real host snapshot events are ignored while previewing, but window-state still arrives.
    const beforeSnap = snapshots.length,
      beforeWin = winStates.length;
    wv.push("snapshot", { buttons: 99 });
    wv.push("window-state", { maximized: true });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(snapshots.length, beforeSnap, `real snapshot leaked during ${mode}`);
    assert.equal(winStates.length, beforeWin + 1, `window-state lost during ${mode}`);
  }

  await t.setPreview("real");
  assert.equal(activeTimers.size, 0, "all mock intervals and timeouts cleared on switch");
  assert.equal(t.kind, "webview2");
  assert.equal(t.capabilities.desktop, true);
  assert.deepEqual(await t.call("inventory"), { boards: [{ path: "HID#1" }], primes: [] });
  const beforeBack = snapshots.length;
  wv.push("snapshot", { buttons: 7 });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(snapshots.length, beforeBack + 1);
  assert.equal(snapshots.at(-1).buttons, 7);

  // Concurrent setPreview race: an older slow loadScript must not override a newer switch to real.
  let pendingScript;
  const raceEnv = env({
    document: {
      createElement: () => ({}),
      head: { append: (s) => (pendingScript = s) },
    },
  });
  const r = T.create({ env: raceEnv, timers: quietTimers });
  await r.ready;
  const older = r.setPreview("curva");
  await Promise.resolve();
  assert.equal(pendingScript.src, "mock-host.js");
  await r.setPreview("real");
  assert.equal(r.kind, "unavailable");
  raceEnv.ArcDeckMockHost = MockHost;
  pendingScript.onload();
  await older;
  assert.equal(r.kind, "unavailable");
});
/* DEV_PREVIEW_END */
