"use strict";
// Cross-review (6.2sol High) fixes: 1 × P1 + 5 × P2 on the Curva front end,
// mock host and release packaging.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const M = require("../desktop/src/ui-model.js");
const MockHost = require("../desktop/src/mock-host.js");

const src = (p) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const MARGIN = Array(34).fill(200);
// One firmware 20 ms window; `peaks` = { zone: rawDelta } over a quiet floor.
const win = (seq, peaks = {}, valid = true) => ({
  seq,
  samples: 6,
  valid,
  peak: Array.from({ length: 34 }, (_, i) => peaks[i] ?? 12),
  range16: Array(34).fill(14),
});
const step = (st, frames, opts = {}, reset = false) =>
  M.curvaTapStreamStep(st, { frames, reset }, 4, MARGIN, opts);

// ---- P1: L1 taps consume curvaStream.frames[].peak ----
test("P1: a 20~30 ms tap that falls between two snapshots is caught with its firmware peak", () => {
  let r = step(M.curvaTapStreamCreate(), [win(0), win(1), win(2)]);
  assert.deepEqual(r.taps, []);
  assert.equal(r.state.armed, true);
  // The snapshots on both sides read idle; only window 4 saw the tap.
  r = step(r.state, [win(3), win(4, { 4: 913 }), win(5)], { snapshotDelta: 0 });
  assert.deepEqual(r.taps, [913]);
  assert.equal(r.inRun, false);
  // A tap straddling two snapshot batches keeps the highest window peak.
  r = step(r.state, [win(6), win(7, { 4: 640 })]);
  assert.deepEqual(r.taps, []);
  assert.equal(r.inRun, true);
  r = step(r.state, [win(8, { 4: 1210 }), win(9)]);
  assert.deepEqual(r.taps, [1210]);
  // Two separate taps inside one batch are two taps.
  r = step(r.state, [win(10, { 4: 500 }), win(11), win(12, { 4: 700 }), win(13)]);
  assert.deepEqual(r.taps, [500, 700]);
});

test("P1: the live snapshot delta raises the run peak (max of firmware window and snapshot)", () => {
  let r = step(M.curvaTapStreamCreate(), [win(0)]);
  r = step(r.state, [win(1, { 4: 700 })], { snapshotDelta: 950 });
  assert.equal(r.state.peak, 950);
  r = step(r.state, [win(2)]);
  assert.deepEqual(r.taps, [950]);
  // Snapshot inside a run that ended in the same batch lifts that tap.
  r = step(r.state, [win(3, { 4: 600 }), win(4)], { snapshotDelta: 800 });
  assert.deepEqual(r.taps, [800]);
  // Snapshot lower than the firmware window never lowers the peak.
  r = step(r.state, [win(5, { 4: 1500 }), win(6)], { snapshotDelta: 300 });
  assert.deepEqual(r.taps, [1500]);
});

test("P1: windows are deduplicated by seq through curvaStreamIngest (no double tap)", () => {
  const stream = { generation: 1, gap: false, frames: [win(0), win(1, { 4: 800 }), win(2)] };
  const a = M.curvaStreamIngest(null, stream);
  let r = M.curvaTapStreamStep(M.curvaTapStreamCreate(), a, 4, MARGIN);
  assert.deepEqual(r.taps, [800]);
  // The host re-sends the same queue: nothing new, nothing counted again.
  const b = M.curvaStreamIngest(a.state, stream);
  assert.deepEqual(b.frames, []);
  r = M.curvaTapStreamStep(r.state, { frames: b.frames, reset: b.reset }, 4, MARGIN);
  assert.deepEqual(r.taps, []);
});

test("P1: gap / generation change / invalid window reset the run in progress", () => {
  let r = step(M.curvaTapStreamCreate(), [win(0), win(1, { 4: 900 })]);
  assert.equal(r.inRun, true);
  // Host queue overflow: the run may have lost its peak window → dropped.
  r = step(r.state, [win(5)], {}, true);
  assert.equal(r.reset, true);
  assert.deepEqual(r.taps, []);
  // Generation change reported by curvaStreamIngest is a reset as well.
  const g1 = M.curvaStreamIngest(null, { generation: 1, frames: [win(0)] });
  const g2 = M.curvaStreamIngest(g1.state, { generation: 2, frames: [win(0)] });
  assert.equal(g2.reset, true);
  const gap = M.curvaStreamIngest(g2.state, { generation: 2, gap: true, frames: [win(1)] });
  assert.equal(gap.reset, true);
  r = step(M.curvaTapStreamCreate(), [win(0), win(1, { 4: 900 })]);
  r = M.curvaTapStreamStep(r.state, { frames: [win(2, { 4: 900 })], reset: g2.reset }, 4, MARGIN);
  assert.deepEqual(r.taps, []);
  assert.equal(r.state.armed, false);
  // After a reset the tracker only re-arms on a quiet window, so a press
  // that is still held across the break is never counted.
  r = step(r.state, [win(3, { 4: 900 }), win(4)]);
  assert.deepEqual(r.taps, []);
  assert.equal(r.state.armed, true);
  r = step(r.state, [win(5, { 4: 777 }), win(6)]);
  assert.deepEqual(r.taps, [777]);
  // An invalid window (no trusted base) inside a run drops it.
  r = step(r.state, [win(7, { 4: 900 }), win(8, {}, false), win(9)]);
  assert.deepEqual(r.taps, []);
});

// The renderer's real ingest / drain pair, run against a private sink.
const loadSink = () => {
  const r = src("desktop/src/renderer.js");
  const body = r.slice(r.indexOf("function ingestCurvaStream("), r.indexOf("function snapshot(s)"));
  assert.ok(body.includes("function drainCurvaStreamSink("));
  return new Function(
    "M",
    "let curvaStreamState = null, curvaStreamSink = { frames: [], breaks: 0, pendingBreak: false, available: false };\n" +
      body +
      "\nreturn { ingest: ingestCurvaStream, drain: drainCurvaStreamSink, sink: () => curvaStreamSink };",
  )(M);
};

test("P2-01: a release window queued before a break notice is settled, then the run is cut", () => {
  const s = loadSink();
  const gen = (frames, gap = false) => s.ingest({ generation: 1, gap, frames });
  gen([win(0), win(1)]);
  let r = M.curvaTapStreamStep(M.curvaTapStreamCreate(), s.drain(), 4, MARGIN);
  assert.equal(r.state.armed, true);
  gen([win(2, { 4: 900 })]);
  r = M.curvaTapStreamStep(r.state, s.drain(), 4, MARGIN);
  assert.equal(r.inRun, true);
  // Release window queued, then a host-gap notice with no frame to carry it.
  gen([win(3)]);
  gen([], true);
  const batch = s.drain();
  assert.equal(batch.reset, true);
  assert.equal(batch.breakAfter, true);
  assert.deepEqual(batch.frames.map((f) => [f.seq, f.gapBefore]), [[3, false]]);
  // The post-break snapshot does not lift the tap completed before it.
  r = M.curvaTapStreamStep(r.state, batch, 4, MARGIN, { snapshotDelta: 1500 });
  assert.deepEqual(r.taps, [900]);
  assert.equal(r.inRun, false);
  assert.equal(r.state.armed, false);
  // The pending break still marks the next frame; a press held across the
  // break is not counted (tracker disarmed until a quiet window).
  gen([win(4, { 4: 800 }), win(5)]);
  const next = s.drain();
  assert.equal(next.breakAfter, false);
  assert.equal(next.frames[0].gapBefore, true);
  r = M.curvaTapStreamStep(r.state, next, 4, MARGIN);
  assert.deepEqual(r.taps, []);
  assert.equal(r.state.armed, true);
  // A run still in progress at a trailing break is dropped.
  r = step(r.state, [win(6, { 4: 700 })]);
  r = M.curvaTapStreamStep(r.state, { frames: [win(7, { 4: 750 })], reset: true, breakAfter: true }, 4, MARGIN);
  assert.deepEqual(r.taps, []);
  assert.equal(r.reset, true);
  assert.equal(r.state.inRun, false);
  // Legacy `reset` without a located break still cuts at the batch entry.
  r = step(M.curvaTapStreamCreate(), [win(0), win(1, { 4: 900 })]);
  r = step(r.state, [win(2)], {}, true);
  assert.deepEqual(r.taps, []);
});

test("P2-01: a snapshot after a seq break never lifts the last tap completed before it", () => {
  // Armed on seq 4 so every case below enters contiguously at seq 5; only
  // the break each case places on purpose is a break.
  const arm = () => step(M.curvaTapStreamCreate(), [win(4)]).state;
  // Seq jump 6 → 9 after the tap's release; the high snapshot is post-break.
  let r = step(arm(), [win(5, { 4: 600 }), win(6), win(9)], { snapshotDelta: 1500 });
  assert.deepEqual(r.taps, [600]);
  // Same with a press held across the break (disarmed, so not a run).
  r = step(arm(), [win(5, { 4: 600 }), win(6), win(9, { 4: 1500 })], { snapshotDelta: 1500 });
  assert.deepEqual(r.taps, [600]);
  assert.equal(r.inRun, false);
  // Break marked by gapBefore with contiguous seqs behaves the same.
  const g = { ...win(7), gapBefore: true };
  r = step(arm(), [win(5, { 4: 600 }), win(6), g], { snapshotDelta: 1500 });
  assert.deepEqual(r.taps, [600]);
  // A tap completed after the break is still lifted by the snapshot.
  r = step(arm(), [win(5), win(9), win(10, { 4: 600 }), win(11)], { snapshotDelta: 1500 });
  assert.deepEqual(r.taps, [1500]);
  // Without a break the tap that just ended keeps taking the snapshot.
  r = step(arm(), [win(5, { 4: 600 }), win(6), win(7)], { snapshotDelta: 1500 });
  assert.deepEqual(r.taps, [1500]);
});

test("P1: a press already held when the zone starts does not count; wrong zones are discarded", () => {
  let r = step(M.curvaTapStreamCreate(), [win(0, { 4: 1500 }), win(1, { 4: 1500 }), win(2)]);
  assert.deepEqual(r.taps, []);
  // A stronger neighbour (> target + dominance gap) is a wrong press.
  r = step(r.state, [win(3, { 4: 600, 5: 1200 }), win(4)]);
  assert.equal(r.wrong, true);
  assert.deepEqual(r.taps, []);
  // Another zone alone (target quiet) never creates a target tap.
  r = step(r.state, [win(5, { 9: 1500 }), win(6)]);
  assert.deepEqual(r.taps, []);
  // Mild crosstalk on a neighbour does not cancel a real tap.
  r = step(r.state, [win(7, { 4: 1500, 5: 400 }), win(8)]);
  assert.deepEqual(r.taps, [1500]);
  assert.throws(() => M.curvaTapStreamStep(null, { frames: [] }, 34, MARGIN));
});

test("P1: renderer feeds the per-zone stream into L1 taps and L2 crosstalk peaks", () => {
  const r = src("desktop/src/renderer.js");
  assert.match(r, /M\.curvaTapStreamStep\(tapTracker, batch, z, idleStats\.onMargin/);
  assert.match(r, /batch = drainCurvaStreamSink\(\)/);
  assert.match(r, /if \(l1 && !streamUsable && tapPeak\)/);
  assert.match(r, /M\.curvaStreamPeaks\(batch\.frames\)/);
  assert.deepEqual(M.curvaStreamPeaks([win(0, { 2: 300 }), win(1, { 2: 500 }, false), win(2, { 3: 90 })]).slice(0, 4), [12, 12, 300, 90]);
  assert.equal(M.curvaStreamPeaks([win(0, {}, false)]), null);
});

// ---- P2: no raw d / raw T_on on the Curva page ----
test("P2: curvaDeltaDisplay maps raw d onto the 1..999 threshold scale", () => {
  assert.equal(M.curvaDeltaDisplay(null), null);
  assert.equal(M.curvaDeltaDisplay(undefined), null);
  assert.equal(M.curvaDeltaDisplay(-40), 0);
  assert.equal(M.curvaDeltaDisplay(0), 0);
  assert.equal(M.curvaDeltaDisplay(1), 1);
  assert.equal(M.curvaDeltaDisplay(65535), 999);
  // Same scale as the threshold: d >= T ⇔ display(d) >= display(T) at the line.
  for (const T of [16, 400, 1983, 2000, 8000, 16383]) {
    assert.equal(M.curvaDeltaDisplay(T), M.thresholdDisplay(T));
    assert.ok(M.curvaDeltaDisplay(T + 1) >= M.thresholdDisplay(T));
    assert.ok(M.curvaDeltaDisplay(T - 20) <= M.thresholdDisplay(T));
  }
  const r = src("desktop/src/renderer.js");
  assert.doesNotMatch(r, /text\("prime-test-level", current\.d \?\?/);
  assert.match(r, /M\.curvaDeltaDisplay\(current\.d\)/);
  assert.doesNotMatch(r, /T_on \$\{run\.baseThresholds/);
  assert.doesNotMatch(r, /`d=\$\{z\.d\}`/);
  assert.doesNotMatch(r, /按压 p50 \$\{r\.p50\}/);
});

// ---- P2: batch apply never re-enables a disabled zone ----
test("P2: 应用到全部 keeps disabled (65535) zones disabled", () => {
  const raw = Array(34).fill(2000);
  raw[3] = 65535;
  raw[20] = 65535;
  const all = Array.from({ length: 34 }, (_, i) => i);
  const { targets, skipped } = M.curvaBatchThresholdTargets(all, raw);
  assert.deepEqual(skipped, [3, 20]);
  assert.equal(targets.length, 32);
  assert.ok(!targets.includes(3) && !targets.includes(20));
  assert.deepEqual(M.curvaBatchThresholdTargets([5, 5, 3, 99, -1, 1.5], raw), {
    targets: [5],
    skipped: [3],
  });
  assert.deepEqual(M.curvaBatchThresholdTargets([0, 1], null), { targets: [0, 1], skipped: [] });
  const r = src("desktop/src/renderer.js");
  assert.match(r, /M\.curvaBatchThresholdTargets\(indices, disabledNow\)/);
  assert.match(r, /targets\.forEach\(\(i\) => \(next\.threshold\[i\] = raw\)\)/);
  assert.doesNotMatch(r, /indices\.forEach\(\(i\) => \(next\.threshold\[i\] = raw\)\)/);
});

// ---- P2: floating ground counts only faultCodes === 3 ----
test("P2: with faultCodes, floating ground needs >= 12 zones of code 3 (SNR warnings do not count)", () => {
  const hum = M.evaluateCurvaIdle(
    Array.from({ length: 16 }, (_, k) => Array(34).fill(k % 2 ? 10040 : 10000)),
    Array(34).fill(100),
  );
  // Host idle stats say all 34 zones are noisy, firmware says every zone OK.
  const clean = M.buildCurvaHealthCard({ haveBase: true, faultCodes: Array(34).fill(0) }, hum);
  assert.equal(clean.global.floatingGround, false);
  assert.equal(clean.global.noisyZones, 0);
  assert.ok(clean.zones.every((z) => z.kind !== "float"));
  // 12 zones over range limit (code 3) → floating ground.
  const codes = Array.from({ length: 34 }, (_, i) => (i < 12 ? 3 : 0));
  const fl = M.buildCurvaHealthCard({ haveBase: true, faultCodes: codes });
  assert.equal(fl.global.noisyZones, 12);
  assert.equal(fl.global.floatingGround, true);
  assert.equal(fl.zones[0].kind, "float");
  // 11 code-3 zones + 23 code-0 zones with SNR warnings → not floating.
  const eleven = Array.from({ length: 34 }, (_, i) => (i < 11 ? 3 : 0));
  const near = M.buildCurvaHealthCard({ haveBase: true, faultCodes: eleven }, hum);
  assert.equal(near.global.noisyZones, 11);
  assert.equal(near.global.floatingGround, false);
  // Timeout / bad channel / drift are never hum.
  const other = M.buildCurvaHealthCard({
    haveBase: true,
    faultCodes: Array.from({ length: 34 }, (_, i) => [1, 2, 4][i % 3]),
  });
  assert.equal(other.global.floatingGround, false);
  // A disabled code-3 zone does not count either.
  const thresholds = Array(34).fill(400);
  thresholds[0] = 65535;
  const off = M.buildCurvaHealthCard({ haveBase: true, faultCodes: codes }, null, [], { thresholds });
  assert.equal(off.global.noisyZones, 11);
  assert.equal(off.global.floatingGround, false);
  // Old firmware (no faultCodes) keeps the host idle-noise verdict.
  assert.equal(M.buildCurvaHealthCard({ haveBase: true, faultCodes: null }, hum).global.floatingGround, true);
});

// ---- P2: mock host mirrors the real host on old firmware / disabled zones ----
const fakeTimers = () => {
  const ticks = [];
  return {
    ticks,
    timers: {
      setInterval: (fn) => (ticks.push(fn), ticks.length),
      clearInterval() {},
      setTimeout: () => 1,
      clearTimeout() {},
    },
  };
};
async function openMock(scenario = "") {
  const { ticks, timers } = fakeTimers();
  const snaps = [];
  const host = MockHost.create({
    backend: "curva",
    scenario,
    timers,
    emit: (op, data) => op === "snapshot" && snaps.push(data),
  });
  await host.handle("connect", ["MOCK1"]);
  const act = (name, arg) => host.handle("action", [name, arg]);
  return { host, act, snap: () => (ticks[0](), snaps.at(-1)) };
}

test("P2: old-firmware mock returns explicit null curvaStream / faultCodes like the real host", async () => {
  const old = await openMock("curva-old-fw");
  try {
    const s = old.snap();
    assert.ok(Object.hasOwn(s, "curvaStream"));
    assert.equal(s.curvaStream, null);
    const st = await old.act("curva-ito-status");
    assert.ok(Object.hasOwn(st, "faultCodes"));
    assert.equal(st.faultCodes, null);
    const zd = await old.act("curva-zero-drift", {});
    assert.ok(Object.hasOwn(zd, "faultCodes"));
    assert.equal(zd.faultCodes, null);
    // Stream-less snapshot → ingest says unavailable (old firmware fallback).
    assert.equal(M.curvaStreamIngest(null, s.curvaStream).available, false);
  } finally {
    old.host.dispose();
  }
  const cur = await openMock();
  try {
    const s = cur.snap();
    assert.equal(typeof s.curvaStream, "object");
    assert.ok(Array.isArray(s.curvaStream.frames));
    const zd = await cur.act("curva-zero-drift", {});
    assert.equal(zd.ok, true);
    assert.deepEqual(zd.faultCodes, Array(34).fill(0));
    // curvaWeakBoost is supported by default, so the weak fields ride
    // along last — same order as studio_backend.cpp.
    assert.deepEqual(Object.keys(zd), [
      "ok", "faultZones", "faultCodes", "oldBase", "newBase", "savedRef",
      "weakMask", "weakZones", "weakBoostMask", "weakBoostZones",
    ]);
  } finally {
    cur.host.dispose();
  }
});

test("P2: mock zero-drift reports faultCodes and never fails on a disabled (65535) zone", async () => {
  const m = await openMock("curva-fault"); // badZones A4 (3) + B5 (12)
  try {
    let zd = await m.act("curva-zero-drift", {});
    assert.equal(zd.ok, false);
    assert.deepEqual(zd.faultZones, [3, 12]);
    assert.equal(zd.faultCodes[3], 3);
    assert.equal(zd.faultCodes[12], 3);
    assert.equal(zd.faultCodes.filter(Boolean).length, 2);
    const cfg = await m.act("read");
    cfg.threshold[3] = 65535;
    await m.act("apply", cfg);
    zd = await m.act("curva-zero-drift", {});
    assert.equal(zd.ok, false);
    assert.deepEqual(zd.faultZones, [12]);
    assert.equal(zd.faultCodes[3], 0);
    cfg.threshold[12] = 65535;
    await m.act("apply", cfg);
    // A hand resting on a disabled zone does not fail it either.
    m.host.hint("press", 12);
    zd = await m.act("curva-zero-drift", {});
    assert.equal(zd.ok, true);
    assert.deepEqual(zd.faultZones, []);
    assert.deepEqual(zd.faultCodes, Array(34).fill(0));
    m.host.hint("press", null);
    const st = await m.act("curva-ito-status");
    assert.deepEqual(st.faultZones, []);
    assert.deepEqual(st.faultCodes, Array(34).fill(0));
    // Injected cmd30 codes on an enabled zone fail the mock calibration too.
    m.host.hint("curva-ito", { faultCodes: Array.from({ length: 34 }, (_, i) => (i === 7 ? 4 : 0)) });
    zd = await m.act("curva-zero-drift", {});
    assert.equal(zd.ok, false);
    assert.deepEqual(zd.faultZones, [7]);
    assert.equal(zd.faultCodes[7], 4);
  } finally {
    m.host.dispose();
  }
});

// ---- P2: release packaging gates ----
test("P2: package-release checks firmware build files and the manifest version", () => {
  const s = src("scripts/package-release.mjs");
  const m = /const FIRMWARE_BUILD_FILE = (\/.+\/i);/.exec(s);
  assert.ok(m, "FIRMWARE_BUILD_FILE pattern present");
  const re = eval(m[1]);
  for (const name of ["CMakeLists.txt", "config_guard.ld", "pico_sdk_import.cmake", "fw_meta_crc32.py"])
    assert.ok(re.test(name), name);
  for (const name of ["README.md", "notes.txt", "firmware.uf2"]) assert.ok(!re.test(name), name);
  assert.match(s, /for \(const f of firmwareInputs\(\)\)/);
  // --verify compares release-manifest.json version with desktop/package.json.
  const verifyBody = s.slice(s.indexOf("function verify()"), s.indexOf("function recoverInterruptedPublish"));
  assert.match(verifyBody, /releaseManifest\.version !== version/);
  assert.match(verifyBody, /desktopVersion\(\)/);
  assert.match(s, /const version = desktopVersion\(\);/);
});
