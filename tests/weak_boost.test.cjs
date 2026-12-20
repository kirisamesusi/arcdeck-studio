"use strict";
// Weak-zone auto boost (capabilities.curvaWeakBoost) — 6.3astra-h blind
// review fixes: silent calibration results, folded ITO 健康 placement,
// 0 / 65535 lock, unknown-override after reconnect, mock weak verdict.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const M = require("../desktop/src/ui-model.js");
const MockHost = require("../desktop/src/mock-host.js");

const src = (p) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const CAPS = { curvaWeakBoost: true };
const NO_ISO = { supported: true, zones: [] };
const status = (weakZones, weakBoostZones, mode = 2) => ({ mode, weakZones, weakBoostZones });
const view = (st, opts = {}) =>
  M.curvaWeakBoostView(st, { capabilities: CAPS, isolation: NO_ISO, ...opts });

test("weak boost lives only in the folded ITO 健康 card, last in 高级设置", () => {
  const html = src("desktop/src/index.html");
  const start = html.indexOf('<section id="page-advanced"'),
    end = html.indexOf('<section id="page-update"');
  assert.ok(start > 0 && end > start);
  const page = html.slice(start, end);
  const articles = [...page.matchAll(/<article\b[^>]*?\bid="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(articles.at(-1), "curva-health-card");
  const fold = /<details\s+id="curva-health-fold"[^>]*>/.exec(page);
  assert.ok(fold, "ITO 健康 uses a <details> fold");
  assert.doesNotMatch(fold[0], /\bopen\b/, "folded by default");
  const foldAt = page.indexOf(fold[0]);
  assert.ok(page.indexOf('id="curva-weak-boost"') > foldAt, "weak boost inside the fold");
  // The weak section exists nowhere else in the document.
  assert.equal(html.split('id="curva-weak-boost"').length, 2);
  // Explicit restore action, not a bare "自动" state claim.
  assert.match(page, /data-weak-choice="auto"[^>]*>\s*恢复自动\s*</);
});

test("L1 / L2 calibration result never mentions a weak zone", () => {
  assert.equal(M.curvaOptimiserWarning({ weak: true, status: "raised" }), "");
  assert.equal(M.curvaOptimiserWarning({ weak: true, status: "low-snr" }), " · 信噪比偏低");
  assert.equal(M.curvaOptimiserWarning({ reason: "low-snr" }), " · 信噪比偏低");
  assert.equal(M.curvaOptimiserWarning(null), "");
  // The renderer's result line goes through the helper and drops r.weak.
  const r = src("desktop/src/renderer.js");
  const body = r.slice(r.indexOf("function renderOptimiserResults"), r.indexOf("function showOptimiserResults"));
  assert.match(body, /M\.curvaOptimiserWarning\(r\)/);
  assert.doesNotMatch(body, /r\.weak\s*\?/);
  assert.doesNotMatch(r, /拍打裕量偏低/);
  // A plan with weak zones still carries them for ITO 健康 only.
  const idle = {
    sigma: Array(34).fill(1),
    p99: Array(34).fill(3),
    range16: Array(34).fill(4),
    saturated: Array(34).fill(false),
  };
  const taps = Array.from({ length: 34 }, (_, i) => (i === 4 ? Array(8).fill(300) : null));
  const plan = M.computeCurvaL1FastPlan(idle, taps, Array(34).fill(2000));
  assert.deepEqual(plan.weakZones, [4]);
  assert.equal(plan.zones[4].weak, true);
  for (const z of plan.zones) assert.equal(M.curvaOptimiserWarning(z), "");
});

test("threshold 0 and 65535 both lock the per-zone switch", () => {
  assert.equal(M.curvaWeakThresholdOff(0), true);
  assert.equal(M.curvaWeakThresholdOff(65535), true);
  assert.equal(M.curvaWeakThresholdOff(1), false);
  assert.equal(M.curvaWeakThresholdOff(499), false);
  const thresholds = Array(34).fill(2000);
  thresholds[3] = 0;
  thresholds[12] = 65535;
  const v = view(status([3, 10], [10]), { thresholds });
  assert.equal(v.zones[3].locked, "分区已禁用");
  assert.equal(v.zones[12].locked, "分区已禁用");
  assert.equal(v.zones[3].override, null);
  assert.equal(v.zones[10].locked, "");
  // Classic mode and isolation still lock as before.
  assert.equal(view(status([], [], 0)).zones[5].locked, "经典模式不启用增强");
  assert.equal(view(status([], []), { isolation: { supported: true, zones: [7] } }).zones[7].locked, "分区已隔离");
});

test("three-state override: unknown after reconnect, never assumed 自动", () => {
  // Fresh session (overrides cleared): weak+boosted and plain zones are
  // ambiguous — only the effective state is shown.
  let v = view(status([10], [10]));
  assert.equal(v.zones[10].override, null);
  assert.equal(v.zones[10].label, "已开启");
  assert.equal(v.zones[0].override, null);
  assert.equal(v.zones[0].label, "已关闭");
  for (const z of v.zones) assert.doesNotMatch(z.label, /自动/);
  // Firmware RAM still forces a normal zone on / a weak zone off: certain.
  v = view(status([10], [2]));
  assert.equal(v.zones[2].override, "on");
  assert.equal(v.zones[2].label, "已开启 · 手动");
  assert.equal(v.zones[10].override, "off");
  assert.equal(v.zones[10].label, "已关闭 · 手动");
  // This session's commands, when consistent with telemetry.
  const overrides = new Map([[10, "on"], [0, "off"], [5, "auto"]]);
  v = view(status([10], [10]), { overrides });
  assert.equal(v.zones[10].label, "已开启 · 手动");
  assert.equal(v.zones[0].label, "已关闭 · 手动");
  assert.equal(v.zones[5].override, "auto");
  assert.equal(v.zones[5].label, "已关闭 · 自动");
  // A stale record that contradicts telemetry is dropped, not trusted.
  v = view(status([5], []), { overrides: new Map([[5, "auto"], [0, "on"]]) });
  assert.equal(v.zones[5].override, "off");
  assert.equal(v.zones[0].override, null);
  assert.deepEqual(M.curvaWeakBoostRequest(5, "auto"), { zone: 5, enabled: null });
});

const fakeTimers = () => ({
  setInterval: () => 1,
  clearInterval() {},
  setTimeout: () => 1,
  clearTimeout() {},
});
const WEAK_KEYS = ["weakMask", "weakZones", "weakBoostMask", "weakBoostZones"];

test("mock: low-threshold + curva-weak verdict, zero-drift weak fields, override kept across reconnect", async () => {
  const host = MockHost.create({ backend: "curva", scenario: "", timers: fakeTimers(), emit() {} });
  const act = (name, arg) => host.handle("action", [name, arg]);
  try {
    await host.handle("connect", ["MOCK1"]);
    let st = await act("curva-ito-status");
    assert.deepEqual(st.weakZones, [10]); // default noisy B3
    assert.deepEqual(st.weakBoostZones, [10]);
    assert.equal(st.weakMask, String(1 << 10));
    // Low threshold (< 500) is judged weak automatically.
    const cfg = await act("read");
    cfg.threshold[4] = 499;
    cfg.threshold[6] = 500;
    await act("apply", cfg);
    st = await act("curva-ito-status");
    assert.deepEqual(st.weakZones, [4, 10]);
    // hint curva-weak replaces the injected noisy channels.
    host.hint("curva-weak", { noisyZones: [20, 99] });
    st = await act("curva-ito-status");
    assert.deepEqual(st.weakZones, [4, 20]);
    assert.deepEqual(st.weakBoostZones, [4, 20]);
    // Zero-drift reply (default scenario) carries the same four fields.
    const zd = await act("curva-zero-drift", {});
    assert.equal(zd.ok, true);
    for (const k of WEAK_KEYS) assert.ok(Object.hasOwn(zd, k), k);
    assert.deepEqual(zd.weakZones, [4, 20]);
    // Three-state switch: force on a normal zone, force off a weak one.
    st = await act("curva-weak-boost", { zone: 0, enabled: true });
    st = await act("curva-weak-boost", { zone: 20, enabled: false });
    assert.deepEqual(st.weakBoostZones, [0, 4]);
    // Reconnect: Studio forgets its records but firmware RAM keeps them,
    // and the view still reports them as manual, never 自动.
    await host.handle("disconnect", []);
    await host.handle("connect", ["MOCK1"]);
    st = await act("curva-ito-status");
    assert.deepEqual(st.weakBoostZones, [0, 4]);
    const v = view(st, { thresholds: cfg.threshold });
    assert.equal(v.zones[0].label, "已开启 · 手动");
    assert.equal(v.zones[20].label, "已关闭 · 手动");
    assert.equal(v.zones[4].label, "已开启");
    // 恢复自动 clears the RAM override.
    st = await act("curva-weak-boost", { zone: 0, enabled: null });
    st = await act("curva-weak-boost", { zone: 20, enabled: null });
    assert.deepEqual(st.weakBoostZones, [4, 20]);
    // Disabled (65535) zones are refused and never weak.
    cfg.threshold[4] = 65535;
    await act("apply", cfg);
    await assert.rejects(act("curva-weak-boost", { zone: 4, enabled: true }), /已禁用/);
    assert.deepEqual((await act("curva-ito-status")).weakZones, [20]);
  } finally {
    host.dispose();
  }
});

test("mock: old firmware has no weak fields anywhere", async () => {
  const host = MockHost.create({ backend: "curva", scenario: "curva-old-fw", timers: fakeTimers(), emit() {} });
  try {
    await host.handle("connect", ["MOCK1"]);
    const act = (name, arg) => host.handle("action", [name, arg]);
    const st = await act("curva-ito-status");
    const zd = await act("curva-zero-drift", {});
    for (const k of WEAK_KEYS) {
      assert.ok(!Object.hasOwn(st, k), k);
      assert.ok(!Object.hasOwn(zd, k), k);
    }
    await assert.rejects(act("curva-weak-boost", { zone: 0, enabled: true }), /不支持/);
  } finally {
    host.dispose();
  }
});
