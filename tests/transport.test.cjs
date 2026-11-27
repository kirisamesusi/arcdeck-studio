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

test("mock transport: PRIME firmware with a wrong MD5 is blocked before flashing", async () => {
  const t = mock("prime-combo", "bad-md5");
  const file = await t.call("prime-firmware-choose");
  const verdict = P.verifyFirmware(file);
  assert.equal(verdict.ok, false);
  assert.equal(verdict.message, P.FIRMWARE_BLOCKED);
  const good = await mock("prime-combo").call("prime-firmware-choose");
  assert.equal(P.verifyFirmware(good).ok, true);
});
