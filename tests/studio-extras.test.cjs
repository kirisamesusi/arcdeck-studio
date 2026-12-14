"use strict";
// Studio extras (舞萌实战体检 / 帮助手册 / 开发预览条) + the 6.2sol High
// cross-review fixes: 1 × P1 (300 Hz stream short taps) + 4 × P2 (split
// touch/key clocks, chord trails, busy logo hide, locked mock highlight).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const M = require("../desktop/src/ui-model.js");

const src = (p) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const RENDERER = src("desktop/src/renderer.js");
const HTML = src("desktop/src/index.html");

const N = M.FIELD_CHECK_TOUCH;
const touchOf = (...zones) => {
  const a = new Array(N).fill(false);
  for (const z of zones) a[z] = true;
  return a;
};
const T = new Array(N).fill(400);
// One firmware 20 ms window; `peaks` = { zone: rawDelta } over a quiet floor.
const win = (peaks = {}, extra = {}) => ({
  valid: true,
  peak: Array.from({ length: N }, (_, i) => peaks[i] ?? 12),
  range16: new Array(N).fill(14),
  ...extra,
});
const quiet = () => win();
// Feed one snapshot the way renderer fieldCheckFromSnapshot does.
function feedSnapshot(fc, stream, frames, active, now, thresholds = T) {
  for (const w of M.fieldCheckStreamFrames(stream, fc.touch, frames, thresholds, now))
    M.fieldCheckIngest(fc, { touch: w.touch }, w.t);
  M.fieldCheckIngest(fc, { touch: M.fieldCheckStreamMerge(stream, active) }, now);
}
const block = (text, start, end) => {
  const i = text.indexOf(start);
  assert.ok(i >= 0, "missing: " + start);
  const j = text.indexOf(end, i);
  assert.ok(j > i, "missing end: " + end);
  return text.slice(i, j);
};

// ---------------- P1: 300 Hz stream windows feed the field check ----------------
test("P1: a 20 ms tap between two snapshots is recorded from the stream windows", () => {
  const fc = M.fieldCheckCreate(),
    st = M.fieldCheckStreamCreate();
  feedSnapshot(fc, st, [quiet(), quiet(), quiet()], touchOf(), 1000);
  assert.equal(fc.touches, 0);
  // Both snapshots read idle; only window 1 of the next batch saw zone 4.
  feedSnapshot(fc, st, [quiet(), win({ 4: 900 }), quiet()], touchOf(), 1060);
  assert.equal(fc.touches, 1);
  assert.deepEqual(fc.events, [{ ch: 4, start: 1020, end: 1040 }]);
  assert.equal(M.fieldCheckStats(fc).minTouchMs, 20);
  assert.equal(fc.ghostCount, 0);
  assert.equal(fc.touch[4], false);
  // Snapshot-only sampling (the old path) misses that tap entirely.
  const snapOnly = M.fieldCheckCreate();
  M.fieldCheckIngest(snapOnly, { touch: touchOf() }, 1000);
  M.fieldCheckIngest(snapOnly, { touch: touchOf() }, 1060);
  assert.equal(snapOnly.touches, 0);
});

test("P1: a tap in the last window carries over and releases in the next batch", () => {
  const fc = M.fieldCheckCreate(),
    st = M.fieldCheckStreamCreate();
  feedSnapshot(fc, st, [quiet()], touchOf(), 1000);
  feedSnapshot(fc, st, [quiet(), win({ 7: 650 })], touchOf(), 2000);
  assert.equal(fc.touch[7], true, "held across the snapshot (stream-owned)");
  feedSnapshot(fc, st, [quiet(), quiet(), quiet()], touchOf(), 2065);
  assert.deepEqual(fc.events, [{ ch: 7, start: 1980, end: 2005 }]);
});

test("P1: stream needs an armed quiet window; gaps disarm; disabled zones are ignored", () => {
  // Never armed: a press already in progress when sampling starts.
  let st = M.fieldCheckStreamCreate();
  assert.deepEqual(M.fieldCheckStreamFrames(st, touchOf(), [win({ 4: 900 })], T, 100), []);
  // A gap right before the tap window disarms everything.
  st = M.fieldCheckStreamCreate();
  M.fieldCheckStreamFrames(st, touchOf(), [quiet()], T, 100);
  assert.deepEqual(
    M.fieldCheckStreamFrames(st, touchOf(), [win({ 4: 900 }, { gapBefore: true })], T, 120),
    [],
  );
  // Disabled zone (65535) and invalid windows never raise anything.
  st = M.fieldCheckStreamCreate();
  const off = [...T];
  off[4] = 65535;
  M.fieldCheckStreamFrames(st, touchOf(), [quiet()], off, 100);
  assert.deepEqual(M.fieldCheckStreamFrames(st, touchOf(), [win({ 4: 9000 })], off, 120), []);
  assert.deepEqual(
    M.fieldCheckStreamFrames(st, touchOf(), [win({ 5: 900 }, { valid: false })], off, 140),
    [],
  );
  // No thresholds yet (config not read) → nothing from the stream.
  assert.deepEqual(M.fieldCheckStreamFrames(st, touchOf(), [win({ 5: 900 })], null, 160), []);
});

test("P1: a snapshot-held press is never released by the stream", () => {
  const fc = M.fieldCheckCreate(),
    st = M.fieldCheckStreamCreate();
  feedSnapshot(fc, st, [quiet()], touchOf(), 1000);
  feedSnapshot(fc, st, [win({ 2: 900 })], touchOf(2), 1065);
  assert.equal(fc.open[2], 1045, "rise time taken from the 20 ms window");
  // Stream windows dip under T/2 but the firmware still reports the zone held.
  feedSnapshot(fc, st, [quiet(), quiet()], touchOf(2), 1130);
  assert.equal(fc.touch[2], true);
  assert.equal(fc.events.length, 0);
  feedSnapshot(fc, st, [quiet()], touchOf(), 1195);
  assert.deepEqual(fc.events, [{ ch: 2, start: 1045, end: 1195 }]);
});

test("P1: a zone the firmware never confirms is dropped after one snapshot and stays down", () => {
  const fc = M.fieldCheckCreate(),
    st = M.fieldCheckStreamCreate();
  feedSnapshot(fc, st, [quiet()], touchOf(), 1000);
  feedSnapshot(fc, st, [win({ 9: 900 })], touchOf(), 1065);
  assert.equal(fc.touch[9], true);
  feedSnapshot(fc, st, [win({ 9: 900 })], touchOf(), 1130);
  assert.equal(fc.touch[9], false, "unconfirmed → dropped at the next snapshot");
  feedSnapshot(fc, st, [win({ 9: 900 }), win({ 9: 900 })], touchOf(), 1195);
  assert.equal(fc.touch[9], false, "no flicker while the peak stays high");
  assert.equal(fc.touches, 1);
});

test("P1: renderer feeds the stream batch and labels the sampling basis", () => {
  assert.match(RENDERER, /const curvaStreamBatch = backend === "curva" \? ingestCurvaStream\(s\.curvaStream\) : null;/);
  assert.match(RENDERER, /fieldCheckFromSnapshot\(s, curvaStreamBatch\)/);
  const feed = block(RENDERER, "function fieldCheckFromSnapshot(", "function fieldCheckFromPrime(");
  assert.match(feed, /M\.fieldCheckStreamFrames\(/);
  assert.match(feed, /M\.fieldCheckStreamMerge\(fieldCheck\.stream, s\.active\)/);
  assert.match(feed, /config\?\.threshold|fieldCheckThresholds\(\)/);
  const source = block(RENDERER, "function renderFieldCheckSource(", "function fieldCheckFrame(");
  assert.match(source, /20 ms 窗口/);
  assert.match(source, /采样口径：触摸按固件 300Hz 流的 20 ms 窗口峰值/);
  assert.match(source, /采样口径：按约 65 ms 状态快照/);
  // ingestCurvaStream hands the deduped batch back even without a capture sink.
  const ingest = block(RENDERER, "function ingestCurvaStream(", "function drainCurvaStreamSink(");
  assert.match(ingest, /if \(!sink\) return r;/);
});

// ---------------- P2: touch and keys keep separate clocks ----------------
test("P2: key frames arriving during a touch stall do not delay the stale touch release", () => {
  const fc = M.fieldCheckCreate();
  M.fieldCheckIngest(fc, { touch: touchOf(0) }, 900);
  M.fieldCheckIngest(fc, { touch: touchOf(0) }, 1000); // last touch frame (touchAt)
  for (let t = 1100; t <= 1700; t += 100) M.fieldCheckIngest(fc, { keys: (t / 100) & 1 }, t);
  // releaseStaleFieldCheck: release touch at its own last time.
  M.fieldCheckIngest(fc, { touch: touchOf() }, 1000);
  const ev = fc.events.find((e) => e.ch === 0);
  assert.deepEqual(ev, { ch: 0, start: 900, end: 1000 });
  assert.equal(M.fieldCheckStats(fc).minTouchMs, 100);
  // Each part is still monotonic on its own clock.
  M.fieldCheckIngest(fc, { touch: touchOf(1) }, 950);
  assert.equal(fc.open[1], 1000);
  M.fieldCheckIngest(fc, { keys: 0x80 }, 1500);
  assert.equal(fc.open[M.FIELD_CHECK_TOUCH + 7], 1700);
  assert.equal(fc.lastTouchT, 1000);
  assert.equal(fc.lastKeyT, 1700);
});

test("P2: renderer releases stale touch / keys at their own last-arrival times", () => {
  const rel = block(RENDERER, "function releaseStaleFieldCheck(", "function stepFieldCheckDrill(");
  assert.match(rel, /now - fieldCheck\.touchAt > FIELD_CHECK_STALE_MS/);
  assert.match(rel, /\{ touch: new Array\(M\.FIELD_CHECK_TOUCH\)\.fill\(false\) \}, fieldCheck\.touchAt/);
  assert.match(rel, /now - fieldCheck\.keysAt > FIELD_CHECK_STALE_MS/);
  assert.match(rel, /\{ keys: 0 \}, fieldCheck\.keysAt/);
});

// ---------------- P2: chords never draw fake slides ----------------
test("P2: zones pressed in the same frame are not linked to each other", () => {
  const fc = M.fieldCheckCreate();
  M.fieldCheckIngest(fc, { touch: touchOf(1, 5, 28, 21) }, 0);
  const tr = M.fieldCheckTrail(fc, 10);
  assert.equal(tr.points.length, 4);
  assert.deepEqual(tr.links, []);
});

test("P2: rises in successive frames link; single → chord fans out; chord → chord stays unlinked", () => {
  let fc = M.fieldCheckCreate();
  M.fieldCheckIngest(fc, { touch: touchOf(0) }, 0);
  M.fieldCheckIngest(fc, { touch: touchOf(0, 1) }, 50);
  M.fieldCheckIngest(fc, { touch: touchOf(1, 2) }, 100);
  assert.deepEqual(
    M.fieldCheckTrail(fc, 110).links.map((l) => [l.from, l.to]),
    [
      [0, 1],
      [1, 2],
    ],
  );
  fc = M.fieldCheckCreate();
  M.fieldCheckIngest(fc, { touch: touchOf(0) }, 0);
  M.fieldCheckIngest(fc, { touch: touchOf() }, 30);
  M.fieldCheckIngest(fc, { touch: touchOf(1, 5) }, 60);
  assert.deepEqual(
    M.fieldCheckTrail(fc, 70).links.map((l) => [l.from, l.to]),
    [
      [0, 1],
      [0, 5],
    ],
  );
  fc = M.fieldCheckCreate();
  M.fieldCheckIngest(fc, { touch: touchOf(1, 5) }, 0);
  M.fieldCheckIngest(fc, { touch: touchOf(2, 6) }, 60);
  assert.deepEqual(M.fieldCheckTrail(fc, 70).links, []);
  // Outside FIELD_CHECK_LINK_MS nothing links.
  fc = M.fieldCheckCreate();
  M.fieldCheckIngest(fc, { touch: touchOf(0) }, 0);
  M.fieldCheckIngest(fc, { touch: touchOf(1) }, M.FIELD_CHECK_LINK_MS + 1);
  assert.deepEqual(M.fieldCheckTrail(fc, 200).links, []);
});

// ---------------- P2: busy logo hide keeps the bar ----------------
test("P2: hiding from a simulated preview while busy keeps the bar and only hides after switching", () => {
  const h = block(RENDERER, '$("brand-logo").addEventListener("click"', "/* DEV_PREVIEW_END */");
  const guard = h.indexOf("busy || onlineUpdate.active || primeFlashing");
  const runAt = h.indexOf("run(async () => {");
  const switchAt = h.indexOf('await switchPreview("real");');
  const hideAt = h.indexOf("setDevPreviewShown(false);");
  assert.ok(guard > 0 && runAt > guard, "busy check before run()");
  assert.ok(switchAt > runAt && hideAt > switchAt, "bar hidden only after the switch succeeded");
  // The busy branch toasts and returns without touching the bar.
  const busyBranch = h.slice(guard, runAt);
  assert.match(busyBranch, /toast\([^)]*Logo[^)]*, true\);\s*return;/);
  assert.doesNotMatch(busyBranch, /applyDevPreview|setDevPreviewShown|devPreviewShown =/);
  // Nothing hides the bar before that branch.
  assert.doesNotMatch(h.slice(0, guard), /applyDevPreview|setDevPreviewShown|devPreviewShown =/);
});

// ---------------- P2: ?transport=mock highlights the pinned backend ----------------
test("P2: devPreviewLockedMode resolves the pinned mock backend like mock-host", () => {
  assert.equal(M.devPreviewLockedMode(""), null);
  assert.equal(M.devPreviewLockedMode("?dev=1&backend=curva"), null);
  assert.equal(M.devPreviewLockedMode("?transport=electron"), null);
  assert.equal(M.devPreviewLockedMode("?transport=mock"), "curva");
  assert.equal(M.devPreviewLockedMode("?transport=mock&backend=prime-combo"), "prime-combo");
  assert.equal(M.devPreviewLockedMode("?transport=mock&backend=prime-keys-only"), "prime-keys-only");
  assert.equal(M.devPreviewLockedMode("?transport=mock&backend=prime-touch-only"), "prime-touch-only");
  assert.equal(M.devPreviewLockedMode("?transport=mock&backend=real"), null);
  assert.equal(M.devPreviewLockedMode("?transport=mock&backend=bogus"), null);
  assert.equal(
    M.devPreviewLockedMode("?transport=mock&backend=curva&scenario=diy-hub"),
    "prime-keys-only",
  );
  assert.equal(M.devPreviewLockedMode(null), null);
  // Every resolved mode is a real preview button.
  for (const mode of M.DEV_PREVIEW_MODES)
    assert.match(HTML, new RegExp(`data-preview="${mode}"`));
});

test("P2: renderer seeds previewMode from the pinned backend", () => {
  assert.match(
    RENDERER,
    /let previewMode = M\.devPreviewLockedMode\(window\.location\.search\) \?\? "real";/,
  );
  const bar = block(RENDERER, "function renderPreviewBar(", "async function reloadRealPreferences(");
  assert.match(bar, /b\.dataset\.preview === previewMode/);
});

// ---------------- 实战体检 pure functions ----------------
test("field check: sync pairs, ghost blips, min durations and bars", () => {
  const fc = M.fieldCheckCreate(),
    K = M.FIELD_CHECK_TOUCH;
  M.fieldCheckIngest(fc, { touch: touchOf(0) }, 100);
  M.fieldCheckIngest(fc, { keys: 1 }, 112);
  M.fieldCheckIngest(fc, { touch: touchOf() }, 170);
  M.fieldCheckIngest(fc, { keys: 0 }, 172);
  M.fieldCheckIngest(fc, { touch: touchOf(30) }, 200);
  M.fieldCheckIngest(fc, { touch: touchOf() }, 210);
  const s = M.fieldCheckStats(fc);
  assert.equal(s.syncMs, 12);
  assert.equal(s.syncPairs, 1);
  assert.equal(s.minTouchMs, 70);
  assert.equal(s.minKeyMs, 60);
  assert.equal(s.ghostCount, 1);
  assert.equal(s.touches, 2);
  assert.equal(s.keyPresses, 1);
  assert.equal(M.fieldCheckChannelName(K), "键1");
  M.fieldCheckIngest(fc, { touch: touchOf(3) }, 1000);
  const bars = M.fieldCheckBars(fc, 1500);
  const live = bars.find((b) => b.live);
  assert.deepEqual(live, { ch: 3, startAge: 500, endAge: 0, durationMs: 500, live: true, ghost: false });
  assert.ok(bars.some((b) => b.ch === 30 && b.ghost));
  // Out-of-window events are dropped.
  assert.ok(M.fieldCheckBars(fc, 5000).every((b) => b.live));
  assert.equal(M.fieldCheckIngest(fc, { touch: touchOf() }, NaN), fc);
});

test("field check: sync text and fade", () => {
  assert.equal(M.fieldCheckSyncText(null), "—");
  assert.equal(M.fieldCheckSyncText(2), "≈ 同步");
  assert.equal(M.fieldCheckSyncText(-2), "≈ 同步");
  assert.equal(M.fieldCheckSyncText(6), "按键晚 6 ms");
  assert.equal(M.fieldCheckSyncText(-8), "按键早 8 ms");
  assert.equal(M.fieldCheckFade(0), 1);
  assert.equal(M.fieldCheckFade(750), 0.5);
  assert.equal(M.fieldCheckFade(M.FIELD_CHECK_TRAIL_MS), 0);
});

test("field check: one drill loop yields the scripted stats and chord without fake links", () => {
  const script = M.fieldCheckDrillScript(),
    fc = M.fieldCheckCreate();
  const edges = M.fieldCheckDrillEdges(script, 0, M.FIELD_CHECK_DRILL_MS);
  assert.deepEqual(edges, [...edges].sort((a, b) => a - b));
  for (const e of edges) M.fieldCheckIngest(fc, M.fieldCheckDrillFrame(script, e), e);
  const s = M.fieldCheckStats(fc);
  assert.equal(s.syncMs, 6);
  assert.equal(s.syncPairs, 3);
  assert.equal(s.ghostCount, 1);
  assert.equal(s.peakConcurrent, 4);
  assert.equal(s.concurrent, 0);
  // Through-centre slide A1 → B1 → C1 → B5 → A5 links frame to frame.
  const mid = M.fieldCheckCreate();
  for (const e of edges.filter((x) => x <= 1900))
    M.fieldCheckIngest(mid, M.fieldCheckDrillFrame(script, e), e);
  const pairs = M.fieldCheckTrail(mid, 1900).links.map((l) => `${l.from}>${l.to}`);
  for (const p of ["0>8", "8>16", "16>12", "12>4"]) assert.ok(pairs.includes(p), p);
  // The 4-zone chord at 2200 ms draws no lines among its own zones.
  const chord = new Set([1, 5, 28, 21]);
  const at2300 = M.fieldCheckCreate();
  for (const e of edges.filter((x) => x <= 2300))
    M.fieldCheckIngest(at2300, M.fieldCheckDrillFrame(script, e), e);
  const tr = M.fieldCheckTrail(at2300, 2300);
  assert.ok(tr.links.every((l) => !(chord.has(l.from) && chord.has(l.to))));
});

// ---------------- 帮助手册: 6 tabs ----------------
test("help guide: six tabs in order with roving focus", () => {
  assert.deepEqual(
    M.HELP_GUIDE_TABS.map((t) => t.id),
    ["quick", "ito", "calibrate", "led", "float", "reader"],
  );
  assert.ok(Object.isFrozen(M.HELP_GUIDE_TABS));
  M.HELP_GUIDE_TABS.forEach((t, i) => assert.ok(t.label.startsWith("①②③④⑤⑥"[i])));
  assert.equal(M.helpGuideTabStep(5, "ArrowRight"), 0);
  assert.equal(M.helpGuideTabStep(0, "ArrowLeft"), 5);
  assert.equal(M.helpGuideTabStep(2, "ArrowDown"), 3);
  assert.equal(M.helpGuideTabStep(2, "ArrowUp"), 1);
  assert.equal(M.helpGuideTabStep(3, "Home"), 0);
  assert.equal(M.helpGuideTabStep(3, "End"), 5);
  assert.equal(M.helpGuideTabStep(3, "Enter"), 3);
  for (const { id } of M.HELP_GUIDE_TABS) {
    assert.match(HTML, new RegExp(`id="help-tab-${id}"`));
    assert.match(HTML, new RegExp(`id="help-panel-${id}"`));
  }
  assert.match(RENDERER, /const HELP_TAB_IDS = M\.HELP_GUIDE_TABS\.map\(\(tab\) => tab\.id\);/);
});

// ---------------- 开发预览条: hidden by default ----------------
test("dev preview bar: hidden for players by default, shown only on opt-in", () => {
  assert.match(HTML, /id="dev-preview-bar"[^>]*\shidden[\s>]/);
  assert.match(HTML, /id="dev-update-drill"[^>]*\shidden[\s>]/);
  assert.equal(M.devPreviewWanted("", null), false);
  assert.equal(M.devPreviewWanted("?backend=curva", "0"), false);
  assert.equal(M.devPreviewWanted("?dev=1", null), true);
  assert.equal(M.devPreviewWanted("?transport=mock", null), true);
  assert.equal(M.devPreviewWanted("", "1"), true);
  assert.equal(M.devPreviewWanted(undefined, null), false);
  // Five taps, each within the gap, fire once; a slow tap restarts the chain.
  let taps = [],
    fired = 0;
  for (let i = 0; i < 5; i++) {
    const r = M.devPreviewTap(taps, i * 100);
    taps = r.taps;
    if (r.fire) fired++;
  }
  assert.equal(fired, 1);
  assert.deepEqual(taps, []);
  let r = M.devPreviewTap([0, 100, 200, 300], 300 + M.DEV_PREVIEW_TAP_GAP_MS + 1);
  assert.equal(r.fire, false);
  assert.equal(r.taps.length, 1);
  assert.match(RENDERER, /devPreviewShown = M\.devPreviewWanted\(window\.location\.search, readDevPreviewFlag\(\)\);/);
});
