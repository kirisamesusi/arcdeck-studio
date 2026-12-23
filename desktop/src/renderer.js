"use strict";
const $ = (id) => document.getElementById(id),
  api = window.ArcDeckTransport.create(),
  M = window.ArcDeckUI,
  C = window.ArcDeckColor,
  P = window.ArcDeckPrime,
  Caps = window.ArcDeckCaps,
  Deck = window.ArcDeckDeck;
const names = window.ArcDeckTopology.regions.map((r) => r.name);
// Active hardware profile (capabilities.js): none | curva | prime-combo |
// prime-keys-only | prime-touch-only. Every backend-specific control is
// shown/hidden from `caps`, never by ad-hoc checks on raw backend strings.
let backend = "none",
  caps = Caps.capabilities("none", {});
let prime = null, // last PRIME params read back from the touch board
  primeDraft = null,
  primeReceived = 0,
  primeStreaming = false,
  primeStreamWanted = false,
  primeAdvanced = null,
  primeImage = null,
  primeLevels = null, // last 0xC1 stream frame: { levels[34], active[34] }
  lastInteraction = Date.now();
let primeCooldownTimer = null,
  // Fullscreen TEST session (shared overlay); `curva: true` = Curva view.
  primeTest = null,
  // A PRIME link dropped while RAM-only edits were pending (P2-04).
  primeUnsavedBeforeDrop = false;
// Curva ITO (FE-3a): last `curva-ito-status` reply (null = unknown or old
// firmware without the command), optional idle stats / crosstalk arrows fed
// to the health card, and the zero-drift countdown session.
let curvaItoStatus = null,
  curvaItoEpoch = 0,
  curvaLastIdleStats = null,
  curvaLastArrows = [],
  curvaHealthCard = null,
  curvaZd = null, // { timer, stepTimer, sampleAt, remaining, rebuild, retry, saveRef, twoStage }
  // Boot calibration / physical isolation: the running map changed (or a
  // Curva Zero map was loaded) and isolatedZones has not been re-read yet,
  // so no logical isolation from the old map is shown; poll timer while the
  // firmware is still in a transient boot stage; last Curva frame fault.
  curvaIsoStale = false,
  curvaBootPoll = null,
  curvaFrameFaultAt = 0,
  // Firmware 20 ms / 300 Hz stream (snapshot.curvaStream; null = old
  // firmware or mock fallback): dedupe state and the optimiser's capture sink
  // { frames, breaks, available } (breaks++ on gap / generation change).
  curvaStreamState = null,
  curvaStreamSink = null,
  // Weak-zone auto boost (高级设置 → ITO 健康 only): selected zone in the
  // per-zone grid and this session's commands (zone → "on" | "off"), used
  // only where the telemetry cannot tell an override from "auto".
  curvaWeakSel = null,
  curvaWeakOverrides = new Map(),
  // connection.capabilities of the current link (curvaZoneDisable, …).
  connCaps = {};
let imageKind = null,
  wizard = null,
  optimiser = null,
  pairing = { needed: false },
  // DIY pairing guide: Keys serial → PRIME location found by "摸板识别", and
  // the Keys board the "游戏触摸来源" picker was last built for.
  touchPicks = new Map(),
  bindingOwner = null;
const pendingPrime = new Map();
let primeInlineTimer,
  inlineFlushPromise = null,
  otherRamDirty = false,
  inlineSavePending = false,
  pointerDown = false,
  lastPointerId = null,
  comAdapting = false,
  comStatusPinned = false;
const activePointers = new Set();
window.addEventListener(
  "pointerdown",
  (e) => {
    activePointers.add(e.pointerId);
    lastPointerId = e.pointerId;
    pointerDown = true;
  },
  true,
);
for (const ev of ["pointerup", "pointercancel"])
  window.addEventListener(
    ev,
    (e) => {
      activePointers.delete(e.pointerId);
      if (lastPointerId === e.pointerId)
        lastPointerId = [...activePointers].at(-1) ?? null;
      pointerDown = activePointers.size > 0;
    },
    true,
  );
window.addEventListener("blur", () => {
  activePointers.clear();
  pointerDown = false;
  lastPointerId = null;
});
function deferFlushAfterPointer(flushFn, pointerId = lastPointerId) {
  if (pointerId !== null && !activePointers.has(pointerId)) {
    setTimeout(flushFn, 0);
    return;
  }
  let done = false;
  const finish = (e) => {
    if (done) return;
    if (e && pointerId !== null && e.pointerId !== pointerId) return;
    done = true;
    window.removeEventListener("pointerup", finish, true);
    window.removeEventListener("pointercancel", finish, true);
    window.removeEventListener("blur", finishBlur);
    setTimeout(flushFn, 0);
  };
  const finishBlur = () => finish(null);
  window.addEventListener("pointerup", finish, true);
  window.addEventListener("pointercancel", finish, true);
  window.addEventListener("blur", finishBlur);
}
let connected = false,
  sim = false,
  config = null,
  draft = null,
  last = null,
  received = 0,
  page = "overview",
  busy = false,
  paused = false,
  rows = [],
  imageReady = false;
let touchSelection = null,
  // Latest touch frame for the overview statistics, per zone:
  // { level[34], active[34], raw?[34], baseline?[34] } (raw/baseline: Curva).
  touchFrame = null;
let comAvailable = false;
let currentCom = null;
let connInfo = null; // RP2040 INFO of the current connection
const onlineUpdate = {
  phase: "idle",
  result: null,
  error: null,
  request: null,
  reconnectQueued: false,
  refreshAfter: 0,
  manualLocal: false,
  announced: "",
  drillSkip: "",
  bannerTimer: null,
  bannerRemaining: 0,
  bannerStarted: 0,
  confirmation: null,
  active: null,
  firmware: null,
  studio: null,
};
let comEpoch = 0;
let psocLinkReady = false, psocActiveBaud = null, psocLinkNote = "";
let inventory = { boards: [], primes: [] },
  connectPath = "",
  lastBoard = null,
  refreshing = false,
  refreshPromise = null;
let lightingStatus = null,
  lightSaving = false,
  lightApplyError = "",
  selectedEffect = "solid";
let rpDelay = null,
  primeTouchDelayMs = 0,
  primeTouchDelaySupported = false,
  primeTouchDelayUniform = true,
  primeTouchDelayDirty = false,
  curvaTouchDelayDirty = false,
  buttonDelayDirty = false,
  delaySyncEpoch = 0;
const meter = {
  active: false,
  phase: "idle",
  muted: false,
  rafId: 0,
  beat0: 0,
  phaseStartBeat: 0,
  lastBeatIdx: -1,
  audioCtx: null,
  touchOffsets: [],
  buttonOffsets: [],
  touchIntervals: [],
  btnIntervals: [],
  lastTouchFrameAt: 0,
  lastBtnFrameAt: 0,
  prevTouchDown: false,
  prevBtnDown: false,
  lastTapAt: 0,
  summary: null,
};
// Card reader page (NFC_READER_CONTRACT.md §4). Everything here lives in page
// memory only: recent taps are never written to preferences or localStorage.
const READER_POLL_MS = 250,
  READER_HOLD_MS = 8000,
  READER_LIGHT_THROTTLE_MS = 120;
const READER_CARD_META = Object.freeze({
  aic: {
    name: "Amusement IC",
    protocol: "FeliCa",
    idLabel: "IDm",
    face: "./cards/aic.jpg",
  },
  aime_mifare: {
    name: "Aime",
    protocol: "MIFARE Classic",
    idLabel: "UID",
    face: "./cards/aime.jpg",
  },
  tunion: {
    name: "交通联合",
    protocol: "ISO 14443-A",
    idLabel: "卡号",
    face: "./cards/tunion.jpg",
    transit: true,
  },
  suica: {
    name: "Suica / PASMO",
    protocol: "FeliCa",
    idLabel: "IDm",
    face: "./cards/suica.jpg",
    transit: true,
  },
  unknown: {
    name: "其他感应卡",
    protocol: "ISO 14443-A",
    idLabel: "UID",
    face: null,
  },
});
// #reader-stage seal icon per data-state.
const READER_SEAL_PATHS = Object.freeze({
  offline: "M9 3v4M15 3v4M7 7h10v4a5 5 0 0 1-10 0V7ZM12 16v5",
  absent:
    "M10 14l-2.3 2.3a3 3 0 0 1-4.3-4.3L6 9.5M14 10l2.3-2.3a3 3 0 0 1 4.3 4.3L18 14.5M6.7 6.7l10.6 10.6",
  probing: "M20 12a8 8 0 1 1-2.3-5.7M20 4v5h-5",
  error: "M7 7l10 10M17 7 7 17",
  idle: "M7.5 12a.5.5 0 1 0 0 .01M11 8.6a4.8 4.8 0 0 1 0 6.8M14.3 5.8a8.8 8.8 0 0 1 0 12.4M17.6 3.5a12 12 0 0 1 0 17",
  passthrough:
    "M7 7h10v10H7ZM10 3v4M14 3v4M10 17v4M14 17v4M3 10h4M3 14h4M17 10h4M17 14h4",
});
// Safe NfcStatusDto for old firmware (`supported: false`, contract §4.2).
const READER_SAFE_STATUS = Object.freeze({
  supported: false,
  module: "absent",
  mode: "aime",
  pollPref: "auto",
  studioScan: false,
  eventSeq: 0,
  cardPresent: false,
  gameActive: false,
  card: null,
});
const readerInitialState = () => ({
  status: null, // last NfcStatusDto
  lastSeq: null, // eventSeq already handled
  live: null, // last tapped card { type, id, hasBalance, balance, currency, at }
  liveAt: 0, // when the live card was tapped
  liveLeftAt: 0, // when the live card left the reader (0 = still there)
  faceSeq: 0, // bumps on every tap / recall to replay the face-in animation
  recall: null, // recent entry the user is looking back at
  recent: [],
  // null (not "") so the first render after a reset always rebuilds the list
  // and drops buttons (with full data-key card numbers) of the old device.
  recentKey: null,
  // Back on the reader page: the first snapshot only re-syncs lastSeq unless
  // the card is still on the reader (contract: no phantom / duplicate taps).
  syncAfterReturn: false,
  timer: 0,
  inFlight: false,
  failures: 0,
  backoffUntil: 0,
  scanOn: false, // Studio enabled studioScan and must release it
  // Leaving the page sent nfc-scan(false) but it has not been confirmed yet:
  // retried with bounded backoff on the same connection epoch.
  scanReleasePending: false,
  releaseTimer: 0,
  releaseTries: 0,
  scanBusy: false,
  scanRetryAt: 0,
  prevReady: null,
  probing: false,
  probeWatch: false, // toast the outcome once an async probe settles
  modeBusy: false,
  prefBusy: false,
  light: null, // last NfcLightDto
  lightSaved: null, // last NfcLightDto that was in Flash
  lightLoading: false,
  lightDraft: M.nfcLightDefaults(),
  lightEffect: "breathe",
  lightPending: false,
  lightTimer: 0,
  lightFlight: null,
  lightApplyError: "",
  lightSaveError: "",
  lightSaving: false,
  lightSent: "", // JSON of the last NfcLightRequest the device holds
});
const reader = {
  epoch: 0,
  ...readerInitialState(),
};
let prefs = M.preferences(),
  reportedPresence = null,
  observedPresence = 0,
  curvaOptical = null,
  listening = null,
  inlineTimer,
  editEpoch = 0,
  fileMetadata = { latency: { touch: 0, button: 0 } },
  toastTimer;
const pendingInline = new Map(),
  selected = new Set();
// Unsaved-changes guard: what this connection last saw saved in Flash (null =
// never seen clean), PRIME advanced fields applied to RAM only, the advanced
// form as last rendered, and the resolver of the open #unsaved-dialog.
const primeRamFields = new Set();
let savedConfig = null,
  savedPrime = null,
  advancedShown = null,
  unsavedAnswer = null,
  nativeCloseGuard = false;
function text(id, value) {
  $(id).textContent = value;
}
function toast(message, error = false) {
  const el = $("toast");
  el.textContent = message;
  el.classList.toggle("error", error);
  el.hidden = false;
  try {
    if (typeof el.showPopover === "function") {
      // Re-promote to the top of the Top Layer so toasts stay above any dialog
      // opened after an earlier toast was already showing.
      if (el.matches(":popover-open")) el.hidePopover();
      el.showPopover();
    }
  } catch {}
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    try {
      if (typeof el.hidePopover === "function" && el.matches(":popover-open"))
        el.hidePopover();
    } catch {}
    el.hidden = true;
  }, 5000);
}
async function run(fn) {
  if (busy || onlineUpdate.active) return;
  busy = true;
  controls();
  try {
    return await fn();
  } catch (e) {
    toast(
      e.message.replace(
        /^Error invoking remote method '[^']+': (Error: )?/,
        "",
      ),
      true,
    );
  } finally {
    busy = false;
    controls();
  }
}
// Visibility comes only from the capability matrix; this function decides
// which visible controls are usable right now (Caps forces hidden ones off).
function controls() {
  Caps.syncCapabilities(document, caps, updateControls);
  cabinetEmit?.("state");
}
function updateControls() {
  const rp = connected && !!draft,
    curva = backend === "curva",
    primeLinked = connected && caps.has("prime") && !primeFlashing,
    primeReady = primeLinked && !!primeDraft,
    touchPrime = caps.has("touch-prime"),
    features = P.features(prime?.fw);
  document
    .querySelectorAll(".edit")
    .forEach((el) => (el.disabled = !rp || busy));
  document
    .querySelectorAll(".key-bind")
    .forEach((el) => (el.disabled = !rp || busy));
  document
    .querySelectorAll(".prime-edit")
    .forEach((el) => (el.disabled = !primeReady || busy));
  const primeBodyOpen = !$("prime-advanced-body").hidden;
  document
    .querySelectorAll("#prime-advanced-body .prime-edit")
    .forEach((el) => (el.disabled ||= !primeAdvanced || !primeBodyOpen));
  document
    .querySelectorAll("#presence-inputs input")
    .forEach((el, i) => {
      el.parentElement.hidden = curva && i >= 8;
      el.disabled = $("presence-inputs").hidden || el.parentElement.hidden;
    });
  const lab = rp && curva && connCaps.curvaOpticalLab === true;
  const armed = !!curvaOptical?.selected;
  $("curva-optical-lab").hidden = !lab;
  $("curva-optical-channel").disabled = $("curva-optical-ready").disabled =
    !lab || armed || busy || !!last?.game;
  $("curva-optical-toggle").disabled = !lab || busy ||
    (!armed && (!$("curva-optical-ready").checked || !!last?.game));
  text("curva-optical-toggle", armed ? "停止验证" : "开始验证");
  document
    .querySelectorAll("#prime-zfilter .prime-edit, #prime-zfilter-apply")
    .forEach((el) => (el.disabled ||= !features.zoneFilter));
  document
    .querySelectorAll(
      "#prime-acclut .prime-edit, #prime-acclut-default, #prime-acclut-apply",
    )
    .forEach((el) => (el.disabled ||= !features.accLut));
  // The shared read/apply/save row edits PRIME params on Prime touch backends
  // and the RP2040 config on Curva; Prime Keys use the key card's buttons.
  $("read-config").disabled = busy || !(touchPrime ? primeLinked : rp);
  $("apply-config").disabled = $("save-config").disabled =
    busy || !(touchPrime ? primeReady : rp);
  const primeFile = caps.has("config-prime");
  $("import-config").disabled = $("export-config").disabled =
    busy || !(primeFile ? primeReady : rp);
  $("connect").hidden = connected;
  $("disconnect").hidden = !connected;
  $("connect").disabled = busy || !$("ports").value;
  $("ports").disabled = connected || busy;
  $("refresh").disabled = busy;
  $("disconnect").disabled = busy;
  const primeComReady =
    caps.has("com-prime") &&
    !!currentCom?.current?.touch &&
    (!caps.has("rp2040") ||
      (!!currentCom?.current?.lighting && !!currentCom?.current?.management));
  $("adapt-com").disabled =
    !connected ||
    sim ||
    busy ||
    !comAvailable ||
    !(caps.has("serial-curva") || primeComReady);
  $("com-prime-role").disabled = !connected || busy;
  $("psoc-baud").disabled = $("apply-psoc-baud").disabled =
    !rp || !curva || busy || !psocLinkReady || !!last?.game;
  $("curva-preset-map").disabled = !rp || !curva || busy || !!last?.game;
  $("batch-selected").disabled = !rp || busy || !selected.size || !curva;
  $("prime-batch-selected").disabled = !primeReady || busy || !selected.size;
  const board = selectedBoard();
  $("bind-board").disabled =
    connected || busy || !board?.path || !board.serial || board.live >= 0;
  for (const id of [
    "curva-calibrate-auto",
    "batch-all",
    "batch-threshold",
    "psoc-format",
  ])
    $(id).disabled = !rp || busy || !curva;
  const curvaReady = connected && curva && !!config,
    itoReady = curvaReady && !!curvaItoStatus,
    zdRunning = !!curvaZd;
  $("curva-touch-mode").disabled = !itoReady || busy || zdRunning || !!optimiser;
  $("curva-zero-drift-btn").disabled = $("curva-health-zero-drift").disabled =
    !itoReady || busy || zdRunning || !!last?.game;
  $("curva-fullscreen-test").disabled =
    !rp || !curva || busy || !!last?.game || !!primeTest;
  $("curva-health-refresh").disabled = !curvaReady || busy;
  $("curva-health-export").disabled = !curvaHealthCard;
  $("curva-zd-start").disabled =
    !itoReady || busy || zdRunning || !!last?.game;
  // 重试隔离区 never rebuilds or writes Flash: lock both opt-ins.
  const zdRetry = $("curva-zero-drift-dialog").dataset.retry === "true";
  $("curva-zd-save-ref").disabled = !itoReady || busy || zdRunning || zdRetry;
  const allowRebuild = itoReady && connCaps.curvaRebuild === true && curvaItoStatus.mode === 2;
  $("curva-zd-rebuild-choice").hidden = !allowRebuild || zdRetry;
  $("curva-zd-rebuild").disabled = !allowRebuild || busy || zdRunning || !!last?.game || zdRetry;
  syncCurvaRetryControls();
  syncCurvaWeakControls();
  $("curva-cal-track").hidden = optimiser?.mode !== "curva";
  document.querySelectorAll('input[name="curva-cal-track"]').forEach(
    (radio) =>
      (radio.disabled =
        optimiser?.mode !== "curva" ||
        busy ||
        !!optimiser.running ||
        !!optimiser.applying ||
        !!optimiser.curvaPlan),
  );
  // Caps re-shows every [data-cap] node; the TEST countdown only shows while
  // a zero-drift countdown runs on top of the Curva TEST view.
  $("curva-zero-drift-countdown").hidden = !(
    primeTest?.curva && curvaZd?.timer
  );
  const curvaTest = !!primeTest?.curva;
  for (const id of ["curva-test-panel", "curva-test-bars", "curva-test-threshold-field"])
    $(id).hidden = !curvaTest;
  $("prime-test-meter").querySelectorAll(".pt-meter-on, .pt-meter-off")
    .forEach((mark) => (mark.hidden = !curvaTest));
  if (curvaTest) {
    $("prime-test-save").disabled = $("curva-test-threshold").disabled =
      !rp || busy || !!last?.game;
    if (curvaZoneOff(primeTest.index)) $("curva-test-threshold").disabled = true;
  }
  $("prime-optimise").disabled = !primeReady || busy || primeCooldownTimer !== null;
  $("prime-fullscreen-test").disabled = !primeReady || busy || !!last?.game;
  $("opt-v9-settings").hidden =
    !touchPrime || optimiser?.mode !== "prime" || !!optimiser?.verified;
  $("opt-v9-settings").inert =
    $("opt-v9-settings").hidden || !!optimiser?.running || !!optimiser?.applying;
  $("opt-gain-restore").disabled =
    !primeReady || !!optimiser?.running || !!optimiser?.applying;
  const presetOk = presetAvailable() && !busy;
  $("prime-presets").classList.toggle("is-disabled", !presetOk);
  document
    .querySelectorAll("#prime-presets button")
    .forEach((b) => (b.disabled = !presetOk));
  const touchDelayReady =
    connected &&
    !busy &&
    ((curva && !!rpDelay?.supported) ||
      (touchPrime && primeReady && primeTouchDelaySupported));
  const buttonDelayReady =
    connected && !busy && rp && !!rpDelay?.supported;
  $("delay-touch-input").disabled = $("delay-touch-range").disabled =
    !touchDelayReady;
  $("delay-button-input").disabled = $("delay-button-range").disabled =
    !buttonDelayReady;
  $("delay-apply").disabled =
    $("delay-reset").disabled = !(touchDelayReady || buttonDelayReady);
  $("open-latency-meter").disabled =
    !connected ||
    busy ||
    !(
      (curva && !!config) ||
      (backend === "prime-combo" && rp && primeReady)
    );
  $("prime-advanced-open").disabled = !primeLinked;
  // Flashing does not need readable touch params (e.g. a half-updated board).
  $("prime-fw-choose").disabled = !primeLinked || !primeBodyOpen || busy;
  $("prime-fw-flash").disabled =
    !primeLinked || !primeBodyOpen || busy || !primeImage?.ok;
  $("open-role-wizard").disabled = busy;
  $("pairing-identify").disabled = $("pairing-touch").disabled =
    busy || !pairing.needed;
  $("choose-firmware").disabled = busy;
  $("enter-boot").disabled =
    !connected || sim || !imageReady || busy || !caps.has("uf2");
  // Only hosts that verify the BOOTSEL drive before writing may flash.
  $("install-firmware").disabled =
    connected || !imageReady || busy || !api.capabilities?.bootselVerify;
  for (let i = 1; i <= 3; i++) {
    const current =
      i === 1
        ? !imageReady
        : i === 2
          ? imageReady && connected && !sim
          : imageReady && !connected;
    $("update-step-" + i).classList.toggle("is-current", current);
    if (current) $("update-step-" + i).setAttribute("aria-current", "step");
    else $("update-step-" + i).removeAttribute("aria-current");
  }
  document
    .querySelectorAll(".zone-threshold, [id^=threshold-].edit, [id^=map-].edit")
    .forEach((el) => (el.disabled = !rp || busy || !curva));
  // A disabled zone's sensitivity inputs stay greyed ("已禁用") until the
  // zone is re-enabled through its switch.
  if (rp && curva)
    for (let i = 0; i < 34; i++)
      if (curvaZoneOff(i, draft) || curvaZoneOff(i))
        $("threshold-" + i).disabled = $("zone-threshold-" + i).disabled = true;
  renderZoneDisableSwitches();
  document
    .querySelectorAll(".zone-prime-threshold")
    .forEach((el) => (el.disabled = !primeReady || busy));
  /* DEV_PREVIEW_START */
  document
    .querySelectorAll("#dev-preview-bar button")
    .forEach(
      (b) => (b.disabled = busy || primeFlashing || !!onlineUpdate.active || devPreviewLocked()),
    );
  /* DEV_PREVIEW_END */
  renderReader();
  renderOnlineUpdate();
}
function liveOptics() {
  return connected && curvaOptical?.selected && received && Date.now() - received < 500 &&
    !last?.game && !last?.maintenance ? curvaOptical : null;
}
// Firmware live key presence (snapshot.buttonPresenceMask, Curva cmd1
// capability 6); null on legacy firmware. `last` is reset per connection.
function liveButtonPresence() {
  return connected && backend === "curva" ? M.curvaButtonPresence(last) : null;
}
function activeMask() {
  const mask = M.presence(reportedPresence, observedPresence, prefs);
  return connected && backend === "curva"
    ? M.curvaVisibleKeys(mask, prefs, liveOptics(), last?.buttons ?? 0, liveButtonPresence())
    : mask;
}
// Clears stale RP2040 live state. PRIME touch display has its own source
// (prime-levels) and is redrawn by renderPrimeLevels().
function clearLive() {
  if (curvaOptical?.selected) {
    curvaOptical.opened = 0;
    renderPresence();
  }
  document
    .querySelectorAll("#topology .sensor")
    .forEach((el) => el.classList.remove("button-on"));
  document
    .querySelectorAll(".function-key, .key-test")
    .forEach((el) => el.classList.remove("on"));
  if (caps.has("touch-prime")) {
    renderPrimeLevels();
    return;
  }
  document
    .querySelectorAll("#topology .sensor")
    .forEach((el) => el.classList.remove("touch-on"));
  for (let i = 0; i < 34; i++) {
    text("sensor-intensity-" + i, "—");
    text("delta-" + i, "—");
    $("strength-" + i).value = 0;
  }
  touchFrame = null;
  renderTouchStats();
  // Snapshot timeout → the whole Curva stream is untrustworthy (banner).
  renderCurvaZoneStates();
  text("stat-link", "已断开");
  if (primeTest?.curva) renderCurvaTestLevels();
}
// PRIME HID stream (0x46) runs only while live data is on screen; it is
// released when the user leaves the overview/config pages, goes idle, hides
// the window or the host reports a game session (§5.4 mutual exclusion).
const PRIME_IDLE_MS = 60000,
  PRIME_RETRY_MS = 10000;
let primeStreamFailed = 0,
  primeStreamRequest = 0;
function updatePrimeStream(forceStop = false) {
  const want =
    forceStop !== true &&
    connected &&
    caps.has("touch-prime") &&
    !!primeDraft &&
    !onlineUpdate.active &&
    !optimiser &&
    !primeFlashing &&
    !last?.game &&
    !document.hidden &&
    (!!primeTest ||
      fieldCheckActive() ||
      ((page === "overview" || page === "config" || meter.active) &&
        (meter.active || cabinetEmit || Date.now() - lastInteraction < PRIME_IDLE_MS))) &&
    Date.now() - primeStreamFailed > PRIME_RETRY_MS;
  if (want === primeStreamWanted) return;
  primeStreamWanted = want;
  const epoch = editEpoch,
    request = ++primeStreamRequest;
  api
    .call("prime-stream", want)
    .then(() => {
      if (epoch !== editEpoch || request !== primeStreamRequest) return;
      primeStreaming = want && primeStreamWanted;
      if (!primeStreaming) {
        primeLevels = null;
        clearLive();
      }
    })
    .catch((e) => {
      if (epoch !== editEpoch || request !== primeStreamRequest) return;
      primeStreamWanted = primeStreaming = false;
      if (want) {
        primeStreamFailed = Date.now();
        renderPrimeTestLevels(false);
        if (isPrimeGameFault(e.message)) closePrimeTest();
        toast(e.message, true);
      }
    });
}
let cabinetEmit, cabinetWindowState = null, startCabinet;
// Cabinet actions resolve dirty edits before entering the native workflow.
// If unrelated edits remain, use the existing cancel path (RAM only).
function confirmDesktop(message) {
  return !cabinetEmit && window.confirm(message);
}
// A modal would make the lower disc (including cancel) inert.
function showCabinetDialog(dialog) {
  if (cabinetEmit) dialog.show();
  else dialog.showModal();
}
function showToolDialog(dialog) {
  if (cabinetEmit && dialog.dataset.cabSlot === "top") dialog.show();
  else dialog.showModal();
}
function choosePage(name) {
  if (onlineUpdate.active) return;
  const previous = page;
  if (name !== "overview" && presetDrag) cancelPresetDrag();
  if (listening !== null) {
    listening = null;
    renderFunctionKeys();
  }
  document.body.dataset.page = name;
  document.activeElement?.blur();
  page = name;
  document
    .querySelectorAll(".page")
    .forEach((p) => p.classList.toggle("active", p.id === "page-" + name));
  document.querySelectorAll("nav button").forEach((b) => {
    const active = b.dataset.page === name;
    b.classList.toggle("selected", active);
    if (active) b.setAttribute("aria-current", "page");
    else b.removeAttribute("aria-current");
  });
  text(
    "page-title",
    {
      overview: "设备概览",
      config: "参数与映射",
      settings: "基础设置",
      reader: "读卡器",
      advanced: "高级设置",
      update: "固件与更新",
    }[name],
  );
  if (name === "advanced") {
    draw();
    refreshCurvaIto();
  }
  // Entering 基础设置 re-reads the ports once (MI_09 may have appeared late).
  if (name === "settings" && comTracked() && !comAdapting)
    refreshCurrentCom({ keepStatus: true }).catch(() => {});
  updatePrimeStream();
  updateReaderPolling();
  if (name === "update") renderOnlineUpdate();
  if (page !== previous) cabinetEmit?.("page", page);
}
function addSVG(tag, attrs, parent) {
  const el = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  parent.append(el);
  return el;
}
function buttonDivider(i) {
  const point = (a) =>
    [
      450 + 380 * Math.cos((a * Math.PI) / 180),
      450 + 380 * Math.sin((a * Math.PI) / 180),
    ]
      .map((n) => n.toFixed(3))
      .join(" ");
  return "M " + point(-82 + i * 45) + " A 380 380 0 0 1 " + point(-53 + i * 45);
}
function makePrimeInlineEditor(group, index, x, y) {
  const slot = addSVG(
    "foreignObject",
    {
      x: x - 29,
      y: y + 6,
      width: 58,
      height: 28,
      class: "threshold-editor",
      "data-cap": "touch-prime",
      hidden: "",
    },
    group,
  );
  const input = document.createElementNS(
    "http://www.w3.org/1999/xhtml",
    "input",
  );
  Object.assign(input, {
    type: "number",
    min: "0",
    max: "255",
    step: "1",
    className: "zone-prime-threshold",
    id: "zone-prime-" + index,
    disabled: true,
  });
  input.setAttribute("aria-label", names[index] + " PRIME 阈值");
  input.setAttribute("inputmode", "numeric");
  slot.append(input);
  for (const event of ["click", "pointerdown"])
    input.addEventListener(event, (e) => e.stopPropagation());
  const reset = () => {
    pendingPrime.delete(index);
    input.value = primeDraft ? primeDraft.thresholds[index] : "";
  };
  input.addEventListener("input", () => {
    if (
      input.value !== "" &&
      input.checkValidity() &&
      (!prime ||
        inlineSavePending ||
        prime.dirty ||
        Number(input.value) !== prime.thresholds[index])
    )
      pendingPrime.set(index, Number(input.value));
    else pendingPrime.delete(index);
  });
  input.addEventListener("keydown", (event) => {
    event.stopPropagation();
    if (event.key === "Enter") {
      event.preventDefault();
      if (input.value === "" || !input.checkValidity())
        toast("请输入 0～255 的整数", true);
      else {
        flushPrimeInline();
        input.blur();
      }
    }
    if (event.key === "Escape") {
      event.preventDefault();
      reset();
      input.blur();
    }
  });
  input.addEventListener("blur", (event) => {
    const clearSel = () => {
      if (touchSelection === index) {
        touchSelection = null;
        refreshSelection();
      }
    };
    if (!connected || !primeDraft) {
      clearSel();
      return;
    }
    if (input.value === "" || !input.checkValidity()) {
      reset();
      toast("请输入 0～255 的整数", true);
      clearSel();
      return;
    }
    clearSel();
    if (!pendingPrime.size) return;
    if (pointerDown && (event.relatedTarget?.closest?.("button") || presetDrag))
      deferFlushAfterPointer(
        () => {
          if (pendingPrime.size) flushPrimeInline();
        },
        presetDrag?.pointerId ?? lastPointerId,
      );
    else flushPrimeInline();
  });
}
function schedulePrimeInline(delay = 100) {
  clearTimeout(primeInlineTimer);
  if (pendingPrime.size && connected)
    primeInlineTimer = setTimeout(flushPrimeInline, delay);
}
async function flushPrimeInline() {
  clearTimeout(primeInlineTimer);
  if (!connected || !pendingPrime.size || !primeDraft) return true;
  if (busy) {
    schedulePrimeInline(100);
    return false;
  }
  const edits = new Map(pendingPrime),
    epoch = editEpoch;
  pendingPrime.clear();
  const zones = [...edits]
    .filter(
      ([index, threshold]) =>
        !prime ||
        inlineSavePending ||
        prime.dirty ||
        threshold !== prime.thresholds[index],
    )
    .map(([index, threshold]) => ({ index, threshold }));
  if (!zones.length) return true;
  const hasOtherDirty =
    otherRamDirty || primePresetUncertain || (!!prime?.dirty && !inlineSavePending);
  let save = true;
  if (hasOtherDirty) {
    save = confirmDesktop(
      "参数与映射或高级设置中有尚未保存的试用修改，是否一并保存到触摸板 Flash？取消则仅将本次阈值应用到 RAM。",
    );
  }
  let applied = false;
  const task = run(async () => {
    try {
      const actual = await api.call("prime-zone-apply", {
        zones: P.validateZones(zones, prime.fw),
        save,
      });
      if (epoch !== editEpoch) return;
      adoptPrime(actual, zones);
      if (save) {
        otherRamDirty = false;
        inlineSavePending = false;
      }
      applied = true;
      toast(
        save
          ? "阈值已保存并生效"
          : "仅应用到 RAM（保留参数页未保存试用状态）",
      );
    } catch (e) {
      if (save && epoch === editEpoch) inlineSavePending = true;
      if (epoch === editEpoch && connected && caps.has("touch-prime")) {
        const current = await api.call("prime-read").catch(() => null);
        if (current && epoch === editEpoch && connected && caps.has("touch-prime")) {
          try {
            adoptPrime(current);
            controls();
          } catch {}
        }
      }
      throw e;
    } finally {
      if (epoch === editEpoch) renderPrime();
    }
  });
  inlineFlushPromise = task;
  try {
    await task;
  } finally {
    if (inlineFlushPromise === task) inlineFlushPromise = null;
  }
  if (pendingPrime.size) schedulePrimeInline(0);
  return applied;
}
function makeInlineEditor(group, index, x, y) {
  const slot = addSVG(
    "foreignObject",
    {
      x: x - 29,
      y: y + 6,
      width: 58,
      height: 28,
      class: "threshold-editor",
      "data-cap": "touch-curva",
      hidden: "",
    },
    group,
  );
  const input = document.createElementNS(
    "http://www.w3.org/1999/xhtml",
    "input",
  );
  Object.assign(input, {
    type: "number",
    min: "1",
    max: "999",
    step: "1",
    className: "zone-threshold",
    id: "zone-threshold-" + index,
    disabled: true,
  });
  input.setAttribute("aria-label", names[index] + " 灵敏度");
  input.setAttribute("inputmode", "numeric");
  slot.append(input);
  for (const event of ["click", "pointerdown"])
    input.addEventListener(event, (e) => e.stopPropagation());
  input.addEventListener("input", () => {
    if (
      input.value !== "" &&
      input.checkValidity() &&
      (!config ||
        inlineSavePending ||
        last?.dirty ||
        Number(input.value) !== M.thresholdDisplay(config.threshold[index]))
    )
      pendingInline.set(index, Number(input.value));
    else pendingInline.delete(index);
  });
  input.addEventListener("keydown", (event) => {
    event.stopPropagation();
    if (event.key === "Enter") {
      event.preventDefault();
      if (input.value === "" || !input.checkValidity())
        toast("请输入 1～999 的整数", true);
      else {
        flushInline();
        input.blur();
      }
    }
    if (event.key === "Escape") {
      event.preventDefault();
      pendingInline.delete(index);
      input.value = M.thresholdDisplay(draft.threshold[index]) || "";
      input.blur();
    }
  });
  input.addEventListener("blur", (event) => {
    const clearSel = () => {
      if (touchSelection === index) {
        touchSelection = null;
        refreshSelection();
      }
    };
    if (!connected || !draft) {
      clearSel();
      return;
    }
    // Blurred because the overview switch is disabling (busy) or just disabled
    // this zone: keep it selected so the same switch can re-enable it.
    if (input.disabled && (busy || curvaZoneOff(index, draft))) {
      pendingInline.delete(index);
      return;
    }
    if (input.value === "" || !input.checkValidity()) {
      pendingInline.delete(index);
      input.value = M.thresholdDisplay(draft.threshold[index]) || "";
      toast("请输入 1～999 的整数", true);
      clearSel();
      return;
    }
    clearSel();
    if (!pendingInline.size) return;
    if (pointerDown && (event.relatedTarget?.closest?.("button") || presetDrag))
      deferFlushAfterPointer(
        () => {
          if (pendingInline.size) flushInline();
        },
        presetDrag?.pointerId ?? lastPointerId,
      );
    else flushInline();
  });
}
function scheduleInline(delay = 100) {
  clearTimeout(inlineTimer);
  if (pendingInline.size && connected)
    inlineTimer = setTimeout(flushInline, delay);
}
async function flushInline() {
  clearTimeout(inlineTimer);
  if (!connected || !pendingInline.size) return true;
  if (busy) {
    scheduleInline(100);
    return false;
  }
  const edits = new Map(pendingInline),
    epoch = editEpoch;
  pendingInline.clear();
  const changed = [...edits].filter(
    ([index, display]) =>
      !config ||
      inlineSavePending ||
      last?.dirty ||
      display !== M.thresholdDisplay(config.threshold[index]),
  );
  if (!changed.length) return true;
  const hasOtherDirty =
    otherRamDirty || (!inlineSavePending && (last === null || !!last.dirty));
  let save = true;
  if (hasOtherDirty) {
    save = confirmDesktop(
      "参数与映射中有尚未保存的试用修改，是否一并保存到设备 Flash？取消则仅将本次灵敏度应用到 RAM。",
    );
  }
  let applied = false;
  const task = run(async () => {
    const next = structuredClone(config);
    for (const [index, display] of changed)
      if (display !== M.thresholdDisplay(config.threshold[index]))
        next.threshold[index] = M.thresholdRaw(display);
    try {
      const before = [...config.threshold];
      const actual = await api.call("action", "apply", next);
      if (epoch !== editEpoch) return;
      config = structuredClone(actual);
      rebaseCurvaAfterEdit(before, actual.threshold);
      for (const [index] of changed)
        draft.threshold[index] = actual.threshold[index];
      if (save) {
        try {
          await api.call("action", "save");
        } catch (e) {
          if (epoch === editEpoch) inlineSavePending = true;
          throw Error("灵敏度已生效，但写入 Flash 失败：" + e.message);
        }
        if (epoch !== editEpoch) return;
        otherRamDirty = false;
        inlineSavePending = false;
      }
      applied = true;
      toast(
        save
          ? "灵敏度已保存并生效"
          : "仅应用到 RAM（保留参数页未保存试用状态）",
      );
    } finally {
      if (epoch === editEpoch) {
        for (const [index] of changed)
          if (!pendingInline.has(index))
            $("zone-threshold-" + index).value =
              M.thresholdDisplay(draft.threshold[index]) || "";
        renderThresholds();
      }
    }
  });
  inlineFlushPromise = task;
  try {
    await task;
  } finally {
    if (inlineFlushPromise === task) inlineFlushPromise = null;
  }
  if (pendingInline.size) scheduleInline(0);
  return applied;
}
function makeUI() {
  const svg = $("topology");
  svg.setAttribute("viewBox", window.ArcDeckTopology.viewBox);
  svg.addEventListener("click", (event) => {
    if (event.target.closest(".zone-threshold, .zone-prime-threshold")) return;
    const matrix = svg.getScreenCTM();
    if (!matrix) return;
    const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(
      matrix.inverse(),
    );
    // Resolve the filled contour, including clicks away from the text labels.
    const zone = [...svg.querySelectorAll("path.zone")].find((path) =>
      path.isPointInFill(point),
    );
    if (zone) selectTouch(Number(zone.parentElement.dataset.index), !cabinetEmit);
    else clearIdleTouchSelection();
  });
  addSVG(
    "circle",
    {
      cx: 450,
      cy: 450,
      r: 409,
      class: "touch-backdrop",
      "aria-hidden": "true",
    },
    svg,
  );
  addSVG(
    "circle",
    {
      cx: 450,
      cy: 450,
      r: 421,
      class: "touch-outer-ring",
      "aria-hidden": "true",
    },
    svg,
  );
  for (const r of window.ArcDeckTopology.regions) {
    const i = r.index,
      [x, y] = r.label,
      g = addSVG(
        "g",
        {
          class: "sensor",
          "data-index": i,
          role: "button",
          tabindex: 0,
          "aria-label": r.name,
          "aria-pressed": "false",
        },
        svg,
      );
    addSVG("path", { d: r.path, class: "zone" }, g);
    // A1..A8: the band outside the dashed divider is the key surface and
    // only answers `button-on`; path.zone below it only answers `touch-on`.
    // Both stay hidden (whole sector = touch) until the key is present.
    // The ids keep both out of the TEST overlay clone (touch only).
    if (i < 8) {
      addSVG(
        "path",
        {
          d: r.buttonRing,
          class: "button-ring",
          id: "button-ring-" + i,
          hidden: "",
        },
        g,
      );
      addSVG(
        "path",
        {
          d: buttonDivider(i),
          class: "button-divider",
          id: "button-divider-" + i,
          hidden: "",
        },
        g,
      );
    }
    addSVG("text", { x, y: y - 5, class: "sensor-name" }, g).textContent =
      r.name;
    makeInlineEditor(g, i, x, y);
    makePrimeInlineEditor(g, i, x, y);
    addSVG(
      "text",
      { x, y: y + 20, class: "sensor-value", id: "sensor-value-" + i },
      g,
    ).textContent = "—";
    addSVG(
      "text",
      {
        x,
        y:
          y -
          (r.name.startsWith("E") && Number(r.name.slice(1)) % 2 === 0
            ? 27
            : 35),
        class: "sensor-intensity",
        id: "sensor-intensity-" + i,
      },
      g,
    ).textContent = "—";
    g.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        // A selected disabled zone keeps focus on its own <g> (its inline
        // editor cannot take it): Enter there deselects instead of
        // re-selecting, mirroring the global Enter / Escape handler.
        if (
          e.key === "Enter" &&
          touchSelection === i &&
          caps.has("touch-curva") &&
          curvaZoneOff(i)
        ) {
          touchSelection = null;
          refreshSelection();
          g.blur();
          return;
        }
        selectTouch(i, !cabinetEmit);
      }
    });
  }
  for (let i = 0; i < 6; i++) {
    const tile = document.createElement("div");
    tile.className = "function-key absent";
    tile.id = "function-" + i;
    const label = document.createElement("span");
    label.textContent = functionKeyLabel(i);
    const button = document.createElement("button");
    button.className = "key-bind";
    button.id = "bind-" + i;
    button.textContent = "—";
    button.disabled = true;
    button.title = "监听键盘，修改此功能键";
    button.addEventListener("click", () => {
      if (!connected || busy) return;
      listening = i + 8;
      renderFunctionKeys();
      toast("请按要绑定的单个按键，Esc 取消");
    });
    tile.append(label, button);
    $("function-keys").append(tile);
  }
  for (let i = 0; i < 34; i++) {
    const tr = document.createElement("tr");
    tr.id = "row-" + i;
    const check = document.createElement("input");
    Object.assign(check, { type: "checkbox", id: "select-" + i });
    check.setAttribute("aria-label", "选择 " + names[i]);
    check.addEventListener("change", () => toggleSelection(i));
    const mapping = document.createElement("input");
    Object.assign(mapping, {
      type: "number",
      min: "0",
      max: "33",
      step: "1",
      className: "edit",
      id: "map-" + i,
      placeholder: "—",
      disabled: true,
    });
    mapping.setAttribute("aria-label", names[i] + " 物理通道");
    mapping.addEventListener("change", () =>
      run(async () => {
        try {
          if (mapping.value === "") throw Error("通道不能为空");
          const old = draft.map[i],
            value = Number(mapping.value),
            other = draft.map.indexOf(value);
          draft.map = M.swapMapping(draft.map, i, value);
          renderMapping();
          if (other !== i)
            toast(
              names[i] +
                " 与 " +
                names[other] +
                " 已交换通道 " +
                old +
                " / " +
                value +
                "；应用参数后生效",
            );
        } catch (e) {
          renderMapping();
          throw e;
        }
      }),
    );
    const threshold = document.createElement("input");
    Object.assign(threshold, {
      type: "number",
      min: "1",
      max: "999",
      step: "1",
      className: "edit",
      id: "threshold-" + i,
      placeholder: "—",
      disabled: true,
    });
    threshold.setAttribute("aria-label", names[i] + " 灵敏度");
    threshold.addEventListener("change", () => {
      try {
        if (threshold.value === "") throw Error("灵敏度不能为空");
        draft.threshold[i] = M.thresholdRaw(Number(threshold.value));
        renderThresholds();
      } catch (e) {
        toast(e.message, true);
        renderThresholds();
      }
    });
    // Per-zone disable switch (P2-02): writes 65535 to device RAM, like the
    // batch tools on this page; unchecking restores the stored base.
    const disable = document.createElement("input");
    Object.assign(disable, {
      type: "checkbox",
      id: "disable-" + i,
      className: "zone-disable-check",
      disabled: true,
    });
    disable.setAttribute("aria-label", "禁用 " + names[i]);
    disable.addEventListener("change", () =>
      toggleCurvaZone(i, disable, { source: "draft" }),
    );
    const disableLabel = document.createElement("label");
    disableLabel.className = "zone-disable-toggle is-compact";
    disableLabel.append(disable, Object.assign(document.createElement("span"), { textContent: "禁用" }));
    const thresholdCell = document.createElement("div");
    thresholdCell.className = "threshold-cell";
    thresholdCell.append(threshold, disableLabel);
    const primeCell = (field, min, max, label) => {
      const input = document.createElement("input");
      Object.assign(input, {
        type: "number",
        min: String(min),
        max: String(max),
        step: "1",
        className: "prime-edit",
        id: `prime-${field}-${i}`,
        placeholder: "—",
        disabled: true,
      });
      input.setAttribute("aria-label", names[i] + " " + label);
      input.addEventListener("change", () => editPrimeCell(i, field, input));
      return input;
    };
    const cells = [
      check,
      names[i],
      mapping,
      thresholdCell,
      primeCell("thresholds", 0, 255, "PRIME 阈值"),
      primeCell("gates", 0, P.GATE_MAX, "死区"),
      primeCell("gains", P.GAIN_MIN, P.GAIN_MAX, "增益"),
      "—",
    ];
    const cellCaps = {
      2: "touch-curva idle",
      3: "touch-curva idle",
      4: "touch-prime",
      5: "touch-prime",
      6: "touch-prime",
    };
    cells.forEach((v, k) => {
      const td = document.createElement("td");
      if (cellCaps[k]) td.dataset.cap = cellCaps[k];
      if (k === 1) {
        td.className = "logical-zone";
        const dot = document.createElement("span");
        dot.className = "zone-dot";
        dot.dataset.group = names[i][0];
        dot.setAttribute("aria-hidden", "true");
        td.append(dot, document.createTextNode(v));
      } else if (typeof v === "string") td.textContent = v;
      else td.append(v);
      if (k === 7) {
        td.textContent = "";
        const meter = document.createElement("meter"),
          value = document.createElement("span");
        Object.assign(meter, {
          min: 0,
          max: 999,
          value: 0,
          id: "strength-" + i,
          className: "strength-meter",
        });
        meter.setAttribute("aria-label", names[i] + " 实时强度");
        value.id = "delta-" + i;
        value.textContent = "—";
        const signal = document.createElement("div");
        signal.className = "signal-cell";
        signal.append(meter, value);
        td.append(signal);
      }
      tr.append(td);
    });
    $("threshold-table").append(tr);
    const opt = document.createElement("option");
    opt.value = i;
    opt.textContent = "物理 CH " + i;
    $("wave-channel").append(opt);
  }
  for (let i = 0; i < 14; i++) {
    const label = document.createElement("label"),
      check = document.createElement("input");
    check.type = "checkbox";
    check.id = "presence-" + i;
    label.append(
      check,
      document.createTextNode(i < 8 ? "按键 " + (i + 1) : "功能 " + (i - 7)),
    );
    $("presence-inputs").append(label);
  }
  makeKeyPanels();
  makePrimePanels();
}
const keyLabel = (k) => (k < 8 ? "按键 " + (k + 1) : "功能 " + (k - 7));
function makeKeyPanels() {
  for (let k = 0; k < 14; k++) {
    const tile = document.createElement("div");
    tile.className = "key-test";
    tile.id = "key-test-" + k;
    tile.textContent = keyLabel(k);
    $("key-matrix").append(tile);
    const row = document.createElement("div");
    row.className = "key-row";
    const name = document.createElement("span");
    name.textContent = keyLabel(k);
    const usage = document.createElement("button");
    Object.assign(usage, {
      className: "key-bind",
      id: "key-usage-" + k,
      textContent: "—",
      disabled: true,
      title: "监听键盘，修改此按键的 HID 键码",
    });
    usage.addEventListener("click", () => {
      if (!connected || busy) return;
      listening = k;
      renderFunctionKeys();
      toast("请按要绑定的单个按键，Esc 取消");
    });
    const polarity = document.createElement("label");
    polarity.className = "key-polarity";
    const high = document.createElement("input");
    Object.assign(high, {
      type: "checkbox",
      className: "edit",
      id: "key-active-" + k,
      disabled: true,
    });
    high.addEventListener("change", () => {
      if (!draft) return;
      draft.activeHigh = high.checked
        ? draft.activeHigh | (1 << k)
        : draft.activeHigh & ~(1 << k);
    });
    polarity.append(high, document.createTextNode("高电平有效"));
    row.append(name, usage, polarity);
    $("key-config").append(row);
  }
  $("debounce").addEventListener("change", () => {
    const v = Number($("debounce").value);
    if (!draft) return;
    if (!Number.isInteger(v) || v < 0 || v > 20) {
      toast("去抖应为 0～20 ms 的整数", true);
      $("debounce").value = draft.debounceMs;
      return;
    }
    draft.debounceMs = v;
  });
}
function renderKeys() {
  for (let k = 0; k < 14; k++) {
    text(
      "key-usage-" + k,
      listening === k ? "请按键…" : draft ? M.keyName(draft.key[k]) : "—",
    );
    $("key-active-" + k).checked = !!(draft && draft.activeHigh & (1 << k));
  }
  if (draft) $("debounce").value = draft.debounceMs;
}
let presetDrag = null,
  suppressPresetClickCount = 0,
  lastJellyLevel = null,
  jellySynced = false,
  primePresetUncertain = false;
const suppressedPresetPointers = new Set(),
  suppressedPresetClickIds = new Map();
function clearSuppressedPresetClicks() {
  for (const t of suppressedPresetClickIds.values()) clearTimeout(t);
  suppressedPresetClickIds.clear();
  suppressPresetClickCount = 0;
}
function suppressNextPresetClick(pointerId) {
  if (typeof pointerId === "number") {
    clearTimeout(suppressedPresetClickIds.get(pointerId));
    suppressedPresetClickIds.set(
      pointerId,
      setTimeout(() => suppressedPresetClickIds.delete(pointerId), 500),
    );
  }
  suppressPresetClickCount++;
  setTimeout(() => {
    suppressPresetClickCount = Math.max(0, suppressPresetClickCount - 1);
  }, 0);
}
function cancelPresetDrag() {
  if (!presetDrag) return;
  const cancelledId = presetDrag.pointerId;
  resetPresetDrag();
  suppressedPresetPointers.add(cancelledId);
  renderPresetBar();
}
function resetPresetDrag({ clearLast = false } = {}) {
  const track = $("prime-presets"),
    jelly = $("prime-preset-jelly"),
    drag = presetDrag;
  presetDrag = null;
  if (drag && track?.hasPointerCapture?.(drag.pointerId)) {
    try {
      track.releasePointerCapture(drag.pointerId);
    } catch {}
  }
  if (track) {
    track.classList.remove("is-dragging");
    track
      .querySelectorAll("button.is-preview")
      .forEach((b) => b.classList.remove("is-preview"));
  }
  if (clearLast) {
    suppressedPresetPointers.clear();
    clearSuppressedPresetClicks();
    lastJellyLevel = null;
    jellySynced = false;
    primePresetUncertain = false;
    jelly?.classList.remove("is-wobble");
  }
}
function setPresetJelly(pos, level, { wobble = false, visible = true } = {}) {
  const track = $("prime-presets"),
    jelly = $("prime-preset-jelly");
  if (!track || !jelly) return;
  track.classList.toggle("is-custom", !visible);
  if (!visible) return;
  jelly.style.setProperty("--jelly-pos", String(pos));
  jelly.dataset.tone = level < 0 ? "cool" : level > 0 ? "warm" : "neutral";
  const reducedMotion = window.matchMedia?.(
    "(prefers-reduced-motion: reduce)",
  )?.matches;
  if (reducedMotion) {
    jelly.classList.remove("is-wobble");
    return;
  }
  if (wobble) {
    jelly.classList.remove("is-wobble");
    void jelly.offsetWidth;
    jelly.classList.add("is-wobble");
  }
}
function presetLevelAtClientX(clientX) {
  const track = $("prime-presets"),
    rect = track.getBoundingClientRect(),
    pad = parseFloat(getComputedStyle(track).paddingLeft) || 4,
    inner = Math.max(1, track.clientWidth - pad * 2),
    col = inner / 11,
    rel = Math.max(0, Math.min(inner, clientX - rect.left - track.clientLeft - pad)),
    rawPos = Math.max(0, Math.min(10, (rel - col / 2) / col)),
    level = Math.max(-5, Math.min(5, Math.round(rawPos) - 5));
  return { rawPos, level };
}
function makePrimePanels() {
  const track = $("prime-presets");
  const jelly = document.createElement("span");
  jelly.id = "prime-preset-jelly";
  jelly.className = "preset-jelly";
  jelly.setAttribute("aria-hidden", "true");
  const body = document.createElement("span");
  body.className = "preset-jelly-body";
  const clearWobble = () => {
    if (
      !body.getAnimations ||
      !body.getAnimations().some((a) => a.playState === "running")
    )
      jelly.classList.remove("is-wobble");
  };
  body.addEventListener("animationend", clearWobble);
  body.addEventListener("animationcancel", clearWobble);
  jelly.append(body);
  track.append(jelly);
  for (let level = -5; level <= 5; level++) {
    const b = document.createElement("button");
    b.dataset.level = level;
    b.textContent = level > 0 ? "+" + level : String(level);
    b.disabled = true;
    b.setAttribute("aria-pressed", "false");
    b.title =
      level === 0
        ? "出厂标准灵敏度"
        : `阈值 ${level < 0 ? "+" : "−"}${Math.abs(level) * 10}%（${level < 0 ? "更低敏" : "更高敏"}）`;
    b.addEventListener("click", (e) => {
      if (page !== "overview" || track.clientWidth <= 0) return;
      const isPointer =
        typeof e.pointerId === "number"
          ? e.pointerId >= 0
          : e.detail !== 0;
      if (
        typeof e.pointerId === "number" &&
        suppressedPresetClickIds.has(e.pointerId)
      ) {
        clearTimeout(suppressedPresetClickIds.get(e.pointerId));
        suppressedPresetClickIds.delete(e.pointerId);
        return;
      }
      if (
        isPointer &&
        (presetDrag ||
          suppressedPresetPointers.size ||
          suppressPresetClickCount > 0)
      )
        return;
      if (cabinetEmit) cabinetEmit("preset", level);
      else runAfterInline(() => applyPreset(level));
    });
    track.append(b);
  }
  const clearPreviewHighlight = () =>
    track
      .querySelectorAll("button.is-preview")
      .forEach((b) => b.classList.remove("is-preview"));
  track.addEventListener("pointerdown", (e) => {
    if (suppressedPresetPointers.size || presetDrag) {
      suppressedPresetPointers.add(e.pointerId);
      return;
    }
    if (!e.isPrimary || e.button !== 0 || busy || !presetAvailable()) return;
    clearTimeout(suppressedPresetClickIds.get(e.pointerId));
    suppressedPresetClickIds.delete(e.pointerId);
    const { rawPos, level } = presetLevelAtClientX(e.clientX);
    presetDrag = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      moved: false,
      level,
      rawPos,
    };
  });
  window.addEventListener("pointermove", (e) => {
    if (!presetDrag || e.pointerId !== presetDrag.pointerId) return;
    if (
      busy ||
      !presetAvailable() ||
      page !== "overview" ||
      track.clientWidth <= 0
    ) {
      cancelPresetDrag();
      return;
    }
    const dx = Math.abs(e.clientX - presetDrag.startX),
      dy = Math.abs(e.clientY - presetDrag.startY);
    if (!presetDrag.moved) {
      if (dy >= 8 && dy > dx) {
        const rejectedId = presetDrag.pointerId;
        resetPresetDrag();
        suppressedPresetPointers.add(rejectedId);
        return;
      }
      if (dx < 5 || dx < dy) return;
      presetDrag.moved = true;
      track.classList.add("is-dragging");
      try {
        track.setPointerCapture(e.pointerId);
      } catch {}
    }
    const { rawPos, level } = presetLevelAtClientX(e.clientX);
    presetDrag.level = level;
    presetDrag.rawPos = rawPos;
    setPresetJelly(rawPos, level, { visible: true });
    clearPreviewHighlight();
    track
      .querySelector(`button[data-level="${level}"]`)
      ?.classList.add("is-preview");
    text(
      "prime-preset-status",
      "松开应用：" + (level === 0 ? "标准档" : levelText(level)),
    );
  });
  const finishDrag = (e, commit) => {
    if (!presetDrag || e.pointerId !== presetDrag.pointerId) return;
    const drag = presetDrag;
    resetPresetDrag();
    const blocked =
      !commit ||
      busy ||
      !presetAvailable() ||
      page !== "overview" ||
      track.clientWidth <= 0;
    if (!drag.moved) {
      if (blocked) suppressNextPresetClick(e.pointerId);
      return;
    }
    suppressNextPresetClick(e.pointerId);
    if (blocked) {
      renderPresetBar();
      return;
    }
    const level = drag.level;
    setPresetJelly(level + 5, level, { wobble: true, visible: true });
    const isPrime = caps.has("touch-prime");
    if (
      (isPrime
        ? !primePresetUncertain && !prime?.dirty && !pendingPrime.size
        : !last?.dirty && !pendingInline.size) &&
      !inlineSavePending &&
      activePresetLevel() === level &&
      !inlineFlushPromise
    ) {
      renderPresetBar();
      return;
    }
    if (cabinetEmit) cabinetEmit("preset", level);
    else runAfterInline(() => applyPreset(level));
  };
  const onPointerEnd = (e, commit) => {
    if (suppressedPresetPointers.delete(e.pointerId)) {
      suppressNextPresetClick(e.pointerId);
      return;
    }
    finishDrag(e, commit);
  };
  window.addEventListener("pointerup", (e) => onPointerEnd(e, true));
  window.addEventListener("pointercancel", (e) => onPointerEnd(e, false));
  track.addEventListener("lostpointercapture", (e) => {
    if (e.target !== track) return;
    finishDrag(e, false);
  });
  window.addEventListener("blur", () => {
    const hadDrag = !!presetDrag?.moved;
    suppressedPresetPointers.clear();
    clearSuppressedPresetClicks();
    resetPresetDrag();
    if (hadDrag) renderPresetBar();
  });
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && presetDrag?.moved) cancelPresetDrag();
  });
  for (const [value, label] of P.FILTER_LEVELS)
    $("prime-filter").add(new Option(label, value));
  for (const [value, label] of P.RECIPE_LEVELS)
    $("prime-recipe").add(new Option(label, value));
  for (let i = 0; i < 34; i++) {
    const cell = document.createElement("label");
    cell.className = "zone-cell";
    const select = document.createElement("select");
    Object.assign(select, { id: "prime-zf-" + i, className: "prime-edit" });
    for (const [value, label] of P.FILTER_LEVELS)
      select.add(new Option(label, value));
    cell.append(document.createTextNode(names[i]), select);
    $("prime-zfilter").append(cell);
    const acc = document.createElement("label");
    acc.className = "zone-cell";
    acc.append(document.createTextNode(names[i]));
    for (const side of ["lo", "hi"]) {
      const input = document.createElement("input");
      Object.assign(input, {
        type: "number",
        min: "0",
        max: "255",
        id: `prime-acc-${side}-${i}`,
        className: "prime-edit",
      });
      input.setAttribute("aria-label", `${names[i]} ACC ${side}`);
      acc.append(input);
    }
    $("prime-acclut").append(acc);
  }
  for (let i = 0; i < 8; i++) {
    const cell = document.createElement("label");
    cell.className = "zone-cell";
    const input = document.createElement("input");
    Object.assign(input, {
      type: "number",
      min: "0",
      max: String(P.A_DELAY_MAX),
      id: "prime-ad-" + i,
      className: "prime-edit",
    });
    cell.append(document.createTextNode("A" + (i + 1)), input);
    $("prime-adelay").append(cell);
  }
}
function renderMapping() {
  if (!draft) return;
  for (let i = 0; i < 34; i++) $("map-" + i).value = draft.map[i];
}
function renderThresholds() {
  if (!draft) return;
  const sensors = document.querySelectorAll("#topology .sensor");
  for (let i = 0; i < 34; i++) {
    // 65535 is the disable sentinel: show "已禁用", never the raw value.
    const off = curvaZoneOff(i, draft),
      d = off ? 0 : M.thresholdDisplay(draft.threshold[i]);
    $("threshold-" + i).value = d || "";
    $("threshold-" + i).placeholder = off ? "已禁用" : "";
    $("row-" + i).classList.toggle("zone-off", off);
    $("row-" + i).classList.toggle("is-disabled", off);
    sensors[i]?.classList.toggle("is-disabled", curvaZoneOff(i));
    text("sensor-value-" + i, off ? "已禁用" : d);
    const editor = $("zone-threshold-" + i);
    editor.placeholder = off ? "已禁用" : "";
    if (off) pendingInline.delete(i);
    if (!pendingInline.has(i) && document.activeElement !== editor)
      editor.value = d || "";
  }
  renderZoneDisableSwitches();
  renderTouchStats();
  if (caps.has("touch-curva")) renderPresetBar();
  renderCurvaZoneStates();
}
const functionKeyLabel = (i) => "功能 " + (i + 1);
function buttonsFresh() {
  return connected && received && Date.now() - received < 500;
}
function renderFunctionKeys() {
  const mask = activeMask(),
    fresh = buttonsFresh();
  for (let i = 0; i < 6; i++) {
    const tile = $("function-" + i);
    tile.classList.toggle("absent", !(mask & (1 << (i + 8))));
    tile.classList.toggle("on", !!(fresh && last.buttons & (1 << (i + 8))));
    tile.classList.toggle("listening", listening === i + 8);
    text(
      "bind-" + i,
      listening === i + 8
        ? "请按键…"
        : draft
          ? M.keyName(draft.key[i + 8])
          : "—",
    );
  }
  for (let k = 0; k < 14; k++) {
    $("key-test-" + k).classList.toggle("absent", !(mask & (1 << k)));
    $("key-test-" + k).classList.toggle(
      "on",
      !!(fresh && last.buttons & (1 << k)),
    );
  }
  renderKeys();
}
function renderPresence() {
  const mask = activeMask(),
    live = liveButtonPresence(),
    curva = connected && backend === "curva"
      ? M.curvaInputSummary(reportedPresence, observedPresence, prefs, live) : null;
  const optical = liveOptics();
  if (curva && connCaps.curvaOpticalLab)
    text("curva-optical-state", M.curvaOpticalText(curvaOptical?.selected && !optical
      ? { selected: curvaOptical.selected, paused: true } : optical));
  if (curva && live !== null)
    text("presence-detail",
      "固件实时检测主键光眼：插上即显示虚线与外圈按键区，拔出即隐藏（优先于手动指定）。" +
      "6 个功能键始终可改，按下时才亮。");
  if (curva && live === null && optical && !optical.paused && prefs.presenceMode === "auto") {
    const off = M.countBits(optical.verified & optical.floating & ~optical.present);
    const present = M.countBits(optical.present & optical.restored);
    curva.hint = "光眼在位 " + present + "，断开 " + off +
      "，待验证 " + (M.countBits(optical.selected) - off - present);
  }
  text(
    "stat-inputs",
    curva ? curva.count : connected
      ? M.countBits(mask & 255) +
          " 个按键 / " +
          M.countBits(mask >> 8) +
          " 个功能键"
      : "待识别",
  );
  text(
    "presence-hint",
    curva ? curva.hint : !connected
      ? "连接后识别"
      : prefs.presenceMode === "manual"
        ? "手动指定"
        : reportedPresence === null
          ? "首次按下后识别"
          : "设备报告的连接状态",
  );
  // The divider and the outer key band always appear together: no key →
  // the whole A sector is one clean touch zone.
  for (let i = 0; i < 8; i++) {
    const split = !!(connected && mask & (1 << i));
    $("button-divider-" + i).toggleAttribute("hidden", !split);
    $("button-ring-" + i).toggleAttribute("hidden", !split);
  }
  renderFunctionKeys();
}
function refreshSelection() {
  document.querySelectorAll("#topology .sensor").forEach((el, i) => {
    const touch = touchSelection === i,
      checked = selected.has(i);
    el.classList.toggle("selected", touch);
    el.setAttribute("aria-pressed", String(touch));
    $("select-" + i).checked = checked;
    $("row-" + i).classList.toggle("selected", checked);
  });
  renderTouchStats();
  text("table-selection-count", "已选 " + selected.size + " 个分区");
  controls();
}
function toggleSelection(i) {
  if (selected.has(i)) selected.delete(i);
  else selected.add(i);
  refreshSelection();
}
// A selected zone whose inline editor cannot hold focus (a disabled Curva
// zone: its <input> is disabled) never gets the editor's blur, which is what
// normally clears the selection. Blank clicks and Enter / Escape use this.
function clearIdleTouchSelection() {
  if (!Number.isInteger(touchSelection)) return false;
  const editor = $(
    (caps.has("touch-prime") ? "zone-prime-" : "zone-threshold-") + touchSelection,
  );
  if (editor && !editor.disabled && document.activeElement === editor) return false;
  touchSelection = null;
  refreshSelection();
  return true;
}
function selectTouch(i, focusEditor = true) {
  if (touchSelection !== i) document.activeElement?.blur();
  touchSelection = i;
  refreshSelection();
  if (focusEditor && connected && page === "overview") {
    const editor = $(
      (caps.has("touch-prime") ? "zone-prime-" : "zone-threshold-") + i,
    );
    if (editor.disabled) return;
    editor.focus({ preventScroll: true });
    editor.select();
  }
}
function fill(c) {
  clearTimeout(inlineTimer);
  pendingInline.clear();
  document.activeElement?.blur();
  // A new running map re-labels every physical channel: drop the cached
  // logical isolation now and re-read it for the new map.
  const mapChanged = backend === "curva" && Array.isArray(config?.map) &&
    JSON.stringify(config.map) !== JSON.stringify(c?.map);
  config = structuredClone(c);
  draft = structuredClone(c);
  $("role").value = c.role;
  renderComTargets();
  $("psoc-format").value = c.psocFormat;
  psocLinkNote = "";
  renderPsocLinkStatus();
  renderMapping();
  if (backend === "curva") renderThresholds();
  renderFunctionKeys();
  refreshSelection();
  if (mapChanged) invalidateCurvaIsolation();
}

// ---------- PRIME touch parameters (§5.3, CMD 0x41/0x43/0x48/0x44) ----------
const PRIME_FIELDS = ["thresholds", "gates", "gains"];
const primeParams = (p) => ({
  thresholds: [...p.thresholds],
  gates: [...p.gates],
  gains: [...p.gains],
});
let primeFlashing = false;
// Structural check of a host read-back (write limits are enforced separately
// by P.validateZones against the firmware's own gate limit).
function checkPrime(value) {
  if (
    !value ||
    !PRIME_FIELDS.every(
      (f) =>
        Array.isArray(value[f]) &&
        value[f].length === 34 &&
        value[f].every((v) => Number.isInteger(v) && v >= 0 && v <= 255),
    )
  )
    throw Error("PRIME 参数回包无效");
}
function setPrime(value) {
  checkPrime(value);
  primePresetUncertain = false;
  prime = structuredClone(value);
  primeDraft = structuredClone(value);
  pendingPrime.clear();
  clearTimeout(primeInlineTimer);
  const gateMax = P.gateMax(prime.fw);
  text("prime-gate-max", gateMax);
  $("prime-batch-gate").max = gateMax;
  for (let i = 0; i < 34; i++) $("prime-gates-" + i).max = gateMax;
  renderPrime();
  controls();
  updatePrimeStream();
}
// Adopts a full host read-back: syncs all untouched draft fields with `actual`,
// preserves per-field parameter-page edits, and updates only the written fields.
function adoptPrime(actual, writtenZones = []) {
  checkPrime(actual);
  const kept = [];
  if (prime && primeDraft)
    for (let i = 0; i < 34; i++)
      for (const f of PRIME_FIELDS)
        if (primeDraft[f][i] !== prime[f][i])
          kept.push([f, i, primeDraft[f][i]]);
  primePresetUncertain = false;
  prime = structuredClone(actual);
  primeDraft = structuredClone(actual);
  for (const [f, i, val] of kept) primeDraft[f][i] = val;
  for (const z of writtenZones) {
    if (z.threshold !== undefined)
      primeDraft.thresholds[z.index] = actual.thresholds[z.index];
    if (z.gate !== undefined) primeDraft.gates[z.index] = actual.gates[z.index];
    if (z.gain !== undefined) primeDraft.gains[z.index] = actual.gains[z.index];
  }
  renderPrime();
}
async function loadPrime() {
  const epoch = editEpoch;
  const value = await api.call("prime-read");
  if (epoch === editEpoch && connected && caps.has("touch-prime"))
    setPrime(value);
}
// Draft → zone list for prime-zone-apply (gate and gain always travel together).
function primeChanges() {
  const zones = [];
  if (!prime || !primeDraft) return zones;
  for (let i = 0; i < 34; i++) {
    const z = { index: i };
    if (primeDraft.thresholds[i] !== prime.thresholds[i])
      z.threshold = primeDraft.thresholds[i];
    if (
      primeDraft.gates[i] !== prime.gates[i] ||
      primeDraft.gains[i] !== prime.gains[i]
    ) {
      z.gate = primeDraft.gates[i];
      z.gain = primeDraft.gains[i];
    }
    if (Object.keys(z).length > 1) zones.push(z);
  }
  return zones;
}
function readBackMismatch(zones, actual) {
  return zones.filter(
    (z) =>
      (z.threshold !== undefined &&
        actual.thresholds[z.index] !== z.threshold) ||
      (z.gate !== undefined &&
        (actual.gates[z.index] !== z.gate ||
          actual.gains[z.index] !== z.gain)),
  ).length;
}
async function writePrimeZones(zones, save) {
  const actual = await api.call("prime-zone-apply", {
    zones: P.validateZones(zones, prime.fw),
    save,
  });
  const bad = readBackMismatch(zones, actual);
  if (bad) toast(`${bad} 个分区读回与写入值不一致，请检查触摸板`, true);
  return { actual, bad };
}
const factoryGates = (fw) =>
  P.FACTORY.gates.map((g) => Math.min(g, P.gateMax(fw)));
// Which -5..+5 preset the device currently matches (null = custom).
function presetLevel(p) {
  if (!p) return null;
  const gates = factoryGates(p.fw);
  if (
    p.gates.some((g, i) => g !== gates[i]) ||
    p.gains.some((g, i) => g !== P.FACTORY.gains[i])
  )
    return null;
  for (let level = -5; level <= 5; level++)
    if (P.presetThresholds(level).every((v, i) => v === p.thresholds[i]))
      return level;
  return null;
}
const levelText = (level) => (level > 0 ? "+" + level : String(level));
function curvaBaseKey() {
  return "arcdeck.curvaBase." + (connInfo?.serial || "default");
}
function getCurvaBase() {
  try {
    const raw = window.localStorage?.getItem(curvaBaseKey());
    if (raw) {
      const arr = JSON.parse(raw);
      if (
        Array.isArray(arr) &&
        arr.length === 34 &&
        arr.every((v) => Number.isInteger(v) && v >= 0 && v <= 999)
      )
        // Legacy bases stored a disabled zone as 0: read it as the default.
        return M.curvaNormalizeBase(arr);
    }
  } catch {}
  return M.curvaNormalizeBase(null);
}
// Per-zone patch (P2-02): only `zones` that were calibrated and are enabled
// on the device take the new value; disabled / failed zones keep their old
// non-zero base so "取消禁用" can always restore a real sensitivity.
function saveCurvaBase(rawThresholds34, zones) {
  if (!Array.isArray(rawThresholds34) || rawThresholds34.length !== 34) return;
  try {
    window.localStorage?.setItem(
      curvaBaseKey(),
      JSON.stringify(M.curvaPatchBase(getCurvaBase(), rawThresholds34, zones)),
    );
  } catch {}
}
// -5..+5 level the user last picked on this device (reset to 0 by manual
// per-zone edits). It is preferred whenever it still matches the device:
// clamped thresholds (all at 1 / 999) make several levels look identical,
// and without it the match would fall back to 0 — wrong highlight, and a
// re-enabled zone would come back at the level-0 base.
let curvaPresetLevel = { key: "", level: 0 };
function curvaPickedLevel() {
  return curvaPresetLevel.key === curvaBaseKey() ? curvaPresetLevel.level : null;
}
function curvaMatchCurrent() {
  return config
    ? M.curvaMatchPreset(config.threshold, curvaEffectiveBase(), curvaPickedLevel())
    : null;
}
function curvaCurrentLevel() {
  const derived = curvaMatchCurrent();
  if (derived !== null) return derived;
  return curvaPickedLevel() ?? 0;
}
// Manual per-zone edits (overview inline, config page, fullscreen TEST) make
// the user's current values the new level-0 base: the candy bar returns to 0
// and later -5..+5 shift from the hand-tuned values instead of erasing them.
// Disabled zones keep their previous non-zero base.
function rebaseCurvaAfterEdit(beforeRaw34, afterRaw34) {
  if (!caps.has("touch-curva") || !M.curvaSensitivityEdited(beforeRaw34, afterRaw34))
    return false;
  try {
    window.localStorage?.setItem(
      curvaBaseKey(),
      JSON.stringify(M.curvaRebaseFromThresholds(getCurvaBase(), afterRaw34)),
    );
  } catch {}
  curvaPresetLevel = { key: curvaBaseKey(), level: 0 };
  return true;
}
function presetAvailable() {
  if (!connected) return false;
  if (caps.has("touch-prime")) return !!primeDraft && !primeFlashing;
  if (caps.has("touch-curva")) return !!config && !!draft;
  return false;
}
function curvaEffectiveBase(stored = null) {
  const base = stored ?? getCurvaBase();
  if (!config) return base;
  return base.map((d, i) =>
    config.threshold[i] === 65535
      ? 0
      : d === 0
        ? M.CURVA_DEFAULT_DISPLAY_THRESHOLD
        : d,
  );
}
function activePresetLevel() {
  if (!connected) return null;
  if (caps.has("touch-prime"))
    return primePresetUncertain ? null : presetLevel(prime);
  if (caps.has("touch-curva"))
    return curvaMatchCurrent();
  return null;
}
function renderPresetBar() {
  const isPrime = caps.has("touch-prime"),
    isCurva = caps.has("touch-curva"),
    hasData = connected && (isPrime ? !!prime : isCurva ? !!config : false),
    level = hasData ? activePresetLevel() : null;
  document.querySelectorAll("#prime-presets button").forEach((b) => {
    const lv = Number(b.dataset.level);
    b.setAttribute("aria-pressed", String(level !== null && lv === level));
    b.title = isCurva
      ? lv === 0
        ? "基准灵敏度（默认或最近一次自动校准）"
        : `灵敏度 ${lv < 0 ? "+" : "−"}${Math.abs(lv) * M.CURVA_PRESET_STEP}（${lv < 0 ? "更低敏" : "更高敏"}）`
      : lv === 0
        ? "出厂标准灵敏度"
        : `阈值 ${lv < 0 ? "+" : "−"}${Math.abs(lv) * 10}%（${lv < 0 ? "更低敏" : "更高敏"}）`;
  });
  if (!presetDrag?.moved) {
    const targetPos = String((level ?? 0) + 5),
      jelly = $("prime-preset-jelly"),
      track = $("prime-presets"),
      alreadyAt =
        jelly?.style.getPropertyValue("--jelly-pos") === targetPos &&
        !track?.classList.contains("is-custom");
    const wobble =
      jellySynced && level !== null && lastJellyLevel !== level && !alreadyAt;
    setPresetJelly((level ?? 0) + 5, level ?? 0, {
      wobble,
      visible: level !== null,
    });
    if (hasData) {
      jellySynced = true;
      lastJellyLevel = level;
    } else {
      jellySynced = false;
      lastJellyLevel = null;
    }
    text(
      "prime-preset-status",
      !hasData
        ? "全局灵敏度当前：—"
        : isPrime && primePresetUncertain
          ? "全局灵敏度当前：状态待同步"
          : level === null
            ? "全局灵敏度当前：自定义"
            : "全局灵敏度当前：" + (level === 0 ? "标准档" : levelText(level)),
    );
  }
}
function renderPrime() {
  const d = primeDraft,
    touch = caps.has("touch-prime");
  if (prime && !prime.dirty && !primePresetUncertain) {
    savedPrime = primeParams(prime);
    primeRamFields.clear();
  }
  for (let i = 0; i < 34; i++) {
    for (const f of PRIME_FIELDS) {
      const el = $(`prime-${f}-${i}`);
      if (document.activeElement !== el) el.value = d ? d[f][i] : "";
      el.classList.toggle(
        "changed",
        !!(d && prime && d[f][i] !== prime[f][i]),
      );
    }
    const editor = $("zone-prime-" + i);
    if (!pendingPrime.has(i) && document.activeElement !== editor)
      editor.value = d ? d.thresholds[i] : "";
    if (touch) text("sensor-value-" + i, d ? String(d.thresholds[i]) : "—");
  }
  renderPresetBar();
  if (touch)
    text(
      "config-status",
      !prime
        ? "读取触摸板参数后可编辑。"
        : primeChanges().length
          ? "有未应用的修改；应用后写入触摸板 RAM。"
          : prime.dirty
            ? "触摸板中有未保存参数，保存后断电保留。"
            : "参数已保存到触摸板。",
    );
}
function editPrimeCell(i, field, input) {
  if (!primeDraft) return;
  const [lo, hi] = {
    thresholds: [0, 255],
    gates: [0, P.gateMax(prime.fw)],
    gains: [P.GAIN_MIN, P.GAIN_MAX],
  }[field];
  const v = Number(input.value);
  if (input.value === "" || !Number.isInteger(v) || v < lo || v > hi) {
    input.value = primeDraft[field][i];
    toast(`应为 ${lo}～${hi} 的整数`, true);
  } else primeDraft[field][i] = v;
  renderPrime();
}
// Overview -5..+5 global sensitivity bar for both Curva and PRIME.
async function applyPreset(level) {
  if (caps.has("touch-curva")) {
    if (!connected || !config || !draft) throw Error("请先连接 Curva 手台");
    const hasOtherDirty =
      otherRamDirty || (!inlineSavePending && (last === null || !!last.dirty));
    let save = true;
    if (hasOtherDirty) {
      save = confirmDesktop(
        "参数与映射中有尚未保存的试用修改，是否一并保存到设备 Flash？取消则仅将本次灵敏度档位应用到 RAM。",
      );
    }
    const epoch = editEpoch;
    // Unapplied hand-tuned sensitivities on the config page (draft differs
    // from the device on an enabled zone) become the new level-0 base first,
    // so the preset shifts them instead of silently discarding them.
    // The rebase is persisted only once the device accepted the preset.
    const baseKey = curvaBaseKey(),
      keptDraft = M.curvaSensitivityEdited(config.threshold, draft.threshold),
      base = keptDraft
        ? M.curvaRebaseFromThresholds(getCurvaBase(), draft.threshold)
        : null;
    const next = structuredClone(config);
    next.threshold = M.curvaPresetThresholds(curvaEffectiveBase(base), level);
    const actual = await api.call("action", "apply", next);
    if (epoch !== editEpoch) return;
    if (base && baseKey === curvaBaseKey())
      try {
        window.localStorage?.setItem(baseKey, JSON.stringify(base));
      } catch {}
    config = structuredClone(actual);
    draft.threshold = [...actual.threshold];
    curvaPresetLevel = { key: curvaBaseKey(), level };
    if (save) {
      try {
        await api.call("action", "save");
      } catch (e) {
        if (epoch === editEpoch) inlineSavePending = true;
        renderThresholds();
        throw Error("灵敏度档位已生效，但写入 Flash 失败：" + e.message);
      }
      if (epoch !== editEpoch) return;
      otherRamDirty = false;
      inlineSavePending = false;
    } else {
      otherRamDirty = true;
    }
    renderThresholds();
    toast(
      (save
        ? `已应用全局灵敏度 ${level === 0 ? "标准档" : levelText(level)} 并保存生效`
        : `已将全局灵敏度 ${level === 0 ? "标准档" : levelText(level)} 应用到 RAM`) +
        (keptDraft ? "（已保留参数页未应用的灵敏度手调值作为基准）" : ""),
    );
    return;
  }
  if (!primeDraft) throw Error("请先连接 PRIME 触摸板");
  const gates = factoryGates(prime.fw);
  const custom =
    prime.gates.some((g, i) => g !== gates[i]) ||
    prime.gains.some((g, i) => g !== P.FACTORY.gains[i]);
  if (
    custom &&
    !confirmDesktop(
      "灵敏度档位使用出厂死区与增益，会覆盖当前（含自动优化得到的）死区与增益。继续吗？",
    )
  ) {
    renderPrime();
    return;
  }
  const zones = P.presetThresholds(level).map((threshold, index) => ({
    index,
    threshold,
    gate: gates[index],
    gain: P.FACTORY.gains[index],
  }));
  let actual;
  const epoch = editEpoch;
  try {
    ({ actual } = await writePrimeZones(zones, true));
  } catch (e) {
    primePresetUncertain = true;
    otherRamDirty = true;
    if (connected && caps.has("touch-prime")) {
      const current = await api.call("prime-read").catch(() => null);
      if (current && epoch === editEpoch && connected && caps.has("touch-prime")) {
        try {
          adoptPrime(current);
          controls();
        } catch {}
      }
    }
    renderPrime();
    throw e;
  }
  otherRamDirty = false;
  inlineSavePending = false;
  setPrime(actual);
  toast(
    `已应用灵敏度档位 ${level === 0 ? "标准档" : levelText(level)} 并保存到触摸板`,
  );
}
function primeBatchValues() {
  const read = (id, lo, hi, label) => {
    const el = $(id);
    if (el.value === "") return undefined;
    const v = Number(el.value);
    if (!Number.isInteger(v) || v < lo || v > hi)
      throw Error(`${label}应为 ${lo}～${hi} 的整数`);
    return v;
  };
  const values = {
    threshold: read("prime-batch-threshold", 0, 255, "阈值"),
    gate: read("prime-batch-gate", 0, P.gateMax(prime.fw), "死区"),
    gain: read("prime-batch-gain", P.GAIN_MIN, P.GAIN_MAX, "增益"),
  };
  if (Object.values(values).every((v) => v === undefined))
    throw Error("请至少填写阈值、死区或增益之一");
  return values;
}
async function applyPrimeBatch(indices) {
  if (!indices.length) throw Error("请先选择至少一个分区");
  const v = primeBatchValues();
  const zones = indices.map((index) => {
    const z = { index };
    if (v.threshold !== undefined) z.threshold = v.threshold;
    if (v.gate !== undefined || v.gain !== undefined) {
      z.gate = v.gate ?? prime.gates[index];
      z.gain = v.gain ?? prime.gains[index];
    }
    return z;
  });
  const { actual } = await writePrimeZones(zones, false);
  otherRamDirty = true;
  adoptPrime(
    actual,
    indices.map((index) => ({
      index,
      threshold: v.threshold,
      gate: v.gate,
      gain: v.gain,
    })),
  );
  toast("已修改 " + indices.length + " 个分区；保存到设备后断电保留。");
}
const PORTRAIT_ALIGN_KEY = "arcdeck.portraitAlign.v1";
const portraitAlignVars = {
  "align-top-offset": "--portrait-top-offset",
  "align-top-max-h": "--portrait-top-max-h",
  "align-circle-offset": "--portrait-circle-offset-y",
  "align-circle-scale": "--portrait-circle-scale",
};
function updatePortraitAlign(saved) {
  const values = {};
  for (const [id, variable] of Object.entries(portraitAlignVars)) {
    const input = $(id);
    if (saved)
      input.value = Number.isFinite(saved[id]) ? saved[id] : input.defaultValue;
    const value = (values[id] = input.valueAsNumber);
    const scale = id === "align-circle-scale";
    const unlimited = id === "align-top-max-h" && value === Number(input.max);
    document.documentElement.style.setProperty(
      variable,
      scale ? String(value / 100) : unlimited ? "100dvh" : value + "px",
    );
    text(id + "-value", scale ? value + "%" : unlimited ? "不限" : value + " px");
  }
  return values;
}
function showPortraitAlign(open) {
  const panel = $("layout-align-panel");
  const trigger = $(primeTest ? "prime-test-align-btn" : "layout-align-btn");
  const restoreFocus = !open && panel.contains(document.activeElement);
  panel.hidden = !open;
  for (const id of ["layout-align-btn", "prime-test-align-btn"])
    $(id).setAttribute("aria-expanded", String(open && $(id) === trigger));
  if (open) $("align-top-offset").focus();
  else if (restoreFocus) trigger.focus();
}
function clearPrimeCooldown() {
  clearInterval(primeCooldownTimer);
  primeCooldownTimer = null;
  $("prime-cooldown-banner").hidden = true;
}
function startPrimeCooldown(seconds = 10, reason = "设备启动") {
  clearPrimeCooldown();
  const duration = Number.isFinite(seconds) ? Math.max(0, seconds) : 10;
  const deadline = Date.now() + duration * 1000;
  const tick = () => {
    const secondsLeft = Math.max(0, (deadline - Date.now()) / 1000);
    const remaining = Math.ceil(secondsLeft);
    $("prime-cooldown-fill").style.width = duration ? `${(secondsLeft / duration) * 100}%` : "0%";
    text("prime-cooldown-seconds", remaining);
    text("prime-cooldown-title", "请勿触碰触摸面板 · 禁触保护中");
    text(
      "prime-cooldown-detail",
      `${reason}后基线正在收敛，请移开双手，剩余 ${remaining} 秒。若断开前刚修改过参数且未保存，重连后可能已恢复为板内保存值，请核对后重新应用并保存。`,
    );
    if (!remaining) {
      clearPrimeCooldown();
      controls();
    }
  };
  if (duration > 0) {
    $("prime-cooldown-banner").hidden = false;
    primeCooldownTimer = setInterval(tick, 1000);
  }
  tick();
  controls();
}
function isPrimeGameFault(message) {
  return /游戏.*(?:正在运行|正在使用|占用)|(?:game session|game port).*(?:running|active|in use)/i.test(message);
}
function selectPrimeTestZone(index) {
  primeTest.index = (index + 34) % 34;
  const i = primeTest.index;
  text("prime-test-zone", names[i]);
  if (primeTest.curva) {
    const view = M.curvaThresholdView(config?.threshold?.[i]);
    $("curva-test-threshold").value = view.display ?? "";
    $("curva-test-threshold").placeholder = view.disabled ? "已禁用" : "";
    renderCurvaTestLevels();
    controls();
    return;
  }
  const gateMax = P.gateMax(prime.fw);
  $("prime-test-gate").max = gateMax;
  document.querySelector('label[for="prime-test-gate"] small').textContent = `0–${gateMax}`;
  $("prime-test-threshold").value = prime.thresholds[i];
  $("prime-test-gate").value = prime.gates[i];
  $("prime-test-gain").value = (prime.gains[i] / 10).toFixed(1);
  renderPrimeTestLevels(!!primeLevels && Date.now() - primeReceived < 500);
}
function renderPrimeTestLevels(fresh) {
  if (!primeTest) return;
  if (primeTest.curva) return renderCurvaTestLevels();
  const i = primeTest.index;
  const frame = fresh ? primeLevels : null;
  const level = frame?.levels[i];
  text("prime-test-level", level ?? "—");
  const raw = frame?.raw ?? (Date.now() - primeTest.rawReceived < 500 ? primeTest.raw : null);
  text("prime-test-raw", (frame && raw?.[i]) ?? "—");
  text("prime-test-trigger", frame ? (frame.active?.[i] ? "已触发" : "未触发") : "—");
  const link = $("prime-test-link");
  link.textContent = frame ? "实时流" : primeStreamWanted ? "等待实时流" : "实时流已暂停";
  link.dataset.tone = frame ? "on" : "off";
  const meter = $("prime-test-meter");
  meter.querySelector(".pt-meter-fill").style.width = ((level ?? 0) / 255) * 100 + "%";
  meter.querySelector(".pt-meter-mark").style.left =
    (Number($("prime-test-threshold").value) / 255) * 100 + "%";
  $("prime-test-topology").querySelectorAll(".sensor").forEach((zone, index) => {
    zone.classList.remove("is-disabled");
    zone.classList.toggle("touch-on", !!frame?.active?.[index]);
    zone.classList.toggle("selected", i === index);
    zone.setAttribute("aria-pressed", String(i === index));
  });
}
async function refreshPrimeTestRaw(session) {
  if (busy || session.rawPending || Date.now() < session.rawPollAt) return;
  session.rawPending = true;
  session.rawPollAt = Date.now() + 250;
  try {
    const { raw } = await api.call("prime-raw");
    if (primeTest !== session || !primeStreamWanted || raw?.length !== 34) return;
    session.raw = raw;
    session.rawReceived = Date.now();
    renderPrimeTestLevels(!!primeLevels && Date.now() - primeReceived < 500);
  } catch (e) {
    if (primeTest === session && isPrimeGameFault(e.message)) {
      primeStreamFailed = Date.now();
      closePrimeTest();
      updatePrimeStream();
    }
  } finally {
    session.rawPending = false;
  }
}
function ensureTestTopology() {
  const svg = $("prime-test-topology");
  if (svg.childElementCount) return;
  for (const node of $("topology").children) {
    const copy = node.cloneNode(true);
    copy.querySelectorAll("foreignObject, [id]").forEach((el) => el.remove());
    copy.classList.remove("button-on", "touch-on", "selected", "is-disabled",
      "is-isolated", "is-untrusted");
    // Live four-state labels belong to the overview disc only.
    if (copy.dataset?.baseLabel) copy.setAttribute("aria-label", copy.dataset.baseLabel);
    delete copy.dataset?.zoneState;
    delete copy.dataset?.baseLabel;
    svg.append(copy);
  }
}
async function enterTestFullscreen(session) {
  try {
    if (document.fullscreenElement) return;
    await document.documentElement.requestFullscreen?.();
    if (document.fullscreenElement !== document.documentElement) return;
    if (primeTest === session) session.fullscreen = true;
    else await document.exitFullscreen?.();
  } catch {}
}
// The overlay is PRIME-first markup; the Curva view swaps these in place
// (PRIME dead-zone/gain fields and the Curva d strip are toggled by caps).
const TEST_READOUT_LABELS = {
  prime: ["电平", "原始", "触发"],
  curva: ["d", "灵敏度", "触发"],
};
function setTestView(curva) {
  const overlay = $("prime-test-overlay");
  overlay.dataset.mode = curva ? "curva" : "prime";
  text("prime-test-title", curva ? "Curva 全屏 TEST" : "全屏 TEST 模式");
  overlay
    .querySelectorAll(".pt-readout dt")
    .forEach(
      (dt, i) =>
        (dt.textContent = TEST_READOUT_LABELS[curva ? "curva" : "prime"][i]),
    );
  $("prime-test-apply").hidden = curva;
  $("prime-test-meter").querySelector(".pt-meter-mark").hidden = curva;
  if (!curva) $("prime-test-meter").style.removeProperty("--t");
}
async function openPrimeTest() {
  if (primeTest || $("prime-fullscreen-test").disabled) return;
  ensureTestTopology();
  showPortraitAlign(false);
  const session = (primeTest = {
    index: touchSelection ?? 0,
    streamWasOn:
      page === "overview" &&
      primeStreamWanted &&
      Date.now() - lastInteraction < PRIME_IDLE_MS,
    fullscreen: false,
    rawPollAt: 0,
    rawReceived: 0,
  });
  setTestView(false);
  const overlay = $("prime-test-overlay");
  // Keep the shared controls inside the active ARIA modal while testing.
  overlay.append($("layout-align-panel"));
  overlay.hidden = false;
  text("prime-test-status", "点选圆盘上的区块即可切换调参目标。");
  controls();
  updatePrimeStream();
  selectPrimeTestZone(session.index);
  $("prime-test-exit").focus();
  await enterTestFullscreen(session);
}
// Curva TEST: live d per zone from the RP2040 snapshot (raw - firmware
// baseline), T_on from the running config, the 0.65 T release line is
// display-only (firmware fixed). No extra device traffic.
async function openCurvaTest() {
  if (primeTest || $("curva-fullscreen-test").disabled) return;
  ensureTestTopology();
  showPortraitAlign(false);
  const session = (primeTest = {
    curva: true,
    index: touchSelection ?? 0,
    streamWasOn: false,
    fullscreen: false,
  });
  setTestView(true);
  const overlay = $("prime-test-overlay");
  overlay.append($("layout-align-panel"));
  overlay.hidden = false;
  text(
    "prime-test-status",
    "逐区按压验收：读数越过实线（灵敏度）即触发，跌破虚线（释放值）即释放（固件固定）。点选区块查看读数。",
  );
  controls();
  selectPrimeTestZone(session.index);
  $("prime-test-exit").focus();
  await enterTestFullscreen(session);
}
function curvaTestZone(z, s) {
  const T = config?.threshold?.[z],
    ch = config?.map?.[z],
    enabled = Number.isInteger(T) && T > 0 && T < 65535,
    d = M.curvaSnapshotDelta(s, ch),
    // T_on sits at mid-scale so every bar reads the same way.
    scale = enabled ? T * 2 : 1000;
  return {
    d,
    T: enabled ? T : null,
    release: enabled ? Math.round((T * 13) / 20) : null,
    on: !!s?.active?.[z],
    dScale: d === null ? 0 : Math.max(0, Math.min(1, d / scale)),
    tScale: enabled ? 0.5 : 0,
  };
}
function renderCurvaTestLevels() {
  if (!primeTest?.curva) return;
  const i = primeTest.index,
    s = last,
    fresh =
      connected &&
      !!config &&
      !!s?.psocOnline &&
      Date.now() - received < 500 &&
      Array.isArray(s.raw) &&
      Array.isArray(s.baseline),
    frame = fresh ? s : null,
    // Firmware fault codes (or legacy faultZones); disabled zones never warn.
    faults = M.curvaFaultZoneSet(curvaItoStatus, config?.threshold);
  const current = curvaTestZone(i, frame);
  for (const bar of $("curva-test-bars").children) {
    const z = Number(bar.dataset.zone),
      view = z === i ? current : curvaTestZone(z, frame),
      off = curvaZoneOff(z);
    bar.style.setProperty("--d", view.dScale.toFixed(3));
    bar.style.setProperty("--t", String(view.tScale));
    bar.dataset.on = String(view.on);
    bar.classList.toggle("is-disabled", off);
    if (faults.has(z)) bar.dataset.level = "red";
    else delete bar.dataset.level;
    if (z === i) bar.setAttribute("aria-current", "true");
    else bar.removeAttribute("aria-current");
    bar.title = `${names[z]} · 灵敏度 ${M.curvaThresholdView(config?.threshold?.[z]).text}`;
  }
  // 1..999 scale only: never the raw firmware d.
  text("prime-test-level", M.curvaDeltaDisplay(current.d) ?? "—");
  text("prime-test-raw", M.curvaThresholdView(config?.threshold?.[i]).text);
  text("prime-test-trigger", frame ? (current.on ? "已触发" : "未触发") : "—");
  const link = $("prime-test-link");
  link.textContent = !frame ? "等待实时流" : current.d === null ? "本区无基线" : "实时流";
  link.dataset.tone = current.d === null ? "off" : "on";
  const meter = $("prime-test-meter");
  meter.style.setProperty("--t", String(current.tScale));
  meter.querySelector(".pt-meter-fill").style.width = current.dScale * 100 + "%";
  $("prime-test-topology").querySelectorAll(".sensor").forEach((zone, index) => {
    zone.classList.toggle("is-disabled", curvaZoneOff(index));
    zone.classList.toggle("touch-on", !!frame?.active?.[index]);
    zone.classList.toggle("selected", i === index);
    zone.setAttribute("aria-pressed", String(i === index));
  });
}
function closePrimeTest(updateStream = true) {
  if (!primeTest) return;
  const { streamWasOn, fullscreen, curva } = primeTest;
  showPortraitAlign(false);
  primeTest = null;
  const overlay = $("prime-test-overlay");
  overlay.hidden = true;
  overlay.after($("layout-align-panel"));
  if (curva) setTestView(false);
  if (fullscreen && document.fullscreenElement === document.documentElement)
    document.exitFullscreen?.().catch(() => {});
  if (updateStream && !curva) {
    if (!streamWasOn) lastInteraction = 0;
    updatePrimeStream(!streamWasOn);
  }
  controls();
  $(curva ? "curva-fullscreen-test" : "prime-fullscreen-test").focus();
}
function saveCurvaTest() {
  if (!primeTest?.curva || busy) return;
  const session = primeTest,
    epoch = editEpoch,
    index = session.index,
    display = $("curva-test-threshold").valueAsNumber;
  const feedback = (message) => {
    if (primeTest === session) text("prime-test-status", message);
  };
  runAfterInline(async () => {
    if (primeTest !== session || epoch !== editEpoch) return;
    try {
      if (last?.game) throw Error("游戏运行中，请先退出游戏再保存灵敏度");
      // A disabled zone keeps its sentinel; only persist the RAM state.
      const off = curvaZoneOff(index);
      if (!off && (!Number.isInteger(display) || display < 1 || display > 999))
        throw Error("请输入 1～999 的整数灵敏度。");
      const threshold = off ? config.threshold[index] : M.thresholdRaw(display);
      if (!off && M.thresholdDisplay(config.threshold[index]) !== display) {
        const next = structuredClone(config);
        next.threshold[index] = threshold;
        const before = [...config.threshold];
        const actual = await api.call("action", "apply", next);
        if (epoch !== editEpoch) return;
        config = structuredClone(actual);
        rebaseCurvaAfterEdit(before, actual.threshold);
        draft.threshold[index] = actual.threshold[index];
        otherRamDirty = true;
        renderThresholds();
        refreshSelection();
        renderCurvaTestLevels();
        if (actual.threshold[index] !== threshold)
          throw Error("设备回读阈值与写入值不一致");
      }
      feedback("正在保存到设备 Flash…");
      await saveRp2040();
      if (epoch !== editEpoch) return;
      feedback("已保存到设备 Flash，断电保留。");
    } catch (e) {
      feedback("保存失败 · " + e.message);
      throw e;
    }
  });
}
async function savePrimeParams(epoch) {
  try {
    await api.call("prime-save");
  } catch (error) {
    if (epoch !== editEpoch || !connected) throw error;
    try {
      const actual = await api.call("prime-read");
      if (epoch === editEpoch && connected) {
        adoptPrime(actual);
        if (primeTest) selectPrimeTestZone(primeTest.index);
      }
    } catch (readError) {
      throw Error(`${error.message}；重新读取设备参数失败：${readError.message}`);
    }
    throw error;
  }
  if (epoch !== editEpoch || !connected || !prime || !primeDraft) return false;
  prime.dirty = primeDraft.dirty = false;
  otherRamDirty = false;
  inlineSavePending = false;
  renderPrime();
  return true;
}
function changePrimeTestParams(save) {
  if (primeTest?.curva) return save && saveCurvaTest();
  if (!primeTest || !prime || busy) return;
  const session = primeTest, epoch = editEpoch;
  run(async () => {
    const feedback = (message) => {
      if (primeTest === session) text("prime-test-status", message);
    };
    try {
      const values = ["threshold", "gate", "gain"].map((name) => {
        const input = $("prime-test-" + name);
        if (!Number.isFinite(input.valueAsNumber) || !input.checkValidity())
          throw Error("请输入有效的阈值、死区与增益。");
        return input.valueAsNumber;
      });
      const [threshold, gate, gain] = values;
      const index = session.index, gainTenths = Math.round(gain * 10);
      const changed =
        threshold !== prime.thresholds[index] ||
        gate !== prime.gates[index] ||
        gainTenths !== prime.gains[index];
      if (!save || changed) {
        const zones = [{ index, threshold, gate, gain: gainTenths }];
        feedback("正在应用本区参数…");
        const { actual, bad } = await writePrimeZones(zones, false);
        if (epoch !== editEpoch) return;
        otherRamDirty = true;
        adoptPrime(actual, zones);
        if (primeTest === session && session.index === index) selectPrimeTestZone(index);
        if (bad) throw Error("回读与写入值不一致，请检查本区参数。");
      }
      if (save) {
        feedback("正在保存并校验…");
        if (await savePrimeParams(epoch)) feedback("已保存到触摸板 Flash，回读校验通过。");
      } else {
        feedback("本区参数已即时生效，保存后断电保留。");
      }
    } catch (e) {
      feedback((save ? "保存失败 · " : "应用失败 · ") + e.message);
      if (isPrimeGameFault(e.message)) closePrimeTest();
    }
  });
}
function onPrimeLevels(frame) {
  if (!connected || !caps.has("touch-prime") || !primeStreamWanted) return;
  if (!Array.isArray(frame?.levels) || frame.levels.length !== 34) return;
  const wasFresh = !!primeLevels && Date.now() - primeReceived < 500;
  primeLevels = frame;
  primeReceived = Date.now();
  renderPrimeLevels();
  cabinetEmit?.("telemetry", { active: frame.active, live: touchFrame });
  if (primeTest && !frame.raw) refreshPrimeTestRaw(primeTest);
  if (meter.active && prime) {
    const aDown = !!frame.active?.slice(0, 8).some(Boolean);
    onMeterTouchFrame(aDown, performance.now());
  }
  if (fieldCheckActive()) fieldCheckFromPrime(frame);
  if (!wasFresh) renderDeck();
}
function renderPrimeLevels() {
  const fresh = !!primeLevels && Date.now() - primeReceived < 500;
  renderPrimeTestLevels(fresh);
  text(
    "stat-link",
    fresh ? "实时流" : primeStreamWanted ? "等待实时流" : "实时流已暂停",
  );
  document.querySelectorAll("#topology .sensor").forEach((el, i) => {
    el.classList.toggle("touch-on", fresh && !!primeLevels.active?.[i]);
    const v = fresh ? primeLevels.levels[i] : null;
    text("sensor-intensity-" + i, v ?? "—");
    text("delta-" + i, v ?? "—");
    $("strength-" + i).value = v ?? 0;
  });
  // PRIME has no Raw/Baseline here: those fields stay hidden, never a fake 0.
  touchFrame = fresh
    ? {
        level: [...primeLevels.levels],
        active: Array.from({ length: 34 }, (_, i) => !!primeLevels.active?.[i]),
      }
    : null;
  renderTouchStats();
}
// §6.2 overview statistics for the selected (else strongest) zone. Curva:
// Raw + Baseline + trigger; PRIME: Shaped Level + trigger + 34-bit bitmask.
function renderTouchStats() {
  const f = touchFrame,
    zone = M.focusZone(touchSelection, f?.level);
  text("stats-zone", zone === null ? "点选分区" : names[zone]);
  const at = (list) => (f && zone !== null && list?.[zone] != null ? String(list[zone]) : "—");
  text("stats-raw", at(f?.raw));
  text("stats-baseline", at(f?.baseline));
  text("stats-level", at(f?.level));
  text(
    "stats-trigger",
    !f
      ? "—"
      : (zone === null ? "" : f.active[zone] ? "本区已触发 · " : "本区未触发 · ") +
          `共 ${f.active.filter(Boolean).length} 区`,
  );
  text("stats-mask", f ? M.triggerMask(f.active) : "—");
  renderZoneStateNote(zone);
}

// ---------- ZoneOptimiser (PRIME) & Auto-Calibrate (Curva) ----------
const OPT_POLL_MS = 40,
  OPT_STUCK_RELEASE_MS = 3000,
  OPT_MOCK_WAIT_MS = 240,
  OPT_MOCK_RELEASE_MS = 320,
  OPT_CURVA_FRAME_TIMEOUT_MS = 1200;
let curvaFrameWaiter = null;
const optNow = () =>
  typeof performance !== "undefined" ? performance.now() : Date.now();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const simulate = (kind, data) => {
  if (api.kind === "mock") api.hint(kind, data);
};
function cancelCurvaFrameWaiter(err) {
  if (!curvaFrameWaiter) return;
  const w = curvaFrameWaiter;
  curvaFrameWaiter = null;
  w.reject(err);
}
function waitNextCurvaFrame(run, timeoutMs = OPT_CURVA_FRAME_TIMEOUT_MS) {
  optimiserAlive(run);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      if (curvaFrameWaiter?.timer === timer) curvaFrameWaiter = null;
      reject(Error("PSoC 实时触摸帧中断，请检查连接后重试"));
    }, timeoutMs);
    curvaFrameWaiter = {
      timer,
      resolve(s) {
        clearTimeout(timer);
        resolve(s);
      },
      reject(err) {
        clearTimeout(timer);
        reject(err);
      },
    };
  }).then((s) => {
    optimiserAlive(run);
    if (!connected || !caps.has("touch-curva") || !config)
      throw Error("Curva 设备已断开");
    if (
      !s?.psocOnline ||
      !Array.isArray(s.raw) ||
      s.raw.length !== 34 ||
      (typeof s.age === "number" && s.age > 500)
    )
      throw Error("PSoC 触摸帧未在线，自动校准已停止");
    if (s.game) throw Error("检测到游戏正在运行，自动校准已停止");
    return s;
  });
}
function setOptLive(mode, message, holdPct = 0, holdText = "") {
  const box = $("opt-live");
  box.hidden = !mode;
  if (!mode) return;
  box.className = "opt-live is-" + mode;
  text("opt-feedback", message);
  $("opt-hold").value = Math.max(0, Math.min(100, Math.round(holdPct)));
  text("opt-hold-label", holdText);
}
function setOptApplyLocked(locked) {
  $("opt-apply").disabled = locked;
  $("opt-start").disabled = locked;
  $("opt-cancel").disabled = locked;
}
function requirePrimeOptimiserReady() {
  if (!connected || !primeDraft) throw Error("请先连接 PRIME 触摸板");
  if (primeCooldownTimer !== null) {
    const remaining = $("prime-cooldown-seconds").textContent;
    throw Error(`触摸板禁触保护中，请移开双手，剩余 ${remaining} 秒`);
  }
  if (last?.game) throw Error("游戏运行中，请先退出游戏再优化");
}
function setPrimeOptimiserStep(step) {
  for (const item of $("opt-v9-steps").children) {
    const active = item.dataset.step === step;
    if (active) item.setAttribute("aria-current", "step");
    else item.removeAttribute("aria-current");
    item.style.fontWeight = active ? "bold" : "";
    item.style.opacity = active || !step ? "" : "0.65";
  }
}
function resetPrimeOptimiserSettings() {
  const preset = P.DEFAULT_AUTO_TUNE_PRESET;
  for (const group of Object.keys(P.GROUP_RANGES)) {
    const fixed = preset.fixedGains[group];
    $("opt-gain-on-" + group).checked = fixed.enabled;
    $("opt-gain-" + group).value = (fixed.gain / 10).toFixed(1);
    $("opt-margin-" + group).value = preset.marginPctByGroup[group];
  }
  $("opt-edge-recheck").checked = preset.edgeRecheck;
  $("opt-edge-margin").value = preset.edgeMarginPct;
  text("opt-v9-summary", "V9 默认预设 · 可直接开始");
}
function readPrimeOptimiserSettings() {
  const value = (id, label) => {
    const input = $(id);
    if (!Number.isFinite(input.valueAsNumber) || !input.checkValidity()) {
      $("opt-v9-settings").open = true;
      input.reportValidity();
      throw Error(`${label}应为 ${input.min} 至 ${input.max}，步进 ${input.step}`);
    }
    return input.valueAsNumber;
  };
  const groups = Object.fromEntries(
    Object.keys(P.GROUP_RANGES).map((group) => [
      group,
      {
        fixedGain: $("opt-gain-on-" + group).checked
          ? Math.round(value("opt-gain-" + group, `${group} 区固定增益`) * 10)
          : undefined,
        marginPct: value("opt-margin-" + group, `${group} 区阈值余量`),
      },
    ]),
  );
  const edge = $("opt-edge-recheck").checked;
  return { groups, edge, edgeMargin: edge ? value("opt-edge-margin", "二次余量") : null };
}
function openOptimiser(mode = "prime") {
  cancelPresetDrag();
  const isCurva = mode === "curva";
  if (isCurva) {
    if (!connected || !caps.has("touch-curva") || !config || !draft)
      throw Error("请先连接 Curva 控制器");
    if (!last?.psocOnline || Date.now() - received > 1000)
      throw Error("PSoC 触摸帧未在线，请先检查触摸连接");
    if (last.game) throw Error("游戏运行中，请先退出游戏再进行自动校准");
    if (JSON.stringify(draft) !== JSON.stringify(config))
      throw Error("还有未应用的参数修改，请先应用或从设备读取");
  } else {
    requirePrimeOptimiserReady();
    if (primeChanges().length)
      throw Error("还有未应用的 PRIME 参数修改，请先应用或从设备读取");
  }
  const zones =
    isCurva && selected.size
      ? [...selected].sort((a, b) => a - b)
      : Array.from({ length: 34 }, (_, i) => i);
  optimiser = {
    mode,
    baseThresholds: isCurva ? [...config.threshold] : null,
    quickZones: isCurva ? zones : null,
    zones,
    results: new Map(),
    cancelled: false,
    running: false,
    applying: false,
    releasing: false,
    skip: false,
    skipRelease: false,
  };
  if (!isCurva) updatePrimeStream(); // raw sampling (0x47) never overlaps the 0x46 stream
  $("opt-v9-steps").hidden = isCurva;
  $("opt-v9-settings").hidden = isCurva;
  if (!isCurva) {
    $("opt-v9-settings").open = false;
    $("opt-v9-settings").oninput = () => text("opt-v9-summary", "使用自定义设置");
    $("opt-v9-reset").onclick = resetPrimeOptimiserSettings;
    $("opt-gain-restore").disabled = false;
    $("opt-gain-restore").onclick = () => {
      const gains = P.medianFixedGainsFromParams(prime.gains);
      for (const group of Object.keys(P.GROUP_RANGES))
        $("opt-gain-" + group).value = (gains[group] / 10).toFixed(1);
      text("opt-v9-summary", "已填入设备当前增益中位数");
    };
    resetPrimeOptimiserSettings();
    setPrimeOptimiserStep("idle");
  }
  text("opt-badge", isCurva ? "Curva 自校准" : "ZoneOptimiser");
  text("opt-title", isCurva ? "一键自动校准 (Curva)" : "一键自动优化 (PRIME)");
  text(
    "opt-zone",
    zones.length === 34 ? "全部 34 区" : zones.length + " 个分区",
  );
  text(
    "opt-step",
    isCurva
      ? "选择 L1 快校或 L2 全校，开始前请双手离开面板。"
      : `先 ${P.OPT_IDLE_SECONDS} 秒静置测噪，再按 A1 至 E8 的顺序采集中心；开启边缘复测时，再采集 A/B 区边缘半轮。`,
  );
  setOptLive(null);
  setOptApplyLocked(false);
  $("opt-profiles").hidden = true;
  $("opt-progress").value = 0;
  $("opt-results").hidden = true;
  $("opt-apply").hidden = true;
  $("opt-skip").hidden = true;
  $("opt-skip").disabled = false;
  text("opt-skip", "跳过此区");
  $("opt-start").hidden = false;
  text("opt-start", "开始");
  text("opt-cancel", "取消");
  showToolDialog($("prime-optimiser"));
  controls();
}
function stopOptimiser({ force = false, resumeStream = true } = {}) {
  if (!optimiser) return;
  if (optimiser.applying && !force) return;
  optimiser.cancelled = true;
  optimiser = null;
  cancelCurvaFrameWaiter(
    Object.assign(Error("已取消自动校准"), { cancelled: true }),
  );
  simulate("press", null);
  simulate("curva-cal", false);
  setOptLive(null);
  setOptApplyLocked(false);
  $("opt-profiles").hidden = true;
  $("opt-skip").disabled = false;
  text("opt-skip", "跳过此区");
  touchSelection = null;
  refreshSelection();
  if ($("prime-optimiser").open) $("prime-optimiser").close();
  if (resumeStream) updatePrimeStream();
}
function optimiserAlive(run) {
  if (optimiser !== run || run.cancelled)
    throw Object.assign(Error("已取消自动优化"), { cancelled: true });
}
async function readRaw(run) {
  optimiserAlive(run);
  const value = await api.call("prime-raw");
  optimiserAlive(run);
  if (!Array.isArray(value?.raw) || value.raw.length !== 34)
    throw Error("PRIME 原始数据无效");
  return value.raw;
}
async function runOptimiser() {
  const run = optimiser;
  if (!run || run.running || run.verified) return;
  if (run.mode === "curva") return runCurvaOptimiser(run);
  requirePrimeOptimiserReady();
  const { groups, edge, edgeMargin } = readPrimeOptimiserSettings();
  run.running = true;
  run.releasing = false;
  run.skip = false;
  run.skipRelease = false;
  run.results = new Map();
  simulate("press", null);
  $("opt-start").hidden = true;
  $("opt-apply").hidden = true;
  $("opt-results").hidden = true;
  $("opt-profiles").hidden = true;
  $("opt-skip").hidden = true;
  $("opt-skip").disabled = false;
  text("opt-skip", "跳过此区");
  setOptLive(null);
  setPrimeOptimiserStep("idle");
  $("opt-v9-settings").open = false;
  $("opt-v9-settings").inert = true;
  $("opt-gain-restore").disabled = true;
  try {
    await collectPrimeOptimiser(run, groups, edge, edgeMargin);
  } finally {
    if (optimiser === run) {
      $("opt-v9-settings").inert = false;
      $("opt-gain-restore").disabled = false;
    }
  }
}
async function collectPrimeOptimiser(run, groups, edge, edgeMargin) {
  const gateMax = P.gateMax(prime.fw);
  const idle = Array.from({ length: 34 }, () => []),
    idleMs = P.OPT_IDLE_SECONDS * 1000,
    t0 = optNow();
  text("opt-step", "静置测噪中：请不要触摸面板…");
  do {
    (await readRaw(run)).forEach((v, i) => idle[i].push(v));
    const elapsed = optNow() - t0;
    $("opt-progress").value = Math.min(30, (elapsed / idleMs) * 30);
    text(
      "opt-zone",
      `测噪 ${(Math.max(0, idleMs - elapsed) / 1000).toFixed(1)} s`,
    );
    if (elapsed < idleMs) await sleep(OPT_POLL_MS);
  } while (optNow() - t0 < idleMs);
  const idleMaxes = idle.map((arr) => Math.max(...arr)),
    onLevels = idleMaxes.map((v) => v + P.OPT_PRESS_MARGIN);
  const pressWindows = [];
  const totalPresses = run.zones.length + (edge ? P.EDGE_RECHECK_ZONES.length : 0);
  let completed = 0;
  setPrimeOptimiserStep("center");
  for (const z of run.zones) {
    const { fixedGain, marginPct } = groups[P.zoneGroup(z)];
    const { result, raws } = await collectPrimePress(
      run, z, idleMaxes, onLevels[z], false, ++completed, totalPresses,
      (press) => {
        if (press.length < P.OPT_MIN_PRESS_SAMPLES) return null;
        const solved = P.solveZoneV9(idle[z], press, { fixedGain, marginPct, gateMax });
        return solved?.reachable && solved.threshold > solved.info.idleOut ? solved : null;
      },
    );
    run.results.set(z, result);
    pressWindows.push({ z, raws });
  }
  if (edge) {
    setPrimeOptimiserStep("edge");
    for (const z of P.EDGE_RECHECK_ZONES) {
      const center = run.results.get(z);
      const { result, raws } = await collectPrimePress(
        run, z, idleMaxes, onLevels[z], true, ++completed, totalPresses,
        (press) => {
          if (press.length < P.OPT_MIN_PRESS_SAMPLES) return null;
          const mean = press.reduce(
            (sum, raw) => sum + P.displayLevel(raw, center.gate, center.gain), 0,
          ) / press.length;
          const threshold = Math.max(
            1,
            Math.min(P.applyEdgeRecheck(center.threshold, mean, edgeMargin), Math.ceil(mean) - 1),
          );
          return mean > threshold && threshold > center.info.idleOut
            ? { ...center, threshold, edgeMean: mean }
            : null;
        },
      );
      run.results.set(z, result);
      pressWindows.push({ z, raws });
    }
  }
  optimiserAlive(run);
  setPrimeOptimiserStep("verify");
  text("opt-step", "正在计算串扰护栏…");
  for (const [z, result] of run.results) {
    let sustained = 0;
    for (const window of pressWindows) {
      if (window.z === z) continue;
      const levels = window.raws.map((raw) => P.displayLevel(raw[z], result.gate, result.gain));
      sustained = Math.max(sustained, P.crosstalkSustainedLevel(levels));
    }
    const pressOutput = Math.min(result.info.pressMean, result.edgeMean ?? Infinity);
    const safeLimit = Math.max(
      1,
      Math.floor((Math.trunc(pressOutput) * P.PRESS_SENSITIVITY_PERCENT) / 100),
    );
    result.crosstalkWarning = sustained > safeLimit ? { sustained, safeLimit } : null;
    result.threshold = P.constrainThresholdToCrosstalk(result.threshold, sustained, pressOutput);
  }
  showOptimiserResults(run);
}
async function collectPrimePress(run, z, idleMaxes, onLevel, edge, n, total, solve) {
  optimiserAlive(run);
  touchSelection = z;
  refreshSelection();
  text("opt-zone", `${names[z]} · ${n}/${total}`);
  text(
    "opt-step",
    `请用单指按住 ${names[z]} 的${edge ? "边缘" : "中心"}约 1 秒，达标后松手。` +
      (api.kind === "mock" ? "（模拟预览自动演示中）" : ""),
  );
  run.releasing = false;
  run.skip = false;
  run.skipRelease = false;
  $("opt-skip").hidden = true;
  $("opt-skip").disabled = false;
  text("opt-skip", "跳过此区");
  setOptLive("waiting", `等待按住 ${names[z]}…`, 0, "0.0 / 1.0 s");
  const samples = [];
  let raws = [];
  let zoneStart = optNow(),
    result = null,
    simPressed = false,
    checkedInitial = false,
    needReleaseBeforeHold = false,
    retryReason = "";
  try {
    while (!result) {
      if (
        api.kind === "mock" &&
        !simPressed &&
        !needReleaseBeforeHold &&
        optNow() - zoneStart >= OPT_MOCK_WAIT_MS
      ) {
        simPressed = true;
        simulate("press", z);
      }
      const raw = await readRaw(run),
        t = optNow();
      const frame = P.classifyOptimiserFrame(raw, idleMaxes, z);
      if (!checkedInitial) {
        checkedInitial = true;
        if (raw[z] > onLevel) {
          needReleaseBeforeHold = true;
          retryReason = `检测到 ${names[z]} 处于按压状态，请先松开手再重新按住 ${names[z]} 约 1 秒`;
        }
      }
      if (frame.kind === "wrong") {
        samples.length = 0;
        if (raw[z] <= onLevel) {
          needReleaseBeforeHold = false;
          retryReason = "";
        }
        const wrongName = names[frame.wrongZone];
        setOptLive(
          "wrong",
          frame.reason === "stronger-other"
            ? `按偏了！检测到主要按到了 ${wrongName}，请只按住 ${names[z]}（不计入校准）`
            : `按错了！当前按到的是 ${wrongName}，请松开并按住 ${names[z]}（不计入校准）`,
          0,
          "未计入",
        );
      } else if (frame.kind === "idle") {
        samples.length = 0;
        needReleaseBeforeHold = false;
        retryReason = "";
        setOptLive(
          "waiting",
          `等待按住 ${names[z]}（未按将持续等待，按错不会计入）`,
          0,
          "0.0 / 1.0 s",
        );
      } else if (needReleaseBeforeHold) {
        samples.length = 0;
        setOptLive("wrong", retryReason, 0, "请先松手");
      } else {
        if (
          samples.length &&
          t - samples[samples.length - 1].t > P.OPT_MAX_SAMPLE_GAP_MS
        )
          samples.length = 0;
        samples.push({ t, v: raw[z], raw });
        const hold = P.pressHoldProgress(samples, onLevel);
        const sec = (Math.floor(Math.min(0.99, hold.ratio) * 10) / 10).toFixed(
          1,
        );
        setOptLive(
          "holding",
          `已触发 ${names[z]}，请保持按住…`,
          Math.min(99, hold.ratio * 100),
          `${sec} / 1.0 s`,
        );
        const press = P.pressWindow(samples, onLevel);
        if (press) {
          const candidate = solve(press);
          if (candidate) {
            result = candidate;
            const from = samples[0].t + P.OPT_PRESS_SETTLE_MS;
            raws = samples
              .filter(({ t }) => t >= from && t <= from + P.OPT_PRESS_WINDOW_MS)
              .map(({ raw }) => raw);
            break;
          }
          samples.length = 0;
          needReleaseBeforeHold = true;
          if (simPressed) {
            simPressed = false;
            simulate("press", null);
            zoneStart = optNow();
          }
          retryReason = `本次按压信号余量不足，未计入校准；请松开后稳稳重新按住 ${names[z]} 约 1 秒`;
          setOptLive("wrong", retryReason, 0, "需重按");
        }
      }
      await sleep(OPT_POLL_MS);
    }
    optimiserAlive(run);
    $("opt-progress").value = 30 + (n / total) * 65;
    if (result) {
      run.releasing = true;
      run.skipRelease = false;
      $("opt-skip").disabled = true;
      setOptLive(
        "ok",
        `已采集 ${names[z]}（死区 ${result.gate} / 增益 ${result.gain}），请松开手进入下一区…`,
        100,
        "已达标",
      );
      const releaseStart = optNow();
      while (!run.skipRelease) {
        if (simPressed && optNow() - releaseStart >= OPT_MOCK_RELEASE_MS) {
          simPressed = false;
          simulate("press", null);
        }
        const raw = await readRaw(run);
        if (run.skipRelease || raw[z] <= onLevel) break;
        if (optNow() - releaseStart >= OPT_STUCK_RELEASE_MS) {
          $("opt-skip").hidden = false;
          $("opt-skip").disabled = false;
          text("opt-skip", "继续下一区");
        }
        await sleep(OPT_POLL_MS);
      }
      run.releasing = false;
    }
  } finally {
    if (simPressed) simulate("press", null);
  }
  return { result, raws };
}
async function runCurvaOptimiser(run) {
  const l1 = document.querySelector('input[name="curva-cal-track"]:checked').value === "l1";
  run.curvaTrack = l1 ? "l1" : "l2";
  run.zones = l1 ? run.quickZones : Array.from({ length: 34 }, (_, z) => z);
  run.curvaPlan = null;
  run.running = true;
  run.releasing = false;
  run.skip = false;
  run.skipRelease = false;
  run.results = new Map();
  $("opt-start").hidden = true;
  $("opt-apply").hidden = true;
  $("opt-results").hidden = true;
  $("opt-profiles").hidden = true;
  $("opt-skip").hidden = true;
  $("opt-skip").disabled = false;
  text("opt-skip", "跳过此区");
  setOptLive(null);
  const map = [...config.map];
  const idleFrames = [],
    pressByZone = Array(34).fill(null),
    crosstalkPeaks = Array(34).fill(null);
  const mapRaw = (s) => map.map((ch) => s.raw[ch]);
  const mapBase = (s) =>
    Array.isArray(s.baseline) && s.baseline.length === 34
      ? map.map((ch) => s.baseline[ch])
      : null;
  simulate("press", null);
  simulate("curva-cal", true);
  try {
    if (
      api.kind !== "mock" &&
      run.zones.some((z) => last?.active?.[z])
    ) {
      text("opt-step", "检测到目标分区处于触发状态，请松开双手，稍后自动重置基线…");
      setOptLive("wrong", "检测到目标分区处于触发状态，请先松开双手", 0, "请先松手");
      const waitStart = optNow();
      while (optNow() - waitStart < 1500) {
        const s = await waitNextCurvaFrame(run);
        if (!Array.isArray(s.active) || run.zones.every((z) => !s.active[z]))
          break;
      }
      setOptLive(null);
    }
    text("opt-step", "正在重置硬件基线并静置测噪，请不要触摸面板…");
    if (l1 && curvaItoStatus) {
      for (let seconds = 3; seconds > 0; seconds--) {
        text("opt-zone", `请松手 · ${seconds} 秒后零漂复位`);
        await sleep(1000);
        optimiserAlive(run);
      }
      const result = await api.call("action", "curva-zero-drift", { saveRef: false });
      if (!result?.ok) throw Error("零漂复位未通过，请双手离开面板后重试");
    } else {
      await api.call("action", "calibrate");
    }
    optimiserAlive(run);
    for (let k = 0; k < 2; k++) await waitNextCurvaFrame(run);
    const idle = Array.from({ length: 34 }, () => []),
      idleFwDeltas = Array.from({ length: 34 }, () => []),
      idleMs = l1 ? M.CURVA_CAL_IDLE_SECONDS * 1000 : 10000,
      t0 = optNow();
    // Capture the firmware 300 Hz stream over the same idle window.
    curvaStreamSink = { frames: [], breaks: 0, pendingBreak: false, available: false };
    do {
      const s = await waitNextCurvaFrame(run),
        rawMapped = mapRaw(s),
        baseMapped = mapBase(s);
      idleFrames.push(rawMapped);
      rawMapped.forEach((v, i) => {
        idle[i].push(v);
        if (baseMapped) idleFwDeltas[i].push(Math.max(0, v - baseMapped[i]));
      });
      const elapsed = optNow() - t0;
      $("opt-progress").value = Math.min(25, (elapsed / idleMs) * 25);
      text(
        "opt-zone",
        `测噪 ${(Math.max(0, idleMs - elapsed) / 1000).toFixed(1)} s`,
      );
    } while (optNow() - t0 < idleMs);
    const idleStats = M.curvaIdleStats(idle, idleFwDeltas);
    // Firmware range16 only when the stream covered the whole window without
    // a break (gap / reconnect); otherwise fall back to the snapshot estimate.
    const sink = curvaStreamSink;
    curvaStreamSink = null;
    const fwRange16 =
      sink?.available && !sink.breaks ? M.curvaStreamRange16(sink.frames) : null;
    const healthIdle = M.evaluateCurvaIdle(
      idleFrames,
      run.baseThresholds,
      fwRange16 ? { fwRange16 } : {},
    );
    const unstable = M.curvaIdleUnstableZone(
      idleStats,
      M.CURVA_CAL_MAX_IDLE_NOISE,
      run.zones,
    );
    if (unstable !== null)
      throw Error(
        `静置测噪期间检测到 ${names[unstable]} 信号波动或基线偏移过大（读数 ${M.curvaDeltaDisplay(idleStats.noiseMax[unstable])}），请确保双手完全离开面板后重新开始`,
      );
    for (const [n, z] of run.zones.entries()) {
      optimiserAlive(run);
      if (run.baseThresholds[z] === 65535) {
        run.results.set(z, { failed: "已禁用" });
        continue;
      }
      const onMargin = idleStats.onMargin[z];
      touchSelection = z;
      refreshSelection();
      text("opt-zone", `${names[z]} · ${n + 1}/${run.zones.length}`);
      text(
        "opt-step",
        (l1
          ? `请轻拍 ${names[z]} 3 次，每次拍完松手。`
          : `请轻按 ${names[z]} 约 1 秒，达标后松手。按不到可跳过此区。`) +
          (api.kind === "mock" ? "（模拟预览自动演示中）" : ""),
      );
      run.releasing = false;
      run.skip = false;
      run.skipRelease = false;
      $("opt-skip").hidden = false;
      $("opt-skip").disabled = false;
      text("opt-skip", "跳过此区");
      setOptLive("waiting", `等待按住 ${names[z]}…`, 0, "0.0 / 1.0 s");
      const samples = [],
        taps = [],
        peaks = Array(34).fill(0);
      let tapPeak = 0;
      // Cross-review P1: per-zone capture of the firmware 20 ms windows so a
      // 20~30 ms tap between two snapshots is still segmented and its peak
      // taken from the firmware window (seq-deduped, reset on gap/generation).
      let tapTracker = M.curvaTapStreamCreate(),
        streamUsable = false;
      curvaStreamSink = { frames: [], breaks: 0, pendingBreak: false, available: false };
      let zoneStart = optNow(),
        measured = null,
        simPressed = false,
        checkedInitial = false,
        needReleaseBeforeHold = false,
        baselineDropFrames = 0,
        retryReason = "";
      try {
        while (!measured && !run.skip) {
          if (
            api.kind === "mock" &&
            !simPressed &&
            !needReleaseBeforeHold &&
            optNow() - zoneStart >= OPT_MOCK_WAIT_MS
          ) {
            simPressed = true;
            simulate("press", z);
          }
          const s = await waitNextCurvaFrame(run),
            t = optNow(),
            batch = drainCurvaStreamSink();
          // Stream mode needs valid windows (old firmware / no trusted base →
          // snapshot fallback); any mode switch drops the tap in progress.
          const prevUsable = streamUsable;
          if (!batch.available) streamUsable = false;
          else if (batch.frames.length) streamUsable = batch.frames.some((f) => f.valid);
          if (streamUsable !== prevUsable) {
            tapTracker = M.curvaTapStreamCreate();
            tapPeak = 0;
          }
          if (l1 && simPressed && t - zoneStart >= OPT_MOCK_WAIT_MS + OPT_MOCK_RELEASE_MS) {
            simulate("press", null);
            simPressed = false;
            zoneStart = t;
          }
          if (run.skip) break;
          const rawMapped = mapRaw(s),
            baseMapped = mapBase(s),
            frame = M.classifyCurvaFrame(rawMapped, idleStats, z, {
              fwBaseMapped: baseMapped,
            });
          if (
            frame.kind === "idle" &&
            idleStats.base[z] - rawMapped[z] > onMargin
          ) {
            baselineDropFrames++;
            if (baselineDropFrames >= 8)
              throw Error(
                `检测到静置测噪期间 ${names[z]} 可能被触碰导致基线偏高，请保持双手离开面板后重新开始`,
              );
          } else {
            baselineDropFrames = 0;
          }
          if (!checkedInitial) {
            checkedInitial = true;
            if (frame.targetDelta > onMargin) {
              needReleaseBeforeHold = true;
              retryReason = `检测到 ${names[z]} 处于按压状态，请先松开手再重新按住 ${names[z]} 约 1 秒`;
            }
          }
          if (l1 && streamUsable) {
            // Taps come from the firmware windows; the live snapshot delta
            // only raises the peak of the run it falls in.
            const step = M.curvaTapStreamStep(tapTracker, batch, z, idleStats.onMargin, {
              snapshotDelta:
                frame.kind === "target" && !needReleaseBeforeHold ? frame.targetDelta : 0,
            });
            tapTracker = step.state;
            for (const p of step.taps) if (taps.length < 3) taps.push(p);
            if (taps.length === 3) {
              measured = taps;
              break;
            }
          }
          if (frame.kind === "wrong") {
            samples.length = 0;
            peaks.fill(0);
            tapPeak = 0;
            if (tapTracker.inRun) tapTracker = M.curvaTapStreamCreate();
            if (frame.targetDelta <= onMargin) {
              needReleaseBeforeHold = false;
              retryReason = "";
            }
            const wrongName = names[frame.wrongZone];
            setOptLive(
              "wrong",
              frame.reason === "stronger-other"
                ? `按偏了！检测到主要按到了 ${wrongName}，请只按住 ${names[z]}（不计入校准）`
                : `按错了！当前按到的是 ${wrongName}，请松开并按住 ${names[z]}（不计入校准）`,
              0,
              "未计入",
            );
          } else if (frame.kind === "idle") {
            samples.length = 0;
            peaks.fill(0);
            needReleaseBeforeHold = false;
            retryReason = "";
            if (l1 && !streamUsable && tapPeak) {
              taps.push(tapPeak);
              tapPeak = 0;
              if (taps.length === 3) {
                measured = taps;
                break;
              }
            }
            setOptLive(
              "waiting",
              l1 ? `已记录 ${taps.length} / 3 次轻拍` : `等待轻按 ${names[z]}…`,
              0,
              l1 ? `${taps.length} / 3` : "0.0 / 1.0 s",
            );
          } else if (needReleaseBeforeHold) {
            samples.length = 0;
            setOptLive("wrong", retryReason, 0, "请先松手");
          } else if (l1) {
            if (!streamUsable) tapPeak = Math.max(tapPeak, frame.targetDelta);
          } else {
            if (
              samples.length &&
              t - samples[samples.length - 1].t > M.CURVA_CAL_MAX_SAMPLE_GAP_MS
            ) {
              samples.length = 0;
              peaks.fill(0);
            }
            rawMapped.forEach((raw, i) => {
              const delta = raw - idleStats.base[i];
              peaks[i] = Math.max(peaks[i], baseMapped ? Math.min(delta, raw - baseMapped[i]) : delta);
            });
            // L2 crosstalk peaks: fold in the firmware windows between two
            // held snapshots (never across a stream break or the press edge).
            if (samples.length && streamUsable && !batch.reset) {
              const fw = M.curvaStreamPeaks(batch.frames);
              if (fw) fw.forEach((v, i) => (peaks[i] = Math.max(peaks[i], v)));
            }
            samples.push({ t, v: frame.targetDelta });
            const hold = M.curvaPressHoldProgress(samples, onMargin);
            const sec = (
              Math.floor(Math.min(0.99, hold.ratio) * 10) / 10
            ).toFixed(1);
            setOptLive(
              "holding",
              `已触发 ${names[z]}，请保持按住…`,
              Math.min(99, hold.ratio * 100),
              `${sec} / 1.0 s`,
            );
            const press = M.curvaPressWindow(samples, onMargin);
            if (press) {
              measured = press;
              crosstalkPeaks[z] = peaks;
              break;
            }
          }
        }
        optimiserAlive(run);
        pressByZone[z] = measured;
        if (!measured) run.results.set(z, { failed: "已跳过" });
        $("opt-progress").value = 25 + ((n + 1) / run.zones.length) * 75;
        if (measured && !l1) {
          run.releasing = true;
          run.skipRelease = false;
          $("opt-skip").disabled = true;
          setOptLive(
            "ok",
            `已采集 ${names[z]}，请松开手进入下一区…`,
            100,
            "已达标",
          );
          const releaseStart = optNow();
          while (!run.skipRelease) {
            if (simPressed && optNow() - releaseStart >= OPT_MOCK_RELEASE_MS) {
              simPressed = false;
              simulate("press", null);
            }
            const s = await waitNextCurvaFrame(run);
            if (run.skipRelease) break;
            const rawMapped = mapRaw(s),
              baseMapped = mapBase(s),
              fromIdle = rawMapped[z] - idleStats.base[z],
              fromFw = baseMapped ? rawMapped[z] - baseMapped[z] : fromIdle,
              delta = Math.max(0, Math.min(fromIdle, fromFw));
            if (delta <= onMargin) break;
            if (optNow() - releaseStart >= OPT_STUCK_RELEASE_MS) {
              $("opt-skip").disabled = false;
              text("opt-skip", "继续下一区");
            }
          }
          run.releasing = false;
        }
      } finally {
        if (simPressed) simulate("press", null);
      }
    }
    curvaStreamSink = null;
    optimiserAlive(run);
    run.curvaPlan = l1
      ? M.computeCurvaL1FastPlan(healthIdle, pressByZone, run.baseThresholds)
      : M.computeCurvaL2Plan(healthIdle, pressByZone, crosstalkPeaks);
    curvaLastIdleStats = healthIdle;
    curvaLastArrows = run.curvaPlan.arrows ?? [];
    renderCurvaHealth();
    for (const z of run.zones) {
      const zone = run.curvaPlan.zones[z];
      if (pressByZone[z])
        run.results.set(z, zone.T === null || zone.status === "saturated"
          ? { failed: "空载信号饱和" }
          : zone);
    }
    showOptimiserResults(run);
  } finally {
    curvaStreamSink = null;
    simulate("press", null);
    simulate("curva-cal", false);
  }
}
function renderOptimiserResults(run) {
  const isCurva = run.mode === "curva",
    lines = [];
  let ok = 0;
  for (const z of run.zones) {
    const r = run.results.get(z),
      name = names[z].padEnd(3);
    if (!r || r.failed) {
      lines.push(`${name}  ${r?.failed || "未采集"}`);
      continue;
    }
    ok++;
    if (isCurva) {
      // Weak zones stay silent here (r.weak is ignored on purpose): they
      // are listed only in 高级设置 → ITO 健康 (folded).
      const warning = M.curvaOptimiserWarning(r);
      lines.push(
        // 1..999 scale only: no raw T_on / raw press delta on the Curva page.
        `${name}  灵敏度 ${M.curvaThresholdView(run.baseThresholds[z]).display ?? "—"} → ${M.thresholdDisplay(r.T)}  按压读数 p50 ${M.curvaDeltaDisplay(r.p50) ?? "—"}${warning}`,
      );
    } else {
      lines.push(
        `${name}  阈值 ${prime.thresholds[z]}→${r.threshold}  死区 ${prime.gates[z]}→${r.gate}  增益 ${prime.gains[z]}→${r.gain}  按压 Level ${r.info.pressOut} / 静置 ${r.info.idleOut}`,
      );
      if (r.crosstalkWarning) {
        const { sustained, safeLimit } = r.crosstalkWarning;
        lines.push(`     串扰告警 · p95 ${sustained} 超过保护上限 ${safeLimit}（按压输出的 50%）`);
      }
    }
  }
  text("opt-results", lines.join("\n"));
  return ok;
}
function showOptimiserResults(run) {
  const isCurva = run.mode === "curva";
  setOptLive(null);
  const ok = renderOptimiserResults(run);
  $("opt-results").hidden = false;
  $("opt-skip").hidden = true;
  $("opt-skip").disabled = false;
  text("opt-skip", "跳过此区");
  $("opt-progress").value = 100;
  const warnings = Array.from(run.results.values()).filter((result) => result?.crosstalkWarning).length;
  text("opt-zone", `完成 ${ok}/${run.zones.length}${warnings ? ` · ${warnings} 区串扰告警` : ""}`);
  text(
    "opt-step",
    ok
      ? isCurva
        ? run.curvaTrack === "l2"
          ? "请双手离开面板，再点“应用并保存”写入阈值及 Flash 空载参考。"
          : "确认阈值后，点“应用并保存”写入设备 Flash。"
        : "串扰护栏已计算。确认后点击“应用并保存”，写入 34 区阈值、死区与增益，并校验 Flash 回读。"
      : "没有可用结果；请检查接线与按压后重新开始。",
  );
  $("opt-apply").hidden = !ok;
  $("opt-start").hidden = false;
  text("opt-start", "重新开始");
  run.running = false;
  run.releasing = false;
  touchSelection = null;
  refreshSelection();
}
async function applyOptimiser() {
  const run = optimiser;
  if (!run || run.running || run.applying || run.verified) return;
  if (run.mode === "curva") {
    if (!connected || !caps.has("touch-curva") || !config)
      throw Error("Curva 设备已断开");
    if (last?.game) throw Error("游戏运行中，请先退出游戏再保存校准结果");
    const measuredZones = run.zones.filter(
      (z) => run.results.get(z) && !run.results.get(z).failed,
    );
    if (!measuredZones.length) throw Error("没有可应用的校准结果");
    const hasOtherDirty =
      otherRamDirty || (!inlineSavePending && (last === null || !!last.dirty));
    let save = true;
    if (hasOtherDirty) {
      save = confirmDesktop(
        "参数与映射中有尚未保存的试用修改，是否一并保存到设备 Flash？取消则仅将本次校准灵敏度应用到 RAM。",
      );
    }
    const next = structuredClone(config);
    for (const z of measuredZones) next.threshold[z] = run.curvaPlan.thresholds[z];
    run.applying = true;
    setOptApplyLocked(true);
    setOptLive(null);
    const epoch = editEpoch;
    try {
      const actual = await api.call("action", "apply", next);
      if (epoch !== editEpoch) return;
      fill(actual);
      if (optimiser !== run || run.cancelled) {
        if (save) inlineSavePending = true;
        toast("校准灵敏度已应用到设备 RAM，请点击“保存到设备”以断电保留。");
        return;
      }
      if (save) {
        try {
          await api.call("action", "save");
        } catch (e) {
          if (epoch === editEpoch) inlineSavePending = true;
          const msg = "校准灵敏度已生效，但写入 Flash 失败：" + e.message;
          if (optimiser === run && !run.cancelled)
            setOptLive(
              "wrong",
              msg + "；可再点“应用并保存”重试。",
              0,
              "保存失败",
            );
          throw Error(msg);
        }
        if (epoch !== editEpoch) return;
        otherRamDirty = false;
        inlineSavePending = false;
        if (run.curvaTrack === "l2") {
          try {
            const result = await api.call("action", "curva-zero-drift", { saveRef: true });
            if (epoch !== editEpoch) return;
            if (!result?.ok || !result.savedRef)
              throw Error("请双手离开面板后重试");
          } catch (e) {
            throw Error("阈值已保存，Flash 空载参考保存失败：" + e.message);
          }
          await refreshCurvaIto();
          if (epoch !== editEpoch) return;
        }
      }
      saveCurvaBase(actual.threshold, measuredZones);
      renderPresetBar();
      run.applying = false;
      setOptApplyLocked(false);
      if (optimiser === run && !run.cancelled) stopOptimiser({ force: true });
      toast(
        save
          ? `已保存 ${measuredZones.length} 个分区的 Curva 阈值${run.curvaTrack === "l2" ? "和 Flash 空载参考" : ""}`
          : `已将 ${measuredZones.length} 个分区的校准灵敏度应用到 RAM（保留参数页未保存试用状态）`,
      );
      return;
    } catch (e) {
      if (optimiser === run && !run.cancelled && $("opt-live").hidden)
        setOptLive("wrong", "应用失败：" + e.message, 0, "未保存");
      throw e;
    } finally {
      run.applying = false;
      if (optimiser === run) setOptApplyLocked(false);
    }
  }
  requirePrimeOptimiserReady();
  const zones = run.zones
    .filter((z) => run.results.get(z) && !run.results.get(z).failed)
    .map((z) => ({
      index: z,
      threshold: run.results.get(z).threshold,
      gate: run.results.get(z).gate,
      gain: run.results.get(z).gain,
    }));
  if (zones.length !== 34) throw Error("请先完成全部 34 区优化");
  run.applying = true;
  setOptApplyLocked(true);
  $("opt-v9-settings").inert = true;
  setOptLive("waiting", "正在写入 34 区参数并校验 Flash 回读…");
  const epoch = editEpoch;
  try {
    const { actual, bad } = await writePrimeZones(zones, false);
    if (epoch !== editEpoch) return;
    setPrime(actual);
    if (bad) throw Error("设备 RAM 回读不一致，已停止保存");
    optimiserAlive(run);
    if (!(await savePrimeParams(epoch))) return;
    optimiserAlive(run);
    run.verified = true;
    $("opt-apply").hidden = true;
    $("opt-v9-settings").hidden = true;
    text("opt-zone", "34/34 · 已保存并通过回读校验");
    text("opt-step", "请进入全屏 TEST，检查中心和边缘触发是否符合预期。");
    text("opt-cancel", "关闭");
    text("opt-start", "进入全屏 TEST");
    setOptLive("ok", "Flash 回读校验通过", 100, "已保存");
    toast("已优化并保存 34 个分区的阈值、死区与增益");
  } catch (e) {
    if (optimiser === run && !run.cancelled)
      setOptLive("wrong", "应用失败：" + e.message, 0, "未保存");
    throw e;
  } finally {
    run.applying = false;
    if (optimiser === run) setOptApplyLocked(false);
  }
}

// ---------- PRIME advanced drawer (second click to open) ----------
function closePrimeAdvanced() {
  $("prime-advanced-warning").hidden = true;
  $("prime-advanced-body").hidden = true;
  primeAdvanced = null;
  text("prime-advanced-open", "展开");
  controls();
}
function togglePrimeAdvanced() {
  if (!$("prime-advanced-body").hidden) closePrimeAdvanced();
  else $("prime-advanced-warning").hidden = !$("prime-advanced-warning").hidden;
}
async function openPrimeAdvanced() {
  $("prime-advanced-warning").hidden = true;
  $("prime-advanced-body").hidden = false;
  text("prime-advanced-open", "收起");
  primeAdvanced = null;
  renderAdvanced();
  if (!primeDraft) return;
  const epoch = editEpoch,
    value = await api.call("prime-advanced-read");
  if (epoch === editEpoch) {
    primeAdvanced = value;
    renderAdvanced();
  }
}
function renderAdvanced() {
  const a = primeAdvanced,
    f = P.features(prime?.fw);
  const set = (id, v) => ($(id).value = v ?? "");
  text(
    "prime-advanced-fw",
    !prime
      ? "连接 PRIME 触摸板后读取。"
      : `PRIME 固件 ${prime.fw} · 死区上限 ${f.gateMax} · 单区滤波${f.zoneFilter ? "可用" : "需 4.20+"} · ACC LUT ${f.accLut ? "可用" : "需 4.28+"}`,
  );
  set("prime-rate", a?.reportRateHz);
  set("prime-filter", a?.filterShift);
  $("prime-adaptive").checked = !!a?.adaptive;
  for (let i = 0; i < 34; i++) {
    set("prime-zf-" + i, a?.zoneFilter?.[i]);
    set("prime-acc-lo-" + i, a?.accLut?.[i]?.[0]);
    set("prime-acc-hi-" + i, a?.accLut?.[i]?.[1]);
  }
  for (let i = 0; i < 8; i++) {
    set("prime-ad-" + i, a?.aDelay?.[i]);
    $("prime-ad-" + i).placeholder = a && a.aDelay?.[i] === null ? "未知" : "—";
  }
  $("prime-baseline").checked = !!a?.baseline?.enabled;
  set("prime-baseline-step", a?.baseline?.step);
  set("prime-idle-div", a?.baseTune?.idleDiv);
  set("prime-touch-div", a?.baseTune?.touchDiv);
  set("prime-quiet", a?.baseTune?.quietPct);
  $("prime-agc").checked = !!a?.agc;
  set("prime-recipe", a?.recipe);
  advancedShown = a ? advancedForm() : null;
  controls();
}
function intOf(id, label) {
  const el = $(id),
    v = Number(el.value);
  if (el.value === "" || !Number.isInteger(v)) throw Error(label + "应为整数");
  return v;
}
// Advanced drawer: device key → label, its inputs and the value to write.
const zoneIds = (prefix, count) => Array.from({ length: count }, (_, i) => prefix + i);
const ADVANCED_FIELDS = {
  reportRateHz: {
    label: "报点率上限",
    ids: ["prime-rate"],
    value: () => intOf("prime-rate", "报点率"),
  },
  filterShift: {
    label: "全局滤波",
    ids: ["prime-filter"],
    value: () => Number($("prime-filter").value),
  },
  adaptive: {
    label: "自适应滤波",
    ids: ["prime-adaptive"],
    value: () => $("prime-adaptive").checked,
  },
  zoneFilter: {
    label: "单区滤波",
    ids: zoneIds("prime-zf-", 34),
    value: () => zoneIds("prime-zf-", 34).map((id) => Number($(id).value)),
  },
  aDelay: {
    label: "A 区延迟",
    ids: zoneIds("prime-ad-", 8),
    // Blank = unknown / not written (0x5B may report only 7 of 8 values).
    value: () =>
      zoneIds("prime-ad-", 8).map((id, i) =>
        $(id).value === "" ? null : intOf(id, "A" + (i + 1) + " 延迟"),
      ),
  },
  baseline: {
    label: "基线动态追踪",
    ids: ["prime-baseline", "prime-baseline-step"],
    value: () => ({
      enabled: $("prime-baseline").checked,
      step: intOf("prime-baseline-step", "基线步进"),
    }),
  },
  baseTune: {
    label: "基线调节",
    ids: ["prime-idle-div", "prime-touch-div", "prime-quiet"],
    value: () => ({
      idleDiv: intOf("prime-idle-div", "空闲除数"),
      touchDiv: intOf("prime-touch-div", "触摸除数"),
      quietPct: intOf("prime-quiet", "静默比例"),
    }),
  },
  agc: { label: "硬件 AGC", ids: ["prime-agc"], value: () => $("prime-agc").checked },
  recipe: {
    label: "触摸芯片灵敏度",
    ids: ["prime-recipe"],
    value: () => Number($("prime-recipe").value),
  },
  accLut: {
    label: "ACC LUT",
    ids: [...zoneIds("prime-acc-lo-", 34), ...zoneIds("prime-acc-hi-", 34)],
    value: () =>
      Array.from({ length: 34 }, (_, i) => [
        intOf("prime-acc-lo-" + i, names[i] + " ACC lo"),
        intOf("prime-acc-hi-" + i, names[i] + " ACC hi"),
      ]),
  },
};
const advancedEntries = (...keys) => keys.map((key) => [key, ADVANCED_FIELDS[key].value()]);
// Raw input values per key, so an unreadable field compares equal to itself.
function advancedForm() {
  return Object.fromEntries(
    Object.entries(ADVANCED_FIELDS).map(([key, { ids }]) => [
      key,
      ids.map((id) => ($(id).type === "checkbox" ? $(id).checked : $(id).value)).join(","),
    ]),
  );
}
// Keys edited in the open drawer but not applied yet.
function advancedDrafts() {
  if (!primeAdvanced || !advancedShown) return [];
  const form = advancedForm();
  return Object.keys(form).filter((key) => form[key] !== advancedShown[key]);
}
// Validates every entry before writing any of them.
async function applyAdvanced(entries) {
  if (!primeAdvanced || !prime || !primeDraft)
    throw Error("请先读取 PRIME 高级参数");
  const epoch = editEpoch;
  for (const [key, value] of entries) P.validateAdvanced(key, value, prime.fw);
  for (const [key, value] of entries) {
    const next = await api.call("prime-advanced-apply", { key, value });
    if (epoch !== editEpoch || !connected || !prime || !primeDraft) return;
    primeAdvanced = next;
    prime.dirty = primeDraft.dirty = true;
    primeRamFields.add(ADVANCED_FIELDS[key].label);
    otherRamDirty = true;
  }
  if (epoch !== editEpoch || !connected) return;
  renderAdvanced();
  renderPrime();
  toast("已写入触摸板 RAM；在“参数与映射”点“保存到设备”后断电保留。");
}

// ---------- PRIME firmware (.bin) with MD5 + SHA-256 whitelist (§5.5) ----------
function resetPrimeFirmware() {
  primeImage = null;
  primeFlashing = false;
  $("prime-fw-detail").hidden = true;
  $("prime-fw-verdict").hidden = true;
  $("prime-fw-progress").hidden = true;
}
function showPrimeVerdict(message, ok) {
  $("prime-fw-verdict").hidden = false;
  $("prime-fw-verdict").classList.toggle("ok", ok === true);
  $("prime-fw-verdict").classList.toggle("error", ok === false);
  text("prime-fw-verdict", message);
}
async function choosePrimeFirmware() {
  resetPrimeFirmware();
  const file = await api.call("prime-firmware-choose");
  if (!file) return;
  // Online manifest first (host fetches the official endpoint with a short
  // timeout); the compiled-in whitelist is always the fallback.
  const manifests = [];
  let note = "";
  try {
    manifests.push(P.validateManifest(await api.call("prime-manifest-fetch")));
  } catch (e) {
    note = "（在线清单不可用：" + e.message + "，已使用内置白名单）";
  }
  manifests.push(P.BUILTIN_MANIFEST);
  const verdict = P.verifyFirmware(file, manifests);
  primeImage = { ...file, ...verdict };
  $("prime-fw-detail").hidden = false;
  text(
    "prime-fw-detail",
    `${file.name}\n${file.size} 字节\nMD5     ${file.md5}\nSHA-256 ${file.sha256}`,
  );
  if (!verdict.ok) {
    showPrimeVerdict(`${verdict.message}（${verdict.reason}）`, false);
    throw Error(verdict.message);
  }
  const source = manifests.find((m) => m.releases.includes(verdict.release));
  showPrimeVerdict(
    `校验通过：PrimeTouch ${verdict.release.version}（内部 ${verdict.release.internalVer ?? "—"}）· 依据${source === P.BUILTIN_MANIFEST ? "内置离线白名单" : "在线清单"}${note}`,
    true,
  );
}
function confirmPrimeFlash() {
  const dialog = $("prime-flash-confirm");
  text(
    "prime-flash-summary",
    `${primeImage.name}\nPrimeTouch ${primeImage.release.version} · ${primeImage.size} 字节\nMD5 ${primeImage.md5}\n\n流程：进入 Bootloader → 校验 BL 标记 0x77 → 擦除 → 分块写入 → 累加和校验 → 回到正常模式。`,
  );
  $("prime-flash-ack").checked = false;
  $("prime-flash-go").disabled = true;
  dialog.returnValue = "";
  showCabinetDialog(dialog);
  return new Promise((resolve) =>
    dialog.addEventListener(
      "close",
      () => resolve(dialog.returnValue === "go"),
      { once: true },
    ),
  );
}
async function flashPrime() {
  if (!primeImage?.ok) throw Error(P.FIRMWARE_BLOCKED);
  if (!(await confirmPrimeFlash())) return;
  const image = primeImage;
  if (!image?.ok) throw Error(P.FIRMWARE_BLOCKED);
  primeFlashing = true;
  updatePrimeStream();
  $("prime-fw-progress").hidden = false;
  $("prime-fw-progress").value = 0;
  showPrimeVerdict("正在写入…请勿拔线或断电", null);
  try {
    // The host re-hashes the very bytes it will write and refuses on mismatch.
    await api.call("prime-firmware-flash", {
      token: image.token,
      size: image.size,
      md5: image.md5,
      sha256: image.sha256,
    });
  } catch (e) {
    primeFlashing = false;
    showPrimeVerdict("写入未开始：" + e.message, false);
    throw e;
  }
}
function onPrimeFlashProgress(p) {
  if (!p) return;
  const labels = {
    isp: "进入 Bootloader",
    erase: "擦除",
    write: "写入",
    verify: "校验",
    reboot: "重启",
  };
  $("prime-fw-progress").hidden = false;
  if (Number.isFinite(p.percent)) $("prime-fw-progress").value = p.percent;
  if (p.stage === "done") {
    primeFlashing = false;
    if (connected && caps.has("touch-prime"))
      startPrimeCooldown(p.coolDownSec ?? 10, "刷机重启");
    primeImage = null;
    showPrimeVerdict("固件写入完成，触摸板已回到正常模式。", true);
    toast("PRIME 固件写入完成");
    if (connected && caps.has("touch-prime"))
      loadPrime().catch((e) => toast(e.message, true));
  } else if (p.stage === "error") {
    primeFlashing = false;
    showPrimeVerdict("写入失败：" + (p.message || "未知错误"), false);
    toast("PRIME 固件写入失败：" + (p.message || "未知错误"), true);
  } else
    showPrimeVerdict(
      `${labels[p.stage] || p.stage}… ${Math.round(p.percent ?? 0)}%`,
      null,
    );
  controls();
}

// ---------- RP2040 UF2 target (embedded ArcDeckFwMeta, §4.5) ----------
function renderUpdateTarget() {
  const kind = Caps.UF2_KIND[backend];
  text(
    "update-target",
    kind === 1
      ? "Curva 主控 · RP2040-Zero · target_kind 1"
      : kind === 2
        ? "Prime Zero Keys · RP2040-Zero · target_kind 2"
        : "ArcDeck RP2040-Zero · 2 MB Flash",
  );
  text(
    "update-rule",
    kind
      ? `只接受内嵌自识别 target_kind = ${kind}（${kind === 1 ? "CURVA_RP2040_MAIN" : "PRIME_RP2040_KEYS"}）的 UF2；其他硬件的固件会被直接拒绝，不提供强制写入。`
      : "选择 ArcDeck UF2：固件内嵌自识别信息，只接受与当前硬件一致的目标，进入 BOOTSEL 后选择启动盘写入。",
  );
}
function resetFirmwareImage(message = "") {
  imageReady = false;
  imageKind = null;
  text("target-version", "尚未选择");
  $("firmware-detail").hidden = !message;
  $("firmware-detail").classList.toggle("error", !!message);
  text("firmware-detail", message);
}

// ---------- Online update ----------
const updateStateLabels = {
  idle: "尚未检查",
  checking: "正在检查",
  latest: "已是最新",
  available: "有新版本",
  offline: "更新服务器离线",
  error: "检查失败",
};
const localUpdateReasons = {
  offline: "无法连接更新服务器，已展开本地更新。",
  timeout: "等待已达 60 秒，可先使用本地固件文件。",
  error: "本次检查失败，可使用本地固件文件。",
  "no-offer": "签名清单暂无此设备的固件，可使用本地文件。",
};

function onlineUpdateSupported() {
  return api.capabilities?.onlineUpdate === true || api.kind === "mock";
}
function currentFirmwareUpdate() {
  const target = connected ? M.firmwareTarget(backend) : null;
  const version = target ? connInfo?.version : null;
  const view = M.firmwareView(onlineUpdate.result?.firmware[target?.target], version);
  return { target, version, view };
}
function updateChannel(firmware) {
  if (api.kind !== "pending" && !onlineUpdateSupported())
    return { phase: "local", reason: "unsupported", showLocal: true };
  return M.updateChannelState({
    phase: onlineUpdate.phase,
    startedAt: onlineUpdate.request?.startedAt,
    online: navigator.onLine,
    error: onlineUpdate.error,
    manualLocal: onlineUpdate.manualLocal || imageReady,
    hasOffers: !firmware.target || !!firmware.view.latest,
  });
}
function skippedStudioVersion() {
  if (onlineUpdate.result?.drill) return onlineUpdate.drillSkip;
  try {
    return localStorage.getItem(M.UPDATE_SKIP_KEY);
  } catch {
    return null;
  }
}
function setUpdateState(id, state, label) {
  $(id).dataset.state = state;
  if (label !== undefined) text(id, label);
}
function renderUpdateNotes(id, release, empty) {
  const list = $(id);
  const lines = release?.changelog.length ? release.changelog : [empty];
  if (
    list.children.length === lines.length &&
    lines.every((line, i) => list.children[i].textContent === line)
  ) return;
  list.replaceChildren(
    ...lines.map((line) => Object.assign(document.createElement("li"), { textContent: line })),
  );
}
function renderUpdateStages(id, stages, job) {
  const list = $(id);
  if (!list.childElementCount) {
    for (const { label } of stages) {
      const item = document.createElement("li");
      const track = document.createElement("progress");
      track.max = 100;
      track.setAttribute("aria-label", label);
      item.append(document.createElement("span"), track);
      list.append(item);
    }
  }
  M.updateJobStages(stages, job).forEach(({ label, status, percent }, i) => {
    const item = list.children[i];
    item.dataset.state = status;
    if (status === "active" || status === "failed") item.setAttribute("aria-current", "step");
    else item.removeAttribute("aria-current");
    item.firstElementChild.textContent =
      status === "active" ? `${label} ${percent}%` : status === "failed" ? `${label}失败` : label;
    item.lastElementChild.value = percent;
  });
}
function updateJobMessage(job, stages) {
  if (!job) return "";
  const label = stages.find((stage) => stage.id === job.stage)?.label;
  if (job.state === "running") return label ? `正在${label}…` : "正在启动更新…";
  if (job.state === "done") return job.message || "更新完成";
  return job.message || "更新失败";
}
function firmwareUpdateReady(firmware) {
  return (
    onlineUpdate.phase === "ready" &&
    navigator.onLine !== false &&
    !!firmware.target &&
    !!connInfo?.serial &&
    !!M.parseVersion(firmware.version)
  );
}
function updateActionsBlocked() {
  return busy || primeFlashing || !!onlineUpdate.active;
}
function updateCoolingDown() {
  return Date.now() < onlineUpdate.refreshAfter;
}
function sameFirmwareDevice(task) {
  return connInfo?.serial === task.serial && backend === task.backend;
}
function renderOnlineUpdate() {
  const firmware = currentFirmwareUpdate(),
    channel = updateChannel(firmware),
    studio = onlineUpdate.result?.studio,
    active = onlineUpdate.active,
    blocked = updateActionsBlocked(),
    pending = !!onlineUpdate.request,
    canRetryCheck = onlineUpdateSupported() && !blocked && !updateCoolingDown() &&
      (!pending || channel.reason === "timeout") && !onlineUpdate.reconnectQueued,
    hasStudioOffer = onlineUpdate.phase === "ready" && navigator.onLine !== false && studio?.hasUpdate,
    badgeState = channel.reason === "offline" ? "offline" :
      onlineUpdate.phase === "failed" ? "error" :
      pending ? "checking" :
      hasStudioOffer ? "available" :
      onlineUpdate.phase === "ready" ? "latest" : "idle",
    studioVersion = studio?.current || M.STUDIO_VERSION,
    notice = M.studioNotice(hasStudioOffer ? studio : null, skippedStudioVersion());
  setUpdateState("update-badge", badgeState);
  text("update-badge-text", M.versionBadge(studioVersion));
  $("update-badge").dataset.dot = String(notice.dot);
  $("update-badge").title = `ArcDeck Studio ${studioVersion} · ${updateStateLabels[badgeState]}`;
  $("update-badge").setAttribute("aria-label", $("update-badge").title + "，查看更新");
  $("update-refresh").disabled = !canRetryCheck || pending;
  $("update-refresh").dataset.state = pending ? "checking" : "idle";
  $("update-refresh").title = pending ? "正在检查更新" : updateCoolingDown() ? "请稍候再检查更新" : "检查更新";
  $("update-refresh").setAttribute("aria-label", $("update-refresh").title);
  if (!notice.notify || active) hideUpdateBanner();
  document.querySelectorAll("nav button").forEach((button) => (button.disabled = !!active));
  /* DEV_PREVIEW_START */
  $("dev-update-drill").disabled = api.kind !== "mock" || blocked || pending;
  /* DEV_PREVIEW_END */

  setUpdateState("studio-update-state", badgeState, updateStateLabels[badgeState]);
  text("studio-update-current", studioVersion);
  text("studio-update-latest", badgeState === "latest" || hasStudioOffer ? studio.latest : "—");
  text("studio-update-meta", [
    M.formatBytes(hasStudioOffer ? studio.offer.bytes : null),
    notice.skipped ? "已跳过此版本" : "",
    // 发布异常 (same version, different SHA-256) is never offered.
    onlineUpdate.phase === "ready" && studio?.identity === "conflict" ? studio.notice : "",
    onlineUpdate.error?.message,
    channel.reason === "unsupported" ? "当前宿主未提供在线更新。" : "",
  ].filter(Boolean).join(" · "));
  renderUpdateNotes("studio-update-changelog", hasStudioOffer ? studio.offer : null, "暂无更新日志");
  const studioJob = onlineUpdate.studio?.job;
  $("studio-update-drill").hidden = !(studioJob?.drill || onlineUpdate.result?.drill);
  $("studio-update-stages").hidden = !studioJob;
  renderUpdateStages("studio-update-stages", M.STUDIO_JOB_STAGES, studioJob);
  text("studio-update-status", updateJobMessage(studioJob, M.STUDIO_JOB_STAGES));
  $("studio-update-start").disabled = blocked || !hasStudioOffer;
  $("studio-update-close").disabled = active?.kind === "studio";
  text("studio-update-close", hasStudioOffer ? "稍后更新" : "关闭");

  const task = onlineUpdate.firmware;
  const fwJob = task && (active === task || !connected || sameFirmwareDevice(task)) ? task.job : null;
  const { target, version, view } = firmware;
  const firmwareReady = firmwareUpdateReady(firmware);
  const showJob = !!fwJob && (active === task || fwJob.state === "failed");
  $("fw-online-card").dataset.phase = channel.phase;
  text("fw-online-device", target?.label || (active === task ? task?.label : null) || "未连接");
  $("fw-online-drill").hidden = !(fwJob?.drill || onlineUpdate.result?.drill);
  $("fw-online-note").hidden = !target?.note;
  text("fw-online-note", target?.note || "");
  $("fw-online-skeleton").hidden = channel.phase !== "skeleton" || showJob;
  $("fw-online-connecting").hidden = channel.phase !== "connecting" || showJob;
  $("fw-online-early-local").hidden = !channel.showEarlyExit;
  text("fw-online-countdown", `${channel.remaining} s`);
  $("fw-online-offline").hidden = !channel.canReconnect || showJob;
  text("fw-online-offline-text", localUpdateReasons[channel.reason] || "");
  $("fw-online-body").hidden = channel.phase !== "online" && !showJob;
  const fwPrefix = target?.target === "curva-zero"
    ? "Curva "
    : target?.target === "prime-keys"
      ? "Prime Keys "
      : "";
  const fmtFwVer = (v) => {
    if (!v) return null;
    const s = String(v).trim();
    return fwPrefix + (s.startsWith("v") ? s : "v" + s);
  };
  const fmtCheckedAt = (val) => {
    if (!val) return "";
    const d = new Date(val);
    if (Number.isNaN(d.getTime())) return "检查于 " + String(val);
    const pad = (n) => String(n).padStart(2, "0");
    return `检查于 ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  };
  const curVer = version || (active === task ? task?.version : null);
  text("fw-online-current", fmtFwVer(curVer) || "未连接");
  text("fw-online-latest", view.latest ? fmtFwVer(view.latest.version) : "—");
  setUpdateState("fw-online-state", view.state, !target ? "请连接 RP2040 设备" : {
    update: "有新固件",
    latest: "已是最新",
    newer: "当前版本较新",
    unknown: "无法识别当前版本",
    none: "暂无适用固件",
    // Same version, different SHA-256: flashing stays blocked (state ≠ update).
    conflict: "发布异常 · 已禁止刷写",
  }[view.state]);
  text("fw-online-checked", fmtCheckedAt(onlineUpdate.result?.checkedAt));
  renderUpdateNotes("fw-online-changelog", view.latest, "暂无更新日志");
  renderUpdateStages("fw-online-stages", M.FIRMWARE_JOB_STAGES, fwJob);
  text("fw-online-status", updateJobMessage(fwJob, M.FIRMWARE_JOB_STAGES));
  $("fw-online-history").disabled = blocked || !firmwareReady || !view.history.length;
  $("fw-online-flash").disabled = blocked || !firmwareReady || !!last?.game || view.state !== "update";
  $("fw-online-retry").hidden = fwJob?.state !== "failed";
  $("fw-online-retry").disabled = blocked || !firmwareReady || !!last?.game ||
    !task || !sameFirmwareDevice(task) ||
    !view.history.some((entry) => entry.version === task.release.version && !entry.blocked);
  text("fw-online-retry", fwJob?.drill ? "重试本步" : "重试更新");
  $("fw-local-section").hidden = !channel.showLocal || !Caps.visible("uf2 idle", caps);
  text("fw-local-reason", localUpdateReasons[channel.reason] ||
    (channel.reason === "unsupported" ? "当前宿主仅支持本地更新。" : "使用本地 UF2 固件文件。"));
  for (const id of ["fw-local-reconnect", "fw-online-reconnect"]) {
    $(id).disabled = !canRetryCheck;
    text(id, onlineUpdate.reconnectQueued ? "等待本次检查结束…" : "重新连接");
  }
  $("fw-local-reconnect").hidden = !onlineUpdateSupported() || onlineUpdate.manualLocal && !channel.canReconnect;
  if (active) {
    for (const id of ["choose-firmware", "enter-boot", "install-firmware"])
      $(id).disabled = true;
  }
  const confirmation = onlineUpdate.confirmation;
  $("fw-confirm-go").disabled = blocked || !validFirmwareConfirmation(confirmation, firmware);
  $("fw-confirm-export").disabled = blocked || !confirmation || !sameFirmwareDevice(confirmation) ||
    (backend === "prime-combo" ? !primeDraft : !draft);
  $("fw-confirm-cancel").disabled = active?.kind === "firmware";
}

function hideUpdateBanner() {
  clearTimeout(onlineUpdate.bannerTimer);
  onlineUpdate.bannerTimer = null;
  $("update-banner").hidden = true;
}
function resumeUpdateBanner() {
  const banner = $("update-banner");
  if (banner.hidden || onlineUpdate.bannerTimer !== null || banner.matches(":hover, :focus-within")) return;
  onlineUpdate.bannerStarted = performance.now();
  onlineUpdate.bannerTimer = setTimeout(hideUpdateBanner, onlineUpdate.bannerRemaining);
}
function pauseUpdateBanner() {
  if (onlineUpdate.bannerTimer === null) return;
  clearTimeout(onlineUpdate.bannerTimer);
  onlineUpdate.bannerTimer = null;
  onlineUpdate.bannerRemaining = Math.max(0,
    onlineUpdate.bannerRemaining - (performance.now() - onlineUpdate.bannerStarted));
}
function showUpdateBanner() {
  const studio = onlineUpdate.result.studio;
  if (!M.studioNotice(studio, skippedStudioVersion()).notify ||
      onlineUpdate.announced === studio.latest || navigator.onLine === false) return;
  onlineUpdate.announced = studio.latest;
  text("update-banner-version", "v" + studio.latest);
  text("update-banner-summary", studio.offer.changelog[0] || "");
  $("update-banner-skip").hidden = studio.offer.forced;
  onlineUpdate.bannerRemaining = M.UPDATE_BANNER_MS;
  $("update-banner").hidden = false;
  resumeUpdateBanner();
}
function skipStudioUpdate() {
  const { studio, drill } = onlineUpdate.result || {};
  if (!studio?.hasUpdate || studio.offer.forced) return;
  if (drill) onlineUpdate.drillSkip = studio.latest;
  else {
    try {
      localStorage.setItem(M.UPDATE_SKIP_KEY, studio.latest);
    } catch {
      return toast("无法保存跳过设置", true);
    }
  }
  renderOnlineUpdate();
}
async function checkOnlineUpdate({ manual = false } = {}) {
  if (!onlineUpdateSupported() || onlineUpdate.active || primeFlashing) return;
  if (manual && (busy || updateCoolingDown())) return;
  if (onlineUpdate.request) {
    if (manual && updateChannel(currentFirmwareUpdate()).reason === "timeout") {
      onlineUpdate.reconnectQueued = true;
      renderOnlineUpdate();
    }
    return;
  }
  if (navigator.onLine === false) {
    renderOnlineUpdate();
    if (manual) toast("当前网络离线，可使用本地固件文件", true);
    return;
  }
  const request = { startedAt: Date.now() };
  onlineUpdate.request = request;
  if (manual) onlineUpdate.refreshAfter = request.startedAt + M.UPDATE_REFRESH_COOLDOWN_MS;
  onlineUpdate.phase = "checking";
  onlineUpdate.error = null;
  $("fw-history-drawer").close();
  $("fw-flash-confirm").close();
  renderOnlineUpdate();
  const timer = setInterval(() => {
    if (onlineUpdate.request === request) renderOnlineUpdate();
  }, 1000);
  try {
    const result = await api.call("update-check", manual);
    if (onlineUpdate.request !== request) return;
    if (result?.ok === false || ["offline", "error"].includes(result?.status)) {
      throw Object.assign(Error(result.error?.message || result.error || "无法连接更新服务器"), {
        code: result.error?.code || result.status,
      });
    }
    onlineUpdate.result = M.normalizeUpdateCheck(result);
    onlineUpdate.phase = "ready";
    showUpdateBanner();
    if (manual) toast(onlineUpdate.result.studio.hasUpdate ? "发现新版 ArcDeck Studio" : "更新检查完成");
  } catch (error) {
    if (onlineUpdate.request !== request) return;
    onlineUpdate.error = error;
    onlineUpdate.phase = "failed";
    if (manual) toast(M.isNetworkError(error) ? "无法连接更新服务器，请检查网络" : error.message, true);
  } finally {
    clearInterval(timer);
    if (onlineUpdate.request === request) {
      onlineUpdate.request = null;
      const queued = onlineUpdate.reconnectQueued;
      onlineUpdate.reconnectQueued = false;
      renderOnlineUpdate();
      if (queued) void checkOnlineUpdate({ manual: true });
      else if (updateCoolingDown()) setTimeout(renderOnlineUpdate, onlineUpdate.refreshAfter - Date.now());
    }
  }
}

function openStudioUpdate() {
  hideUpdateBanner();
  renderOnlineUpdate();
  if (!$("studio-update-dialog").open) showCabinetDialog($("studio-update-dialog"));
}
function openFirmwareHistory() {
  if ($("fw-online-history").disabled) return;
  const { view, version, target } = currentFirmwareUpdate();
  const list = $("fw-history-list");
  text("fw-history-device", `${target.label} · 当前 v${version}`);
  list.replaceChildren(...view.history.map((release) => {
    const item = document.createElement("li");
    const heading = document.createElement("strong");
    const detail = document.createElement("p");
    detail.className = "hint";
    heading.textContent = `v${release.version}`;
    const tags = release.tags.map((tag) => {
      const pill = document.createElement("span");
      pill.className = "pill";
      pill.dataset.state = tag;
      pill.textContent = {
        conflict: "⚠ 发布异常",
        recommended: "★ 推荐",
        current: "● 当前",
        history: "历史",
      }[tag];
      return pill;
    });
    detail.textContent = [release.blocked || release.changelog.join(" · "), M.formatBytes(release.bytes)]
      .filter(Boolean).join(" · ");
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = release.current ? "当前版本" : release.downgrade ? "选择降级" : "选择更新";
    button.disabled = release.current || !!release.blocked || !!last?.game;
    button.addEventListener("click", () => openFirmwareConfirmation(release.offerId));
    const title = document.createElement("div");
    title.className = "fw-history-version";
    title.append(heading, ...tags);
    item.append(title, detail, button);
    return item;
  }));
  $("fw-online-history").setAttribute("aria-expanded", "true");
  $("fw-history-drawer").showModal();
}
function openFirmwareConfirmation(offerId) {
  const firmware = currentFirmwareUpdate();
  if (updateActionsBlocked() || !firmwareUpdateReady(firmware) || last?.game) return;
  const { target, version, view } = firmware;
  const check = M.firmwareFlashCheck(view, offerId, { acknowledged: true });
  if (!check.ok || check.entry.current) return;
  const release = check.entry;
  onlineUpdate.confirmation = { release, serial: connInfo.serial, backend, version, epoch: editEpoch };
  $("fw-flash-confirm").dataset.mode = check.downgrade ? "downgrade" : "update";
  text("fw-confirm-title", check.downgrade ? "确认固件降级" : "在线更新固件");
  text("fw-confirm-version", "v" + release.version);
  text("fw-confirm-summary", `${target.label} · v${version} → v${release.version}`);
  $("fw-confirm-downgrade").hidden = !check.downgrade;
  $("fw-confirm-ack").checked = false;
  text("fw-confirm-ack-text", check.downgrade
    ? "我已了解降级风险，并确认写入期间不会拔线或断电"
    : "我已确认写入期间不会拔线或断电");
  text("fw-confirm-go", check.downgrade ? "确认降级" : "开始更新");
  $("fw-history-drawer").close();
  renderOnlineUpdate();
  showCabinetDialog($("fw-flash-confirm"));
}
function validFirmwareConfirmation(confirmation, firmware) {
  return confirmation && confirmation.epoch === editEpoch && sameFirmwareDevice(confirmation) &&
    firmwareUpdateReady(firmware) && !last?.game &&
    M.firmwareFlashCheck(firmware.view, confirmation.release.offerId, {
      acknowledged: $("fw-confirm-ack").checked,
    }).ok;
}

function renderFirmwareLock(task) {
  const dialog = $("fw-flash-lock");
  const stage = task?.job?.stage;
  if (stage !== "flash" && stage !== "reconnect") {
    dialog.close();
    return;
  }
  $("fw-flash-lock-drill").hidden = !task.job.drill;
  text("fw-flash-lock-text", stage === "reconnect"
    ? "正在重连并验证固件，请保持 USB 连接、供电和 Studio 窗口开启。"
    : "正在写入固件，完成重连验证前请不要拔线、断电或关闭 Studio。");
  renderUpdateStages("fw-flash-lock-stages", M.FIRMWARE_JOB_STAGES, task.job);
  if (!dialog.open) dialog.showModal();
}
function applyUpdateJob(task, event) {
  if (onlineUpdate.active !== task) return;
  task.job = M.normalizeJobStatus(event, task.job);
  if (task.job.state === "running") {
    if (task.kind === "firmware") renderFirmwareLock(task);
    renderOnlineUpdate();
    return;
  }
  clearInterval(task.poll);
  onlineUpdate.active = null;
  document.querySelector(".app-header").inert = false;
  renderFirmwareLock(null);
  toast(task.job.message || (task.job.state === "done" ? "更新完成" : "更新失败"), task.job.state === "failed");
  controls();
  updatePrimeStream();
  updateReaderPolling();
  if (task.kind === "studio" && task.job.drill && task.job.state === "done")
    void checkOnlineUpdate();
}
function onOnlineUpdateEvent(event, result = false) {
  if (!event?.jobId) {
    // Local UF2 verification also emits update-result, without a job ID.
    if (result && event?.message) toast(event.message, !event.ok);
    return;
  }
  const task = onlineUpdate.active;
  if (!task) return;
  if (!task.job.jobId)
    task.early.set(event.jobId, M.normalizeJobStatus(event, task.early.get(event.jobId)));
  else if (event.jobId === task.job.jobId) applyUpdateJob(task, event);
}
async function pollOnlineUpdate(task) {
  if (onlineUpdate.active !== task || task.polling) return;
  task.polling = true;
  const before = task.job;
  try {
    const status = await api.call("update-job-status", before.jobId);
    // A push received during the status request owns the newer view.
    if (task.job === before && status?.jobId === before.jobId) applyUpdateJob(task, status);
  } catch {
    // Keep the lock until the host reports a terminal state.
  } finally {
    task.polling = false;
  }
}
async function startOnlineUpdate(kind, release, device = null, resume = null, policy = "") {
  const task = {
    ...device,
    kind,
    release,
    early: new Map(),
    job: M.normalizeJobStatus({ stage: "download", drill: onlineUpdate.result?.drill }),
  };
  // Stop the live PRIME stream before the update takes ownership of the host.
  updatePrimeStream(true);
  onlineUpdate.active = onlineUpdate[kind] = task;
  document.querySelector(".app-header").inert = true;
  if (kind === "firmware") $("fw-flash-confirm").close();
  updateReaderPolling();
  controls();
  try {
    const args = kind === "studio"
      ? [release.offerId]
      : M.firmwareFlashArgs(release.offerId, device.serial, {
          policy,
          resume: resume?.drill ? resume.jobId : null,
        });
    const reply = await api.call(kind === "studio" ? "studio-update-start" : "firmware-online-flash", ...args);
    if (!reply?.jobId) throw Error("宿主未返回更新任务编号");
    applyUpdateJob(task, task.early.get(reply.jobId) || reply);
    task.early.clear();
    if (onlineUpdate.active === task) {
      task.poll = setInterval(() => void pollOnlineUpdate(task), 1000);
      void pollOnlineUpdate(task);
    }
  } catch (error) {
    applyUpdateJob(task, { state: "failed", code: error.code, message: error.message });
  }
}
function selectFormat() {
  const select = $("config-format");
  const options = [...select.options].filter((o) =>
    Caps.visible(o.dataset.cap, caps),
  );
  if (!options.some((o) => o.value === select.value))
    select.value = options[0]?.value ?? "";
}

// ---------- Two boards on the same role → one-click 2P wizard (§6.4) ----------
function renderRoleBanner() {
  const group = Deck.roleConflicts(inventory)[0];
  $("role-conflict-banner").hidden = !group;
  if (group) {
    const target = 3 - group.role;
    // e.g. two 1P + one 2P: moving either 1P board would just make two 2P.
    const blockers = group.boards.map((b) =>
      Deck.roleSwitchBlocker(inventory, b, target),
    );
    text(
      "role-conflict-title",
      `检测到 ${group.boards.length} 台手台同为 ${group.role}P`,
    );
    text(
      "role-conflict-detail",
      blockers.every(Boolean)
        ? `游戏只能识别其中一台。${blockers[0]}`
        : `游戏只能识别其中一台。拍一下要改为 ${target}P 的手台按键，一键切换并保存。`,
    );
    text("open-role-wizard", `一键切换 ${target}P 向导`);
  }
}
function openRoleWizard() {
  const group = Deck.roleConflicts(inventory)[0];
  if (!group) throw Error("没有检测到角色冲突");
  wizard = {
    role: group.role,
    target: 3 - group.role,
    boards: group.boards,
    pick: null,
    running: false,
    cancelled: false,
    done: false,
  };
  text("role-wizard-target", "→ " + wizard.target + "P");
  text("role-wizard-apply", "改为 " + wizard.target + "P");
  const blocked = group.boards.map((b) =>
    Deck.roleSwitchBlocker(inventory, b, wizard.target),
  );
  text(
    "role-wizard-status",
    blocked.every(Boolean)
      ? blocked[0]
      : "请选择要改角色的手台，或点“拍键识别”。",
  );
  renderWizard();
  $("role-wizard").showModal();
}
function renderWizard() {
  if (!wizard) return;
  const list = $("role-wizard-list");
  list.replaceChildren();
  for (const board of wizard.boards) {
    const item = document.createElement("button");
    item.className = "wizard-item";
    item.setAttribute("role", "option");
    item.setAttribute(
      "aria-selected",
      String(wizard.pick?.serial === board.serial),
    );
    item.disabled = wizard.running || wizard.done;
    item.textContent = `${board.label || board.path} · 序列号 ${board.serial}`;
    item.addEventListener("click", () => {
      wizard.pick = board;
      const blocker = wizardBlocker();
      text(
        "role-wizard-status",
        blocker || `已选择 ${board.path}（序列号 ${board.serial}）。确认后点“改为 ${wizard.target}P”。`,
      );
      renderWizard();
    });
    list.append(item);
  }
  $("role-wizard-apply").disabled =
    wizard.running || wizard.done || !wizard.pick || !!wizardBlocker();
  $("role-wizard-identify").disabled = wizard.running || wizard.done;
}
// Target role already taken (or pinned elsewhere): refuse before writing.
function wizardBlocker() {
  return wizard?.pick
    ? Deck.roleSwitchBlocker(inventory, wizard.pick, wizard.target)
    : "";
}
async function wizardIdentify() {
  const w = wizard;
  if (!w || w.running) return;
  w.running = true;
  renderWizard();
  try {
    if (connected) await api.call("disconnect");
    const found = await Deck.identifyBoard(api, w.boards, {
      cancelled: () => w.cancelled,
      onProbe: (b) =>
        text(
          "role-wizard-status",
          `正在监听 ${b.path}：请拍一下要改为 ${w.target}P 的那台手台的任意按键…`,
        ),
    });
    if (w.cancelled) return;
    if (found) w.pick = found;
    text(
      "role-wizard-status",
      found
        ? wizardBlocker() ||
            `已识别：${found.path}（序列号 ${found.serial}）。确认后点“改为 ${w.target}P”。`
        : "没有检测到按键。请重试，或直接在列表中点选。",
    );
  } finally {
    w.running = false;
    renderWizard();
  }
}
async function wizardApply() {
  const w = wizard;
  if (!w?.pick || w.running) return;
  w.running = true;
  w.committed = false;
  renderWizard();
  const steps = {
    check: `正在确认 ${w.target}P 没有被其他手台占用或绑定…`,
    write: "正在写入角色并保存到设备…",
    replug: `已保存，等待手台以 ${w.target}P（PID ${w.target === 2 ? "0x52A6" : "0x52A5"}）重新出现；若长时间未出现请重新插拔…`,
    migrate: "正在迁移游戏绑定…",
  };
  const setStatus = (msg) => {
    if (wizard === w) text("role-wizard-status", msg);
  };
  try {
    if (connected) await api.call("disconnect");
    const result = await Deck.switchRole(api, w.pick, w.target, {
      // Once the new role is saved to Flash, closing the wizard must not skip
      // waiting for re-enumeration and migrating p1.ini → p2.ini.
      cancelled: () => !w.committed && w.cancelled,
      onState: (s) => {
        if (s.step === "replug" || s.step === "migrate") w.committed = true;
        if (steps[s.step]) setStatus(steps[s.step]);
      },
    });
    w.done = true;
    const msg = `已切换为 ${w.target}P${result.migrated ? `，游戏绑定已迁移到 p${w.target}.ini` : ""}。重启游戏后生效。`;
    setStatus(msg);
    toast(
      result.migrated
        ? `手台已切换为 ${w.target}P，绑定已迁移到 p${w.target}.ini`
        : `手台已切换为 ${w.target}P`,
    );
  } catch (e) {
    if (!w.cancelled || w.committed) setStatus(e.message);
    throw e;
  } finally {
    w.running = false;
    if (wizard === w) renderWizard();
    await refresh().catch(() => {});
  }
}
function closeRoleWizard() {
  if (wizard) wizard.cancelled = true;
  wizard = null;
}

// ---------- DIY loose parts: PRIME Touch ↔ Prime Keys binding guide ----------
function renderPairing() {
  pairing = Deck.pairingGuide(inventory);
  $("pairing-banner").hidden = !pairing.needed;
  $("pairing-guide").hidden = !pairing.needed;
  text(
    "pairing-banner-detail",
    pairing.needed
      ? pairing.reason + "；每台 Prime Keys 需要与它的 PRIME 触摸板绑定一次。"
      : "",
  );
  text("pairing-reason", pairing.reason || "");
}
async function pairingIdentify() {
  if (!pairing.needed) return;
  if (connected) await api.call("disconnect");
  const found = await Deck.identifyBoard(api, pairing.keys, {
    onProbe: (b) =>
      text(
        "pairing-status",
        `正在监听 ${b.path}：请拍一下要绑定的那台手台的任意按键…`,
      ),
  });
  if (!found) {
    text(
      "pairing-status",
      "没有检测到按键。请重试，或在顶部手动选择管理接口。",
    );
    return;
  }
  await refresh();
  if ([...$("ports").options].some((o) => o.value === found.path))
    $("ports").value = found.path;
  lastBoard = inventory.boards.find((b) => b.path === found.path) || found;
  renderBindingChoices();
  renderDeck();
  text(
    "pairing-status",
    `已选中 ${found.path}（序列号 ${found.serial}）。接着点“摸板识别”并摸一下它的触摸板，或在“高级设置”的“游戏触摸来源”中手动选择，再点“保存游戏绑定”。`,
  );
}
// "摸一下触摸板": serial-less PRIME boards on one hub are told apart by
// streaming each one in turn until the touched board reports a zone.
async function pairingTouch() {
  if (!pairing.needed) return;
  const candidates = pairing.primes.filter((p) => p.path);
  if (!candidates.length) {
    text(
      "pairing-status",
      "当前宿主无法单独打开 PRIME 触摸板；请先只插一块 PRIME 触摸板并刷新。",
    );
    return;
  }
  // The touch board found now belongs to the Keys board selected now.
  const owner = Deck.keysId(selectedBoard());
  if (connected) await api.call("disconnect");
  const failed = [];
  const found = await Deck.identifyTouch(api, candidates, {
    onProbe: (p) =>
      text(
        "pairing-status",
        `正在监听 ${p.port || p.location}：请用手掌摸一下要绑定的那块 PRIME 触摸板…`,
      ),
    onError: (p, e) => failed.push(`${p.port || p.location}：${e.message}`),
  });
  if (found) touchPicks.set(owner, found.location);
  else touchPicks.delete(owner);
  await refresh();
  if (!found) {
    text(
      "pairing-status",
      "没有检测到触摸。请重试，或先只插一块 PRIME 触摸板并刷新。" +
        (failed.length
          ? ` 无法打开：${[...new Set(failed)].join("；")}（已拔出或被游戏占用？）`
          : ""),
    );
    return;
  }
  const picker = $("deck-binding");
  const listed = [...picker.options].some((o) => o.value === found.location);
  if (listed) picker.value = found.location;
  text(
    "pairing-status",
    listed
      ? `已识别触摸板 ${found.port || ""}（${found.location}），并选为“游戏触摸来源”。确认顶部选中的是同一台手台的 Prime Keys 后，点“保存游戏绑定”。`
      : `已识别触摸板 ${found.port || ""}（${found.location}）。请先完成第 1 步选中它所属的 Prime Keys。`,
  );
}
function onConnection(s) {
  if ($("com-confirm").open) $("com-confirm").close("cancel");
  $("fw-history-drawer").close();
  $("fw-flash-confirm").close();
  // P2-04: PRIME params live in board RAM until saved; a drop (USB reset,
  // replug, board reboot) can lose them, so remember and warn on reconnect.
  if (caps.has("touch-prime") && prime)
    primeUnsavedBeforeDrop ||=
      otherRamDirty || inlineSavePending || !!prime.dirty || primeChanges().length > 0;
  closePrimeTest(false);
  clearPrimeCooldown();
  clearTimeout(inlineTimer);
  pendingInline.clear();
  editEpoch++;
  connected = s.connected;
  connectPath = s.path || "";
  backend = Caps.resolveBackend(s);
  connInfo = connected ? s.info || null : null;
  connCaps =
    connected && s.capabilities && typeof s.capabilities === "object"
      ? { ...s.capabilities }
      : {};
  curvaStreamState = null;
  curvaOptical = null;
  $("curva-optical-ready").checked = false;
  $("curva-optical-channel").value = "1";
  currentCom = null;
  recomputeCaps(false);
  resetReader();
  document.body.dataset.backend = backend;
  text("backend-badge", connected ? Caps.LABELS[backend] : "未连接");
  comEpoch++;
  psocLinkReady = false;
  psocActiveBaud = null;
  psocLinkNote = "";
  // Drop every piece of state that belongs to the other hardware family.
  config = draft = null;
  savedConfig = savedPrime = advancedShown = null;
  primeRamFields.clear();
  document
    .querySelectorAll("#topology .sensor.is-disabled, tr.zone-off")
    .forEach((el) => el.classList.remove("is-disabled", "zone-off"));
  prime = primeDraft = primeAdvanced = null;
  primeImage = null;
  resetPresetDrag({ clearLast: true });
  pendingPrime.clear();
  clearTimeout(primeInlineTimer);
  otherRamDirty = false;
  inlineSavePending = false;
  if (!comAdapting) comStatusPinned = false;
  primeStreamWanted = primeStreaming = false;
  primeLevels = null;
  primeReceived = 0;
  primeStreamFailed = 0;
  touchFrame = null;
  if (optimiser) stopOptimiser({ force: true });
  stopLatencyMeter(true);
  rpDelay = null;
  primeTouchDelayMs = 0;
  primeTouchDelaySupported = false;
  primeTouchDelayUniform = true;
  primeTouchDelayDirty = false;
  curvaTouchDelayDirty = false;
  resetCurvaIto();
  refreshCurvaIto();
  buttonDelayDirty = false;
  delaySyncEpoch++;
  for (let i = 0; i < 34; i++)
    $("strength-" + i).max = caps.has("touch-prime") ? 255 : 999;
  closePrimeAdvanced();
  resetPrimeFirmware();
  if (imageKind && Caps.UF2_KIND[backend] !== imageKind && backend !== "none")
    resetFirmwareImage();
  selectFormat();
  if (caps.has("psoc-link")) {
    text(
      "firmware-capabilities",
      (s.info.touchModel === 161 ? "触摸：v1.6.1 判定" : "触摸：当前固件") +
        (s.info.ioHid === 1 ? " · 游戏 IO：HID 接口" : ""),
    );
    loadPsocBaud().catch((error) => toast(error.message, true));
  }
  lightingStatus =
    connected && s.info ? { supported: s.info.lightingPolicy === 1 } : null;
  sim = !!s.sim;
  reportedPresence = connected ? M.inputSupportMask(backend, s.info) : null;
  text("input-legend", backend === "curva"
    ? "虚线外圈：主键 · 内圈：触摸 · 区域下方：灵敏度 · 上方：实时强度"
    : "虚线外圈：已识别按键 · 内圈：触摸 · 区域下方：灵敏度 · 上方：实时强度");
  $("presence-mode").querySelector('option[value="manual"]').textContent =
    backend === "curva" ? "手动指定显示的主键" : "手动指定已连接输入";
  text("presence-detail", backend === "curva"
    ? (connCaps.curvaOpticalLab
      ? "光眼需本次先验证。自动模式只隐藏已验证后信号断开的主键。"
      : "当前组合不检测光眼接线，自动模式显示支持的主键。") +
      "手动模式固定主键虚线。6 个功能键始终可改，按下时才亮。"
    : "优先使用设备报告的连接信息；没有报告时，首次按下后识别。");
  observedPresence = 0;
  received = 0;
  last = null;
  rows = [];
  paused = false;
  text("pause-wave", "暂停");
  text("capture-count", "0 / 3000 帧");
  text("stat-frames", "—");
  text("stat-errors", "—");
  listening = null;
  selected.clear();
  touchSelection = null;
  $("connection").className = connected ? "connected" : "";
  text("connection", connected ? "已连接" : "未连接");
  if (connected) {
    if (caps.has("touch-prime")) {
      startPrimeCooldown(10, "设备连接");
      if (primeUnsavedBeforeDrop)
        toast(
          "PRIME 已重新连接：断开前有未保存到触摸板的参数，可能已随重连丢失。请核对参数，必要时重新应用并保存。",
          true,
        );
    }
    primeUnsavedBeforeDrop = false;
    if (s.config) fill(s.config);
    text(
      "device-detail",
      [
        s.info &&
          s.info.serial + " · " + s.info.version + " · " + s.info.bootRole + "P",
        s.prime && "PRIME " + (s.prime.fw ? "固件 " + s.prime.fw : "触摸板"),
      ]
        .filter(Boolean)
        .join(" · "),
    );
    text("current-version", s.info?.version || "无 RP2040");
    text("footer-message", "设备已连接");
    renderUpdateTarget();
    renderPrime();
    if (caps.has("touch-prime")) loadPrime().catch((e) => toast(e.message, true));
    loadDelays().catch(() => {});
  } else {
    text("device-detail", "连接设备。");
    text("current-version", "未连接");
    text("footer-message", "等待连接");
    renderUpdateTarget();
    renderPrime();
    setDelayInputs(0, 0);
    renderDelayStatus();
    clearLive();
    text("diagnostics", "设备已断开");
  }
  renderComTargets();
  renderComProgressDefault();
  refreshSelection();
  renderPresence();
  renderLightingNote();
  renderDelayStatus();
  renderDeck();
  controls();
  if (page === "advanced") draw();
  updateReaderPolling();
  if (comTracked()) refreshCurrentCom().catch(() => {});
  // An open unsaved-changes dialog lists the previous link: rebuild it.
  answerUnsaved("recheck");
  cabinetEmit?.("connection", { connected, backend });
  cabinetEmit?.("capabilities", [...caps]);
}
// Hosts that can adapt Windows ports for this backend (§1.3).
function comTracked() {
  return (
    connected && !sim && (caps.has("serial-curva") || caps.has("com-prime"))
  );
}
// 4th COM slot (contract §4.3): only when com-current reports a live MI_09
// for a ready reader module.
function nfcComReady() {
  return comNfcReadyOf(currentCom);
}
// env.nfcComReady from a com-current / com-preview / com-apply result.
// com-preview / com-apply carry no nfcReady flag: there a planned reader port
// (plan.nfc, only set when the host passed includeNfc) stands in for it.
function comNfcReadyOf(res) {
  const ready = res?.nfcReady ?? typeof res?.plan?.nfc === "string";
  return Boolean(ready && typeof res?.current?.nfc === "string");
}
// Single entry point for COM results: updates the 4th slot ("com-nfc") via
// syncCapabilities and the reader page's COM pill.
function setCurrentCom(value) {
  currentCom = value
    ? { ...value, nfcReady: comNfcReadyOf(value) }
    : null;
  recomputeCaps();
  renderComTargets();
  controls();
}
function recomputeCaps(notify = true) {
  caps = Caps.capabilities(backend, {
    ...api.capabilities,
    nfcComReady: connected && nfcComReady(),
  });
  // Curva firmware older than the PSoC link commands has no rate setting.
  if (backend === "curva" && connInfo?.psocLink !== 1) caps.delete("psoc-link");
  if (notify) cabinetEmit?.("capabilities", [...caps]);
}
// ---- Curva per-zone disable switch (P2-02) ----
function curvaDisableSupport() {
  return M.curvaZoneDisableSupport(connCaps, curvaItoStatus?.mode);
}
function curvaZoneOff(i, source = config) {
  return !!source && M.curvaZoneDisabled(source.threshold?.[i]);
}
// Syncs one disable switch (checked / enabled / old-firmware lock). A zone
// that is already off can always be re-enabled; disabling needs support.
function syncZoneDisableSwitch(input, index, source = config) {
  if (!input) return;
  const valid = Number.isInteger(index) && index >= 0 && index < 34,
    off = valid && curvaZoneOff(index, source),
    support = curvaDisableSupport(),
    locked = !off && !support.allowed;
  input.checked = off;
  input.disabled =
    !valid ||
    !connected ||
    backend !== "curva" ||
    !config ||
    !draft ||
    busy ||
    !!last?.game ||
    locked;
  const wrap = input.closest(".zone-disable-toggle");
  if (wrap) {
    wrap.classList.toggle("is-disabled", input.disabled);
    wrap.classList.toggle("is-on", off);
    wrap.classList.toggle("is-locked", locked);
    wrap.title = locked ? support.hint : "";
  }
}
function renderZoneDisableSwitches() {
  const support = curvaDisableSupport(),
    hint = connected && backend === "curva" && !support.allowed ? support.hint : "";
  for (let i = 0; i < 34; i++)
    syncZoneDisableSwitch($("disable-" + i), i, draft);
  syncZoneDisableSwitch($("stats-disable"), touchSelection);
  $("stats-disable").setAttribute(
    "aria-label",
    Number.isInteger(touchSelection) ? "禁用 " + names[touchSelection] : "禁用该分区（请先点选分区）",
  );
  text("stats-disable-hint", hint);
  if (primeTest?.curva) {
    syncZoneDisableSwitch($("curva-test-disable"), primeTest.index);
    text("curva-test-disable-hint", hint);
  }
}
// Writes 65535 (disable) or the zone's stored base sensitivity (enable) for
// one zone. `save`: overview semantics (apply + Flash, asking first when
// other RAM edits are pending); otherwise RAM only like the batch tools.
async function setCurvaZoneDisabled(index, disabled, { save = false } = {}) {
  if (!connected || !caps.has("touch-curva") || !config || !draft)
    throw Error("请先连接 Curva 手台");
  if (last?.game) throw Error("游戏运行中，请先退出游戏再修改分区");
  const support = curvaDisableSupport();
  if (disabled && !support.allowed) throw Error(support.hint);
  // Re-enabling follows the global level in effect now (e.g. +1 → base − 10),
  // so the candy bar keeps its highlight instead of falling to "自定义".
  const raw = M.curvaZoneToggleRaw(
    getCurvaBase(),
    index,
    disabled,
    disabled ? 0 : curvaCurrentLevel(),
  );
  if (config.threshold[index] === raw) {
    // Already there on the device: only drop a stale draft value.
    draft.threshold[index] = raw;
    renderThresholds();
    return false;
  }
  let doSave = save;
  if (save) {
    const hasOtherDirty =
      otherRamDirty || (!inlineSavePending && (last === null || !!last.dirty));
    if (hasOtherDirty)
      doSave = confirmDesktop(
        "参数与映射中有尚未保存的试用修改，是否一并保存到设备 Flash？取消则仅将本次分区开关应用到 RAM。",
      );
  }
  const epoch = editEpoch,
    next = structuredClone(config);
  next.threshold[index] = raw;
  const actual = await api.call("action", "apply", next);
  if (epoch !== editEpoch || !connected || !draft) return false;
  config = structuredClone(actual);
  draft.threshold[index] = actual.threshold[index];
  renderThresholds();
  refreshSelection();
  if (primeTest?.curva) selectPrimeTestZone(primeTest.index);
  if (actual.threshold[index] !== raw)
    throw Error(
      disabled
        ? `${names[index]} 未能禁用：设备回读不一致，当前固件可能不支持禁用分区，请升级 Curva 固件`
        : `${names[index]} 恢复失败：设备回读与写入值不一致`,
    );
  if (doSave) {
    try {
      await api.call("action", "save");
    } catch (e) {
      if (epoch === editEpoch) inlineSavePending = true;
      throw Error(`分区开关已生效，但写入 Flash 失败：${e.message}`);
    }
    if (epoch !== editEpoch) return false;
    otherRamDirty = false;
    inlineSavePending = false;
  } else {
    otherRamDirty = true;
  }
  const what = disabled
    ? `已禁用 ${names[index]}`
    : `已恢复 ${names[index]}（灵敏度 ${M.thresholdDisplay(raw)}）`;
  toast(doSave ? `${what}并保存` : `${what}；保存后断电保留`);
  return true;
}
async function toggleCurvaZone(index, input, { source = "config", ...options } = {}) {
  const want = input.checked;
  await runAfterInline(() => setCurvaZoneDisabled(index, want, options));
  // Always snap the box to the real state (failure, busy no-op or success).
  input.checked = curvaZoneOff(index, source === "draft" ? draft : config);
  controls();
}
function renderComTargets() {
  const role = backend === "prime-touch-only"
    ? $("com-prime-role").value
    : currentCom?.role || config?.role;
  text("com-role", !connected ? "待连接" : role ? role + "P" : "—");
  for (const [kind, id] of [
    ["touch", "com-touch"],
    ["lighting", "com-lighting"],
    ["management", "com-management"],
    ["nfc", "com-nfc"],
  ])
    text(id, currentCom?.current?.[kind] || "—");
}
function renderComProgressDefault() {
  if (comStatusPinned) return;
  $("com-progress").classList.remove("error");
  const primeReady =
    !!currentCom?.current?.touch &&
    (!caps.has("rp2040") ||
      (!!currentCom?.current?.lighting && !!currentCom?.current?.management));
  text(
    "com-progress",
    !connected
      ? "连接设备后可应用。"
      : sim
        ? "模拟预览模式不修改 Windows 真实端口。"
        : !comAvailable
          ? "当前宿主不支持 Windows 端口适配。"
          : caps.has("com-prime") && !primeReady
            ? "已连接，正在识别 PRIME 与 RP2040 端口（未完整识别时无法适配）。"
            : "已连接，点击“应用适配”可预览全部端口改动。",
  );
}
// After a reset the management port can come back before the lighting / MI_09
// interfaces are enumerated (com-current throws), or MI_09 can show up after
// the firmware already reports a ready reader: retry with bounded backoff on
// the same connection (comEpoch); a new call restarts the schedule.
const COM_RETRY_MS = [500, 1000, 1500];
let comRetryTimer = 0;
async function refreshCurrentCom({ keepStatus = false, probeRetry = 0 } = {}) {
  const epoch = comEpoch;
  clearTimeout(comRetryTimer);
  comRetryTimer = 0;
  const serial = $("device-detail").textContent;
  const retry = () => {
    if (probeRetry >= COM_RETRY_MS.length) return;
    clearTimeout(comRetryTimer);
    comRetryTimer = setTimeout(() => {
      comRetryTimer = 0;
      if (connected && epoch === comEpoch && !comAdapting)
        refreshCurrentCom({ keepStatus: true, probeRetry: probeRetry + 1 }).catch(() => {});
    }, COM_RETRY_MS[probeRetry]);
  };
  let value;
  try {
    value = await api.call("com-current");
  } catch (e) {
    if (connected && epoch === comEpoch) retry();
    throw e;
  }
  if (
    connected &&
    epoch === comEpoch &&
    serial === $("device-detail").textContent
  ) {
    // nfcReady drives the 4th COM slot ("com-nfc", contract §4.3).
    setCurrentCom(value);
    if (!keepStatus) renderComProgressDefault();
    // Firmware still probing PN532, or ready while MI_09 is not listed yet.
    if (!value?.nfcReady && caps.has("nfc")) {
      const nfc = await api.call("action", "nfc-status").catch(() => null);
      if (
        connected &&
        epoch === comEpoch &&
        nfc?.supported &&
        (nfc.module === "probing" || nfc.module === "ready")
      )
        retry();
    }
  }
}
function showComStatus(state) {
  comStatusPinned = true;
  text("com-progress", state.message || "正在适配…");
  $("com-progress").classList.toggle("error", state.ok === false);
  const plan = state.plan;
  if (plan) {
    $("com-details").hidden = false;
    const ports = [
      ["触摸", plan.touch],
      ["灯光", plan.lighting],
      ["管理", plan.management],
      ["读卡器", plan.nfc],
    ].filter(([, port]) => port).map(([label, port]) => `${label} ${port}`);
    const lines = [`${plan.role}P：${ports.join(" / ")}`];
    for (const change of plan.changes)
      lines.push(
        `${change.kind === "conflict" ? "腾出占用" : "本设备"}：${change.label}  ${change.from} → ${change.to}`,
      );
    if (plan.stale?.length)
      lines.push(
        "清理无设备关联的残留编号：" +
          plan.stale.map((n) => "COM" + n).join("、"),
      );
    if (state.error) lines.push(state.error);
    if (state.warnings?.length) lines.push(...state.warnings);
    if (state.backup) lines.push("改号前备份：" + state.backup);
    text("com-log", lines.join("\n"));
  }
  if (state.rebootRecommended || state.restartRequired)
    $("com-restart").hidden = false;
}
function renderLightingNote() {
  text(
    "lighting-support",
    !connected
      ? "未连接"
      : lightingStatus?.supported
        ? "设备已支持"
        : "升级固件",
  );
  text(
    "lighting-note",
    !connected
      ? "设置保存在此电脑；连接支持灯光策略的设备后同步。"
      : !lightingStatus?.supported
        ? "当前固件支持游戏灯控；请升级到 0.1.0-alpha.2 或更新固件，启用休眠与待机灯效。"
        : lightingStatus.error
          ? lightingStatus.error
          : lightingStatus.saved === false
            ? "灯光设置已应用，游戏结束并松开按键后自动保存到设备。"
            : "灯光策略由设备执行；关闭上位机后仍按已保存的设置运行。",
  );
}
// RP2040 management snapshot. Touch fields are only meaningful on Curva (PSoC);
// on Prime Keys they are zero and the overview uses the PRIME stream instead.
function render(s) {
  if (!config) return;
  const curva = caps.has("touch-curva");
  const fresh =
    connected && curva && Date.now() - received < 500 && s.psocOnline;
  if (curva) text("stat-link", !fresh ? "已断开" : s.calibrated ? "已连接" : "已连接 · 待校准");
  text("stat-frames", s.frames);
  text("stat-errors", s.errors + " / " + s.overflow);
  text(
    "keys-status",
    s.dirty
      ? "设备中有未保存的按键或角色参数，保存后断电保留。"
      : "按键参数已保存或正在使用默认值。",
  );
  const mask = activeMask();
  const levels = fresh ? config.map.map((ch) => M.curvaSnapshotDelta(s, ch) === null
    ? null : M.intensity(s.raw[ch], s.baseline[ch])) : [];
  document.querySelectorAll("#topology .sensor").forEach((el, i) => {
    if (curva) el.classList.toggle("touch-on", fresh && s.active[i]);
    el.classList.toggle(
      "button-on",
      connected &&
        Date.now() - received < 500 &&
        i < 8 &&
        !!(mask & (1 << i)) &&
        !!(s.buttons & (1 << i)),
    );
    if (!curva) return;
    text("sensor-intensity-" + i, levels[i] ?? "—");
    text("delta-" + i, levels[i] ?? "—");
    $("strength-" + i).value = levels[i] ?? 0;
  });
  renderPresence();
  if (!curva) return;
  // Zone i reads physical channel map[i]; triggers are already per zone.
  touchFrame = fresh
    ? {
        raw: config.map.map((c) => s.raw[c]),
        baseline: config.map.map((c, i) => levels[i] === null ? null : s.baseline[c]),
        level: levels,
        active: Array.from({ length: 34 }, (_, i) => !!s.active[i]),
      }
    : null;
  renderTouchStats();
  renderCurvaZoneStates();
  text(
    "diagnostics",
    "运行时间      " +
      (s.uptime / 1000).toFixed(1) +
      " s\nPSoC 有效帧   " +
      s.frames +
      "\n接收异常      " +
      s.errors +
      "\nUART 丢字节   " +
      s.overflow +
      "\n数据年龄      " +
      (s.age === 0xffffffff ? "未接收到数据" : s.age + " ms") +
      "\n基线状态      " +
      (s.calibrated ? "已采集" : "尚未采集") +
      "\n游戏会话      " +
      (s.game ? "活动中" : "无活动会话") +
      "\n持久化状态    " +
      (s.dirty ? "主配置未保存" : "主配置已保存 / 默认值") +
      (caps.has("psoc-link") ? " · " + psocDirtyLabel(s) : ""),
  );
  renderPsocLinkStatus();
  text(
    "config-status",
    draft?.map.some((ch, i) => ch !== config.map[i])
      ? "映射草稿尚未应用。请核对全部参数，先应用再保存。"
      : s.dirty ? "主配置中有未保存参数，保存后断电保留。"
        : "主配置已保存或正在使用默认值。",
  );
}
// snapshot.curvaStream (P1-03): dedupe by seq; while a capture sink is open,
// collect new frames and count breaks (gap / reconnect / stream lost).
// P2-01: breaks stay attached to the frame they precede (`gapBefore`), so a
// tap window is cut at the real seq break, not at the start of the batch. A
// break with no frame to carry it (stream lost, empty batch) marks the next
// collected frame.
// Returns the ingest result ({ frames (new, seq-deduped), available }) so the
// 实战体检 can sample the same 20 ms windows.
function ingestCurvaStream(stream) {
  const r = M.curvaStreamIngest(curvaStreamState, stream);
  curvaStreamState = r.state;
  const sink = curvaStreamSink;
  if (!sink) return r;
  const lost = sink.available && !r.available;
  if (r.reset || lost) sink.breaks++;
  if (lost || (r.reset && !r.frames.some((f) => f.gapBefore))) sink.pendingBreak = true;
  sink.available = r.available;
  if (sink.frames.length >= 30000 || !r.frames.length) return r;
  if (sink.pendingBreak) {
    r.frames[0].gapBefore = true;
    sink.pendingBreak = false;
  }
  sink.frames.push(...r.frames);
  return r;
}
// Take the stream frames collected since the last call; `reset` reports a
// break (gap / reconnect / stream lost) in between. A break still pending
// (no frame after it yet) lies after every drained frame → `breakAfter`, so
// a release window queued before the loss is settled, not dropped (P2-01).
// pendingBreak stays set and still marks the next collected frame.
function drainCurvaStreamSink() {
  const sink = curvaStreamSink;
  if (!sink) return { frames: [], reset: false, breakAfter: false, available: false };
  const out = {
    frames: sink.frames.splice(0),
    reset: sink.breaks > 0,
    breakAfter: sink.pendingBreak,
    available: sink.available,
  };
  sink.breaks = 0;
  return out;
}
function snapshot(s) {
  if (!connected) return;
  const gameChanged = !!s.game !== !!last?.game;
  // A rising PSoC receive-error counter = Curva frame error: the whole
  // stream is untrusted for a short window (four-state priority 1).
  if (backend === "curva" && Number.isInteger(s.errors) &&
      Number.isInteger(last?.errors) && s.errors > last.errors)
    curvaFrameFaultAt = Date.now();
  received = Date.now();
  last = s;
  noteSavedConfig(s);
  if (backend === "curva" && connCaps.curvaOpticalLab && Object.hasOwn(s, "curvaOptical")) {
    const wasArmed = !!curvaOptical?.selected;
    curvaOptical = M.curvaOpticalEvidence(curvaOptical, s.curvaOptical);
    if (wasArmed !== !!curvaOptical?.selected) controls();
  }
  // Count distinct physical input bits only on incoming snapshots, never
  // on a UI repaint, touch hit or keyboard binding. Reset on every connection.
  if (Number.isInteger(s.buttons)) observedPresence |= s.buttons & 0x3fff;
  render(s);
  const curvaStreamBatch = backend === "curva" ? ingestCurvaStream(s.curvaStream) : null;
  if (primeTest?.curva) renderCurvaTestLevels();
  renderDeck();
  if (meter.active) {
    const nowMs = performance.now();
    if (caps.has("touch-curva") && Array.isArray(s.active)) {
      const aDown = s.active.slice(0, 8).some(Boolean);
      onMeterTouchFrame(aDown, nowMs);
    }
    onMeterButtonFrame(!!(s.buttons & 0xff), nowMs);
  }
  if (fieldCheckActive()) fieldCheckFromSnapshot(s, curvaStreamBatch);
  if (cabinetEmit) {
    // Do not treat a keys-only HID report as a fresh empty touch frame.
    const frame = { buttons: s.buttons };
    if (backend === "curva" && touchFrame) {
      frame.active = touchFrame.active;
      frame.live = touchFrame;
    }
    cabinetEmit("telemetry", frame);
  }
  if (curvaFrameWaiter) {
    const w = curvaFrameWaiter;
    curvaFrameWaiter = null;
    w.resolve(s);
  }
  // A game session owns the PRIME board: release the 0x46 stream (§5.4).
  if (gameChanged) {
    if (s.game) {
      closePrimeTest();
      if (curvaZd?.timer) $("curva-zero-drift-dialog").close();
    }
    updatePrimeStream();
    controls();
  }
  if (!paused && caps.has("curva-stats")) {
    if (rows.length === 3000) rows.shift();
    rows.push([s.uptime, ...s.raw, ...s.baseline]);
    text("capture-count", rows.length + " / 3000 帧");
  }
  if (page === "advanced" && caps.has("curva-stats")) draw();
}
function ensureInput(id) {
  const el = $(id);
  if (el.value === "" || !el.checkValidity())
    throw Error("请输入 1～999 的整数");
  return Number(el.value);
}
async function applyThresholds(indices, display, restoreRaw = null, preview = false) {
  if (!indices.length) throw Error("请先选择至少一个分区");
  // Disabled zones (65535 on the device or in the draft) are never
  // re-enabled by a batch write; only their own switch restores them.
  const disabledNow = Array.from({ length: 34 }, (_, i) =>
      curvaZoneOff(i, config) || curvaZoneOff(i, draft) ? 65535 : 0,
    ),
    { targets, skipped } = M.curvaBatchThresholdTargets(indices, disabledNow);
  if (!targets.length)
    throw Error("所选分区均已禁用；如需恢复请先在分区开关中取消禁用");
  const epoch = editEpoch,
    // A displayed Curva value can represent several distinct raw thresholds.
    raw = restoreRaw !== null && M.thresholdDisplay(restoreRaw) === display
      ? restoreRaw : M.thresholdRaw(display),
    next = structuredClone(config);
  targets.forEach((i) => (next.threshold[i] = raw));
  const before = [...config.threshold];
  const actual = await api.call("action", "apply", next);
  if (epoch !== editEpoch || !connected || !draft) return;
  config = structuredClone(actual);
  if (!preview) rebaseCurvaAfterEdit(before, actual.threshold);
  otherRamDirty = true;
  targets.forEach((i) => (draft.threshold[i] = actual.threshold[i]));
  renderThresholds();
  refreshSelection();
  if (preview) return;
  toast(
    "已应用到 " +
      targets.length +
      " 个分区" +
      (skipped.length ? `（已跳过 ${skipped.length} 个禁用分区）` : "") +
      "；保存后断电保留。",
  );
}
function currentDraft() {
  const c = structuredClone(draft);
  c.role = Number($("role").value);
  c.psocFormat = Number($("psoc-format").value);
  return c;
}
function showPreferences() {
  $("presence-mode").value = prefs.presenceMode;
  $("presence-inputs").hidden = prefs.presenceMode !== "manual";
  for (let i = 0; i < 14; i++)
    $("presence-" + i).checked = !!(prefs.manualMask & (1 << i));
  $("light-on-connect").checked = prefs.lightOnConnect;
  $("light-color").value = prefs.lightColor;
  $("light-brightness").value = prefs.lightBrightness;
  text("brightness-value", prefs.lightBrightness + "%");
  $("light-timeout").value = prefs.lightIdleMinutes;
  $("light-keep-on").checked = prefs.lightIdleMode !== "sleep";
  if (prefs.lightIdleMode !== "sleep") selectedEffect = prefs.lightIdleMode;
  renderLightChoices();
}
function collectPreferences() {
  let mask = 0;
  for (let i = 0; i < 14; i++) if ($("presence-" + i).checked) mask |= 1 << i;
  return M.validatePreferences({
    presenceMode: $("presence-mode").value,
    manualMask: mask,
    lightOnConnect: $("light-on-connect").checked,
    lightColor: $("light-color").value,
    lightBrightness: Number($("light-brightness").value),
    lightBrightnessScale: 100,
    // Stored minutes outside the listed options leave the select blank.
    lightIdleMinutes: Number($("light-timeout").value) || prefs.lightIdleMinutes,
    lightIdleMode: $("light-keep-on").checked ? selectedEffect : "sleep",
    lightingConfigured: prefs.lightingConfigured,
  });
}
function renderLightChoices() {
  const keep = $("light-keep-on").checked;
  // Never re-enable it inside a hidden capability (e.g. Prime Touch alone).
  $("light-timeout").disabled =
    keep || !!$("light-timeout").closest("[data-cap][hidden]");
  $("sleep-setting").classList.toggle("is-disabled", keep);
  document
    .querySelectorAll("[data-effect]")
    .forEach((b) =>
      b.setAttribute(
        "aria-pressed",
        String(keep && b.dataset.effect === selectedEffect),
      ),
    );
  text(
    "idle-effect-note",
    keep
      ? "待机灯效已启用，不执行关闭游戏后休眠；收到游戏灯控时自动让出控制。"
      : "未启用待机灯效；关闭游戏后按所选时间休眠。",
  );
  $("light-swatch").style.setProperty("--light-color", $("light-color").value);
  text("light-color-text", $("light-color").value.toUpperCase());
}
let pickerHsv = { h: 210, s: 0.66, v: 1 },
  colorPointer = null,
  // The one #color-picker dialog serves the main lighting card ("light") and
  // the card reader lighting card ("reader").
  pickerTarget = "light";
// Last hue per lighting zone: white/grey has no hue of its own, so opening
// the picker must fall back to *this* zone's previous hue, never the other's.
const pickerHueByTarget = { light: 210, reader: 163 };
function setPickerColor(color, preserveHsv = false) {
  if (!preserveHsv)
    pickerHsv = C.fromHex(color, pickerHueByTarget[pickerTarget] ?? pickerHsv.h);
  pickerHueByTarget[pickerTarget] = pickerHsv.h;
  $("color-hex").value = color.toUpperCase();
  for (const [j, key] of ["r", "g", "b"].entries())
    $("color-" + key).value = parseInt(color.slice(1 + 2 * j, 3 + 2 * j), 16);
  $("color-preview").style.setProperty("--light-color", color);
  const hue = `hsl(${pickerHsv.h} 100% 50%)`;
  $("color-plane").style.setProperty("--picker-hue", hue);
  $("color-hue-preview").style.setProperty("--picker-hue", hue);
  $("color-hue").value = pickerHsv.h;
  $("color-cursor").style.left = pickerHsv.s * 100 + "%";
  $("color-cursor").style.top = (1 - pickerHsv.v) * 100 + "%";
  document
    .querySelectorAll("#color-presets button")
    .forEach((b) =>
      b.setAttribute(
        "aria-pressed",
        String(
          b.getAttribute("aria-label").toLowerCase() === color.toLowerCase(),
        ),
      ),
    );
  text("color-error", "");
  // Selection only previews inside the dialog (swatch highlight, plane,
  // preview, HEX); nothing reaches the device until "使用颜色".
}
function updatePickerHsv(values) {
  Object.assign(pickerHsv, values);
  setPickerColor(C.toHex(pickerHsv), true);
}
function pointColor(e) {
  const rect = $("color-plane").getBoundingClientRect();
  updatePickerHsv(
    C.point(
      e.clientX - rect.left,
      e.clientY - rect.top,
      rect.width,
      rect.height,
    ),
  );
}
$("color-plane").addEventListener("pointerdown", (e) => {
  if (e.button !== 0) return;
  e.preventDefault();
  colorPointer = e.pointerId;
  e.currentTarget.focus({ preventScroll: true });
  e.currentTarget.setPointerCapture(e.pointerId);
  pointColor(e);
});
$("color-plane").addEventListener("pointermove", (e) => {
  if (e.pointerId === colorPointer) pointColor(e);
});
$("color-plane").addEventListener("pointerup", (e) => {
  if (e.pointerId !== colorPointer) return;
  pointColor(e);
  colorPointer = null;
  e.currentTarget.releasePointerCapture(e.pointerId);
});
for (const type of ["pointercancel", "lostpointercapture"])
  $("color-plane").addEventListener(type, () => {
    colorPointer = null;
  });
$("color-plane").addEventListener("keydown", (e) => {
  const step = e.shiftKey ? 0.1 : 0.01;
  const moves = {
    ArrowLeft: [-step, 0],
    ArrowRight: [step, 0],
    ArrowUp: [0, step],
    ArrowDown: [0, -step],
  };
  if (!moves[e.key]) return;
  e.preventDefault();
  const [ds, dv] = moves[e.key];
  updatePickerHsv({
    s: Math.max(0, Math.min(1, pickerHsv.s + ds)),
    v: Math.max(0, Math.min(1, pickerHsv.v + dv)),
  });
});
$("color-hue").addEventListener("input", () =>
  updatePickerHsv({ h: Number($("color-hue").value) }),
);
function setPickerTargetColor(target, color) {
  if (!/^#[0-9a-f]{6}$/i.test(color)) return false;
  if (target === "reader") {
    editReaderLight({ color: color.toLowerCase() });
  } else {
    $("light-color").value = color.toLowerCase();
    renderLightChoices();
  }
  return true;
}
function usePickerColor(color) {
  if (!setPickerTargetColor(pickerTarget, color)) {
    text("color-error", "请输入 #RRGGBB 格式的颜色");
    return;
  }
  $("color-picker").close();
}
$("open-color").addEventListener("click", () => {
  pickerTarget = "light";
  setPickerColor($("light-color").value);
  $("color-picker").querySelector("details").open = false;
  showCabinetDialog($("color-picker"));
});
for (const color of [
  "#579bff",
  "#ff8fb8",
  "#7ce3c6",
  "#c3b0ff",
  "#ff5555",
  "#ffe07a",
  "#ffffff",
  "#000000",
]) {
  const b = document.createElement("button");
  b.type = "button";
  b.style.backgroundColor = color;
  b.setAttribute("aria-label", color);
  // Picking a swatch only selects it (highlight, plane cursor, preview, HEX);
  // "使用颜色" applies it and closes the dialog.
  b.addEventListener("click", () => setPickerColor(color));
  $("color-presets").append(b);
}
for (const key of ["r", "g", "b"])
  $("color-" + key).addEventListener("input", () =>
    setPickerColor(
      "#" +
        ["r", "g", "b"]
          .map((k) =>
            Number($("color-" + k).value)
              .toString(16)
              .padStart(2, "0"),
          )
          .join(""),
    ),
  );
$("color-hex").addEventListener("input", () => {
  if (/^#[0-9a-f]{6}$/i.test($("color-hex").value))
    setPickerColor($("color-hex").value);
});
$("color-hex").addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    usePickerColor($("color-hex").value);
  }
});
$("color-confirm").addEventListener("click", () =>
  usePickerColor($("color-hex").value),
);
$("color-cancel").addEventListener("click", () => $("color-picker").close());
$("color-picker").addEventListener("close", () => {
  colorPointer = null;
});
let pickerBackdropDown = false;
function isColorPickerBackdrop(e) {
  if (e.target !== $("color-picker")) return false;
  const r = e.target.getBoundingClientRect();
  return (
    e.clientX < r.left ||
    e.clientX > r.right ||
    e.clientY < r.top ||
    e.clientY > r.bottom
  );
}
$("color-picker").addEventListener("pointerdown", (e) => {
  pickerBackdropDown = isColorPickerBackdrop(e);
});
$("color-picker").addEventListener("click", (e) => {
  const close = pickerBackdropDown && isColorPickerBackdrop(e);
  pickerBackdropDown = false;
  if (close) e.target.close();
});
$("light-keep-on").addEventListener("change", renderLightChoices);
document.querySelectorAll("[data-effect]").forEach((b) =>
  b.addEventListener("click", () => {
    selectedEffect = b.dataset.effect;
    $("light-keep-on").checked = true;
    renderLightChoices();
  }),
);

function draw() {
  const canvas = $("waveform"),
    ctx = canvas.getContext("2d"),
    w = canvas.width,
    h = canvas.height,
    ch = Number($("wave-channel").value);
  ctx.clearRect(0, 0, w, h);
  ctx.font = '13px "DM Mono", "Noto Sans SC", "Microsoft YaHei", sans-serif';
  const points = rows.slice(-500);
  let low = 10000,
    high = 20000;
  if (points.length) {
    low = Math.min(...points.flatMap((r) => [r[1 + ch], r[35 + ch]]));
    high = Math.max(...points.flatMap((r) => [r[1 + ch], r[35 + ch]]));
    const margin = Math.max(100, (high - low) * 0.12);
    low -= margin;
    high += margin;
  }
  const dark = document.documentElement.dataset.theme === "dark",
    cs = getComputedStyle(document.documentElement),
    gridColor = cs.getPropertyValue("--line").trim() || (dark ? "#3b3456" : "#eadfcc"),
    axisColor = cs.getPropertyValue("--muted").trim() || (dark ? "#b7add0" : "#6b6280");
  for (let i = 0; i <= 4; i++) {
    const y = 20 + (i * (h - 50)) / 4;
    ctx.strokeStyle = gridColor;
    ctx.beginPath();
    ctx.moveTo(65, y);
    ctx.lineTo(w - 15, y);
    ctx.stroke();
    ctx.fillStyle = axisColor;
    ctx.fillText(
      Math.round(high - ((high - low) * i) / 4).toString(),
      8,
      y + 4,
    );
  }
  for (const [offset, color] of [
    [35, dark ? "#7ce3c6" : "#218468"],
    [1, dark ? "#7cb4ff" : "#497fca"],
  ]) {
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    points.forEach((r, i) => {
      const x = 65 + (i / Math.max(1, points.length - 1)) * (w - 85),
        y = 20 + ((high - r[offset + ch]) / (high - low)) * (h - 50);
      if (!i) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
  }
  ctx.fillStyle = axisColor;
  ctx.fillText(
    points.length ? `${(points[0][0] / 1000).toFixed(1)} s` : "等待采样",
    65,
    h - 8,
  );
  if (points.length)
    ctx.fillText(`${(points.at(-1)[0] / 1000).toFixed(1)} s`, w - 80, h - 8);
}

function selectedBoard() {
  const port = connectPath || $("ports").value;
  return (
    inventory.boards.find((board) => board.path && board.path === port) ||
    (lastBoard
      ? inventory.boards.find(
          (board) =>
            board.offline &&
            board.serial === lastBoard.serial &&
            board.role === lastBoard.role,
        )
      : null) ||
    (inventory.boards.length === 1 && inventory.boards[0].offline
      ? inventory.boards[0]
      : null)
  );
}
function renderDeck() {
  const board = selectedBoard();
  const primeFamily = connected
    ? backend.startsWith("prime")
    : board?.backend === "prime";
  const curvaFamily = connected
    ? backend === "curva"
    : board?.backend === "psoc";
  text(
    "deck-model",
    primeFamily ? "Prime Zero" : curvaFamily ? "Curva Zero" : "ArcDeck",
  );
  if (!board && !connected) {
    text(
      "deck-status",
      inventory.unavailable
        ? "只读识别暂不可用；可选择 RP2040 管理口。"
        : inventory.boards.length
          ? "请先选择一块 RP2040；多个候选不会自动绑定。"
          : inventory.primes.length
            ? "检测到 PRIME 触摸板，但没有 RP2040 按键板。"
            : "未发现套装设备。",
    );
  } else {
    const recent = !!(connected && received && Date.now() - received < 500);
    const keys =
      connected && !caps.has("keys")
        ? "未连接 Prime Keys"
        : board?.offline
          ? "离线"
          : recent || (board?.live >= 0 && board.live & 1)
            ? "在线"
            : board?.live >= 0
              ? "无输入帧"
              : board || connected
                ? "已发现，未验证输入"
                : "未发现";
    const primeLive = !!primeLevels && Date.now() - primeReceived < 500;
    const touch =
      connected && caps.has("touch-prime")
        ? primeLive
          ? "PRIME 在线（实时流）"
          : "PRIME 已连接"
        : primeFamily
        ? board?.pairNeeded || !board?.primeLocation
          ? "待绑定 PRIME"
          : !board?.primePort
            ? "已绑定的 PRIME 不在原 USB 位置"
            : board.live < 0
              ? `已枚举 ${board.primePort}，等待游戏验证`
              : board.live & 2
                ? "在线"
                : "未收到有效触摸帧"
        : last?.psocOnline && recent && last.age + Date.now() - received <= 100
          ? "在线"
          : recent
            ? "无有效 PSoC 帧"
            : "待连接验证";
    const choice =
      board?.selected === false && !board.offline
        ? " · 此板未选为游戏入口"
        : "";
    text("deck-status", `按键板：${keys} · 触摸：${touch}${choice}`);
  }
  text(
    "binding-status",
    connected
      ? "请先断开管理连接，再保存游戏绑定。"
      : !board?.path
        ? "选择可识别的 RP2040 管理接口。"
        : board.live >= 0
          ? "该角色运行中，请先退出游戏。"
          : board.pinned
            ? board.primeLocation
              ? `保存的 PRIME USB 位置：${board.primeLocation}`
              : "已固定此 RP2040。"
            : "换 USB 位置后需重新确认无序列号的 PRIME 板。",
  );
}
function renderBindingChoices() {
  const picker = $("deck-binding");
  const before = picker.value;
  const board = selectedBoard();
  // Touch picks are kept per Keys serial: switching Keys boards never carries
  // the previous board's PRIME (or its manual choice) over to this one.
  const { owner, pick, touched } = Deck.touchPickFor(touchPicks, board);
  touchPicks = touched;
  picker.replaceChildren(new Option("恢复自动识别", "auto"));
  if (!board?.declaresPrime)
    picker.add(new Option("固定此 RP2040（不绑定 PRIME）", "psoc"));
  for (const prime of inventory.primes) {
    if (!board?.declaresPrime || prime.mode === "bootloader" || !prime.location) continue;
    const sameHub = board?.hub && board.hub === prime.hub;
    const isPick = prime.location === pick;
    picker.add(
      new Option(
        `${prime.port} · PRIME${sameHub ? " · 同一 USB Hub" : ""}${isPick ? " · 刚摸到" : ""} · ${prime.location}`,
        prime.location,
      ),
    );
  }
  picker.value = Deck.bindingValue({
    options: [...picker.options].map((option) => option.value),
    previous: before,
    previousOwner: bindingOwner,
    owner,
    pick,
  });
  bindingOwner = owner;
}
async function refresh() {
  if (refreshing) return refreshPromise;
  refreshing = true;
  const epoch = editEpoch;
  refreshPromise = (async () => {
    try {
      const picker = $("ports");
      const before = connectPath || picker.value;
      const identity = selectedBoard();
      const next = await api.call("inventory");
      if (epoch !== editEpoch) return;
      inventory = { ...next, boards: next?.boards || [], primes: next?.primes || [] };
      const ports = inventory.boards.filter((board) => board.path);
      // PRIME Touch boards the host can open on their own (no Prime Keys).
      const touchOnly = inventory.primes.filter((p) => p.path);
      picker.replaceChildren(
        new Option(
          ports.length || touchOnly.length
            ? "选择管理接口"
            : "未发现 RP2040 管理接口",
          "",
        ),
      );
      for (const port of ports) picker.add(new Option(port.label, port.path));
      for (const p of touchOnly)
        picker.add(
          new Option(`${p.port || "HID"} · PRIME 触摸板（单独连接）`, p.path),
        );
      const same = identity?.serial
        ? ports.filter(
            (port) =>
              port.serial === identity.serial && port.role === identity.role,
          )
        : ports.filter((port) => port.path === before);
      if (same.length === 1) picker.value = same[0].path;
      else if (!identity?.serial) {
        const eligible = ports.filter((port) => port.selected === true);
        if (touchOnly.some((p) => p.path === before)) picker.value = before;
        else if (
          eligible.length === 1 ||
          (inventory.unavailable && ports.length === 1)
        )
          picker.value = (eligible[0] || ports[0]).path;
        else if (!ports.length && touchOnly.length === 1)
          picker.value = touchOnly[0].path;
      }
      lastBoard = ports.find((port) => port.path === picker.value) || lastBoard;
      renderBindingChoices();
      renderRoleBanner();
      renderPairing();
      renderDeck();
      controls();
    } finally {
      refreshing = false;
      refreshPromise = null;
    }
  })();
  return refreshPromise;
}
async function runAfterInline(fn, { flush = true } = {}) {
  if (inlineFlushPromise) await inlineFlushPromise.catch(() => {});
  if (busy || onlineUpdate.active) return;
  if (flush && pendingInline.size) {
    if (!(await flushInline())) return;
    if (pendingInline.size) return;
  }
  if (flush && pendingPrime.size) {
    if (!(await flushPrimeInline())) return;
    if (pendingPrime.size) return;
  }
  return run(fn);
}
function bind(id, fn) {
  $(id).addEventListener("click", () =>
    runAfterInline(fn, { flush: id !== "disconnect" }),
  );
}
makeUI();
// Curva TEST sensitivity (1..999, never raw counts) + "禁用该分区" switch.
const curvaTestThreshold = Object.assign(document.createElement("input"), {
  id: "curva-test-threshold",
  type: "number",
  min: "1",
  max: "999",
  step: "1",
  inputMode: "numeric",
});
const curvaTestThresholdLabel = Object.assign(document.createElement("label"), {
  htmlFor: "curva-test-threshold",
  textContent: "灵敏度",
});
curvaTestThresholdLabel.append(
  Object.assign(document.createElement("small"), { textContent: "1–999" }),
);
const curvaTestDisable = Object.assign(document.createElement("input"), {
  id: "curva-test-disable",
  type: "checkbox",
  className: "zone-disable-check",
  disabled: true,
});
const curvaTestDisableLabel = Object.assign(document.createElement("label"), {
  className: "zone-disable-toggle",
});
curvaTestDisableLabel.append(
  curvaTestDisable,
  Object.assign(document.createElement("span"), { textContent: "禁用该分区" }),
);
const curvaTestThresholdField = Object.assign(document.createElement("div"), {
  id: "curva-test-threshold-field",
  className: "pt-field ct-threshold-field",
  hidden: true,
});
curvaTestThresholdField.append(
  curvaTestThresholdLabel,
  curvaTestThreshold,
  curvaTestDisableLabel,
  Object.assign(document.createElement("small"), {
    id: "curva-test-disable-hint",
    className: "zone-disable-hint",
  }),
);
$("curva-test-panel").after(curvaTestThresholdField);
curvaTestDisable.addEventListener("change", () => {
  if (primeTest?.curva)
    toggleCurvaZone(primeTest.index, curvaTestDisable, { save: true });
});
// Overview "禁用该分区" acts on the clicked zone, so pressing the switch must
// not move focus: a blur of the dial's inline editor clears touchSelection
// before `change` runs. mousedown.preventDefault() covers the checkbox, but a
// click on the label text still runs the label's activation behaviour, which
// focuses the checkbox (blurring the editor). Cancel that and toggle via
// input.click() instead — it fires `change` without moving focus.
function keepFocusOnZoneToggle(label) {
  label.addEventListener("mousedown", (e) => e.preventDefault());
  label.addEventListener("click", (e) => {
    const input = label.querySelector(".zone-disable-check");
    if (!input || e.target === input) return;
    e.preventDefault();
    if (!input.disabled) input.click();
  });
}
keepFocusOnZoneToggle($("stats-disable-field"));
keepFocusOnZoneToggle(curvaTestDisableLabel);
$("stats-disable").addEventListener("change", (e) => {
  if (Number.isInteger(touchSelection))
    toggleCurvaZone(touchSelection, e.target, { save: true });
  else e.target.checked = false;
});
// A selected disabled zone has no focusable editor to blur: a click on blank
// card / page space (not a control, not the stats card with its switch) or
// Enter / Escape with no dialog open clears it. #topology handles its own.
const SELECTION_KEEP =
  "#topology, #touch-stats, button, input, select, textarea, label, a, summary, [role='button'], [tabindex]";
$("page-overview").addEventListener("click", (e) => {
  if (e.target.closest?.(SELECTION_KEEP)) return;
  clearIdleTouchSelection();
});
window.addEventListener("keydown", (e) => {
  if ((e.key !== "Enter" && e.key !== "Escape") || e.defaultPrevented || e.isComposing)
    return;
  if (page !== "overview" || primeTest || document.querySelector("dialog[open]")) return;
  if (!Number.isInteger(touchSelection)) return;
  if (e.target.closest?.("input, select, textarea, button, summary, a, [contenteditable]"))
    return;
  if (clearIdleTouchSelection()) e.preventDefault();
});
let savedPortraitAlign;
try {
  savedPortraitAlign = JSON.parse(localStorage.getItem(PORTRAIT_ALIGN_KEY));
} catch {}
updatePortraitAlign(savedPortraitAlign);
for (const id of Object.keys(portraitAlignVars))
  $(id).addEventListener("input", () => {
    const values = updatePortraitAlign();
    try {
      localStorage.setItem(PORTRAIT_ALIGN_KEY, JSON.stringify(values));
    } catch {}
  });
for (const id of ["layout-align-btn", "prime-test-align-btn"])
  $(id).addEventListener("click", () => showPortraitAlign($("layout-align-panel").hidden));
$("layout-align-reset").addEventListener("click", () => {
  updatePortraitAlign({});
  try {
    localStorage.removeItem(PORTRAIT_ALIGN_KEY);
  } catch {}
});
$("layout-align-done").addEventListener("click", () => showPortraitAlign(false));
$("prime-fullscreen-test").addEventListener("click", openPrimeTest);
$("curva-fullscreen-test").addEventListener("click", openCurvaTest);
$("curva-test-bars").addEventListener("click", (event) => {
  const bar = event.target.closest("[data-zone]");
  if (primeTest?.curva && bar) selectPrimeTestZone(Number(bar.dataset.zone));
});
$("prime-test-exit").addEventListener("click", () => closePrimeTest());
for (const [id, direction] of [["prime-test-prev", -1], ["prime-test-next", 1]])
  $(id).addEventListener("click", () => selectPrimeTestZone(primeTest.index + direction));
const primeTestTopology = $("prime-test-topology");
function selectPrimeTestTarget(event) {
  const zone = event.target.closest(".sensor");
  if (primeTest && zone) selectPrimeTestZone(Number(zone.dataset.index));
}
primeTestTopology.addEventListener("click", selectPrimeTestTarget);
primeTestTopology.addEventListener("keydown", (event) => {
  if (event.key !== "Enter" && event.key !== " ") return;
  event.preventDefault();
  selectPrimeTestTarget(event);
});
window.addEventListener("keydown", (event) => {
  if (!primeTest) return;
  if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    if ($("layout-align-panel").hidden) closePrimeTest();
    else showPortraitAlign(false);
  } else if (
    $("layout-align-panel").hidden &&
    !event.target.closest?.("input") &&
    (event.key === "ArrowLeft" || event.key === "ArrowRight")
  ) {
    event.preventDefault();
    selectPrimeTestZone(primeTest.index + (event.key === "ArrowLeft" ? -1 : 1));
  }
}, true);
document.addEventListener("fullscreenchange", () => {
  if (primeTest?.fullscreen && !document.fullscreenElement) {
    primeTest.fullscreen = false;
    if ($("layout-align-panel").hidden) closePrimeTest();
  }
});
$("prime-test-threshold").addEventListener("input", () =>
  renderPrimeTestLevels(!!primeLevels && Date.now() - primeReceived < 500),
);
document.querySelectorAll("#prime-test-overlay [data-step-target]").forEach((button) => {
  button.addEventListener("click", () => {
    const input = $(button.dataset.stepTarget);
    const step = Number(button.dataset.step);
    if (!Number.isFinite(input.valueAsNumber)) input.value = input.min;
    else if (step > 0) input.stepUp();
    else input.stepDown();
    if (input.id === "prime-test-gain") input.value = input.valueAsNumber.toFixed(1);
    input.dispatchEvent(new Event("input"));
  });
});
$("prime-test-apply").addEventListener("click", () => changePrimeTestParams(false));
$("prime-test-save").addEventListener("click", () => changePrimeTestParams(true));
// ---- Curva ITO (FE-3a): touch mode, zero-drift countdown, health card ----
const CURVA_LEVEL_TEXT = { green: "健康", yellow: "注意", red: "异常", none: "未体检" };
function curvaErrorText(e) {
  return String(e?.message || e || "未知错误").replace(
    /^Error invoking remote method '[^']+': (Error: )?/,
    "",
  );
}
// Old firmware without `curva-ito-status` simply keeps curvaItoStatus null,
// which leaves the mode selector and zero-drift disabled.
async function refreshCurvaIto() {
  if (!connected || backend !== "curva") return curvaItoStatus;
  const epoch = ++curvaItoEpoch;
  try {
    const status = await api.call("action", "curva-ito-status");
    if (epoch !== curvaItoEpoch || !connected || backend !== "curva")
      return curvaItoStatus;
    curvaItoStatus = status && typeof status === "object" ? status : null;
    // isolatedZones now matches the running map again.
    curvaIsoStale = false;
  } catch {}
  if (epoch === curvaItoEpoch) {
    syncCurvaTouchMode();
    renderCurvaHealth();
    scheduleCurvaBootPoll();
    controls();
  }
  return curvaItoStatus;
}
// While the firmware is still in a transient boot stage (1 等待空载 /
// 2 前段估基 / 3 后段复验) re-read the status once a second; a settled stage
// (pass / isolated / paused / unknown) needs no polling.
function scheduleCurvaBootPoll() {
  clearTimeout(curvaBootPoll);
  curvaBootPoll = null;
  if (!connected || backend !== "curva" || curvaZd) return;
  if (!M.curvaBootStage(curvaItoStatus?.stage).transient && !curvaIsoStale) return;
  curvaBootPoll = setTimeout(() => {
    curvaBootPoll = null;
    if (!busy) void refreshCurvaIto();
    else scheduleCurvaBootPoll();
  }, 1000);
}
// Mapping changed / Curva Zero map loaded: never keep the old logical zones.
function invalidateCurvaIsolation() {
  if (!connected || backend !== "curva") return;
  curvaIsoStale = true;
  renderCurvaZoneStates();
  void refreshCurvaIto();
}
// ---- Four-state zones (plan Phase 2 §2): untrusted > disabled > isolated
// > normal. One context feeds the disc, the overview strip, the ITO health
// boot row and the per-zone note, so they can never disagree.
// (A function, not a const: controls() can run before this line executes.)
function curvaIsoUnknown() {
  return { supported: false, zones: [], channels: [], mask: null, mismatch: false, warning: "" };
}
function curvaZoneCtx() {
  if (!connected || backend !== "curva" || !config) return null;
  const now = Date.now();
  return {
    status: curvaItoStatus,
    map: config.map,
    thresholds: config.threshold,
    frameError: curvaFrameFaultAt > 0 && now - curvaFrameFaultAt < 2000,
    // Only after a first snapshot: a fresh link is "waiting", not "timed out".
    timeout: received > 0 && (now - received > 1000 || last?.psocOnline === false),
    // Map changed and not re-read yet: never show the old logical zones.
    isolation: curvaIsoStale ? curvaIsoUnknown() : M.curvaIsolation(curvaItoStatus, config.map),
  };
}
function renderCurvaZoneStates() {
  const ctx = curvaZoneCtx(),
    states = ctx ? Array.from({ length: 34 }, (_, z) => M.curvaZoneState(z, ctx)) : null;
  document.querySelectorAll("#topology .sensor").forEach((el, z) => {
    const st = states?.[z];
    el.dataset.baseLabel ??= el.getAttribute("aria-label") || names[z];
    // Disabled stays visible under an untrusted stream (it is a setting);
    // off Curva the class is owned by renderThresholds / the reset path.
    if (ctx) el.classList.toggle("is-disabled", curvaZoneOff(z));
    el.classList.toggle("is-isolated", st?.state === "isolated");
    el.classList.toggle("is-untrusted", st?.state === "untrusted");
    if (st) el.dataset.zoneState = st.state;
    else delete el.dataset.zoneState;
    el.setAttribute(
      "aria-label",
      st && st.state !== "normal"
        ? `${el.dataset.baseLabel} · ${st.label}${st.reason && st.state === "isolated" ? "（" + st.reason + "）" : ""}`
        : el.dataset.baseLabel,
    );
  });
  $("curva-health-grid")
    .querySelectorAll(".ch-cell")
    .forEach((cell) => {
      const st = states?.[Number(cell.dataset.zone)];
      cell.classList.toggle("is-isolated", st?.state === "isolated");
      cell.classList.toggle("is-disabled", st?.state === "disabled");
      if (st) cell.dataset.zoneState = st.state;
      else delete cell.dataset.zoneState;
    });
  const trust = ctx ? M.curvaStreamTrust(ctx.status, ctx) : { trusted: true, reason: "", text: "" };
  // Whole-stream banner (priority 1) + manual re-trigger for a global pause.
  $("curva-stream-banner").hidden = trust.trusted;
  $("curva-stream-banner").dataset.reason = trust.reason;
  text("curva-stream-banner-text", trust.trusted ? "" : trust.text);
  $("curva-stream-retry").hidden = trust.reason !== "paused";
  // Overview summary strip (click → 高级设置 · ITO 健康状态).
  let summary = ctx
    ? M.curvaIsolationSummary(ctx.status, ctx)
    : { visible: false, tone: "none", text: "", zones: [] };
  if (ctx && curvaIsoStale && trust.trusted && summary.visible)
    summary = { ...summary, tone: "pending", text: "映射已变更 · 正在重新读取隔离状态…" };
  const strip = $("curva-iso-summary");
  strip.hidden = !summary.visible;
  strip.dataset.tone = summary.tone;
  text("curva-iso-summary-text", summary.visible ? summary.text : "—");
  // ITO health card: boot-calibration row with the 重试隔离区 entry.
  const stage = M.curvaBootStage(curvaItoStatus?.stage);
  $("curva-health-boot").hidden = !ctx || !stage.supported;
  $("curva-health-boot").dataset.tone = summary.tone;
  text("curva-health-boot-stage", curvaIsoStale ? "刷新中" : stage.label);
  text(
    "curva-health-boot-text",
    !ctx || !stage.supported
      ? ""
      : !trust.trusted
        ? trust.text + (trust.reason === "paused" ? "。可移开双手后点「重试隔离区」手动重校。" : "")
        : summary.text,
  );
  syncCurvaRetryControls();
  renderZoneStateNote(M.focusZone(touchSelection, touchFrame?.level));
}
// Overview per-zone note under 禁用该分区: state, reason and what to do.
function renderZoneStateNote(zone) {
  const note = $("stats-zone-state"),
    ctx = caps.has("touch-curva") && Number.isInteger(zone) ? curvaZoneCtx() : null,
    st = ctx ? M.curvaZoneState(zone, ctx) : null;
  note.dataset.state = st?.state ?? "normal";
  if (!st) return text("stats-zone-state", "");
  const name = names[zone],
    stage = M.curvaBootStage(ctx.status?.stage);
  let msg;
  if (st.state === "untrusted") msg = `${name} · 整条流不可信：${st.hint}`;
  else if (st.state === "disabled") msg = `${name} · 已禁用：${st.hint}，不参与校准与隔离`;
  else if (st.state === "isolated")
    msg = `⚠ ${name} · ${st.hint} · 原因：${st.reason}。在「高级设置 · ITO 健康状态」可重试隔离区`;
  else if (curvaIsoStale) msg = `${name} · 映射已变更，正在重新读取隔离状态…`;
  else if (!stage.supported) msg = ""; // old firmware: nothing to claim
  else if (stage.stage === 4 || stage.stage === 5) msg = `${name} · 正常`;
  // 0 空闲 / 1–3 进行中 / 未知: not isolated, but never claimed as passed.
  else msg = `${name} · 未隔离 · 开机校准${stage.known ? "：" + stage.label : "阶段未知"}，暂不视为通过`;
  if (msg && ctx.isolation.warning && st.state !== "untrusted") msg += ` · ${ctx.isolation.warning}`;
  text("stats-zone-state", msg);
}
$("curva-iso-summary").addEventListener("click", () => {
  choosePage("advanced");
  if (page !== "advanced") return; // navigation locked (online update)
  const card = $("curva-health-card");
  // ITO 健康 is folded by default; an explicit "查看 →" opens it.
  $("curva-health-fold").open = true;
  card.scrollIntoView({ block: "start", behavior: "smooth" });
  card.focus({ preventScroll: true });
});
// 重试隔离区 / global-pause escape: confirm "hands off", then the full
// two-stage empty-panel re-calibration (zero-drift on boot-cal firmware).
// Never a per-zone force-recover.
function curvaBootRetryState() {
  const status = curvaItoStatus,
    stage = M.curvaBootStage(status?.stage),
    iso = curvaIsoStale || !config ? curvaIsoUnknown() : M.curvaIsolation(status, config.map),
    zones = iso.supported ? iso.zones.filter((z) => !curvaZoneOff(z)) : [],
    ready = connected && backend === "curva" && !!config && !!status && stage.supported &&
      !busy && !curvaZd && !last?.game;
  return { ready, allowed: ready && (stage.paused || zones.length > 0), paused: stage.paused, zones };
}
function syncCurvaRetryControls() {
  const r = curvaBootRetryState(),
    retry = $("curva-iso-retry");
  retry.disabled = !r.allowed;
  retry.title = r.allowed
    ? "移开双手后重新执行完整两段空载校准"
    : last?.game
      ? "游戏运行中，请先退出游戏"
      : r.ready
        ? "当前没有隔离分区，也未全局暂停"
        : "";
  $("curva-stream-retry").disabled = !(r.ready && r.paused);
  $("curva-iso-retry-go").disabled = !r.allowed;
}
function openCurvaIsoRetry() {
  const r = curvaBootRetryState();
  if (!r.allowed) return;
  text(
    "curva-iso-retry-zones",
    r.paused
      ? "当前：开机校准无法确认空载，触摸已全局暂停。重校通过后自动恢复。"
      : `当前隔离 ${r.zones.length} 区：${r.zones.map(M.curvaZoneName).join("、")}`,
  );
  const dialog = $("curva-iso-retry-dialog");
  if (!dialog.open) dialog.showModal();
  controls();
}
for (const id of ["curva-iso-retry", "curva-stream-retry"])
  $(id).addEventListener("click", openCurvaIsoRetry);
$("curva-iso-retry-cancel").addEventListener("click", () => $("curva-iso-retry-dialog").close());
$("curva-iso-retry-go").addEventListener("click", () => {
  const dialog = $("curva-iso-retry-dialog");
  if (!dialog.open || !curvaBootRetryState().allowed) return dialog.close();
  dialog.close();
  // Hands-off already confirmed: open the step bar and start at once
  // (3 s 等待空载 → 前段估基 → 后段复验 → 结果). Never rebuild / save Flash.
  openCurvaZeroDrift({ retry: true });
  startCurvaZeroDrift();
});
function syncCurvaTouchMode() {
  const sel = $("curva-touch-mode"),
    mode = curvaItoStatus?.mode;
  if (Number.isInteger(mode) && [...sel.options].some((o) => Number(o.value) === mode))
    sel.value = String(mode);
}
function resetCurvaIto() {
  curvaItoEpoch++;
  curvaItoStatus = null;
  curvaLastIdleStats = null;
  curvaLastArrows = [];
  curvaHealthCard = null;
  curvaIsoStale = false;
  curvaFrameFaultAt = 0;
  curvaWeakSel = null;
  // Session records only: the firmware may still hold overrides in RAM, so
  // the view falls back to the effective state (never an assumed 自动).
  curvaWeakOverrides.clear();
  text(
    "curva-weak-status",
    "「恢复自动」跟随固件判定。手动设置只保存在设备内存中，断电或重启后恢复自动；" +
      "重新连接后无法确认的分区只显示实际状态（已开启 / 已关闭）。",
  );
  clearTimeout(curvaBootPoll);
  curvaBootPoll = null;
  const dialog = $("curva-zero-drift-dialog");
  if (dialog.open) dialog.close();
  if ($("curva-iso-retry-dialog").open) $("curva-iso-retry-dialog").close();
  stopCurvaZeroDrift();
  renderCurvaHealth();
}
$("curva-touch-mode").addEventListener("change", async (event) => {
  const sel = event.target,
    epoch = editEpoch,
    mode = Number(sel.value),
    label =
      M.CURVA_TOUCH_MODES?.[mode]?.label || sel.selectedOptions[0]?.textContent.trim();
  await run(async () => {
    const status = await api.call("action", "curva-ito-mode", { mode, save: true });
    if (epoch !== editEpoch) return;
    curvaItoEpoch++;
    curvaItoStatus = status;
    renderCurvaHealth();
    toast(`触摸模式已切换为「${label}」并保存`);
  });
  // Failure (toasted by run) or a busy no-op: snap back to the device's mode.
  syncCurvaTouchMode();
});

// Zero-drift: 3-2-1 "hands off" countdown (step 1 等待空载), then on
// boot-cal firmware the full two-stage empty-panel calibration (2 前段估基
// → 3 后段复验 → 4 结果: 通过 / 隔离 / 禁用); old firmware confirms 16 empty
// frames. curvaZd is the live session; replacing/clearing it makes any
// in-flight reply stale so a closed dialog never gets repainted.
function curvaZdTwoStage() {
  return M.curvaBootStage(curvaItoStatus?.stage).supported;
}
function renderCurvaZdCount(seconds) {
  text("curva-zd-countdown", String(seconds));
  text("curva-zero-drift-seconds", String(seconds));
}
// outcome (result step only): "ok" | "isolated" | "fail".
function renderCurvaZdSteps(phase, elapsedMs = 0, outcome = null) {
  const step = M.curvaZdStep(phase, elapsedMs);
  $("curva-zd-steps").querySelectorAll("li").forEach((li) => {
    const i = Number(li.dataset.step);
    let state = step < 0 || i > step ? "todo" : i < step ? "done" : "active";
    if (i === 3 && step === 3)
      state = outcome === "ok" ? "done" : outcome === "isolated" ? "warn" : "fail";
    li.dataset.state = state;
    if (state === "active") li.setAttribute("aria-current", "step");
    else li.removeAttribute("aria-current");
  });
}
function setCurvaZdPhase(phase, pill, prompt, outcome = null) {
  $("curva-zero-drift-dialog").dataset.phase = phase;
  text("curva-zd-phase", pill);
  text("curva-zd-prompt", prompt);
  $("curva-zd-cancel").disabled = phase === "sampling";
  if (phase !== "sampling") renderCurvaZdSteps(phase, 0, outcome);
}
// In-flight step: the host call blocks for the whole run, so the bar
// follows the firmware schedule (front window ~2 s, then the re-check).
function renderCurvaZdSampling(session) {
  if (curvaZd !== session) return;
  if (!session.twoStage) {
    renderCurvaZdSteps("sampling", 0);
    return text("curva-zd-prompt", "正在确认 16 帧空载…");
  }
  const elapsed = Date.now() - session.sampleAt;
  renderCurvaZdSteps("sampling", elapsed);
  text("curva-zd-prompt", elapsed < M.CURVA_ZD_ESTIMATE_MS
    ? "前段估基中，请保持双手离开面板…"
    : "后段复验中，请继续保持空载…");
}
function stopCurvaZeroDrift() {
  if (curvaZd?.timer) clearInterval(curvaZd.timer);
  if (curvaZd?.stepTimer) clearInterval(curvaZd.stepTimer);
  curvaZd = null;
  $("curva-zero-drift-countdown").hidden = true;
  controls();
}
function resetCurvaZdOptions() {
  $("curva-zd-rebuild").checked = $("curva-zd-save-ref").checked = false;
  updateCurvaZdHint();
}
function resetCurvaZdResult() {
  $("curva-zd-result").hidden = true;
  $("curva-zd-counts").hidden = true;
  text("curva-zd-result-text", "");
  $("curva-zd-faults").replaceChildren();
}
function updateCurvaZdHint() {
  const twoStage = curvaZdTwoStage(),
    retry = $("curva-zero-drift-dialog").dataset.retry === "true";
  text("curva-zd-badge", twoStage ? "完整两段空载重校" : "确认空载 16 帧");
  // Old firmware has no 前段估基 / 后段复验: never show steps it cannot run.
  $("curva-zd-steps").hidden = !twoStage;
  text("curva-zd-title", retry ? "重试隔离区" : "零漂复位");
  text("curva-zd-hint", $("curva-zd-rebuild").checked
    ? twoStage
      ? "将忽略旧基线产生的触发，重新执行两段空载校准（前段估基 → 后段复验）。持续按住也可能被学成空载，请移开双手和物品。"
      : "将忽略旧基线产生的触发，重新采集 16 帧。持续按住也可能被学成空载，请移开双手和物品。"
    : twoStage
      ? "3 秒后执行完整两段空载校准：前段估基约 2 秒，随后后段复验，共约 4～10 秒。请移开手和物品；仍未通过的分区会继续隔离，其余区照常可玩。"
      : "3 秒后采集 16 帧。请移开手和物品，所有启用分区的读数都必须有效、稳定。");
}
$("curva-zd-rebuild").addEventListener("change", () => {
  // Never carry a Flash opt-in from one calibration path to the other.
  $("curva-zd-save-ref").checked = false;
  updateCurvaZdHint();
});
// `options.retry` = opened from 重试隔离区 / global-pause escape (hands-off
// already confirmed): no rebuild, no Flash write, same full two-stage run.
function openCurvaZeroDrift(options) {
  if (!curvaItoStatus) return;
  const retry = options?.retry === true,
    dlg = $("curva-zero-drift-dialog");
  stopCurvaZeroDrift();
  dlg.dataset.retry = String(retry);
  resetCurvaZdOptions();
  setCurvaZdPhase("idle", "准备", "请双手离开面板");
  renderCurvaZdCount(3);
  resetCurvaZdResult();
  if (!dlg.open) showToolDialog(dlg);
  controls();
}
function startCurvaZeroDrift() {
  const dialog = $("curva-zero-drift-dialog");
  if (!dialog.open || curvaZd || busy || !curvaItoStatus || last?.game) return;
  const retry = dialog.dataset.retry === "true",
    rebuild = !retry && $("curva-zd-rebuild").checked;
  if (rebuild && (connCaps.curvaRebuild !== true || curvaItoStatus.mode !== 2)) return;
  const session = {
      timer: null,
      stepTimer: null,
      sampleAt: 0,
      remaining: 3,
      rebuild,
      retry,
      saveRef: !retry && $("curva-zd-save-ref").checked,
      twoStage: curvaZdTwoStage(),
    },
    epoch = editEpoch;
  curvaZd = session;
  resetCurvaZdResult();
  setCurvaZdPhase("counting", "等待空载", "请双手离开面板，保持不动");
  renderCurvaZdCount(3);
  session.timer = setInterval(() => {
    if (curvaZd !== session) return clearInterval(session.timer);
    if (!dialog.open || epoch !== editEpoch || last?.game) {
      stopCurvaZeroDrift();
      if (dialog.open) dialog.close();
      return;
    }
    session.remaining--;
    renderCurvaZdCount(Math.max(session.remaining, 0));
    if (session.remaining > 0) return;
    clearInterval(session.timer);
    session.timer = null;
    runCurvaZeroDrift(session, epoch);
  }, 1000);
  controls();
}
async function runCurvaZeroDrift(session, epoch) {
  setCurvaZdPhase("sampling", session.twoStage ? "校准中" : "采样中", "");
  session.sampleAt = Date.now();
  renderCurvaZdSampling(session);
  if (session.twoStage)
    session.stepTimer = setInterval(() => {
      if (curvaZd !== session) return clearInterval(session.stepTimer);
      renderCurvaZdSampling(session);
    }, 200);
  controls();
  const { saveRef, rebuild, retry, twoStage } = session;
  let result = null,
    error = null;
  try {
    result = await api.call("action", "curva-zero-drift",
      rebuild ? { saveRef, rebuild: true } : { saveRef });
  } catch (e) {
    error = e;
  }
  if (curvaZd !== session || epoch !== editEpoch) return;
  stopCurvaZeroDrift();
  resetCurvaZdOptions();
  // P2-02: per-zone faultCodes (timeout / bad channel / range / drift) and
  // the real fallback (Flash reference vs running baseline vs none) come
  // from the reply; nothing is inferred beyond what the firmware reported.
  const thresholds = config?.threshold ?? null;
  const { ok, refNotSaved, faults, message } = M.curvaZeroDriftOutcome(result, {
    error,
    errorText: error ? curvaErrorText(error) : undefined,
    saveRef,
    rebuild,
    status: curvaItoStatus,
    thresholds,
  });
  // Result step: 通过 / 隔离 / 禁用 (+ 未通过 when the firmware cannot
  // isolate). A thrown request reports nothing, so no counts then.
  const counts = !error && result && typeof result === "object"
    ? M.curvaBootCalCounts(result, thresholds)
    : null;
  if (counts) {
    text("curva-zd-count-pass", String(counts.passed));
    text("curva-zd-count-isolated", counts.isolated === null ? "—" : String(counts.isolated));
    text("curva-zd-count-failed", String(counts.failed));
    text("curva-zd-count-disabled", String(counts.disabled));
    $("curva-zd-count-isolated-row").hidden = counts.isolated === null;
    $("curva-zd-count-failed-row").hidden = counts.isolated !== null && counts.failed === 0;
  }
  $("curva-zd-counts").hidden = !counts;
  const isolatedOnly = !ok && !!counts && !counts.paused && counts.isolated > 0 && counts.failed === 0,
    outcome = ok ? "ok" : isolatedOnly ? "isolated" : "fail",
    doneText = retry ? "重校通过，已解除隔离" : twoStage ? "两段空载校准全部通过" : "零漂复位完成";
  setCurvaZdPhase(
    ok ? "ok" : "fail",
    ok ? "完成" : isolatedOnly ? "已隔离" : counts?.paused ? "全局暂停" : "失败",
    ok
      ? doneText
      : isolatedOnly
        ? `${counts.isolated} 区仍未通过，继续隔离，其余区照常可玩`
        : counts?.paused
          ? "仍无法确认空载，触摸保持全局暂停；移开双手后可再次重试"
          : twoStage ? "两段空载校准未通过" : "零漂复位未通过",
    outcome,
  );
  const canRetry = !rebuild && !retry && !$("curva-zd-rebuild-choice").hidden &&
    error && /手台忙碌/.test(curvaErrorText(error));
  text("curva-zd-result-text", canRetry
    ? message + "。若换膜或换主控后空载仍亮，请确认无人触碰，再勾选重建基线。"
    : message);
  $("curva-zd-faults").replaceChildren(
    ...faults.map((f) => {
      const li = document.createElement("li");
      li.textContent = `${f.name} · ${f.label}`;
      li.dataset.zone = String(f.zone);
      li.dataset.reason = f.reason;
      return li;
    }),
  );
  $("curva-zd-result").hidden = false;
  toast(ok && !refNotSaved ? doneText : message, !ok || refNotSaved);
  await refreshCurvaIto();
}
for (const id of ["curva-zero-drift-btn", "curva-health-zero-drift"])
  $(id).addEventListener("click", () => openCurvaZeroDrift());
$("curva-zd-start").addEventListener("click", startCurvaZeroDrift);
$("curva-zd-cancel").addEventListener("click", () => $("curva-zero-drift-dialog").close());
$("curva-zero-drift-dialog").addEventListener("cancel", (event) => {
  // Esc must not hide the dialog while the firmware is sampling.
  if ($("curva-zero-drift-dialog").dataset.phase === "sampling") event.preventDefault();
});
$("curva-zero-drift-dialog").addEventListener("close", () => {
  $("curva-zero-drift-dialog").dataset.retry = "false";
  stopCurvaZeroDrift();
  setCurvaZdPhase("idle", "准备", "请双手离开面板");
  renderCurvaZdCount(3);
});

// 34-zone health card: pure diagnostics built by ui-model.js.
function renderCurvaHealth() {
  const hasData = !!curvaItoStatus || !!curvaLastIdleStats;
  let card = null;
  // Disabled zones (threshold 65535 in the running config) never warn.
  const options = { thresholds: config?.threshold ?? null };
  if (hasData) {
    try {
      card = M.buildCurvaHealthCard(
        curvaItoStatus,
        curvaLastIdleStats,
        curvaLastArrows,
        options,
      );
    } catch {
      curvaLastIdleStats = null; // malformed idle capture: fall back to status only
      card = curvaItoStatus
        ? M.buildCurvaHealthCard(curvaItoStatus, null, curvaLastArrows, options)
        : null;
    }
  }
  curvaHealthCard = card;
  const level = card ? card.level : "none",
    pill = $("curva-health-level");
  pill.dataset.level = level;
  pill.textContent = CURVA_LEVEL_TEXT[level] || level;
  text(
    "curva-health-gaps",
    card && curvaItoStatus
      ? `帧间隔：>8ms ${card.global.gap8ms} 次 · >100ms ${card.global.gap100ms} 次`
      : "帧间隔：—",
  );
  const summary = $("curva-health-summary");
  for (const key of ["green", "yellow", "red"])
    summary.querySelector(`[data-count="${key}"]`).textContent = card
      ? String(card.summary[key])
      : "—";
  const note = (lvl, msg) => {
    const li = document.createElement("li");
    li.className = "ch-note";
    li.dataset.level = lvl;
    li.textContent = msg;
    return li;
  };
  summary
    .querySelector(".ch-notes")
    .replaceChildren(
      ...(!card
        ? [
            note(
              "none",
              connected && backend === "curva"
                ? "当前固件未提供 ITO 状态，升级 Curva 固件后可生成健康卡。"
                : "连接 Curva 后做一次 10 s 空载体检即可生成健康卡。",
            ),
          ]
        : card.global.notes.length
          ? card.global.notes.map((n) => note(n.level, `${n.label}：${n.detail}`))
          : [note(card.level, card.level === "green" ? "34 区全部正常。" : "详见下方红黄徽章，悬停查看原因与处理建议。")]),
    );
  $("curva-health-grid")
    .querySelectorAll(".ch-cell")
    .forEach((cell) => {
      const z = card?.zones[Number(cell.dataset.zone)],
        lvl = z ? z.level : "none";
      cell.dataset.level = lvl;
      for (const g of ["green", "yellow", "red"])
        cell.classList.toggle(`grade-${g}`, lvl === g);
      cell.querySelector("small").textContent = z ? z.label : "—";
      cell.title = z
        ? [
            `${z.name} · ${z.label}`,
            z.verdict,
            ...z.issues.map((i) => `· ${i.detail}`),
            z.hint ? `建议：${z.hint}` : "",
            [
              // 1..999 scale only; a disabled zone never shows its sentinel.
              z.T !== null && !z.disabled && !M.curvaZoneDisabled(z.T)
                ? `灵敏度 ${M.thresholdDisplay(z.T)}`
                : "",
              z.snr !== null ? `信噪比 ${z.snr}` : "",
              z.d !== null ? `读数 ${M.curvaDeltaDisplay(z.d)}` : "",
            ]
              .filter(Boolean)
              .join(" · "),
          ]
            .filter(Boolean)
            .join("\n")
        : "";
    });
  const arrows = card?.arrows || [];
  $("curva-health-arrows").replaceChildren(
    ...(arrows.length
      ? arrows.map((a) => {
          const li = document.createElement("li"),
            name = (z) => (M.curvaZoneName ? M.curvaZoneName(z) : `#${z + 1}`);
          li.dataset.severity = a.severity;
          li.textContent = a.label || `${name(a.src)} → ${name(a.dst)} ${a.ratioPct}%`;
          return li;
        })
      : [
          Object.assign(document.createElement("li"), {
            className: "ch-empty",
            textContent: "尚无串扰数据（完成 L2 发货全校后显示）",
          }),
        ]),
  );
  $("curva-health-export").disabled = !card;
  renderCurvaWeak();
  // Status changed (refresh / reset / mode switch): repaint the four states.
  renderCurvaZoneStates();
}
// ---- Weak-zone auto boost (capabilities.curvaWeakBoost) ----
// Silent by design: the firmware flags and boosts weak zones on its own.
// Nothing here may toast, open a dialog or touch the disc / overview /
// calibration result — weak zones are only listed inside the folded
// 高级设置 → ITO 健康 card, with an optional per-zone override.
const CURVA_WEAK_CHOICE_TEXT = { auto: "自动", on: "强制开启", off: "强制关闭" };
(function buildCurvaWeakGrid() {
  const grid = $("curva-weak-grid");
  for (let zone = 0; zone < 34; zone++) {
    const cell = document.createElement("button"),
      name = M.curvaZoneName(zone);
    cell.type = "button";
    cell.className = "ch-weak-cell";
    cell.dataset.zone = String(zone);
    cell.dataset.tone = "none";
    cell.setAttribute("aria-pressed", "false");
    cell.append(
      Object.assign(document.createElement("b"), { textContent: name }),
      Object.assign(document.createElement("small"), { textContent: "—" }),
    );
    cell.addEventListener("click", () => {
      curvaWeakSel = curvaWeakSel === zone ? null : zone;
      renderCurvaWeak();
      syncCurvaWeakControls();
    });
    grid.append(cell);
  }
})();
function curvaWeakView() {
  if (!connected || backend !== "curva") return null;
  return M.curvaWeakBoostView(curvaItoStatus, {
    capabilities: connCaps,
    thresholds: config?.threshold ?? null,
    isolation: curvaZoneCtx()?.isolation,
    overrides: curvaWeakOverrides,
  });
}
function renderCurvaWeak() {
  const view = curvaWeakView(),
    ready = !!view?.ready,
    upgrade = !!view && !view.supported;
  $("curva-weak-boost").dataset.tone = ready ? view.tone : "none";
  $("curva-weak-upgrade").hidden = !upgrade;
  $("curva-weak-summary").hidden = upgrade;
  text("curva-weak-summary", view ? view.text : "连接 Curva 后读取弱区状态。");
  $("curva-weak-body").hidden = !ready;
  const count = $("curva-weak-count");
  count.hidden = !ready;
  count.textContent = ready
    ? `弱区 ${view.weakZones.length} · 增强 ${view.boostZones.length}`
    : "—";
  const list = (zones) => (zones.length ? zones.map(M.curvaZoneName).join("、") : "无");
  text("curva-weak-zones", ready ? list(view.weakZones) : "—");
  text("curva-weak-boost-zones", ready ? list(view.boostZones) : "—");
  $("curva-weak-grid")
    .querySelectorAll(".ch-weak-cell")
    .forEach((cell) => {
      const z = ready ? view.zones[Number(cell.dataset.zone)] : null;
      cell.dataset.tone = z?.tone ?? "none";
      cell.dataset.boosted = String(!!z?.boosted);
      // "unknown" when the firmware may hold an override from before a
      // reconnect: never painted as 自动.
      cell.dataset.override = z?.override ?? "unknown";
      cell.setAttribute("aria-pressed", String(!!z && z.zone === curvaWeakSel));
      cell.querySelector("small").textContent = z ? z.label : "—";
      const desc = z
        ? `${z.name} · ${z.label}${z.weak ? " · 固件判定为弱区" : ""}${z.locked ? " · " + z.locked : ""}`
        : "";
      cell.title = desc;
      cell.setAttribute("aria-label", desc || M.curvaZoneName(Number(cell.dataset.zone)));
    });
  const sel = ready && Number.isInteger(curvaWeakSel) ? view.zones[curvaWeakSel] : null;
  text("curva-weak-zone-name", sel ? `${sel.name} · ${sel.label}` : "—");
  $("curva-weak-choice")
    .querySelectorAll("[data-weak-choice]")
    .forEach((b) =>
      b.setAttribute("aria-pressed", String(!!sel && sel.override === b.dataset.weakChoice)),
    );
  syncCurvaWeakControls(view);
}
// Why the per-zone choice is unavailable right now ("" = usable). Mirrors
// the firmware's own refusals: busy / calibrating / touching (3) and
// classic mode, disabled or isolated zone (4).
function curvaWeakLock(view = curvaWeakView()) {
  if (!view?.ready) return "弱区状态未就绪";
  if (busy) return "设备忙，请稍候";
  if (last?.game) return "游戏运行中，请先退出游戏";
  if (curvaZd || curvaItoStatus?.calibrating) return "校准进行中，请稍候";
  if (!Number.isInteger(curvaWeakSel)) return "请先在上方点选分区";
  return view.zones[curvaWeakSel]?.locked || "";
}
function syncCurvaWeakControls(view = curvaWeakView()) {
  const lock = curvaWeakLock(view);
  $("curva-weak-choice")
    .querySelectorAll("[data-weak-choice]")
    .forEach((b) => {
      b.disabled = !!lock;
      b.title = lock;
    });
}
async function setCurvaWeakBoost(choice) {
  if (curvaWeakLock()) return;
  const zone = curvaWeakSel,
    arg = M.curvaWeakBoostRequest(zone, choice),
    epoch = editEpoch;
  await run(async () => {
    const status = await api.call("action", "curva-weak-boost", arg);
    if (epoch !== editEpoch || !connected || backend !== "curva") return;
    curvaItoEpoch++; // an older in-flight status read must not win
    if (status && typeof status === "object") curvaItoStatus = status;
    // "auto" is recorded too: after an explicit 恢复自动 the state is known.
    curvaWeakOverrides.set(zone, choice);
    renderCurvaHealth();
    const now = curvaWeakView()?.zones[zone];
    text(
      "curva-weak-status",
      `${M.curvaZoneName(zone)} 已设为「${CURVA_WEAK_CHOICE_TEXT[choice]}」` +
        (now ? ` · 当前增强${now.boosted ? "已开启" : "已关闭"}` : "") +
        "。手动设置只保存在设备内存中，断电或重启后恢复自动。",
    );
  });
}
$("curva-weak-choice")
  .querySelectorAll("[data-weak-choice]")
  .forEach((b) => b.addEventListener("click", () => setCurvaWeakBoost(b.dataset.weakChoice)));
$("curva-health-refresh").addEventListener("click", refreshCurvaIto);
$("curva-health-export").addEventListener("click", () => {
  if (!curvaHealthCard) return;
  const json = M.exportCurvaDiagnosticsJson({
    device: { backend, info: connInfo || null },
    status: curvaItoStatus,
    idleStats: curvaLastIdleStats,
    healthCard: curvaHealthCard,
  });
  const url = URL.createObjectURL(new Blob([json], { type: "application/json" })),
    a = document.createElement("a"),
    stamp = new Date().toISOString().replace(/[:.]/g, "-");
  a.href = url;
  a.download = `arcdeck-curva-ito-${stamp}.json`;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  toast("诊断 JSON 已导出");
});
document
  .querySelectorAll("nav button")
  .forEach((btn) =>
    btn.addEventListener("click", () => choosePage(btn.dataset.page)),
  );
/* DEV_PREVIEW_START */
// `?transport=mock` pins a simulated backend: the bar highlights that one
// (not 真实设备) and its buttons stay locked.
let previewMode = M.devPreviewLockedMode(window.location.search) ?? "real";
let drillOffers = ["update-available", "update-verify-fail", "update-reconnect-timeout"]
  .includes(new URLSearchParams(window.location.search).get("scenario"));
function resetPreviewUpdates() {
  hideUpdateBanner();
  Object.assign(onlineUpdate, {
    phase: "idle",
    result: null,
    error: null,
    request: null,
    reconnectQueued: false,
    refreshAfter: 0,
    manualLocal: false,
    announced: "",
    drillSkip: "",
    firmware: null,
    studio: null,
  });
  drillOffers = false;
  renderPreviewBar();
}
function renderPreviewBar() {
  document
    .querySelectorAll("#dev-preview-bar button")
    .forEach((b) =>
      b.setAttribute("aria-pressed", String(b.dataset.preview === previewMode)),
    );
  $("dev-update-drill").setAttribute("aria-pressed", String(drillOffers));
}
async function reloadRealPreferences() {
  const stored = await api.call("load-preferences").catch(() => null);
  try {
    prefs = stored ? M.validatePreferences(stored) : M.preferences();
  } catch {
    prefs = M.preferences();
  }
  selectedEffect = "solid";
  showPreferences();
}
async function switchPreview(mode) {
  if (mode === previewMode) return;
  if (primeFlashing) throw Error("固件写入进行中，请等待完成后再切换预览");
  if (connected) {
    if (previewMode === "real") await api.call("disconnect");
    else await api.call("disconnect").catch(() => {});
  }
  resetPreviewUpdates();
  try {
    await api.setPreview(mode);
    previewMode = mode;
    renderPreviewBar();
    inventory = { boards: [], primes: [] };
    lastBoard = null;
    $("ports").value = "";
    onConnection({ connected: false });
    if (refreshPromise) await refreshPromise.catch(() => {});
    comAvailable = !!(await api.call("com-capabilities"))?.available;
    if (mode === "real") await reloadRealPreferences();
    await refresh();
    if (mode !== "real") {
      const target = mode === "prime-touch-only" ? "PRIME:1" : "MOCK1";
      if ([...$("ports").options].some((o) => o.value === target))
        $("ports").value = target;
      await api.call("connect", target);
      toast("已切换到模拟预览：" + Caps.LABELS[mode]);
    } else {
      toast("已切回真实设备模式");
    }
  } catch (e) {
    await api.setPreview("real").catch(() => {});
    previewMode = "real";
    renderPreviewBar();
    inventory = { boards: [], primes: [] };
    lastBoard = null;
    $("ports").value = "";
    onConnection({ connected: false });
    if (refreshPromise) await refreshPromise.catch(() => {});
    comAvailable = !!(await api.call("com-capabilities").catch(() => null))?.available;
    await reloadRealPreferences();
    await refresh().catch(() => {});
    throw e;
  } finally {
    void checkOnlineUpdate();
  }
}
$("dev-update-drill").addEventListener("click", () => {
  if (api.kind !== "mock" || updateActionsBlocked() || onlineUpdate.request) return;
  drillOffers = !drillOffers;
  renderPreviewBar();
  api.hint("update", { mode: drillOffers ? "available" : "latest", delayMs: null });
  void checkOnlineUpdate();
});
renderPreviewBar();
// `?transport=mock` pins the backend in the URL: the bar (and 演练更新) is
// shown, but its mode buttons stay disabled (see controls()).
function devPreviewLocked() {
  return new URLSearchParams(window.location.search).get("transport") === "mock";
}
document.querySelectorAll("#dev-preview-bar button").forEach((btn) =>
  btn.addEventListener("click", () => {
    if (busy || devPreviewLocked() || btn.dataset.preview === previewMode) return;
    run(() => switchPreview(btn.dataset.preview));
  }),
);
if (devPreviewLocked())
  document
    .querySelectorAll("#dev-preview-bar button")
    .forEach((b) => (b.title = "地址栏已固定 transport=mock，去掉该参数后才能切换预览"));
// Players never see the bar: only `?dev=1`, `?transport=mock` or
// localStorage["arcdeck-dev-preview"] = "1"; five quick taps on the header
// logo toggle it (and persist the choice).
let devPreviewShown = false,
  devLogoTaps = [];
function readDevPreviewFlag() {
  try {
    return localStorage.getItem(M.DEV_PREVIEW_KEY);
  } catch {
    return null;
  }
}
function applyDevPreview() {
  $("dev-preview-bar").hidden = !devPreviewShown;
  $("dev-update-drill").hidden = !devPreviewShown;
}
devPreviewShown = M.devPreviewWanted(window.location.search, readDevPreviewFlag());
applyDevPreview();
function setDevPreviewShown(on) {
  devPreviewShown = on;
  try {
    if (on) localStorage.setItem(M.DEV_PREVIEW_KEY, "1");
    else localStorage.removeItem(M.DEV_PREVIEW_KEY);
  } catch {}
  applyDevPreview();
  toast(on ? "已显示开发预览条（再连点 5 次 Logo 隐藏）" : "已隐藏开发预览条");
}
$("brand-logo").addEventListener("click", () => {
  const tap = M.devPreviewTap(devLogoTaps, performance.now());
  devLogoTaps = tap.taps;
  if (!tap.fire) return;
  // Never strand a player inside a simulated device with no switch visible:
  // hiding from a simulated preview first switches back to the real device,
  // and only hides the bar once that switch succeeded. While busy (run()
  // would refuse) the bar stays and the player is told to retry.
  if (devPreviewShown && previewMode !== "real" && !devPreviewLocked()) {
    if (busy || onlineUpdate.active || primeFlashing) {
      toast("正在操作中，预览条暂不隐藏：请等当前操作完成后再连点 5 次 Logo", true);
      return;
    }
    run(async () => {
      await switchPreview("real");
      setDevPreviewShown(false);
    });
    return;
  }
  setDevPreviewShown(!devPreviewShown);
});
/* DEV_PREVIEW_END */

/* ---------- 舞萌实战体检: slide trails + 3 s millisecond waterfall ---------- */
// Pure bookkeeping lives in ui-model (fieldCheck*); this block only feeds
// frames (Curva snapshot.active / PRIME 0xC1 active[] / snapshot.buttons),
// plays the mock-only drill and paints two canvases at display refresh.
const FIELD_CHECK_STALE_MS = 600;
const fieldCheck = {
  state: M.fieldCheckCreate(),
  raf: 0,
  drill: null, // { script, t0, pos } while the built-in drill plays
  // performance.now() of the last real touch / key frame — two separate
  // clocks, so a stalled touch stream is released at its own last frame.
  touchAt: 0,
  keysAt: 0,
  // Curva 300 Hz stream → touch (M.fieldCheckStream*); streamAt = last
  // snapshot whose 20 ms windows were sampled (drives the 采样口径 label).
  stream: M.fieldCheckStreamCreate(),
  streamAt: -Infinity,
  paths: null, // Path2D per zone in the 900×900 topology space
  palette: null,
  paletteTheme: "",
  uiAt: 0,
  sourceKey: "",
};
// Hoisted: updatePrimeStream / snapshot hooks may ask before this block runs.
function fieldCheckActive() {
  return !!document.getElementById("field-check-dialog")?.open;
}
function fieldCheckFeed(frame, now = performance.now()) {
  if (fieldCheck.drill) return;
  M.fieldCheckIngest(fieldCheck.state, frame, now);
  if (frame.touch) fieldCheck.touchAt = now;
  if (frame.keys !== undefined) fieldCheck.keysAt = now;
}
// Raw Curva trigger thresholds of the running config (null = not read yet).
function fieldCheckThresholds() {
  const t = config?.threshold;
  return Array.isArray(t) && t.length === M.FIELD_CHECK_TOUCH ? t : null;
}
// P1: with the 300 Hz stream, every 20 ms window since the last snapshot is
// fed first (short taps that fall between two ~65 ms snapshots still count),
// then the snapshot frame (active[] OR stream-raised zones) at `now`.
function fieldCheckFromSnapshot(s, stream = null) {
  if (fieldCheck.drill) return;
  const now = performance.now(),
    frame = {};
  if (caps.has("touch-curva") && Array.isArray(s.active)) {
    const thresholds = fieldCheckThresholds();
    if (stream?.available && thresholds) {
      fieldCheck.streamAt = now;
      for (const w of M.fieldCheckStreamFrames(
        fieldCheck.stream,
        fieldCheck.state.touch,
        stream.frames,
        thresholds,
        now,
      ))
        M.fieldCheckIngest(fieldCheck.state, { touch: w.touch }, w.t);
      frame.touch = M.fieldCheckStreamMerge(fieldCheck.stream, s.active);
    } else {
      fieldCheck.stream = M.fieldCheckStreamCreate();
      frame.touch = s.active;
    }
  }
  if (!caps.has("no-keys") && Number.isInteger(s.buttons)) frame.keys = s.buttons & 0xff;
  if (frame.touch || frame.keys !== undefined) fieldCheckFeed(frame, now);
}
function fieldCheckFromPrime(frame) {
  if (Array.isArray(frame?.active)) fieldCheckFeed({ touch: frame.active });
}
// A stream that stops (unplug, game takes the board, PRIME idle) must not
// leave presses "held" forever: release them at the last time they were seen.
// Touch and keys each use their own last-arrival time (and the model clamps
// each part separately), so key frames that keep arriving on a combo board
// never push a stalled touch release later.
function releaseStaleFieldCheck(now) {
  const st = fieldCheck.state;
  if (now - fieldCheck.touchAt > FIELD_CHECK_STALE_MS && st.touch.some(Boolean)) {
    M.fieldCheckIngest(st, { touch: new Array(M.FIELD_CHECK_TOUCH).fill(false) }, fieldCheck.touchAt);
    fieldCheck.stream = M.fieldCheckStreamCreate();
  }
  if (now - fieldCheck.keysAt > FIELD_CHECK_STALE_MS && st.keys)
    M.fieldCheckIngest(st, { keys: 0 }, fieldCheck.keysAt);
}
// Replays every drill edge exactly at its scripted ms, looping forever.
function stepFieldCheckDrill(now) {
  const d = fieldCheck.drill,
    loop = M.FIELD_CHECK_DRILL_MS,
    rel = now - d.t0;
  if (rel - d.pos > 2 * loop) {
    // Tab was hidden (rAF paused): jump to the current loop, all released.
    d.pos = Math.floor(rel / loop) * loop;
    M.fieldCheckIngest(
      fieldCheck.state,
      { touch: new Array(M.FIELD_CHECK_TOUCH).fill(false), keys: 0 },
      d.t0 + d.pos,
    );
  }
  while (d.pos < rel) {
    const base = Math.floor(d.pos / loop) * loop,
      from = d.pos - base,
      to = Math.min(rel - base, loop);
    for (const edge of M.fieldCheckDrillEdges(d.script, from, to))
      M.fieldCheckIngest(fieldCheck.state, M.fieldCheckDrillFrame(d.script, edge), d.t0 + base + edge);
    d.pos = base + to;
  }
}
function resetFieldCheck() {
  fieldCheck.state = M.fieldCheckCreate();
  fieldCheck.stream = M.fieldCheckStreamCreate();
  fieldCheck.streamAt = -Infinity;
  if (fieldCheck.drill)
    fieldCheck.drill = { script: fieldCheck.drill.script, t0: performance.now(), pos: 0 };
  fieldCheck.uiAt = 0;
  fieldCheck.sourceKey = "";
}
function setFieldCheckDrill(on) {
  fieldCheck.drill = on ? { script: M.fieldCheckDrillScript(), t0: performance.now(), pos: 0 } : null;
  resetFieldCheck();
  $("fc-drill").setAttribute("aria-pressed", String(on));
  text("fc-drill", on ? "停止演练" : "自动演练");
}
// Colours come from CSS custom properties so Candy Pop / dark stay in CSS.
function fieldCheckPalette() {
  const theme = document.documentElement.dataset.theme || "light";
  if (fieldCheck.palette && fieldCheck.paletteTheme === theme) return fieldCheck.palette;
  const cs = getComputedStyle($("field-check-dialog")),
    v = (name, fallback) => cs.getPropertyValue(name).trim() || fallback;
  fieldCheck.paletteTheme = theme;
  fieldCheck.palette = {
    disc: v("--fc-disc", "#fffdf9"),
    zone: v("--fc-zone", "#f8f3ea"),
    zoneLine: v("--fc-zone-line", "#d9ccb6"),
    heat: v("--fc-heat", "#ff4f93"),
    trail: v("--fc-trail", "#7c5cff"),
    text: v("--fc-text", "#2b2438"),
    muted: v("--fc-muted", "#6b6280"),
    grid: v("--fc-grid", "#e4d7c1"),
    gridMinor: v("--fc-grid-minor", "#f3ebdd"),
    zebra: v("--fc-zebra", "#fbf6ee"),
    ghost: v("--fc-ghost", "#f59e0b"),
    group: {
      A: v("--fc-a", "#ff8fb8"),
      B: v("--fc-b", "#c3b0ff"),
      C: v("--fc-c", "#ffd34d"),
      D: v("--fc-d", "#8ccbff"),
      E: v("--fc-e", "#7ce3c6"),
      K: v("--fc-k", "#ffb894"),
    },
  };
  return fieldCheck.palette;
}
const fieldCheckGroup = (ch) =>
  ch >= M.FIELD_CHECK_TOUCH ? "K" : ch < 8 ? "A" : ch < 16 ? "B" : ch < 18 ? "C" : ch < 26 ? "D" : "E";
function fieldCheckCanvas(id) {
  const canvas = $(id),
    w = canvas.clientWidth,
    h = canvas.clientHeight;
  if (!w || !h) return null;
  const dpr = Math.min(window.devicePixelRatio || 1, 3),
    pw = Math.round(w * dpr),
    ph = Math.round(h * dpr);
  if (canvas.width !== pw || canvas.height !== ph) {
    canvas.width = pw;
    canvas.height = ph;
  }
  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  return { ctx, w, h };
}
const FC_FONT = '"Noto Sans SC", "Microsoft YaHei", sans-serif';
function drawFieldCheckTrail(now) {
  const c = fieldCheckCanvas("fc-trail");
  if (!c) return;
  const { ctx, w, h } = c,
    pal = fieldCheckPalette(),
    regions = window.ArcDeckTopology.regions,
    size = Math.min(w, h),
    scale = size / 900;
  fieldCheck.paths ??= regions.map((r) => new Path2D(r.path));
  const { heat, points, links } = M.fieldCheckTrail(fieldCheck.state, now);
  ctx.save();
  ctx.translate((w - size) / 2, (h - size) / 2);
  ctx.scale(scale, scale);
  ctx.beginPath();
  ctx.arc(450, 450, 412, 0, Math.PI * 2);
  ctx.fillStyle = pal.disc;
  ctx.fill();
  ctx.lineWidth = 6;
  ctx.strokeStyle = pal.zoneLine;
  ctx.stroke();
  fieldCheck.paths.forEach((path, i) => {
    ctx.globalAlpha = 1;
    ctx.fillStyle = pal.zone;
    ctx.fill(path);
    if (heat[i] > 0) {
      ctx.globalAlpha = 0.18 + 0.82 * heat[i];
      ctx.fillStyle = pal.heat;
      ctx.fill(path);
    }
    ctx.globalAlpha = 1;
    ctx.lineWidth = 3;
    ctx.strokeStyle = pal.zoneLine;
    ctx.stroke(path);
  });
  ctx.lineCap = "round";
  ctx.strokeStyle = pal.trail;
  for (const link of links) {
    const [x0, y0] = regions[link.from].label,
      [x1, y1] = regions[link.to].label;
    ctx.globalAlpha = link.alpha;
    ctx.lineWidth = 8 + 16 * link.alpha;
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.stroke();
  }
  ctx.fillStyle = pal.trail;
  for (const p of points) {
    const [x, y] = regions[p.zone].label;
    ctx.globalAlpha = p.alpha;
    ctx.beginPath();
    ctx.arc(x, y, 10 + 14 * p.alpha, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
  ctx.fillStyle = pal.text;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = `600 30px Fredoka, ${FC_FONT}`;
  for (const r of regions) ctx.fillText(r.name, r.label[0], r.label[1]);
  ctx.restore();
}
function drawFieldCheckWaterfall(now) {
  const c = fieldCheckCanvas("fc-waterfall");
  if (!c) return;
  const { ctx, w, h } = c,
    pal = fieldCheckPalette(),
    win = M.FIELD_CHECK_WINDOW_MS,
    rows = M.FIELD_CHECK_CHANNELS,
    labelW = 30,
    axisH = 18,
    plotW = Math.max(1, w - labelW - 6),
    rowH = (h - axisH) / rows,
    x = (age) => labelW + plotW * (1 - age / win);
  for (let ch = 1; ch < rows; ch += 2) {
    ctx.fillStyle = pal.zebra;
    ctx.fillRect(labelW, ch * rowH, plotW, rowH);
  }
  // Time grid: 100 ms minor, 500 ms major with labels ("现在" = right edge).
  ctx.font = `500 10px "DM Mono", ${FC_FONT}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  for (let age = 0; age <= win; age += 100) {
    const gx = Math.round(x(age)) + 0.5,
      major = age % 500 === 0;
    ctx.strokeStyle = major ? pal.grid : pal.gridMinor;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(gx, 0);
    ctx.lineTo(gx, h - axisH);
    ctx.stroke();
    if (major) {
      ctx.fillStyle = pal.muted;
      const label = age ? `-${(age / 1000).toFixed(1)}s` : "现在";
      ctx.textAlign = age === 0 ? "right" : age === win ? "left" : "center";
      ctx.fillText(label, age === 0 ? gx + 4 : gx, h - axisH / 2);
    }
  }
  // Group separators between A | B | C | D | E | keys.
  ctx.strokeStyle = pal.grid;
  for (const ch of [8, 16, 18, 26, 34]) {
    const gy = Math.round(ch * rowH) + 0.5;
    ctx.beginPath();
    ctx.moveTo(0, gy);
    ctx.lineTo(labelW + plotW, gy);
    ctx.stroke();
  }
  const fs = Math.max(7, Math.min(10, rowH - 1)),
    every = rowH >= 7 ? 1 : 2;
  ctx.font = `600 ${fs}px "DM Mono", ${FC_FONT}`;
  ctx.textAlign = "right";
  for (let ch = 0; ch < rows; ch += every) {
    ctx.fillStyle = ch >= M.FIELD_CHECK_TOUCH ? pal.text : pal.muted;
    ctx.fillText(M.fieldCheckChannelName(ch, names), labelW - 4, ch * rowH + rowH / 2);
  }
  ctx.textAlign = "left";
  for (const bar of M.fieldCheckBars(fieldCheck.state, now)) {
    const x0 = x(bar.startAge),
      x1 = x(bar.endAge),
      bw = Math.max(2, x1 - x0),
      y = bar.ch * rowH;
    if (bar.ghost) {
      ctx.fillStyle = pal.ghost;
      ctx.fillRect(x0 - 1, y, Math.max(3, bw), rowH);
      continue;
    }
    ctx.fillStyle = pal.group[fieldCheckGroup(bar.ch)];
    ctx.globalAlpha = bar.live ? 1 : 0.85;
    ctx.fillRect(x0, y + 1, bw, Math.max(1, rowH - 2));
    ctx.globalAlpha = 1;
    if (bar.live) {
      ctx.fillStyle = pal.text;
      ctx.fillRect(x1 - 2, y + 1, 2, Math.max(1, rowH - 2));
    }
    if (bw > 38 && rowH >= 8) {
      ctx.fillStyle = pal.text;
      ctx.fillText(bar.durationMs + "ms", x0 + 3, y + rowH / 2);
    }
  }
}
function renderFieldCheckStats() {
  const st = M.fieldCheckStats(fieldCheck.state),
    any = st.touches + st.keyPresses > 0;
  const min = [
    st.minTouchMs !== null && `触摸 ${st.minTouchMs} ms`,
    st.minKeyMs !== null && `按键 ${st.minKeyMs} ms`,
  ]
    .filter(Boolean)
    .join(" · ");
  text("fc-stat-min", min || "—");
  text(
    "fc-stat-sync",
    st.syncPairs ? `${M.fieldCheckSyncText(st.syncMs)} · ${st.syncPairs} 对` : "—",
  );
  text("fc-stat-peak", any ? `${st.peakConcurrent} 区（当前 ${st.concurrent}）` : "—");
  text("fc-stat-ghost", any ? `${st.ghostCount} 次` : "—");
  $("fc-stat-sync").parentElement.dataset.warn = String(
    st.syncMs !== null && Math.abs(st.syncMs) > 10,
  );
  $("fc-stat-ghost").parentElement.dataset.warn = String(st.ghostCount > 0);
}
function renderFieldCheckSource(now) {
  let tone, label, hint;
  if (fieldCheck.drill) {
    tone = "drill";
    label = "模拟演练";
    hint = "演练循环：外圈滑星 → 按键 / A 区同步 → 穿心滑 → 四区齐按 → 一次 10 ms 鬼触。";
  } else if (!connected) {
    tone = "off";
    label = "未连接";
    hint =
      "连接设备后，在圆盘上拍、滑即可实时显示。" +
      (api.kind === "mock" ? "也可以先点「自动演练」看看效果。" : "");
  } else if (last?.game) {
    tone = "idle";
    label = "游戏运行中";
    hint = "游戏正在使用手台，退出游戏后再体检。";
  } else if (now - Math.max(fieldCheck.touchAt, fieldCheck.keysAt) < FIELD_CHECK_STALE_MS) {
    // 采样口径 is spelled out: 20 ms firmware windows vs ~65 ms snapshots.
    const streamed = backend === "curva" && now - fieldCheck.streamAt < FIELD_CHECK_STALE_MS;
    tone = "live";
    label =
      "实时 · " +
      (Caps.LABELS[backend] || backend) +
      (streamed ? " · 20 ms 窗口" : backend === "curva" ? " · 快照约 65 ms" : "");
    hint =
      "像打歌一样拍、滑：轨迹残影 1.5 秒，瀑布图保留最近 3 秒；琥珀色细条 = 疑似鬼触。" +
      (streamed
        ? "采样口径：触摸按固件 300Hz 流的 20 ms 窗口峰值（达到触发阈值即记一次，快照之间的短触也不漏），时长精度 20 ms；按键按约 65 ms 快照。"
        : backend === "curva"
          ? "采样口径：按约 65 ms 状态快照，短于一帧的轻触可能漏记（固件未带 300Hz 流或尚未读到阈值）。"
          : "采样口径：按设备上报的实时帧逐帧记录。");
  } else {
    tone = "idle";
    label = "等待数据";
    hint = "还没收到实时帧：确认已连接触摸，或稍等片刻。";
  }
  const key = tone + label + hint;
  if (key === fieldCheck.sourceKey) return;
  fieldCheck.sourceKey = key;
  $("fc-source").dataset.tone = tone;
  text("fc-source", label);
  text("fc-hint", hint);
}
function fieldCheckFrame() {
  fieldCheck.raf = 0;
  if (!fieldCheckActive()) return;
  const now = performance.now();
  if (fieldCheck.drill) stepFieldCheckDrill(now);
  else releaseStaleFieldCheck(now);
  drawFieldCheckTrail(now);
  drawFieldCheckWaterfall(now);
  if (now - fieldCheck.uiAt >= 120) {
    fieldCheck.uiAt = now;
    renderFieldCheckStats();
    renderFieldCheckSource(now);
  }
  fieldCheck.raf = requestAnimationFrame(fieldCheckFrame);
}
function openFieldCheck() {
  const dialog = $("field-check-dialog");
  if (dialog.open || onlineUpdate.active) return;
  fieldCheck.drill = null;
  $("fc-drill").hidden = api.kind !== "mock";
  $("fc-drill").setAttribute("aria-pressed", "false");
  text("fc-drill", "自动演练");
  resetFieldCheck();
  showToolDialog(dialog);
  updatePrimeStream();
  if (!fieldCheck.raf) fieldCheck.raf = requestAnimationFrame(fieldCheckFrame);
}
function closeFieldCheck() {
  const dialog = $("field-check-dialog");
  if (dialog.open) dialog.close();
}
$("field-check-open").addEventListener("click", openFieldCheck);
$("fc-close").addEventListener("click", closeFieldCheck);
$("fc-reset").addEventListener("click", () => {
  resetFieldCheck();
  renderFieldCheckStats();
  toast(fieldCheck.drill ? "已清空，演练从头开始" : "已清空实战体检记录");
});
$("fc-drill").addEventListener("click", () => {
  if (api.kind !== "mock") return;
  setFieldCheckDrill(!fieldCheck.drill);
});
$("field-check-dialog").addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || event.defaultPrevented) return;
  event.preventDefault();
  closeFieldCheck();
});
$("field-check-dialog").addEventListener("close", () => {
  if (fieldCheck.raf) cancelAnimationFrame(fieldCheck.raf);
  fieldCheck.raf = 0;
  fieldCheck.drill = null;
  updatePrimeStream();
});

/* ---------- 图文上手手册 + 故障自查卡 (6 tabs) ---------- */
const HELP_TAB_IDS = M.HELP_GUIDE_TABS.map((tab) => tab.id);
const HELP_TAB_KEYS = new Set(["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"]);
let helpTab = HELP_TAB_IDS[0];
function selectHelpTab(id, focus = false) {
  helpTab = HELP_TAB_IDS.includes(id) ? id : HELP_TAB_IDS[0];
  for (const tid of HELP_TAB_IDS) {
    const tab = $("help-tab-" + tid),
      on = tid === helpTab;
    tab.setAttribute("aria-selected", String(on));
    tab.tabIndex = on ? 0 : -1;
    $("help-panel-" + tid).hidden = !on;
  }
  if (focus) $("help-tab-" + helpTab).focus();
}
function openHelpGuide(tab = helpTab) {
  const dialog = $("help-guide-dialog");
  selectHelpTab(tab);
  if (!dialog.open) dialog.showModal();
  $("help-tab-" + helpTab).focus();
}
function closeHelpGuide() {
  const dialog = $("help-guide-dialog");
  if (dialog.open) dialog.close();
}
$("help-guide-btn").addEventListener("click", () => openHelpGuide());
for (const id of ["help-guide-x", "help-guide-close"])
  $(id).addEventListener("click", closeHelpGuide);
$("help-guide-tabs").addEventListener("click", (event) => {
  const tab = event.target.closest("[data-help-tab]");
  if (tab) selectHelpTab(tab.dataset.helpTab);
});
$("help-guide-tabs").addEventListener("keydown", (event) => {
  if (!HELP_TAB_KEYS.has(event.key)) return;
  event.preventDefault();
  const next = M.helpGuideTabStep(HELP_TAB_IDS.indexOf(helpTab), event.key, HELP_TAB_IDS.length);
  selectHelpTab(HELP_TAB_IDS[next], true);
});
$("help-guide-dialog").addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || event.defaultPrevented) return;
  event.preventDefault();
  closeHelpGuide();
});
// A click on the dimmed backdrop (outside the dialog box) closes the guide.
$("help-guide-dialog").addEventListener("click", (event) => {
  const dialog = event.currentTarget;
  if (event.target !== dialog) return;
  const r = dialog.getBoundingClientRect();
  if (
    event.clientX < r.left ||
    event.clientX > r.right ||
    event.clientY < r.top ||
    event.clientY > r.bottom
  )
    closeHelpGuide();
});
bind("refresh", async () => {
  await refresh();
  await refreshCurvaIto();
});
bind("toggle-maximize", () => api.call("toggle-maximize"));
bind("connect", async () => {
  if (!$("ports").value) throw Error("请先选择管理接口");
  await api.call("connect", $("ports").value);
});
bind("disconnect", async () => {
  if ((await confirmUnsaved("disconnect")) === "cancel" || !connected) return;
  // Hand the reader back before the management port closes.
  if (
    reader.scanOn ||
    reader.status?.studioScan === true ||
    reader.scanReleasePending
  ) {
    reader.scanOn = false;
    cancelReaderRelease();
    await api
      .call("action", "nfc-scan", { enabled: false })
      .catch(() => {});
  }
  await api.call("disconnect");
});
$("ports").addEventListener("change", () => {
  // renderBindingChoices() never preselects one Prime Keys' touch board for
  // another (touch picks are kept per Keys serial).
  lastBoard =
    inventory.boards.find(
      (board) => board.path && board.path === $("ports").value,
    ) || null;
  renderBindingChoices();
  renderDeck();
  controls();
});
bind("bind-board", async () => {
  const owner = Deck.keysId(selectedBoard());
  if (await api.call("bind-board", $("ports").value, $("deck-binding").value)) {
    touchPicks.delete(owner);
    toast("游戏绑定已保存；重启游戏生效。");
    await refresh();
  }
});
$("com-prime-role").addEventListener("change", renderComTargets);
bind("adapt-com", async () => {
  const epoch = editEpoch;
  if (pendingInline.size) throw Error("请等待灵敏度修改完成后再适配端口");
  if (config && Number($("role").value) !== config.role)
    throw Error("1P／2P 还有未应用的编辑，请先应用参数、保存并复位设备");
  $("com-restart").hidden = true;
  $("com-details").hidden = true;
  text("com-log", "");
  comAdapting = true;
  showComStatus({ message: "正在读取设备角色并检查端口…" });
  try {
    const preview = backend === "prime-touch-only"
      ? await api.call("com-preview", Number($("com-prime-role").value))
      : await api.call("com-preview");
    if (epoch !== editEpoch) return;
    // The preview's own reader port decides the 4th slot (plan.nfc is only
    // planned when the module is ready and Windows lists a live MI_09).
    setCurrentCom({
      ...currentCom,
      role: preview.plan.role,
      current: preview.current,
      plan: preview.plan,
      nfcReady: preview.nfcReady,
    });
    if (!(await confirmCom(preview)) || epoch !== editEpoch) {
      showComStatus({ message: "已取消，端口未修改。" });
      return;
    }
    const result = await api.call("com-apply", preview.token);
    showComStatus(result);
    if (result?.ok && result.plan) {
      const { touch, lighting, management, nfc } = result.plan;
      setCurrentCom({
        ...currentCom,
        role: result.plan.role,
        current: { touch, lighting, management, nfc: nfc ?? null },
        plan: result.plan,
        nfcReady: result.nfcReady,
      });
    }
    toast(
      result.ok ? result.message : result.error || result.message,
      !result.ok,
    );
    await refresh().catch(() => {});
    await refreshCurrentCom({ keepStatus: true }).catch(() => {});
  } catch (e) {
    showComStatus({ ok: false, message: e.message });
    throw e;
  } finally {
    comAdapting = false;
  }
});
function confirmCom(preview) {
  const dialog = $("com-confirm"),
    rows = $("com-confirm-rows");
  rows.replaceChildren();
  text("com-confirm-role", preview.plan.role + "P");
  for (const [kind, label] of [
    ["touch", "触摸"],
    ["lighting", "灯光"],
    ["management", "管理"],
    ["nfc", "读卡器"],
  ]) {
    if (!preview.plan[kind]) continue;
    const row = document.createElement("div");
    row.className = "com-change-row";
    for (const value of [
      label,
      preview.current?.[kind] || "—",
      "→",
      preview.plan[kind],
    ]) {
      const span = document.createElement("span");
      span.textContent = value;
      row.append(span);
    }
    rows.append(row);
  }
  const changes = preview.plan.changes.filter((c) => c.kind === "conflict");
  text(
    "com-confirm-conflicts",
    changes.length
      ? changes.map((c) => `${c.label}：${c.from} → ${c.to}`).join("\n")
      : "没有其他设备需要迁移。",
  );
  dialog.returnValue = "";
  showCabinetDialog(dialog);
  return new Promise((resolve) =>
    dialog.addEventListener(
      "close",
      () => resolve(dialog.returnValue === "apply"),
      { once: true },
    ),
  );
}
$("com-confirm-cancel").addEventListener("click", () =>
  $("com-confirm").close("cancel"),
);
$("com-confirm-apply").addEventListener("click", () =>
  $("com-confirm").close("apply"),
);
async function loadPsocBaud() {
  const epoch = comEpoch;
  try {
    const value = await api.call("action", "psoc-link-read");
    if (!connected || epoch !== comEpoch) return;
    if (!value?.supported || ![230400, 222222].includes(value.baud))
      throw Error("设备未返回有效的接收速率");
    $("psoc-baud").value = value.baud;
    psocActiveBaud = value.baud;
    psocLinkReady = true;
  } catch (error) {
    if (!connected || epoch !== comEpoch) return;
    psocActiveBaud = null;
    psocLinkReady = false;
    psocLinkNote = "速率读取失败，请重新读取设备。";
    throw error;
  } finally {
    if (connected && epoch === comEpoch) {
      renderPsocLinkStatus();
      controls();
    }
  }
}
function psocDirtyLabel(s) {
  return s?.linkDirty == null ? "速率保存状态未知" :
    s.linkDirty ? "速率未保存" : "速率无待保存更改";
}
function renderPsocLinkStatus() {
  if (!caps.has("psoc-link")) return;
  const running = psocActiveBaud && config
    ? "设备读回：" + (config.psocFormat ? "新格式" : "旧格式") + " · " + psocActiveBaud + "。"
    : "设备格式和速率待核对。";
  const pending = psocActiveBaud && config &&
    (Number($("psoc-format").value) !== config.psocFormat || Number($("psoc-baud").value) !== psocActiveBaud);
  const note = psocLinkNote || (last?.dirty ? "主配置未保存。" : "") + psocDirtyLabel(last) + "。";
  const label = running + (pending ? "选择尚未应用。" : "") + note;
  if ($("psoc-link-status").textContent !== label) text("psoc-link-status", label);
}
for (const id of ["psoc-format", "psoc-baud"]) {
  $(id).addEventListener("change", () => {
    psocLinkNote = "";
    renderPsocLinkStatus();
  });
}
bind("apply-psoc-baud", async () => {
  if (!psocLinkReady || !connected || !caps.has("psoc-link") || !draft) return;
  const epoch = editEpoch;
  const current = () => epoch === editEpoch && connected && caps.has("psoc-link");
  const action = async (name, arg) => {
    if (!current()) throw Error("设备连接已变化");
    const result = await api.call("action", name, arg);
    if (!current()) throw Error("设备连接已变化");
    return result;
  };
  try {
    const result = await M.saveCurvaReceive(action,
      Number($("psoc-format").value), Number($("psoc-baud").value));
    if (!current()) return;
    // Do not fill(): it would discard unsent map/key/threshold drafts.
    config.psocFormat = draft.psocFormat = result.config.psocFormat;
    psocActiveBaud = result.baud;
    psocLinkNote = "保存已确认，参数核对通过。请另查有效帧和接收异常。";
    toast(psocLinkNote);
  } catch (error) {
    if (!current()) return;
    psocActiveBaud = null;
    psocLinkNote = error.message;
    // ACK loss may leave either setting active. Refresh RAM, not the selectors.
    try {
      const result = await M.readCurvaReceive(action);
      if (!current()) return;
      config.psocFormat = result.config.psocFormat;
      psocActiveBaud = result.baud;
      if (result.state.dirty) otherRamDirty = true;
    } catch { /* Keep the uncertain state and the original error. */ }
    if (current()) throw error;
  } finally {
    if (current()) renderPsocLinkStatus();
  }
});
bind("curva-preset-map", () => {
  if (!connected || !caps.has("touch-curva") || !draft || last?.game) return;
  draft.map = [...M.CURVA_ZERO_MAP];
  renderMapping();
  toast("已载入 Curva Zero 草稿：C2→CH10、E7→CH9。未改灵敏度，请核对后再应用。");
});
$("table-clear").addEventListener("click", () => {
  selected.clear();
  refreshSelection();
});
$("select-all").addEventListener("click", () => {
  for (let i = 0; i < 34; i++) selected.add(i);
  refreshSelection();
});
bind("batch-selected", () =>
  applyThresholds([...selected], ensureInput("batch-threshold")),
);
bind("batch-all", () =>
  applyThresholds(
    Array.from({ length: 34 }, (_, i) => i),
    ensureInput("batch-threshold"),
  ),
);
// The read/apply/save row on the config card edits PRIME touch params when a
// PRIME board provides the touch, otherwise the RP2040 configuration.
bind("read-config", async () => {
  if (caps.has("touch-prime")) {
    setPrime(await api.call("prime-read"));
    toast("PRIME 参数已读取");
    return;
  }
  const epoch = editEpoch;
  const actual = await api.call("action", "read");
  if (epoch !== editEpoch || !connected) return;
  fill(actual);
  if (caps.has("psoc-link")) await loadPsocBaud();
  if (epoch !== editEpoch || !connected) return;
  await refreshCurvaIto();
  toast("参数已读取");
});
async function applyRp2040() {
  const before = config?.threshold ? [...config.threshold] : null,
    actual = await api.call("action", "apply", currentDraft());
  rebaseCurvaAfterEdit(before, actual?.threshold);
  fill(actual);
  otherRamDirty = true;
  toast("参数已应用并读回核对；保存后断电保留。");
}
const sameConfig = (a, b) =>
  Object.keys(a).every((k) => JSON.stringify(a[k]) === JSON.stringify(b[k]));
async function saveRp2040(verify = false) {
  const epoch = editEpoch,
    c = currentDraft(),
    actual = await api.call("action", "read");
  if (!sameConfig(c, actual)) throw Error("还有未应用的编辑，请先应用参数");
  if (epoch !== editEpoch) return;
  await api.call("action", "save");
  if (epoch !== editEpoch) return;
  if (verify && !sameConfig(actual, await api.call("action", "read")))
    throw Error("保存后设备读回与写入值不一致");
  if (epoch !== editEpoch) return;
  savedConfig = structuredClone(actual);
  otherRamDirty = false;
  inlineSavePending = false;
  psocLinkNote = "";
  toast(caps.has("psoc-link") ? "主配置已保存，接收速率在高级设置中单独保存。" : "设备参数已保存");
}
bind("apply-config", async () => {
  if (!caps.has("touch-prime")) return applyRp2040();
  const zones = primeChanges();
  if (!zones.length) {
    toast("没有需要应用的修改");
    return;
  }
  const { actual, bad } = await writePrimeZones(zones, false);
  otherRamDirty = true;
  setPrime(actual);
  if (!bad)
    toast(`已应用 ${zones.length} 个分区并读回核对；保存后断电保留。`);
});
async function saveConfig(verify = false) {
  if (!caps.has("touch-prime")) return saveRp2040(verify);
  if (primeChanges().length) throw Error("还有未应用的编辑，请先应用参数");
  if (await savePrimeParams(editEpoch)) toast("PRIME 参数已保存到触摸板 Flash");
}
bind("save-config", saveConfig);
bind("keys-apply", applyRp2040);
bind("keys-save", saveRp2040);
bind("export-config", async () => {
  const format = $("config-format").value;
  if (!format) throw Error("当前硬件没有可导出的配置格式");
  const payload =
    format === "prime-json" ? primeParams(primeDraft) : currentDraft();
  if (await api.call("export-config", payload, fileMetadata, format))
    toast("配置已导出");
});
bind("import-config", async () => {
  const epoch = editEpoch;
  const imported = await api.call(
    "import-config",
    draft ? currentDraft() : null,
  );
  if (epoch !== editEpoch || !connected) return;
  if (imported?.prime) {
    // Only PRIME presets (arcdeck-prime-v1) reach here; the host rejects
    // Curva INI/JSON for Prime hardware before parsing.
    if (!caps.has("config-prime") || !primeDraft)
      throw Error("当前硬件不能导入 PRIME 预设");
    const p = P.validateParams(imported.prime, prime.fw);
    primeDraft = { ...primeDraft, ...primeParams(p) };
    renderPrime();
    controls();
    toast(imported.note || "PRIME 预设已载入，应用后写入触摸板。");
    return;
  }
  if (imported) {
    clearTimeout(inlineTimer);
    pendingInline.clear();
    document.activeElement?.blur();
    const c = imported.config;
    fileMetadata = imported.metadata;
    draft = structuredClone(c);
    $("role").value = c.role;
    $("psoc-format").value = c.psocFormat;
    renderMapping();
    renderThresholds();
    renderFunctionKeys();
    refreshSelection();
    toast(imported.note);
  }
});
window.addEventListener(
  "keydown",
  (event) => {
    if (listening === null) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.code === "Escape") {
      listening = null;
      renderFunctionKeys();
      return;
    }
    if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) {
      toast("请选择单个按键，不使用组合键", true);
      return;
    }
    const usage = M.keyUsage(event.code);
    if (usage === null) {
      toast("此按键暂不支持，请换一个按键", true);
      return;
    }
    // `listening` is the key index 0..13 (8 main keys, then 6 function keys).
    const index = listening,
      fromOverview = page === "overview" && index >= 8;
    listening = null;
    if (busy || !connected || !config || !draft) {
      renderFunctionKeys();
      return;
    }
    run(async () => {
      const epoch = editEpoch;
      const next = structuredClone(config);
      next.key[index] = usage;
      let save = false;
      if (fromOverview) {
        const hasOtherDirty =
          otherRamDirty ||
          (!inlineSavePending && (last === null || !!last.dirty));
        save =
          !hasOtherDirty ||
          confirmDesktop(
            "参数与映射中有尚未保存的试用修改，是否一并保存到设备 Flash？取消则仅将本次功能键绑定应用到 RAM。",
          );
      }
      const actual = await api.call("action", "apply", next);
      if (epoch !== editEpoch) return;
      config = structuredClone(actual);
      draft.key[index] = actual.key[index];
      if (save) {
        try {
          await api.call("action", "save");
        } catch (e) {
          if (epoch === editEpoch) inlineSavePending = true;
          renderFunctionKeys();
          throw Error(
            keyLabel(index) +
              " 已绑定 " +
              M.keyName(usage) +
              "，但写入 Flash 失败：" +
              e.message,
          );
        }
        if (epoch !== editEpoch) return;
        otherRamDirty = false;
        inlineSavePending = false;
      } else {
        otherRamDirty = true;
      }
      renderFunctionKeys();
      toast(
        save
          ? keyLabel(index) + " 已绑定 " + M.keyName(usage) + " 并保存生效"
          : keyLabel(index) + " 已绑定 " + M.keyName(usage) + "；保存后断电保留。",
      );
    });
  },
  true,
);
$("curva-optical-ready").addEventListener("change", controls);
$("curva-optical-channel").addEventListener("change", () => {
  $("curva-optical-ready").checked = false;
  controls();
});
$("curva-optical-toggle").addEventListener("click", () => {
  // Diagnostic only: never auto-flush pending threshold/key edits to start it.
  if (!connected || backend !== "curva" || !connCaps.curvaOpticalLab || busy) return;
  const epoch = editEpoch, mask = curvaOptical?.selected ? 0 : Number($("curva-optical-channel").value);
  if (mask && (!$("curva-optical-ready").checked || last?.game)) return;
  $("curva-optical-ready").checked = false;
  run(async () => {
    const state = await api.call("action", "curva-optical", { mask, rested: !!mask });
    if (epoch !== editEpoch) return;
    curvaOptical = M.curvaOpticalEvidence(null, state);
    renderPresence();
  });
});
$("presence-mode").addEventListener("change", () => {
  $("presence-inputs").hidden = $("presence-mode").value !== "manual";
  controls();
});
$("light-brightness").addEventListener("input", () =>
  text("brightness-value", $("light-brightness").value + "%"),
);
async function savePreferences() {
  lightSaving = true;
  lightApplyError = "";
  cabinetEmit?.("state");
  try {
    prefs = M.validatePreferences(
      await api.call("save-preferences", M.validatePreferences(collectPreferences())),
    );
  } catch (error) {
    lightApplyError = error.message;
    throw error;
  } finally {
    lightSaving = false;
    cabinetEmit?.("state");
  }
  showPreferences();
  renderPresence();
  renderLightingNote();
  controls();
  toast("软件设置已保存");
}
bind("save-preferences", savePreferences);
bind("save-presence", savePreferences);
bind("pause-wave", () => {
  paused = !paused;
  text("pause-wave", paused ? "继续" : "暂停");
});
bind("clear-wave", () => {
  rows = [];
  text("capture-count", "0 / 3000 帧");
  draw();
});
bind("export-csv", async () => {
  if (!rows.length) throw Error("尚无采样");
  if (await api.call("export-csv", rows)) toast("CSV 已导出");
});
$("wave-channel").addEventListener("change", draw);
// UF2 identity comes from the embedded ArcDeckFwMeta (host-validated); the
// page re-checks target_kind against the connected hardware and offers no
// override when they differ (decision D1).
bind("choose-firmware", async () => {
  resetFirmwareImage();
  let image;
  try {
    image = await api.call("choose-firmware");
  } catch (e) {
    resetFirmwareImage("校验未通过，禁止写入：\n" + e.message);
    throw e;
  }
  if (!image) return;
  const expect = Caps.UF2_KIND[backend];
  if (connected && image.targetKind !== expect) {
    resetFirmwareImage(
      `${image.name}\n固件目标 ${image.targetKindName || image.targetKind}，与当前硬件（${Caps.LABELS[backend]}）不符；禁止跨硬件刷写。`,
    );
    throw Error("固件目标与当前硬件不符，已禁止刷写");
  }
  imageReady = true;
  imageKind = image.targetKind;
  text("target-version", image.version);
  $("firmware-detail").hidden = false;
  text(
    "firmware-detail",
    `${image.name}\n${image.target} · ${image.targetKindName} (target_kind ${image.targetKind})\n${image.bytes} 字节\nSHA-256 ${image.sha256}\n自识别校验通过，尚未写入。`,
  );
  toast("固件自识别校验通过");
});
bind("enter-boot", async () => {
  await api.call("enter-boot");
  toast("等待 BOOTSEL 启动盘出现");
});
bind("install-firmware", async () => {
  if (!api.capabilities?.bootselVerify)
    throw Error("当前宿主无法核对启动盘上的现有固件，已禁止写入");
  const result = await api.call("install-firmware");
  if (result) toast(result.message);
});
// ---- PRIME: batch edit, presets, optimiser, advanced drawer, firmware ----
bind("prime-batch-selected", () => applyPrimeBatch([...selected]));
bind("prime-batch-all", () =>
  applyPrimeBatch(Array.from({ length: 34 }, (_, i) => i)),
);
bind("curva-calibrate-auto", async () => openOptimiser("curva"));
bind("prime-optimise", async () => openOptimiser("prime"));
$("opt-start").addEventListener("click", () => {
  if (optimiser?.verified) {
    if (busy) return;
    stopOptimiser({ resumeStream: false });
    void openPrimeTest();
    return;
  }
  run(async () => {
    try {
      await runOptimiser();
    } catch (e) {
      if (e.cancelled) return;
      if (optimiser) {
        optimiser.running = false;
        optimiser.releasing = false;
        simulate("press", null);
        simulate("curva-cal", false);
        setOptLive(null);
        $("opt-profiles").hidden = true;
        $("opt-skip").hidden = true;
        $("opt-skip").disabled = false;
        text("opt-skip", "跳过此区");
        $("opt-start").hidden = false;
        text("opt-start", "重新开始");
        text("opt-step", "采集失败：" + e.message);
        touchSelection = null;
        refreshSelection();
      }
      throw e;
    }
  });
});
$("opt-skip").addEventListener("click", () => {
  if (!optimiser || !optimiser.running) return;
  if (optimiser.releasing) optimiser.skipRelease = true;
  else optimiser.skip = true;
});
$("opt-apply").addEventListener("click", () => run(applyOptimiser));
$("opt-cancel").addEventListener("click", () => stopOptimiser());
$("prime-optimiser").addEventListener("cancel", (e) => {
  if (optimiser?.applying) e.preventDefault();
});
$("prime-optimiser").addEventListener("close", () => stopOptimiser({ force: true }));
$("prime-advanced-open").addEventListener("click", togglePrimeAdvanced);
$("prime-advanced-cancel").addEventListener("click", closePrimeAdvanced);
bind("prime-advanced-confirm", openPrimeAdvanced);
bind("prime-rate-apply", () =>
  applyAdvanced(advancedEntries("reportRateHz")),
);
bind("prime-filter-apply", () =>
  applyAdvanced(advancedEntries("filterShift", "adaptive")),
);
bind("prime-zfilter-apply", () => applyAdvanced(advancedEntries("zoneFilter")));
bind("prime-adelay-apply", () => applyAdvanced(advancedEntries("aDelay")));
bind("prime-base-apply", () =>
  applyAdvanced(advancedEntries("baseline", "baseTune", "agc", "recipe")),
);
$("prime-acclut-default").addEventListener("click", () => {
  P.FACTORY.accLut.forEach(([lo, hi], i) => {
    $("prime-acc-lo-" + i).value = lo;
    $("prime-acc-hi-" + i).value = hi;
  });
  toast("已填入出厂 ACC LUT；点击“应用 ACC LUT”写入。");
});
bind("prime-acclut-apply", () => applyAdvanced(advancedEntries("accLut")));
bind("prime-fw-choose", choosePrimeFirmware);
bind("prime-fw-flash", flashPrime);
$("prime-flash-ack").addEventListener(
  "change",
  () => ($("prime-flash-go").disabled = !$("prime-flash-ack").checked),
);
$("prime-flash-cancel").addEventListener("click", () =>
  $("prime-flash-confirm").close("cancel"),
);
$("prime-flash-go").addEventListener("click", () =>
  $("prime-flash-confirm").close("go"),
);
// ---- Cute Candy Dark Mode Toggle ----
function applyTheme(theme) {
  const dark = theme === "dark";
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  const btn = $("theme-toggle");
  if (btn) {
    btn.setAttribute("aria-pressed", String(dark));
    const label = dark ? "切换浅色模式" : "切换暗黑模式";
    btn.title = label;
    btn.setAttribute("aria-label", label);
  }
  try {
    window.localStorage?.setItem("arcdeck.theme", dark ? "dark" : "light");
  } catch {}
  if (typeof page !== "undefined" && page === "advanced") draw();
}
(function initTheme() {
  let saved = "light";
  try {
    if (window.localStorage?.getItem("arcdeck.theme") === "dark") saved = "dark";
  } catch {}
  applyTheme(saved);
})();
$("theme-toggle").addEventListener("click", () => {
  applyTheme(
    document.documentElement.dataset.theme === "dark" ? "light" : "dark",
  );
});

// ---- Hardware Input Delay & Metronome Latency Self-Test ----
function clampDelayUi(v) {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(M.METRONOME_MAX_UI_DELAY_MS, n));
}
function setDelayInputs(touchMs, buttonMs) {
  const t = clampDelayUi(touchMs),
    b = clampDelayUi(buttonMs);
  $("delay-touch-input").value = String(t);
  $("delay-touch-range").value = String(t);
  $("delay-button-input").value = String(b);
  $("delay-button-range").value = String(b);
}
function renderDelayStatus() {
  const curva = caps.has("touch-curva"),
    touchPrime = caps.has("touch-prime"),
    rp = caps.has("rp2040");
  if (!connected) {
    text("delay-support", "未连接");
    text("delay-note", "连接设备后读取硬件延迟设置。");
    return;
  }
  const hasTouchDelay = curva
      ? !!rpDelay?.supported
      : touchPrime
        ? primeTouchDelaySupported
        : false,
    hasBtnDelay = rp ? !!rpDelay?.supported : false;
  if (!hasTouchDelay && !hasBtnDelay) {
    text("delay-support", "升级固件");
    text(
      "delay-note",
      !rp && touchPrime
        ? "当前 PRIME 触摸板固件版本过低，请先在“固件与更新”升级至 4.28 或更新固件以启用 A 区延迟。"
        : "当前固件暂不支持硬件输入延迟；请先在“固件与更新”升级新版固件。",
    );
    return;
  }
  if (rp && !rpDelay?.supported && touchPrime && primeTouchDelaySupported) {
    text("delay-support", "部分支持");
    text(
      "delay-note",
      "PRIME 内屏 A 区延迟可用；主按键延迟需更新 Prime Keys 固件后启用。",
    );
    return;
  }
  text("delay-support", "设备已支持");
  if (rpDelay?.saved === false) {
    text(
      "delay-note",
      "输入延迟已应用到 RAM，退出游戏并松开按键后再次点击保存即可断电保留。",
    );
    return;
  }
  const parts = [];
  if (hasTouchDelay)
    parts.push(
      curva
        ? `A 区触摸 ${rpDelay.touchDelayMs} ms`
        : primeTouchDelayUniform
          ? `A 区触摸 ${primeTouchDelayMs} ms`
          : "A 区触摸 自定义（可在高级设置分区分设）",
    );
  if (hasBtnDelay) parts.push(`主按键 ${rpDelay.buttonDelayMs} ms`);
  text(
    "delay-note",
    `当前硬件延迟：${parts.join(" · ")}（COM 与 IO 模式均全局生效，断电保留）。`,
  );
}
async function loadDelays() {
  const epoch = delaySyncEpoch;
  if (!connected) return;
  let touchMs = 0,
    btnMs = 0;
  if (caps.has("rp2040")) {
    try {
      const res = await api.call("action", "delay-read");
      if (epoch !== delaySyncEpoch || !connected) return;
      rpDelay = res;
      if (res?.supported) {
        btnMs = res.buttonDelayMs || 0;
        if (caps.has("touch-curva")) touchMs = res.touchDelayMs || 0;
      }
    } catch {
      if (epoch !== delaySyncEpoch) return;
      rpDelay = { supported: false };
    }
  }
  if (caps.has("touch-prime")) {
    try {
      const adv = await api.call("prime-advanced-read");
      if (epoch !== delaySyncEpoch || !connected) return;
      const fw = prime?.fw || adv?.fw;
      primeTouchDelaySupported = !!P.features(fw).aDelay;
      const vals = (adv?.aDelay || []).filter(
        (v) => Number.isInteger(v) && v >= 0,
      );
      primeTouchDelayUniform =
        vals.length > 0 &&
        vals.every((v) => v === vals[0]) &&
        vals[0] <= M.METRONOME_MAX_UI_DELAY_MS;
      primeTouchDelayDirty = false;
      primeTouchDelayMs = vals.length ? vals[0] : 0;
      touchMs = clampDelayUi(primeTouchDelayMs);
    } catch {
      if (epoch !== delaySyncEpoch) return;
      primeTouchDelaySupported = false;
      primeTouchDelayUniform = true;
      primeTouchDelayDirty = false;
      primeTouchDelayMs = 0;
    }
  }
  if (epoch !== delaySyncEpoch || !connected) return;
  curvaTouchDelayDirty = false;
  buttonDelayDirty = false;
  setDelayInputs(touchMs, btnMs);
  renderDelayStatus();
  controls();
}
async function applyHardwareDelay(
  touchMs,
  buttonMs,
  { touchChanged = true, buttonChanged = true } = {},
) {
  if (!connected) throw Error("请先连接设备");
  const epoch = editEpoch;
  const t = clampDelayUi(touchMs),
    b = clampDelayUi(buttonMs);
  const curva = caps.has("touch-curva"),
    touchPrime = caps.has("touch-prime"),
    rp = caps.has("rp2040");
  const writeTouchPrime = touchPrime && (touchChanged || !rp);
  if (rp && buttonChanged && b > 0 && !rpDelay?.supported)
    throw Error("当前 RP2040 固件暂不支持主按键延迟，请先更新固件");
  if (curva && touchChanged && t > 0 && !rpDelay?.supported)
    throw Error("当前 Curva 固件暂不支持硬件触摸延迟，请先更新固件");
  if (writeTouchPrime && t > 0 && !primeTouchDelaySupported)
    throw Error("当前 PRIME 触摸板固件暂不支持 A 区延迟，请先更新 PRIME 固件");
  let anySaved = false;
  const writeRp =
    rp &&
    rpDelay?.supported &&
    (buttonChanged ||
      (curva && touchChanged) ||
      rpDelay.saved === false ||
      !writeTouchPrime);
  if (writeRp) {
    // Preserve untouched firmware values (e.g. >500ms) instead of overwriting
    // them with the clamped UI value when the user only edited the other axis.
    const nextBtn = buttonChanged ? b : rpDelay.buttonDelayMs;
    const nextTouch = curva
      ? touchChanged
        ? t
        : rpDelay.touchDelayMs
      : 0;
    const res = await api.call("action", "delay-apply", {
      buttonDelayMs: nextBtn,
      touchDelayMs: nextTouch,
    });
    if (epoch !== editEpoch || !connected) return;
    rpDelay = res;
    if (buttonChanged) buttonDelayDirty = false;
    if (curva && touchChanged) curvaTouchDelayDirty = false;
    anySaved = true;
  }
  let primeSaved = true;
  if (writeTouchPrime && primeTouchDelaySupported) {
    const hasPrimeDirty =
      otherRamDirty ||
      primePresetUncertain ||
      !!prime?.dirty ||
      !!pendingPrime.size ||
      !!primeChanges().length;
    primeSaved =
      !hasPrimeDirty ||
      confirmDesktop(
        "参数与映射或高级设置中有尚未保存的 PRIME 试用修改，是否一并保存到触摸板 Flash？取消则仅将 A 区延迟应用到 RAM。",
      );
    const arr = Array(8).fill(t);
    await api.call("prime-advanced-apply", { key: "aDelay", value: arr });
    if (epoch !== editEpoch || !connected) return;
    if (primeSaved) {
      await api.call("prime-save");
      if (epoch !== editEpoch || !connected) return;
      otherRamDirty = false;
      inlineSavePending = false;
      if (prime) prime.dirty = false;
      if (primeDraft) primeDraft.dirty = false;
    } else {
      otherRamDirty = true;
      if (prime) prime.dirty = true;
      primeRamFields.add(ADVANCED_FIELDS.aDelay.label);
    }
    primeTouchDelayMs = t;
    primeTouchDelayUniform = true;
    primeTouchDelayDirty = false;
    for (let i = 0; i < 8; i++) {
      const el = $("prime-ad-" + i);
      if (el) el.value = String(t);
    }
    if (advancedShown) advancedShown.aDelay = advancedForm().aDelay;
    renderPrime();
    anySaved = true;
  }
  if (!anySaved) throw Error("当前设备固件暂不支持硬件输入延迟");
  setDelayInputs(
    curva ? rpDelay.touchDelayMs : clampDelayUi(primeTouchDelayMs),
    rp && rpDelay?.supported ? rpDelay.buttonDelayMs : 0,
  );
  renderDelayStatus();
  controls();
  toast(
    rpDelay?.saved === false
      ? "延迟已应用到 RAM（游戏活动中暂缓写 Flash）"
      : !primeSaved
        ? "A 区延迟已应用到 RAM（保留其他 PRIME 未保存试用状态）"
        : "输入延迟已应用并保存到设备",
  );
}
for (const [rangeId, inputId, isTouch] of [
  ["delay-touch-range", "delay-touch-input", true],
  ["delay-button-range", "delay-button-input", false],
]) {
  const markDirty = () => {
    if (isTouch) {
      primeTouchDelayDirty = true;
      curvaTouchDelayDirty = true;
    } else {
      buttonDelayDirty = true;
    }
  };
  $(rangeId).addEventListener("input", () => {
    $(inputId).value = $(rangeId).value;
    markDirty();
  });
  $(inputId).addEventListener("input", () => {
    if ($(inputId).value === "") return;
    const v = clampDelayUi($(inputId).value);
    $(rangeId).value = String(v);
    markDirty();
  });
  $(inputId).addEventListener("blur", () => {
    const v = clampDelayUi($(inputId).value);
    $(inputId).value = String(v);
    $(rangeId).value = String(v);
  });
}
bind("delay-apply", () =>
  applyHardwareDelay(
    Number($("delay-touch-input").value),
    Number($("delay-button-input").value),
    {
      touchChanged: caps.has("touch-curva")
        ? curvaTouchDelayDirty
        : primeTouchDelayDirty || !caps.has("rp2040"),
      buttonChanged: buttonDelayDirty,
    },
  ),
);
bind("delay-reset", () =>
  applyHardwareDelay(0, 0, { touchChanged: true, buttonChanged: true }),
);

function playMeterTick(accent = false) {
  if (meter.muted) return;
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    if (!meter.audioCtx) meter.audioCtx = new Ctx();
    const ctx = meter.audioCtx;
    if (ctx.state === "suspended") ctx.resume().catch(() => {});
    const now = ctx.currentTime,
      osc = ctx.createOscillator(),
      gain = ctx.createGain();
    osc.type = accent ? "triangle" : "sine";
    osc.frequency.setValueAtTime(accent ? 1046.5 : 783.99, now);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(accent ? 0.16 : 0.11, now + 0.004);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.045);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.05);
  } catch {}
}
function meterFlash(cls) {
  const stage = $("meter-stage");
  if (!stage) return;
  stage.classList.remove("is-beat", "is-hit");
  void stage.offsetWidth;
  stage.classList.add(cls);
  setTimeout(() => stage.classList.remove(cls), 140);
}
function stopLatencyMeter(closeDialog = false) {
  if (meter.rafId) {
    cancelAnimationFrame(meter.rafId);
    meter.rafId = 0;
  }
  const wasActive = meter.active;
  meter.active = false;
  meter.phase = "idle";
  meter.lastBeatIdx = -1;
  $("meter-stage")?.classList.remove("is-beat", "is-hit");
  $("meter-ring-pulse")?.style.setProperty("--meter-scale", "1");
  $("meter-ring-pulse")?.style.setProperty("--meter-alpha", "0.25");
  if (closeDialog && $("latency-meter")?.open) $("latency-meter").close();
  if (wasActive) updatePrimeStream();
}
function resetMeterUi() {
  meter.summary = null;
  meter.touchOffsets = [];
  meter.buttonOffsets = [];
  meter.touchIntervals = [];
  meter.btnIntervals = [];
  meter.lastTouchFrameAt = 0;
  meter.lastBtnFrameAt = 0;
  meter.prevTouchDown = false;
  meter.prevBtnDown = false;
  meter.lastTapAt = 0;
  text("meter-phase-pill", "准备");
  text("meter-core", "♪");
  text("meter-prompt", "点“开始自测”进入 3 秒倒计时");
  text("meter-count", `0 / ${M.METRONOME_TAPS}`);
  $("meter-progress").max = M.METRONOME_TAPS;
  $("meter-progress").value = 0;
  text("meter-tap-badge", "等待开始");
  $("meter-results").hidden = true;
  $("meter-apply").hidden = true;
  text("meter-start", "开始自测");
}
function openLatencyMeter() {
  if (!connected) return;
  stopLatencyMeter(false);
  resetMeterUi();
  showToolDialog($("latency-meter"));
}
function finishLatencyMeter() {
  if (meter.rafId) {
    cancelAnimationFrame(meter.rafId);
    meter.rafId = 0;
  }
  meter.active = false;
  meter.phase = "done";
  updatePrimeStream();
  const medPeriod = (arr) => {
    if (!arr.length) return 0;
    const s = [...arr].sort((a, b) => a - b);
    return s[Math.floor(s.length / 2)];
  };
  // On PRIME combo, touch and buttons arrive on separate streams with different
  // polling intervals; subtract the measured half-period cadence bias.
  const buttonCadenceBiasMs =
    backend === "prime-combo" &&
    meter.touchIntervals.length >= 5 &&
    meter.btnIntervals.length >= 5
      ? (medPeriod(meter.btnIntervals) - medPeriod(meter.touchIntervals)) / 2
      : 0;
  const s = M.metronomeSummarize(meter.touchOffsets, meter.buttonOffsets, {
    maxDelayMs: M.METRONOME_MAX_UI_DELAY_MS,
    buttonCadenceBiasMs,
  });
  meter.summary = s;
  const fmtSigned = (v) => (v > 0 ? "+" + v : String(v)) + " ms";
  text("meter-phase-pill", "已完成");
  text("meter-core", "✓");
  text("meter-prompt", "自测完成！可一键套用推荐延迟，或关闭后按手感微调");
  text("meter-tap-badge", `稳定性：触摸 ±${s.touchJitterMs} ms · 按键 ±${s.buttonJitterMs} ms`);
  text("meter-res-touch", fmtSigned(s.touchMs));
  text("meter-res-button", fmtSigned(s.buttonMs));
  text(
    "meter-res-diff",
    s.faster === "touch"
      ? `内屏偏快 ${s.absDiffMs} ms`
      : s.faster === "button"
        ? `按键偏快 ${s.absDiffMs} ms`
        : "内外屏基本一致",
  );
  text(
    "meter-res-rec",
    s.faster === "aligned"
      ? "推荐设置：内外屏响应已基本一致，保持 A 区触摸 0 ms · 主按键 0 ms 即可。"
      : `推荐设置：A 区触摸延迟 ${s.recommendedTouchDelayMs} ms · 主按键延迟 ${s.recommendedButtonDelayMs} ms`,
  );
  $("meter-results").hidden = false;
  $("meter-apply").hidden = false;
  text("meter-start", "重新测试");
}
function onMeterTouchFrame(aDown, nowMs) {
  if (!meter.active) return;
  if (meter.lastTouchFrameAt > 0) {
    const dt = nowMs - meter.lastTouchFrameAt;
    if (dt >= 2 && dt <= 100 && meter.touchIntervals.length < 200)
      meter.touchIntervals.push(dt);
  }
  meter.lastTouchFrameAt = nowMs;
  const rising = aDown && !meter.prevTouchDown;
  meter.prevTouchDown = aDown;
  if (meter.phase !== "touch" || !rising) return;
  if (nowMs - meter.lastTapAt < 220) return;
  meter.lastTapAt = nowMs;
  const off = M.metronomeBeatOffset(nowMs, meter.beat0, M.METRONOME_PERIOD_MS);
  meter.touchOffsets.push(off);
  const n = meter.touchOffsets.length;
  meterFlash("is-hit");
  text("meter-count", `${n} / ${M.METRONOME_TAPS}`);
  $("meter-progress").value = n;
  text(
    "meter-tap-badge",
    `A 区第 ${n} 次：${off > 0 ? "+" : ""}${off} ms`,
  );
  if (n >= M.METRONOME_TAPS) {
    meter.phase = "gap";
    meter.phaseStartBeat = Math.floor(
      (nowMs - meter.beat0) / M.METRONOME_PERIOD_MS,
    );
    text("meter-phase-pill", "切换中");
    text("meter-core", "键");
    text("meter-prompt", "内屏完成！准备敲击任意外屏主按键（1～8）…");
    text("meter-count", `0 / ${M.METRONOME_TAPS}`);
    $("meter-progress").value = 0;
  }
}
function onMeterButtonFrame(btnDown, nowMs) {
  if (!meter.active) return;
  if (meter.lastBtnFrameAt > 0) {
    const dt = nowMs - meter.lastBtnFrameAt;
    if (dt >= 2 && dt <= 100 && meter.btnIntervals.length < 200)
      meter.btnIntervals.push(dt);
  }
  meter.lastBtnFrameAt = nowMs;
  const rising = btnDown && !meter.prevBtnDown;
  meter.prevBtnDown = btnDown;
  if (meter.phase !== "button" || !rising) return;
  if (nowMs - meter.lastTapAt < 220) return;
  meter.lastTapAt = nowMs;
  const off = M.metronomeBeatOffset(nowMs, meter.beat0, M.METRONOME_PERIOD_MS);
  meter.buttonOffsets.push(off);
  const n = meter.buttonOffsets.length;
  meterFlash("is-hit");
  text("meter-count", `${n} / ${M.METRONOME_TAPS}`);
  $("meter-progress").value = n;
  text(
    "meter-tap-badge",
    `按键第 ${n} 次：${off > 0 ? "+" : ""}${off} ms`,
  );
  if (n >= M.METRONOME_TAPS) finishLatencyMeter();
}
function meterTickLoop() {
  if (!meter.active) return;
  const now = performance.now(),
    elapsed = now - meter.beat0,
    period = elapsed < 0 ? 1000 : M.METRONOME_PERIOD_MS,
    beatIdx = Math.floor(elapsed / period),
    frac = ((elapsed % period) + period) % period / period;
  // Shrink outer candy ring cleanly toward the target circle on every beat.
  const scale = 1.65 - 0.65 * frac,
    alpha = 0.25 + 0.75 * frac;
  $("meter-ring-pulse").style.setProperty("--meter-scale", scale.toFixed(3));
  $("meter-ring-pulse").style.setProperty("--meter-alpha", alpha.toFixed(3));
  if (beatIdx !== meter.lastBeatIdx) {
    meter.lastBeatIdx = beatIdx;
    if (meter.phase === "countdown") {
      const rem = -beatIdx;
      if (rem > 0) {
        playMeterTick(true);
        meterFlash("is-beat");
        text("meter-phase-pill", `倒计时 ${rem}`);
        text("meter-core", String(rem));
        text("meter-prompt", `请勿触碰机台，${rem} 秒后开始…`);
      } else {
        meter.phase = "touch";
        meter.lastTapAt = 0;
        playMeterTick(true);
        meterFlash("is-beat");
        text("meter-phase-pill", "第 1/2 轮 · A 区");
        text("meter-core", "A");
        text("meter-prompt", "跟着节拍敲击任意 1 个内屏 A 区（A1～A8）共 10 次");
        text("meter-tap-badge", "请跟随节拍敲击 A 区…");
      }
    } else if (meter.phase === "gap") {
      const passed = beatIdx - meter.phaseStartBeat;
      if (passed < 3) {
        playMeterTick(true);
        meterFlash("is-beat");
        text("meter-core", String(3 - passed));
      } else {
        meter.phase = "button";
        meter.lastTapAt = 0;
        playMeterTick(true);
        meterFlash("is-beat");
        text("meter-phase-pill", "第 2/2 轮 · 主按键");
        text("meter-core", "键");
        text("meter-prompt", "跟着节拍敲击任意 1 个外屏主按键（1～8）共 10 次");
        text("meter-tap-badge", "请跟随节拍敲击主按键…");
      }
    } else {
      playMeterTick(beatIdx % 4 === 0);
      meterFlash("is-beat");
    }
  }
  meter.rafId = requestAnimationFrame(meterTickLoop);
}
function startLatencyMeter() {
  if (!connected) return;
  stopLatencyMeter(false);
  resetMeterUi();
  meter.active = true;
  meter.phase = "countdown";
  // Count real seconds independently of the 600 ms playing tempo.
  meter.beat0 = performance.now() + 3000;
  meter.lastBeatIdx = -1;
  text("meter-start", "重新开始");
  text("meter-phase-pill", "倒计时 3");
  text("meter-core", "3");
  text("meter-prompt", "请勿触碰机台，3 秒后开始…");
  text("meter-tap-badge", "先感受节拍速度，倒计时结束再敲击");
  updatePrimeStream();
  meter.rafId = requestAnimationFrame(meterTickLoop);
}
$("open-latency-meter").addEventListener("click", openLatencyMeter);
$("meter-start").addEventListener("click", startLatencyMeter);
$("meter-close").addEventListener("click", () => stopLatencyMeter(true));
$("latency-meter").addEventListener("close", () => stopLatencyMeter(false));
$("meter-mute").addEventListener("click", () => {
  meter.muted = !meter.muted;
  $("meter-mute").setAttribute("aria-pressed", String(!meter.muted));
  text("meter-mute", meter.muted ? "提示音：关" : "提示音：开");
});
bind("meter-apply", async () => {
  if (!meter.summary) return;
  const { recommendedTouchDelayMs, recommendedButtonDelayMs } = meter.summary;
  await applyHardwareDelay(recommendedTouchDelayMs, recommendedButtonDelayMs);
  stopLatencyMeter(true);
});

// ---------- Card reader page (NFC_READER_CONTRACT.md §4) ----------
// All state lives in `reader` (page memory). Recent taps are never written to
// preferences or localStorage; resetReader() drops them on every connection
// change, so disconnecting or closing the app clears them. (renderReader runs
// from controls() during start-up, so its constants live next to `reader`.)
function readerKey(card) {
  return card.type + "\u0000" + card.id;
}
function readerLinked() {
  return connected && caps.has("nfc");
}
function readerWanted() {
  return !onlineUpdate.active && readerLinked() && page === "reader";
}
function readerModuleReady() {
  return reader.status?.supported === true && reader.status.module === "ready";
}
function normalizeReaderStatus(st) {
  if (!st || st.supported !== true) return { ...READER_SAFE_STATUS };
  const c = st.card,
    validCard =
      c && READER_CARD_META[c.type] && typeof c.id === "string" && c.id !== "",
    hasBalance =
      !!validCard && c.hasBalance === true && Number.isInteger(c.balance);
  return {
    supported: true,
    module: ["absent", "probing", "ready", "error"].includes(st.module)
      ? st.module
      : "error",
    mode: st.mode === "passthrough" ? "passthrough" : "aime",
    pollPref: ["auto", "felica", "typea"].includes(st.pollPref)
      ? st.pollPref
      : "auto",
    studioScan: st.studioScan === true,
    eventSeq: Number.isInteger(st.eventSeq) ? st.eventSeq : 0,
    cardPresent: st.cardPresent === true,
    gameActive: st.gameActive === true,
    card: validCard
      ? {
          type: c.type,
          id: c.id,
          hasBalance,
          balance: hasBalance ? c.balance : null,
          currency: hasBalance ? c.currency : null,
        }
      : null,
  };
}
// Card meta with the id-dependent bits (unknown FeliCa IDm, Aime access code).
function readerCardMeta(card) {
  const meta = READER_CARD_META[card.type] || READER_CARD_META.unknown;
  if (card.type === "unknown" && /^[0-9A-F]{16}$/.test(card.id))
    return { ...meta, protocol: "FeliCa", idLabel: "IDm" };
  if (card.type === "aime_mifare" && /^\d{20}$/.test(card.id))
    return { ...meta, idLabel: "Access Code" };
  return meta;
}
function readerTime(at) {
  return new Date(at).toLocaleTimeString("zh-CN", { hour12: false });
}
function groupCardId(id) {
  return id.replace(/(.{4})(?=.)/g, "$1 ");
}
// The card shown on the stage: a recalled recent entry wins, then the live
// tap (kept READER_HOLD_MS after it leaves the reader). Only with a ready
// module in Aime mode.
function readerShownCard() {
  if (!readerModuleReady() || reader.status.mode !== "aime") return null;
  if (reader.recall) return { card: reader.recall, recall: true };
  if (!reader.live) return null;
  if (reader.liveLeftAt && Date.now() - reader.liveLeftAt > READER_HOLD_MS) {
    reader.live = null;
    reader.liveLeftAt = 0;
    return null;
  }
  return { card: reader.live, recall: false };
}
function readerView() {
  const s = reader.status;
  if (!connected)
    return {
      state: "offline",
      badge: "未连接",
      title: "未连接设备",
      hint: "连接手台后即可使用读卡器",
      pill: ["off", "未连接设备"],
    };
  if (!caps.has("nfc"))
    return {
      state: "offline",
      badge: "无接口",
      title: "未连接 RP2040 手台",
      hint: "请连接 RP2040 手台使用读卡器",
      pill: ["off", "无读卡器接口"],
    };
  if (!s)
    return {
      state: "probing",
      badge: "读取中",
      title: "正在读取读卡器…",
      hint: "正在获取读卡器状态",
      pill: ["busy", "读取中"],
    };
  if (!s.supported)
    return {
      state: "absent",
      badge: "需升级",
      title: "当前固件不支持读卡器",
      hint: "请到「固件与更新」升级手台固件",
      pill: ["warn", "需升级固件"],
    };
  if (s.module === "absent")
    return {
      state: "absent",
      badge: "未连接",
      title: "未检测到读卡器模块",
      hint: "请检查接线与拨码后重新检测",
      pill: ["warn", "未检测到读卡器模块"],
    };
  if (s.module === "probing")
    return {
      state: "probing",
      badge: "检测中",
      title: "正在检测读卡器模块…",
      hint: "检测完成后自动刷新状态",
      pill: ["busy", "正在检测"],
    };
  if (s.module === "error")
    return {
      state: "error",
      badge: "异常",
      title: "读卡器模块通信异常",
      hint: "请检查接线与拨码后重新检测",
      pill: ["error", "通信异常"],
    };
  if (s.mode === "passthrough") {
    const port = caps.has("com-nfc") ? currentCom?.current?.nfc : null;
    return {
      state: "passthrough",
      badge: port || "直通中",
      title: "PN532 串口直通已开启",
      hint: "115200 8N1 · 外部写卡可用",
      pill: ["ok", "模块就绪"],
    };
  }
  return {
    state: "idle",
    badge: s.gameActive ? "游戏中" : "感应就绪",
    title: s.gameActive ? "游戏正在使用读卡器" : "请将卡片轻贴至读卡区",
    hint: s.gameActive
      ? "游戏结束后自动恢复刷卡检测"
      : "Aime · Amusement IC · Suica · 交通联合卡",
    pill: ["ok", "模块就绪"],
  };
}
function readerScanPill() {
  const s = reader.status;
  if (!readerLinked() || !s?.supported || s.module !== "ready")
    return ["off", "未开始"];
  if (s.mode === "passthrough") return ["off", "直通中"];
  if (s.gameActive) return ["warn", "游戏使用中"];
  if (s.cardPresent && reader.live) return ["ok", "已识别"];
  if (s.studioScan) return ["ok", "检测中"];
  if (reader.scanBusy) return ["busy", "正在开启"];
  return ["off", "未开始"];
}
function setReaderPill(id, [tone, label]) {
  $(id).dataset.tone = tone;
  text(id, label);
}
function renderReader() {
  const view = readerView(),
    s = reader.status,
    linked = readerLinked(),
    ready = readerModuleReady(),
    shown = readerShownCard(),
    card = shown?.card || null;
  // Header + stage state.
  setReaderPill("reader-module-pill", view.pill);
  setReaderPill("reader-scan-pill", readerScanPill());
  $("reader-probe").disabled =
    !linked || !s?.supported || busy || reader.probing || s.module === "probing";
  $("reader-poll-pref").disabled =
    !ready || s.mode === "passthrough" || reader.prefBusy || busy;
  if (s?.supported && !reader.prefBusy) $("reader-poll-pref").value = s.pollPref;
  const stage = $("reader-stage");
  stage.dataset.state = view.state;
  $("reader-seal-path").setAttribute("d", READER_SEAL_PATHS[view.state]);
  text("reader-pad-badge", view.badge || "");
  text("reader-pad-title", view.title);
  text("reader-pad-hint", view.hint);
  // Card face: physical artwork for the 4 known cards, generic otherwise.
  const img = $("reader-face-img"),
    generic = $("reader-face-generic"),
    meta = card ? readerCardMeta(card) : null,
    face = meta?.face && img.dataset.broken !== meta.face ? meta.face : null;
  if (face && img.getAttribute("src") !== face) img.setAttribute("src", face);
  img.alt = face ? meta.name + " 卡面" : "";
  const faceKey = card ? (shown.recall ? "r:" : "l:") + reader.faceSeq : "";
  if (stage.dataset.faceKey !== faceKey) {
    stage.dataset.faceKey = faceKey;
    // Re-run the face-in animation for every new tap / recall.
    img.hidden = generic.hidden = true;
    void stage.offsetWidth;
  }
  img.hidden = !face;
  generic.hidden = !card || !!face;
  // Details: protocol + id, balance only for transit cards that report one.
  const balance =
    card && meta.transit && card.hasBalance === true
      ? M.formatCardBalance(card.balance, card.currency)
      : null;
  text("reader-card-title", card ? meta.name : s?.gameActive && ready ? "游戏刷卡中" : "等待刷卡");
  text(
    "reader-card-sub",
    !card
      ? "识别到卡片后在这里显示详情"
      : shown.recall
        ? "回看 · " + readerTime(card.at) + " 刷卡"
        : s.cardPresent && !reader.liveLeftAt
          ? "卡片在感应区"
          : "卡片已移开 · " + readerTime(reader.liveAt),
  );
  text("reader-protocol", card ? meta.protocol : "—");
  text("reader-id-label", card ? meta.idLabel : "卡号");
  text("reader-id", card ? groupCardId(card.id) : "—");
  $("reader-id").title = card ? card.id : "";
  $("reader-balance-field").hidden = balance === null;
  text("reader-balance", balance ?? "—");
  const note = $("reader-view-note");
  note.hidden = !shown?.recall;
  if (shown?.recall)
    note.textContent =
      `正在回看 ${readerTime(card.at)} 的刷卡记录` +
      (balance !== null ? "，余额为当时读取的数值" : "") +
      "。再次点击该记录返回实时检测。";
  // Never the native `disabled`: the click must still explain why.
  $("reader-copy").setAttribute("aria-disabled", String(!(ready && card)));
  renderReaderRecent();
  renderReaderMode();
  renderReaderLight();
  /* DEV_PREVIEW_START */
  const simBar = $("reader-sim-bar");
  if (simBar) {
    simBar.hidden = !(api.kind === "mock" && linked);
    simBar.querySelectorAll("button").forEach((b) => (b.disabled = busy));
  }
  /* DEV_PREVIEW_END */
}
function renderReaderRecent() {
  const list = $("reader-recent-list"),
    key = reader.recent.map((c) => readerKey(c) + "@" + c.at).join("|");
  if (key !== reader.recentKey) {
    reader.recentKey = key;
    list.replaceChildren(
      ...reader.recent.map((entry) => {
        const item = document.createElement("div"),
          b = document.createElement("button"),
          meta = readerCardMeta(entry),
          name = document.createElement("b"),
          id = document.createElement("code"),
          at = document.createElement("small");
        item.setAttribute("role", "listitem");
        b.type = "button";
        b.dataset.type = entry.type;
        b.dataset.key = readerKey(entry);
        name.textContent = meta.name;
        id.className = "reader-recent-id";
        id.textContent = M.maskCardId(entry.id);
        at.textContent = readerTime(entry.at);
        b.setAttribute(
          "aria-label",
          `${meta.name} ${id.textContent}，${at.textContent} 刷卡，点击回看`,
        );
        b.append(name, id, at);
        b.addEventListener("click", () => recallReaderCard(b.dataset.key));
        item.append(b);
        return item;
      }),
    );
  }
  const active = reader.recall ? readerKey(reader.recall) : null;
  list.querySelectorAll("button").forEach((b) => {
    const on = b.dataset.key === active;
    b.setAttribute("aria-pressed", String(on));
    b.classList.toggle("is-active", on);
  });
  $("reader-recent-empty").hidden = reader.recent.length > 0;
  $("reader-recent-clear").disabled = !reader.recent.length;
}
function renderReaderMode() {
  const s = reader.status,
    linked = readerLinked(),
    comPort = caps.has("com-nfc") ? currentCom?.current?.nfc : null;
  $("reader-com-pill").hidden = !comPort;
  if (comPort) text("reader-com-pill", comPort);
  document.querySelectorAll("[data-reader-mode]").forEach((b) => {
    const mode = b.dataset.readerMode;
    b.setAttribute("aria-pressed", String(!!s?.supported && s.mode === mode));
    // Leaving passthrough is always allowed; entering it needs a module.
    b.disabled =
      !linked ||
      !s?.supported ||
      busy ||
      reader.modeBusy ||
      (mode === "passthrough" && s.module !== "ready");
  });
  text(
    "reader-mode-note",
    !connected
      ? "连接手台后可切换模式。"
      : !caps.has("nfc")
        ? "当前设备没有读卡器接口。"
        : !s
          ? "正在读取读卡器状态…"
          : !s.supported
            ? "当前固件不支持读卡器，请升级手台固件。"
            : reader.modeBusy
              ? "正在切换模式…"
              : s.mode === "passthrough"
                ? `串口直通中：写卡工具可直接打开读卡器端口${comPort ? " " + comPort : ""}；重启手台后自动回到 Aime 模式。`
                : s.module !== "ready"
                  ? "未检测到读卡器模块，接好模块后可切换到串口直通。"
                  : `Aime 模式：游戏通过读卡器端口${comPort ? " " + comPort : ""}刷卡，本页可同时检测卡片。`,
  );
}
function renderReaderLight() {
  const d = reader.lightDraft,
    l = reader.light,
    // GP6 lighting works without a reader module (contract §4.3).
    usable = readerLinked() && l?.supported === true && !reader.lightSaving && !busy,
    keep = d.idleMode !== "sleep";
  for (const id of [
    "reader-open-color",
    "reader-light-brightness",
    "reader-flash-on-tap",
    "reader-keep-on",
  ])
    $(id).disabled = !usable;
  $("reader-sleep-minutes").disabled = !usable || keep;
  $("reader-sleep-setting").classList.toggle("is-disabled", keep);
  document.querySelectorAll("[data-reader-effect]").forEach((b) => {
    b.disabled = !usable;
    b.setAttribute(
      "aria-pressed",
      String(keep && b.dataset.readerEffect === reader.lightEffect),
    );
  });
  $("reader-light-color").value = d.color;
  $("reader-light-swatch").style.setProperty("--light-color", d.color);
  text("reader-light-color-text", d.color.toUpperCase());
  if (Number($("reader-light-brightness").value) !== d.brightness)
    $("reader-light-brightness").value = d.brightness;
  text("reader-brightness-value", d.brightness + "%");
  $("reader-flash-on-tap").checked = d.flashOnTap;
  $("reader-keep-on").checked = keep;
  $("reader-sleep-minutes").value = String(d.sleepMinutes);
  $("reader-light-save").disabled = !usable;
  const unsaved = reader.lightPending || !!reader.lightFlight || l?.dirty === true;
  text(
    "reader-light-pill",
    !readerLinked()
      ? "未连接"
      : !l
        ? reader.lightLoading
          ? "读取中"
          : "未读取"
        : !l.supported
          ? "需升级固件"
          : unsaved
            ? "未保存"
            : "已保存",
  );
  text(
    "reader-light-note",
    !connected
      ? "连接手台后读取读卡器灯光。"
      : !caps.has("nfc")
        ? "当前设备没有读卡区灯光。"
        : !l
          ? reader.lightLoading
            ? "正在读取读卡器灯光…"
            : reader.lightApplyError || "未读取到读卡器灯光。"
          : !l.supported
            ? "当前固件不支持读卡器灯光，请升级手台固件。"
            : reader.lightSaving
              ? "正在保存到设备…"
              : reader.lightApplyError
                ? reader.lightApplyError
                : unsaved
                  ? "已实时应用到读卡区；点「保存灯光设置」后断电保留。"
                  : "灯光设置已保存在设备上；未接读卡器模块时同样生效。",
  );
}
// Connection changed: drop every reader state of the previous device.
function resetReader() {
  const hadScan =
    reader.scanOn ||
    reader.status?.studioScan === true ||
    reader.scanReleasePending;
  clearInterval(reader.timer);
  clearTimeout(reader.lightTimer);
  clearTimeout(reader.releaseTimer);
  reader.epoch++;
  Object.assign(reader, readerInitialState());
  if (pickerTarget === "reader" && $("color-picker")?.open)
    $("color-picker").close();
  // Privacy: never leave the previous device's recent-tap buttons (their
  // data-key holds the full card number) in the DOM.
  $("reader-recent-list").replaceChildren();
  // Best effort: a fresh connection to the same board must not inherit a
  // Studio scan session (the firmware also times it out after 5 s).
  if (hadScan && connected)
    api.call("action", "nfc-scan", { enabled: false }).catch(() => {});
  text("reader-announce", "");
  renderReader();
}
// 4 Hz nfc-status polling only while a reader-capable RP2040 is connected and
// the reader page is open; leaving it releases the Studio scan at once.
function updateReaderPolling() {
  const want = readerWanted();
  if (want && !reader.timer) {
    // Back on the page: the scan is wanted again, stop releasing it.
    cancelReaderRelease();
    // lastSeq survives page switches (reset only on connection change);
    // the first snapshot after returning is a silent re-sync.
    if (reader.lastSeq !== null) reader.syncAfterReturn = true;
    reader.timer = setInterval(pollReader, READER_POLL_MS);
    pollReader();
    if (!reader.light && !reader.lightLoading) loadReaderLight();
  } else if (!want) {
    if (reader.timer) {
      clearInterval(reader.timer);
      reader.timer = 0;
    }
    releaseReaderScan();
  }
}
const READER_RELEASE_BACKOFF_MS = [600, 1200, 2000];
function releaseReaderScan() {
  if (
    !reader.scanOn &&
    reader.status?.studioScan !== true &&
    !reader.scanReleasePending
  )
    return;
  reader.scanOn = false;
  if (reader.status) reader.status.studioScan = false;
  if (reader.scanReleasePending) return; // a release is already in progress
  reader.scanReleasePending = true;
  reader.releaseTries = 0;
  sendReaderRelease();
}
function cancelReaderRelease() {
  clearTimeout(reader.releaseTimer);
  reader.releaseTimer = 0;
  reader.releaseTries = 0;
  reader.scanReleasePending = false;
}
// Keeps asking the firmware to drop studioScan until it reads back false,
// at most 3 retries (600 / 1200 / 2000 ms) on the same connection epoch.
async function sendReaderRelease() {
  reader.releaseTimer = 0;
  if (!reader.scanReleasePending) return;
  if (!connected) return cancelReaderRelease();
  const epoch = reader.epoch;
  let released = false;
  try {
    const status = await api.call("action", "nfc-scan", { enabled: false });
    released = status?.studioScan !== true;
  } catch {
    released = false;
  }
  if (epoch !== reader.epoch || !reader.scanReleasePending) return;
  if (released || !connected) return cancelReaderRelease();
  if (reader.releaseTries >= READER_RELEASE_BACKOFF_MS.length)
    return cancelReaderRelease(); // give up; the firmware times out on disconnect
  reader.releaseTimer = setTimeout(
    sendReaderRelease,
    READER_RELEASE_BACKOFF_MS[reader.releaseTries++],
  );
}
async function pollReader() {
  if (reader.inFlight || !readerWanted() || Date.now() < reader.backoffUntil)
    return;
  const epoch = reader.epoch;
  reader.inFlight = true;
  try {
    const status = await api.call("action", "nfc-status");
    if (epoch !== reader.epoch) return;
    reader.failures = 0;
    applyReaderStatus(status);
    if (!reader.light && !reader.lightLoading && Date.now() >= (reader.lightBackoffUntil || 0))
      loadReaderLight();
  } catch (e) {
    if (epoch !== reader.epoch) return;
    // Back off after repeated failures instead of hammering the port at 4 Hz.
    if (++reader.failures >= 3) {
      reader.backoffUntil = Date.now() + 2000;
      if (reader.failures === 3) toast(e.message, true);
    }
  } finally {
    if (epoch === reader.epoch) reader.inFlight = false;
  }
}
function applyReaderStatus(raw) {
  const s = normalizeReaderStatus(raw);
  reader.status = s;
  if (s.supported) {
    const resync = reader.syncAfterReturn;
    reader.syncAfterReturn = false;
    if (s.eventSeq !== reader.lastSeq) {
      // The first snapshot after connecting / returning to the page only
      // counts while the card is still on the reader; an event that happened
      // while the page was away (card already gone) is history, not a tap.
      if (s.card && ((reader.lastSeq !== null && !resync) || s.cardPresent))
        onReaderTap(s.card, s.cardPresent);
      reader.lastSeq = s.eventSeq;
    } else if (reader.live) {
      if (!s.cardPresent && !reader.liveLeftAt) reader.liveLeftAt = Date.now();
      else if (s.cardPresent) reader.liveLeftAt = 0;
    }
    if (s.module !== "ready") reader.live = null;
  }
  if (!s.studioScan) reader.scanOn = false;
  const ready = s.supported && s.module === "ready";
  // MI_09 only joins the COM plan with a ready module: refresh the 4th slot.
  if (reader.prevReady !== null && ready !== reader.prevReady && comTracked())
    refreshCurrentCom({ keepStatus: true }).catch(() => {});
  reader.prevReady = ready;
  if (reader.probeWatch && s.module !== "probing") {
    reader.probeWatch = false;
    if (!s.supported) toast("当前固件不支持读卡器，请升级手台固件。", true);
    else if (s.module === "ready") toast("读卡器模块已就绪");
    else if (s.module === "absent") toast("未检测到读卡器模块", true);
    else toast("读卡器模块通信异常，请检查连线后重试。", true);
  }
  ensureReaderScan();
  renderReader();
}
function onReaderTap(card, present) {
  const at = Date.now();
  reader.live = { ...card, at };
  reader.liveAt = at;
  reader.liveLeftAt = present ? 0 : at;
  reader.recall = null;
  reader.faceSeq = (reader.faceSeq || 0) + 1;
  reader.recent = M.pushRecentCard(reader.recent, card, at);
  const meta = readerCardMeta(card),
    balance =
      meta.transit && card.hasBalance
        ? M.formatCardBalance(card.balance, card.currency)
        : null;
  text(
    "reader-announce",
    `识别到${meta.name}，${meta.idLabel} ${M.maskCardId(card.id)}` +
      (balance ? `，余额 ${balance}` : ""),
  );
}
// Auto-enable the Studio scan on the reader page with a ready module in Aime
// mode and no game holding the reader.
async function ensureReaderScan() {
  const s = reader.status;
  if (
    !readerWanted() ||
    !s?.supported ||
    s.module !== "ready" ||
    s.mode !== "aime" ||
    s.gameActive ||
    s.studioScan ||
    reader.scanBusy ||
    reader.modeBusy ||
    Date.now() < reader.scanRetryAt
  )
    return;
  const epoch = reader.epoch;
  reader.scanBusy = true;
  try {
    const status = await api.call("action", "nfc-scan", { enabled: true });
    if (epoch !== reader.epoch) return;
    reader.scanOn = status?.studioScan === true;
    if (!readerWanted()) {
      // Left the page while the request was in flight.
      releaseReaderScan();
      return;
    }
    // Firmware declined without an error: do not re-ask on the next tick.
    if (!reader.scanOn) reader.scanRetryAt = Date.now() + 3000;
    reader.scanBusy = false;
    applyReaderStatus(status);
    if (!reader.light && !reader.lightLoading && Date.now() >= (reader.lightBackoffUntil || 0))
      loadReaderLight();
  } catch {
    // Busy (game) / not ready: retry later, quietly — polling shows why.
    if (epoch === reader.epoch) reader.scanRetryAt = Date.now() + 3000;
  } finally {
    if (epoch === reader.epoch) {
      reader.scanBusy = false;
      renderReader();
    }
  }
}
// Runs a reader control action (probe / mode / poll pref) and applies the
// NfcStatusDto it returns.
async function readerControl(flag, op, arg, onDone) {
  if (reader[flag] || !readerLinked()) return;
  const epoch = reader.epoch;
  reader[flag] = true;
  renderReader();
  try {
    const status = await api.call("action", op, arg);
    if (epoch !== reader.epoch) return;
    reader[flag] = false;
    applyReaderStatus(status);
    if (!reader.light && !reader.lightLoading && Date.now() >= (reader.lightBackoffUntil || 0))
      loadReaderLight();
    if (status?.supported === false)
      toast("当前固件不支持读卡器，请升级手台固件。", true);
    else onDone?.(reader.status);
  } catch (e) {
    if (epoch === reader.epoch) toast(e.message, true);
  } finally {
    if (epoch === reader.epoch) {
      reader[flag] = false;
      renderReader();
    }
  }
}
function recallReaderCard(key) {
  const entry = reader.recent.find((c) => readerKey(c) === key);
  reader.recall =
    !entry || (reader.recall && readerKey(reader.recall) === key) ? null : entry;
  reader.faceSeq = (reader.faceSeq || 0) + 1;
  renderReader();
}
async function copyText(value) {
  try {
    await navigator.clipboard.writeText(value);
    return;
  } catch {
    // Fall back for hosts without async clipboard permission.
  }
  const area = document.createElement("textarea");
  area.value = value;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.opacity = "0";
  document.body.append(area);
  area.select();
  const ok = document.execCommand("copy");
  area.remove();
  if (!ok) throw Error("复制失败，请手动选中卡号复制");
}
// ---- light (cmd 23/24/25): live-throttled apply, explicit save ----
function readerLightFromDto(dto) {
  return {
    color: String(dto.color || "#7ce3c6").toLowerCase(),
    brightness: dto.brightness,
    flashOnTap: dto.flashOnTap === true,
    idleMode: dto.idleMode,
    sleepMinutes: dto.sleepMinutes,
  };
}
function adoptReaderLight(dto) {
  reader.light = dto;
  if (dto?.supported && dto.dirty === false) reader.lightSaved = dto;
}
async function loadReaderLight() {
  if (!readerLinked() || reader.lightLoading) return;
  const epoch = reader.epoch;
  reader.lightLoading = true;
  renderReader();
  try {
    const dto = await api.call("action", "nfc-light-get");
    if (epoch !== reader.epoch) return;
    adoptReaderLight(dto);
    reader.lightApplyError = "";
    if (dto?.supported) {
      try {
        reader.lightDraft = M.validateNfcLight(readerLightFromDto(dto));
      } catch {
        reader.lightDraft = M.nfcLightDefaults();
      }
      if (reader.lightDraft.idleMode !== "sleep")
        reader.lightEffect = reader.lightDraft.idleMode;
      reader.lightSent = JSON.stringify(reader.lightDraft);
    }
  } catch (e) {
    if (epoch === reader.epoch) {
      reader.lightApplyError = e.message;
      reader.lightBackoffUntil = Date.now() + 2500;
    }
  } finally {
    if (epoch === reader.epoch) {
      reader.lightLoading = false;
      renderReader();
    }
  }
}
function editReaderLight(patch) {
  reader.lightDraft = { ...reader.lightDraft, ...patch };
  scheduleReaderLightApply();
  renderReader();
}
function readerLightRequest() {
  return M.validateNfcLight({ ...reader.lightDraft });
}
function scheduleReaderLightApply() {
  reader.lightPending = true;
  if (reader.lightTimer || reader.lightFlight) return;
  reader.lightTimer = setTimeout(flushReaderLight, READER_LIGHT_THROTTLE_MS);
}
// At most one nfc-light-apply in flight; edits made meanwhile are sent as one
// trailing request READER_LIGHT_THROTTLE_MS later.
async function flushReaderLight() {
  reader.lightTimer = 0;
  if (!reader.lightPending || reader.lightFlight) return;
  reader.lightPending = false;
  if (!readerLinked() || reader.light?.supported !== true) return;
  let request;
  try {
    request = readerLightRequest();
  } catch (e) {
    reader.lightApplyError = e.message;
    renderReader();
    return;
  }
  const json = JSON.stringify(request);
  if (json === reader.lightSent) {
    renderReader();
    return;
  }
  const epoch = reader.epoch,
    flight = api.call("action", "nfc-light-apply", request);
  reader.lightFlight = flight;
  try {
    const dto = await flight;
    if (epoch !== reader.epoch) return;
    adoptReaderLight(dto);
    reader.lightSent = json;
    reader.lightApplyError = "";
  } catch (e) {
    if (epoch === reader.epoch) {
      reader.lightSent = "";
      reader.lightApplyError = e.message;
    }
  } finally {
    if (epoch === reader.epoch) {
      reader.lightFlight = null;
      if (reader.lightPending && !reader.lightTimer)
        reader.lightTimer = setTimeout(
          flushReaderLight,
          READER_LIGHT_THROTTLE_MS,
        );
      renderReader();
    }
  }
}
// Applies the latest edits and writes them to Flash; throws unless saved.
// Without a loaded light (page never opened) only the device RAM is saved.
async function persistReaderLight() {
  const epoch = reader.epoch;
  if (reader.light?.supported) {
    // Push the latest edits to RAM before persisting them.
    clearTimeout(reader.lightTimer);
    reader.lightTimer = 0;
    while (reader.lightFlight) await reader.lightFlight.catch(() => {});
    if (epoch !== reader.epoch) return;
    clearTimeout(reader.lightTimer);
    reader.lightTimer = 0;
    if (JSON.stringify(readerLightRequest()) !== reader.lightSent) {
      reader.lightPending = true;
      reader.lightApplyError = "";
    }
    if (reader.lightPending) await flushReaderLight();
    if (epoch !== reader.epoch) return;
    if (reader.lightApplyError) throw Error(reader.lightApplyError);
  }
  const dto = await api.call("action", "nfc-light-save");
  if (epoch !== reader.epoch) return;
  if (reader.light) adoptReaderLight(dto);
  if (dto?.supported === false)
    throw Error("当前固件不支持读卡器灯光，请升级手台固件。");
  if (dto?.saved === false)
    throw Error("灯光已应用；手台正忙（游戏或按键占用中），请稍后再保存。");
  toast("读卡器灯光已保存到设备");
}
async function saveReaderLight() {
  if (reader.lightSaving || !readerLinked() || !reader.light?.supported) return;
  const epoch = reader.epoch;
  reader.lightSaving = true;
  reader.lightSaveError = "";
  cabinetEmit?.("state");
  renderReader();
  try {
    await persistReaderLight();
  } catch (e) {
    if (epoch === reader.epoch) {
      reader.lightSaveError = e.message;
      toast(e.message, true);
    }
  } finally {
    if (epoch === reader.epoch) {
      reader.lightSaving = false;
      renderReader();
      cabinetEmit?.("state");
    }
  }
}
// ---- reader bindings ----
$("reader-probe").addEventListener("click", () =>
  readerControl("probing", "nfc-probe", {}, (s) => {
    // The probe runs asynchronously in firmware: toast once it settles.
    reader.probeWatch = true;
    if (s.module !== "probing") applyReaderStatus(s);
  }),
);
$("reader-poll-pref").addEventListener("change", (e) => {
  const pollPref = e.target.value;
  readerControl("prefBusy", "nfc-poll-pref", { pollPref }).then(() => {
    if (reader.status?.supported) $("reader-poll-pref").value = reader.status.pollPref;
  });
});
document.querySelectorAll("[data-reader-mode]").forEach((b) =>
  b.addEventListener("click", () => {
    const mode = b.dataset.readerMode;
    if (reader.status?.mode === mode) return;
    // Entering passthrough drops studioScan in firmware.
    if (mode === "passthrough") reader.scanOn = false;
    readerControl("modeBusy", "nfc-mode", { mode }, (s) => {
      const port = caps.has("com-nfc") ? currentCom?.current?.nfc : null;
      toast(
        s.mode === "passthrough"
          ? `已切换到串口直通${port ? "，写卡工具请打开 " + port : ""}`
          : "已切回 Aime 读卡器模式",
      );
    });
  }),
);
$("reader-copy").addEventListener("click", async () => {
  const shown = readerShownCard();
  if (!readerModuleReady()) return toast("未检测到读卡器模块", true);
  if (!shown) return toast("当前未识别到卡片", true);
  try {
    await copyText(shown.card.id);
    toast(`已复制${readerCardMeta(shown.card).idLabel}：${shown.card.id}`);
  } catch (e) {
    toast(e.message, true);
  }
});
$("reader-recent-clear").addEventListener("click", () => {
  reader.recent = [];
  reader.recall = reader.live = null;
  reader.liveLeftAt = 0;
  text("reader-announce", "已清空最近刷卡");
  renderReader();
});
$("reader-open-color").addEventListener("click", () => {
  pickerTarget = "reader";
  setPickerColor(reader.lightDraft.color);
  $("color-picker").querySelector("details").open = false;
  showCabinetDialog($("color-picker"));
});
$("reader-light-brightness").addEventListener("input", (e) => {
  text("reader-brightness-value", e.target.value + "%");
  editReaderLight({ brightness: Number(e.target.value) });
});
$("reader-flash-on-tap").addEventListener("change", (e) =>
  editReaderLight({ flashOnTap: e.target.checked }),
);
$("reader-keep-on").addEventListener("change", (e) =>
  editReaderLight({ idleMode: e.target.checked ? reader.lightEffect : "sleep" }),
);
document.querySelectorAll("[data-reader-effect]").forEach((b) =>
  b.addEventListener("click", () => {
    reader.lightEffect = b.dataset.readerEffect;
    editReaderLight({ idleMode: reader.lightEffect });
  }),
);
$("reader-sleep-minutes").addEventListener("change", (e) =>
  editReaderLight({ sleepMinutes: Number(e.target.value) }),
);
$("reader-light-save").addEventListener("click", saveReaderLight);
/* DEV_PREVIEW_START */
// Mock host only (contract §4.4.5): hint("nfc-tap") / hint("nfc-module").
const READER_SIM_CARDS = Object.freeze({
  aime_mifare: { type: "aime_mifare", id: "04A2B9C1D23F80" },
  aic: { type: "aic", id: "012E4CD8B1A3F097" },
  tunion: {
    type: "tunion",
    id: "3104400012345678901",
    hasBalance: true,
    balance: 1250,
    currency: "CNY",
  },
  suica: {
    type: "suica",
    id: "01010312A4B5C6D7",
    hasBalance: true,
    balance: 2480,
    currency: "JPY",
  },
  unknown: { type: "unknown", id: "5A3C91E7" },
});
document.querySelectorAll("#reader-sim-bar button").forEach((b) =>
  b.addEventListener("click", () => {
    if (b.dataset.simCard)
      simulate("nfc-tap", READER_SIM_CARDS[b.dataset.simCard]);
    if (b.dataset.simModule) simulate("nfc-module", b.dataset.simModule);
    pollReader();
  }),
);
/* DEV_PREVIEW_END */
$("reader-face-img").addEventListener("error", (e) => {
  // Missing artwork: fall back to the generic face for this file.
  e.target.dataset.broken = e.target.getAttribute("src") || "";
  renderReader();
});
// Keep the "card left" hold timer moving even between polls.
setInterval(() => {
  if (page === "reader" && reader.live && reader.liveLeftAt) renderReader();
}, 1000);

// ---- multi-controller guidance ----
bind("open-role-wizard", async () => openRoleWizard());
$("role-wizard-close").addEventListener("click", () =>
  $("role-wizard").close(),
);
$("role-wizard").addEventListener("close", closeRoleWizard);
$("role-wizard-identify").addEventListener("click", () => run(wizardIdentify));
$("role-wizard-apply").addEventListener("click", () => run(wizardApply));
$("open-pairing-guide").addEventListener("click", () => {
  choosePage("settings");
  $("pairing-guide").scrollIntoView({ block: "start" });
});
bind("pairing-identify", pairingIdentify);
bind("pairing-touch", pairingTouch);

$("update-badge").addEventListener("click", openStudioUpdate);
for (const id of ["update-refresh", "fw-online-reconnect", "fw-local-reconnect"])
  $(id).addEventListener("click", () => void checkOnlineUpdate({ manual: true }));
for (const id of ["update-banner-now", "update-banner-log"])
  $(id).addEventListener("click", openStudioUpdate);
$("update-banner-later").addEventListener("click", hideUpdateBanner);
$("update-banner-skip").addEventListener("click", skipStudioUpdate);
for (const event of ["pointerenter", "focusin"])
  $("update-banner").addEventListener(event, pauseUpdateBanner);
for (const event of ["pointerleave", "focusout"])
  $("update-banner").addEventListener(event, () => queueMicrotask(resumeUpdateBanner));
$("studio-update-close").addEventListener("click", () => $("studio-update-dialog").close());
$("studio-update-start").addEventListener("click", () => {
  if ($("studio-update-start").disabled) return;
  const release = onlineUpdate.result.studio.offer;
  void runAfterInline(() => {
    if (primeFlashing || onlineUpdate.phase !== "ready" || navigator.onLine === false ||
        onlineUpdate.result?.studio.offer !== release) return;
    return startOnlineUpdate("studio", release);
  });
});
$("fw-online-early-local").addEventListener("click", () => {
  onlineUpdate.manualLocal = true;
  renderOnlineUpdate();
  $("fw-local-section").scrollIntoView({ block: "nearest" });
});
$("fw-online-history").addEventListener("click", openFirmwareHistory);
$("fw-history-close").addEventListener("click", () => $("fw-history-drawer").close());
$("fw-history-drawer").addEventListener("close", () =>
  $("fw-online-history").setAttribute("aria-expanded", String($("fw-history-drawer").open)),
);
$("fw-online-flash").addEventListener("click", () =>
  openFirmwareConfirmation(currentFirmwareUpdate().view.latest?.offerId),
);
$("fw-confirm-ack").addEventListener("change", renderOnlineUpdate);
$("fw-confirm-cancel").addEventListener("click", () => $("fw-flash-confirm").close());
$("fw-flash-confirm").addEventListener("close", () => {
  if (!$("fw-flash-confirm").open) onlineUpdate.confirmation = null;
});
bind("fw-confirm-export", async () => {
  const confirmation = onlineUpdate.confirmation;
  if (!$("fw-flash-confirm").open || !confirmation ||
      confirmation.epoch !== editEpoch || !sameFirmwareDevice(confirmation)) return;
  const format = { curva: "json", "prime-combo": "prime-json", "prime-keys-only": "keys-json" }[backend];
  const payload = format === "prime-json" ? primeParams(primeDraft) : currentDraft();
  if (await api.call("export-config", payload, fileMetadata, format)) toast("配置已导出");
});
$("fw-confirm-go").addEventListener("click", () => {
  const confirmation = onlineUpdate.confirmation;
  void runAfterInline(async () => {
    const valid = () => !primeFlashing && $("fw-flash-confirm").open &&
      validFirmwareConfirmation(confirmation, currentFirmwareUpdate());
    if (!valid()) return;
    const { ok, policy } = await confirmFirmwareFlash();
    if (!ok) return;
    // The device or the offer may have changed while the dialog was open.
    if (!valid()) throw Error("设备或更新状态已变化，请重新确认刷机");
    return startOnlineUpdate("firmware", confirmation.release, {
      ...confirmation,
      label: currentFirmwareUpdate().target.label,
    }, null, policy);
  });
});
$("fw-online-retry").addEventListener("click", () => {
  if ($("fw-online-retry").disabled) return;
  const task = onlineUpdate.firmware;
  void runAfterInline(async () => {
    const release = () => {
      const firmware = currentFirmwareUpdate();
      if (primeFlashing || !sameFirmwareDevice(task) || !firmwareUpdateReady(firmware) || last?.game) return null;
      const entry = firmware.view.history.find((item) => item.version === task.release.version);
      const check = M.firmwareFlashCheck(firmware.view, entry?.offerId, { acknowledged: true });
      return check.ok ? check.entry : null;
    };
    if (!release()) return;
    const epoch = editEpoch;
    const { ok, policy } = await confirmFirmwareFlash();
    if (!ok) return;
    const entry = epoch === editEpoch ? release() : null;
    if (!entry) throw Error("设备或更新状态已变化，请重新确认刷机");
    return startOnlineUpdate("firmware", entry, task, task.job, policy);
  });
});
$("fw-flash-lock").addEventListener("cancel", (event) => event.preventDefault());
$("studio-update-dialog").addEventListener("cancel", (event) => {
  if (onlineUpdate.active?.kind === "studio") event.preventDefault();
});
// ---------- Unsaved changes: listed before flash / disconnect / close ----------
// Collects what the page knows for M.unsavedItems(); the model does the diffs.
// Firmware without a section flag reports null: use the last read-back then.
const sectionDirty = (flag, fallback) =>
  typeof flag === "boolean" ? flag : fallback === true;
function noteSavedConfig(s) {
  if (s?.dirty === false && config) savedConfig = structuredClone(config);
}
// Drafts including the overview editors' values that are not flushed yet.
function pendingConfigDraft() {
  const next = currentDraft();
  for (const [i, display] of pendingInline)
    next.threshold[i] =
      display === M.thresholdDisplay(config.threshold[i])
        ? config.threshold[i]
        : M.thresholdRaw(display);
  return next;
}
function pendingPrimeDraft() {
  const next = primeParams(primeDraft);
  for (const [i, threshold] of pendingPrime) next.thresholds[i] = threshold;
  return next;
}
function delayDrafts() {
  const drafts = [],
    add = (touch, label, from, to) => {
      if (to !== from) drafts.push({ touch, label, from, to });
    },
    touch = clampDelayUi($("delay-touch-input").value),
    button = clampDelayUi($("delay-button-input").value),
    rp = caps.has("rp2040") && rpDelay?.supported;
  if (rp && caps.has("touch-curva") && curvaTouchDelayDirty)
    add(true, "A 区触摸延迟", rpDelay.touchDelayMs, touch);
  if (caps.has("touch-prime") && primeTouchDelaySupported && primeTouchDelayDirty)
    add(true, "A 区触摸延迟", primeTouchDelayUniform ? primeTouchDelayMs : null, touch);
  if (rp && buttonDelayDirty)
    add(false, "主按键延迟", rpDelay.buttonDelayMs, button);
  return drafts;
}
function preferencesState() {
  try {
    return { base: prefs, draft: collectPreferences() };
  } catch {
    return { invalid: true };
  }
}
function unsavedState(s, withPrefs) {
  const rp = connected && caps.has("rp2040"),
    curva = rp && backend === "curva",
    light = reader.light?.supported ? reader.light : null,
    state = {};
  if (rp && config && draft)
    state.main = {
      keysOnly: !curva,
      dirty: sectionDirty(s?.dirty, otherRamDirty || inlineSavePending),
      base: savedConfig,
      running: config,
      draft: pendingConfigDraft(),
    };
  if (connected && caps.has("touch-prime") && prime && primeDraft)
    state.prime = {
      dirty:
        prime.dirty === true ||
        primePresetUncertain ||
        (inlineSavePending && s?.dirty !== true),
      base: savedPrime,
      running: prime,
      draft: pendingPrimeDraft(),
      applied: [...primeRamFields],
      forms: advancedDrafts().map((key) => ADVANCED_FIELDS[key].label),
    };
  if (rp)
    state.lighting = {
      dirty: sectionDirty(s?.lightingDirty, lightingStatus?.saved === false),
      details: lightingStatus?.lightColor
        ? [`颜色 ${lightingStatus.lightColor.toUpperCase()} · 亮度 ${lightingStatus.lightBrightness}%，尚未写入 Flash`]
        : [],
    };
  if (connected)
    state.delay = {
      dirty: rp && sectionDirty(s?.delayDirty, rpDelay?.saved === false),
      drafts: delayDrafts(),
      running: rpDelay?.supported
        ? [
            ...(curva ? [{ label: "A 区触摸延迟", value: rpDelay.touchDelayMs }] : []),
            { label: "主按键延迟", value: rpDelay.buttonDelayMs },
          ]
        : [],
    };
  if (readerLinked())
    state.nfcLight = {
      dirty: sectionDirty(s?.nfcLightDirty, light?.dirty),
      base: reader.lightSaved && readerLightFromDto(reader.lightSaved),
      running: light && readerLightFromDto(light),
      draft: light && readerLightFromDto(reader.lightDraft),
    };
  if (curva)
    state.ito = {
      dirty: sectionDirty(s?.itoDirty, curvaItoStatus?.dirty),
      mode: curvaItoStatus?.mode,
    };
  if (curva && caps.has("psoc-link"))
    state.link = {
      dirty: s?.linkDirty === true,
      baud: psocActiveBaud,
      draft: psocLinkReady ? Number($("psoc-baud").value) : null,
    };
  // Software preferences live in this page: only closing it can lose them.
  if (withPrefs) state.prefs = preferencesState();
  return state;
}
const hasUnsaved = () => M.unsavedItems(unsavedState(last, true)).length > 0;
// `reread`: after a save the last pushed snapshot may still say "dirty".
async function collectUnsaved(kind, reread) {
  const epoch = editEpoch;
  let fresh = null;
  if (connected && caps.has("rp2040")) {
    // Older firmware has no reader-light flag; the host would refuse the flash.
    if (kind === "flash" && last?.nfcLightDirty == null && !reader.light)
      await loadReaderLight();
    if (reread) fresh = await api.call("action", "snapshot").catch(() => null);
    if (epoch !== editEpoch) fresh = null;
    noteSavedConfig(fresh);
  }
  return M.unsavedItems(unsavedState(fresh || last, kind === "close"));
}
// Number fields report their edit on blur; the inline editors are read from
// pendingInline / pendingPrime instead (their blur would start a device write).
function commitActiveEdit() {
  const el = document.activeElement;
  if (el?.matches("input, select") && !el.matches(".zone-threshold, .zone-prime-threshold"))
    el.blur();
}

async function saveUnsavedConfig() {
  const epoch = editEpoch;
  draft.threshold = pendingConfigDraft().threshold;
  clearTimeout(inlineTimer);
  pendingInline.clear();
  const next = currentDraft();
  if (!sameConfig(next, config)) {
    const before = [...config.threshold],
      actual = await api.call("action", "apply", next);
    if (epoch !== editEpoch) return;
    otherRamDirty = true;
    if (!sameConfig(next, actual)) {
      config = structuredClone(actual);
      renderThresholds();
      throw Error("设备读回与写入值不一致");
    }
    rebaseCurvaAfterEdit(before, actual.threshold);
    fill(actual);
  }
  await saveRp2040();
}
async function saveUnsavedPrime() {
  const epoch = editEpoch;
  if (primePresetUncertain) {
    const actual = await api.call("prime-read");
    if (epoch !== editEpoch) return;
    adoptPrime(actual);
  }
  primeDraft.thresholds = pendingPrimeDraft().thresholds;
  clearTimeout(primeInlineTimer);
  pendingPrime.clear();
  const zones = primeChanges(),
    entries = advancedEntries(...advancedDrafts());
  if (zones.length) {
    const { actual, bad } = await writePrimeZones(zones, false);
    if (epoch !== editEpoch) return;
    otherRamDirty = true;
    setPrime(actual);
    if (bad) throw Error("触摸板读回与写入值不一致");
  }
  if (entries.length) await applyAdvanced(entries);
  if (epoch === editEpoch) await savePrimeParams(epoch);
}
async function saveUnsavedDelay() {
  const epoch = editEpoch,
    drafts = delayDrafts();
  if (drafts.length)
    await applyHardwareDelay(
      Number($("delay-touch-input").value),
      Number($("delay-button-input").value),
      {
        touchChanged: drafts.some((d) => d.touch),
        buttonChanged: drafts.some((d) => !d.touch),
      },
    );
  if (epoch !== editEpoch || (drafts.length && rpDelay?.saved !== false)) return;
  await api.call("action", "delay-save");
  if (epoch !== editEpoch || !rpDelay) return;
  rpDelay = { ...rpDelay, saved: true, dirty: false };
  renderDelayStatus();
}
async function saveUnsavedLighting() {
  const epoch = editEpoch;
  await api.call("action", "lighting-save");
  if (epoch !== editEpoch || !lightingStatus) return;
  lightingStatus = { ...lightingStatus, saved: true, dirty: false };
  renderLightingNote();
}
async function saveUnsavedIto() {
  const epoch = editEpoch;
  if (!Number.isInteger(curvaItoStatus?.mode)) await refreshCurvaIto();
  const mode = curvaItoStatus?.mode;
  if (epoch !== editEpoch) return;
  if (!Number.isInteger(mode)) throw Error("未能读取当前触摸模式");
  const status = await api.call("action", "curva-ito-mode", { mode, save: true });
  if (epoch !== editEpoch) return;
  curvaItoEpoch++;
  curvaItoStatus = status;
  syncCurvaTouchMode();
  renderCurvaHealth();
}
async function saveUnsavedLink() {
  const epoch = editEpoch,
    baud = Number($("psoc-baud").value);
  let active = psocActiveBaud;
  if (psocLinkReady && active && baud !== active)
    active = (
      await M.saveCurvaReceive(
        (name, arg) => api.call("action", name, arg),
        config.psocFormat,
        baud,
      )
    ).baud;
  else await api.call("action", "psoc-link-save");
  if (epoch !== editEpoch) return;
  psocActiveBaud = active;
  psocLinkNote = "";
  renderPsocLinkStatus();
}
const UNSAVED_SAVERS = {
  main: saveUnsavedConfig,
  prime: saveUnsavedPrime,
  lighting: saveUnsavedLighting,
  delay: saveUnsavedDelay,
  nfcLight: persistReaderLight,
  ito: saveUnsavedIto,
  link: saveUnsavedLink,
  prefs: savePreferences,
};
// One module at a time; the first failure stops and names its module.
async function saveUnsavedItems(items) {
  if (last?.game && items.some(({ id }) => id !== "prefs"))
    throw Error("游戏运行中，请先退出游戏再保存到设备");
  const epoch = editEpoch;
  for (const [i, { id, title }] of items.entries()) {
    setUnsavedStatus(`正在保存 ${i + 1}/${items.length}：${title}…`);
    try {
      await UNSAVED_SAVERS[id]();
    } catch (e) {
      throw Error(`「${title}」保存失败：${curvaErrorText(e)}`);
    }
    if (epoch !== editEpoch) throw Error("保存过程中设备连接已变化，请重新核对");
  }
}

const UNSAVED_BUTTONS = ["unsaved-cancel", "unsaved-discard", "unsaved-save"];
function setUnsavedStatus(message, tone = "") {
  $("unsaved-status").dataset.tone = tone;
  text("unsaved-status", message);
}
function answerUnsaved(choice) {
  const resolve = unsavedAnswer;
  if (!resolve) return;
  unsavedAnswer = null;
  for (const id of UNSAVED_BUTTONS) $(id).disabled = true;
  resolve(choice);
}
function unsavedListItem({ title, draft: unapplied, details }) {
  const item = document.createElement("li"),
    head = document.createElement("div"),
    list = document.createElement("ul");
  head.className = "unsaved-item-head";
  head.append(
    Object.assign(document.createElement("strong"), { textContent: title }),
    Object.assign(document.createElement("small"), {
      textContent: unapplied ? "含未应用的编辑" : "已应用，未保存",
    }),
  );
  list.append(
    ...details.map((line) =>
      Object.assign(document.createElement("li"), { textContent: line }),
    ),
  );
  item.append(head, list);
  return item;
}
function askUnsaved(kind, items, error) {
  const dialog = $("unsaved-dialog"),
    copy = M.unsavedPrompt(kind, items);
  text("unsaved-title", copy.title);
  text("unsaved-count", copy.count);
  text("unsaved-summary", copy.summary);
  const cabinet = document.documentElement.dataset.shell === "cabinet";
  text("unsaved-save", cabinet ? "长按 4 · " + copy.save : copy.save);
  text("unsaved-discard", cabinet ? "长按 3 · " + copy.discard : copy.discard);
  $("unsaved-list").replaceChildren(...items.map(unsavedListItem));
  setUnsavedStatus(error, error ? "error" : "");
  for (const id of UNSAVED_BUTTONS) $(id).disabled = false;
  if (!dialog.open) showCabinetDialog(dialog);
  $("unsaved-cancel").focus();
  return new Promise((resolve) => (unsavedAnswer = resolve));
}
// "clean" | "saved" | "discard" | "cancel". `locked` = the caller runs inside
// run(); otherwise another operation owns `busy` and saving waits for it.
async function confirmUnsaved(kind, { locked = true } = {}) {
  let saved = false,
    lost = "";
  commitActiveEdit();
  try {
    return await M.resolveUnsaved({
      collect: () => collectUnsaved(kind, saved),
      ask: (items, error) => {
        if (!lost) return askUnsaved(kind, items, error);
        toast(lost, true);
        return "cancel";
      },
      save: async (items) => {
        if (!locked && (busy || onlineUpdate.active))
          throw Error("设备操作尚未完成，请稍后重试");
        const epoch = editEpoch;
        saved = true;
        if (!locked) {
          busy = true;
          controls();
        }
        try {
          await saveUnsavedItems(items);
        } catch (e) {
          if (epoch !== editEpoch) lost = e.message;
          throw e;
        } finally {
          if (!locked) {
            busy = false;
            controls();
          }
        }
      },
    });
  } finally {
    unsavedAnswer = null;
    if ($("unsaved-dialog").open) $("unsaved-dialog").close();
  }
}
for (const [id, choice] of [
  ["unsaved-cancel", "cancel"],
  ["unsaved-discard", "discard"],
  ["unsaved-save", "save"],
])
  $(id).addEventListener("click", () => answerUnsaved(choice));
$("unsaved-dialog").addEventListener("cancel", (event) => {
  event.preventDefault();
  answerUnsaved("cancel");
});
// Chromium lets a second Esc close the dialog without a cancel event.
$("unsaved-dialog").addEventListener("close", () => {
  if (!$("unsaved-dialog").open) answerUnsaved("cancel");
});

// Checked right before `firmware-online-flash`: { ok, policy }. The firmware
// may only change hands with nothing unsaved, or with an explicit discard.
async function confirmFirmwareFlash() {
  const choice = await confirmUnsaved("flash");
  return {
    ok: choice !== "cancel",
    // Hosts without the policy argument keep replaying the running config.
    policy: !api.capabilities?.discardFirmwareChanges
      ? ""
      : choice === "discard" ? "discard" : "saved",
  };
}

// ---- window close ----
async function resolveClose() {
  if (inlineFlushPromise) await inlineFlushPromise.catch(() => {});
  const choice = busy
    ? await confirmUnsaved("close", { locked: false })
    : // run() reports a failure itself and returns undefined: never close then.
      ((await run(() => confirmUnsaved("close"))) ?? "cancel");
  if (choice === "discard") {
    // A queued inline edit must not reach the device after "不保存".
    clearTimeout(inlineTimer);
    clearTimeout(primeInlineTimer);
    pendingInline.clear();
    pendingPrime.clear();
  }
  return choice;
}
const closeFlow = M.createCloseFlow({
  call: (op, requestId) => api.call(op, requestId),
  pending: () => {
    commitActiveEdit();
    return hasUnsaved();
  },
  resolve: resolveClose,
  blocked: () =>
    primeFlashing
      ? "PRIME 固件写入中，请等待完成后再关闭窗口"
      : onlineUpdate.active
        ? "更新进行中，请等待完成后再关闭窗口"
        : $("unsaved-dialog").open
          ? "请先处理当前的未保存改动提示"
          : "",
  onError: (e) => toast(curvaErrorText(e), true),
});
api.on("close-requested", (event) => void closeFlow.request(event));
async function enableCloseGuard() {
  if (api.capabilities?.closeGuard !== true) return;
  const native = api.kind !== "mock"; // a browser tab still needs beforeunload
  try {
    await api.call("close-guard");
    nativeCloseGuard = native;
  } catch {
    // Keep the beforeunload fallback.
  }
}
// Fallback for hosts without the close handshake. Electron shows no prompt
// for beforeunload (the window would just refuse to close), so unsaved
// changes only hold back real browser tabs there.
window.addEventListener("beforeunload", (event) => {
  const guarded = nativeCloseGuard || /\bElectron\//.test(navigator.userAgent);
  if (!onlineUpdate.active && (guarded || !hasUnsaved())) return;
  event.preventDefault();
  event.returnValue = true;
});
window.addEventListener("offline", renderOnlineUpdate);
window.addEventListener("online", () => {
  renderOnlineUpdate();
  void checkOnlineUpdate();
});
// User activity keeps the PRIME stream alive; idling releases it (§5.4).
for (const type of ["pointerdown", "keydown", "wheel"])
  window.addEventListener(
    type,
    (event) => {
      // TEST interactions do not renew the overview's idle timer.
      if (
        primeTest ||
        event.target.closest?.("#prime-fullscreen-test") ||
        (optimiser?.verified && event.target.closest?.("#opt-start"))
      ) return;
      lastInteraction = Date.now();
      if (!primeStreamWanted) updatePrimeStream();
    },
    { capture: true, passive: true },
  );
document.addEventListener("visibilitychange", updatePrimeStream);
setInterval(updatePrimeStream, 5000);
api.on("prime-levels", onPrimeLevels);
api.on("prime-flash-progress", onPrimeFlashProgress);
api.on("update-progress", onOnlineUpdateEvent);
api.on("update-result", (result) => onOnlineUpdateEvent(result, true));
api.on("connection", onConnection);
api.on("snapshot", snapshot);
api.on("fault", (message) => {
  if (isPrimeGameFault(message)) {
    primeStreamFailed = Date.now();
    closePrimeTest();
    updatePrimeStream();
  }
  toast(message, true);
});
api.on("com-status", showComStatus);
api.on("lighting-status", (state) => {
  if (!connected) return;
  lightingStatus = state;
  if (state.supported && !prefs.lightingConfigured && state.lightColor) {
    for (const k of [
      "lightColor",
      "lightOnConnect",
      "lightBrightness",
      "lightIdleMinutes",
      "lightIdleMode",
    ])
      prefs[k] = state[k];
    showPreferences();
  }
  renderLightingNote();
});
api.on("window-state", (state) => {
  cabinetWindowState = state;
  $("toggle-maximize").setAttribute("aria-pressed", String(state.maximized));
  $("toggle-maximize").title = state.maximized ? "还原窗口" : "最大化窗口";
  $("toggle-maximize").setAttribute("aria-label", $("toggle-maximize").title);
  const vars = {
    "--cabinet-diameter": state.cabinet?.diameter,
    "--cabinet-x": state.cabinet?.x,
    "--cabinet-bottom": state.cabinet?.bottom,
  };
  for (const [name, value] of Object.entries(vars)) {
    if (Number.isFinite(value))
      document.documentElement.style.setProperty(name, value + "px");
    else document.documentElement.style.removeProperty(name);
  }
  cabinetEmit?.("window-state", state);
  if (state.shell === "cabinet" && !cabinetEmit) startCabinet?.(state);
});
setInterval(() => {
  if (connected && received && Date.now() - received > 500) clearLive();
  if (primeLevels && Date.now() - primeReceived > 500) {
    primeLevels = null;
    renderPrimeLevels();
    renderDeck();
  }
}, 250);
setInterval(() => {
  if (
    !busy &&
    !onlineUpdate.active &&
    !$("ports").matches(":focus") &&
    !$("deck-binding").matches(":focus")
  )
    refresh().catch(() => {});
}, 2000);
showPreferences();
const headerObserver = new ResizeObserver(() => {
  document.documentElement.style.setProperty(
    "--header-height",
    document.querySelector(".app-header").getBoundingClientRect().height + "px",
  );
});
headerObserver.observe(document.querySelector(".app-header"));
refreshSelection();
renderPresence();
draw();
run(async () => {
  // Host capabilities (desktop vs. future Web tuning page) decide which
  // desktop-only cards exist even before a device is connected.
  await api.ready;
  void enableCloseGuard();
  if (api.capabilities?.testBuild === true)
    document.querySelector("footer > span:first-of-type").textContent = M.STUDIO_VERSION + " +test";
  recomputeCaps();
  controls();
  comAvailable = !!(await api.call("com-capabilities"))?.available;
  // Hosts may return null (nothing stored yet) or a stale/invalid file; the
  // page always ends up with validated preferences.
  const stored = await api.call("load-preferences");
  try {
    prefs = stored ? M.validatePreferences(stored) : M.preferences();
  } catch {
    prefs = M.preferences();
  }
  showPreferences();
  await refresh();
}).finally(() => void checkOnlineUpdate());

// The shell owns its DOM and input state. No snapshot work on the desktop
// telemetry path until the first subscription, or after the last unsubscribe.
window.__arcdeckCabinetBridge = (() => {
  const listeners = new Set();
  function emit(type, payload) {
    for (const listener of listeners) {
      try {
        listener(type, structuredClone(payload));
      } catch (error) {
        console.error("Cabinet listener", error);
      }
    }
  }
  function subscribe(listener) {
    if (!listeners.size) {
      for (const dialog of document.querySelectorAll("dialog[open]")) dialogStack.add(dialog);
      dialogObserver.observe(document.body, { subtree: true, attributes: true, attributeFilter: ["open"] });
    }
    listeners.add(listener);
    cabinetEmit = emit;
    return () => {
      listeners.delete(listener);
      if (!listeners.size) {
        cabinetEmit = undefined;
        dialogObserver.disconnect();
        dialogStack.clear();
      }
    };
  }

  // Invert the same HID mapping used by the desktop binding editor.
  const codes = new Map();
  function mappedCode(usage) {
    if (!codes.size) {
      const candidates = [
        ...Array.from("ABCDEFGHIJKLMNOPQRSTUVWXYZ", (c) => "Key" + c),
        ...Array.from("0123456789", (c) => "Digit" + c),
        ...Array.from({ length: 12 }, (_, i) => "F" + (i + 1)),
        ..."Enter Escape Backspace Tab Space Minus Equal BracketLeft BracketRight Backslash Semicolon Quote Backquote Comma Period Slash".split(" "),
        ..."Insert Home PageUp Delete End PageDown ArrowRight ArrowLeft ArrowDown ArrowUp".split(" "),
      ];
      for (const code of candidates) codes.set(M.keyUsage(code), code);
    }
    return codes.get(usage) ?? null;
  }
  // DOM order is unrelated to modal stacking. Remember opening order even
  // when the focused control is blurred or disabled during a native save.
  const dialogStack = new Set();
  function trackDialogs(records) {
    for (const { target } of records) {
      if (target.tagName !== "DIALOG") continue;
      dialogStack.delete(target);
      if (target.open) dialogStack.add(target);
    }
  }
  const dialogObserver = new MutationObserver(trackDialogs);
  function getDialogState() {
    trackDialogs(dialogObserver.takeRecords());
    const open = [...dialogStack].filter((el) => el.open && el.isConnected);
    const focused = document.activeElement?.closest("dialog[open]");
    const dialog = focused?.matches(":modal") ? focused :
      open.findLast((el) => el.matches(":modal")) ?? focused ?? open.at(-1) ?? document.querySelector("dialog[open]");
    return dialog ? { id: dialog.id, dialog } : null;
  }
  function studioNotes() {
    // Use the rendered offer so a failed refresh never exposes stale notes.
    const notes = [];
    for (const item of $("studio-update-changelog").children) {
      const line = item.textContent.trim().replace(/\s+/g, " ");
      if (!line || line === "暂无更新日志") continue;
      const chars = Array.from(line);
      notes.push(chars.length > 60 ? chars.slice(0, 59).join("") + "…" : line);
      if (notes.length === 3) break;
    }
    return notes;
  }
  function getSnapshot(ownedDialog) {
    const ctx = curvaZoneCtx(),
      faults = M.curvaFaultZoneSet(curvaIsoStale ? null : ctx?.status, ctx?.thresholds),
      keys = config?.key?.slice(0, 8) ?? [],
      fresh = buttonsFresh(),
      unsaved = unsavedState(last, true),
      items = M.unsavedItems(unsaved),
      dirtyCount = items.length,
      dirtyDetails = items.flatMap(({ id, title, details }) => {
        const list = Array.isArray(details) ? details.filter(Boolean) : [];
        if (!list.length) return [title];
        return list.map((line) => {
          if (line.startsWith("设备内存中有未保存的改动")) return title + "（未保存）";
          const text = id === "nfcLight" && !line.startsWith("读卡器") ? "读卡器" + line : line;
          const chars = Array.from(text);
          return chars.length > 36 ? chars.slice(0, 35).join("") + "…" : text;
        });
      }),
      percent = onlineUpdate.studio?.job?.percent,
      top = getDialogState(),
      focused = document.activeElement,
      editing = focused?.isContentEditable || focused?.matches(
        "textarea, input:is(:not([type]), [type=text], [type=number], [type=search], [type=email], [type=password], [type=url], [type=tel])",
      );
    // A managed modal owns the keys even when a numeric picker field has
    // focus. Other dialogs and ordinary editors still keep their input lock.
    const inputLocked = top
      ? top.id !== ownedDialog || (editing && top.id !== "color-picker")
      : comAdapting || editing || (page === "advanced" && (busy || focused?.matches("select, input, textarea")));
    for (const zone of ctx?.isolation.zones ?? []) faults.add(zone);
    return {
      connected, backend, page, busy, dirty: dirtyCount > 0, dirtyCount,
      dirtyItems: dirtyDetails,
      last: structuredClone(last), epoch: editEpoch, selectedZone: touchSelection,
      live: structuredClone(touchFrame), meterActive: meter.active,
      meter: meter.summary && { ...meter.summary },
      windowState: structuredClone(cabinetWindowState),
      activePreset: activePresetLevel(),
      faultZones: [...faults],
      disabledZones: ctx ? names.flatMap((_, i) => curvaZoneOff(i) ? [i] : []) : [],
      mappedCodes: keys.map(mappedCode),
      keyNames: keys.map(M.keyName),
      functionKeys: Array.from({ length: 6 }, (_, index) => ({
        index, label: functionKeyLabel(index),
        keyName: draft ? M.keyName(draft.key[index + 8]) : "—",
        pressed: !!(fresh && last.buttons & (1 << (index + 8))),
      })),
      delays: {
        touchMs: clampDelayUi($("delay-touch-input").value),
        buttonMs: clampDelayUi($("delay-button-input").value),
        supported: !$("delay-apply").disabled,
        touchSupported: !$("delay-touch-input").disabled,
        buttonSupported: !$("delay-button-input").disabled,
        dirty: !!(unsaved.delay?.dirty || unsaved.delay?.drafts.length),
        otherDirty: items.some(({ id }) => id !== "delay"),
      },
      lighting: {
        color: $("light-color").value, brightness: Number($("light-brightness").value),
        onConnect: $("light-on-connect").checked, keepOn: $("light-keep-on").checked,
        idleEffect: selectedEffect, timeout: Number($("light-timeout").value),
        supported: Caps.visible("leds idle", caps),
        saving: lightSaving, error: lightApplyError || lightingStatus?.error || "",
      },
      reader: {
        moduleText: $("reader-module-pill").textContent,
        scanText: $("reader-scan-pill").textContent,
        pollPref: $("reader-poll-pref").value, mode: reader.status?.mode ?? null,
        connected: readerLinked(), lastCards: structuredClone(reader.recent),
        busy: reader.modeBusy || reader.prefBusy || reader.probing,
      },
      readerLighting: {
        color: $("reader-light-color").value,
        brightness: Number($("reader-light-brightness").value),
        flashOnScan: $("reader-flash-on-tap").checked,
        keepOn: $("reader-keep-on").checked,
        idleEffect: reader.lightEffect,
        timeout: Number($("reader-sleep-minutes").value),
        statusText: $("reader-light-pill").textContent,
        supported: !$("reader-light-save").disabled,
        saving: reader.lightSaving, error: reader.lightApplyError || reader.lightSaveError || "",
        dirty: reader.lightPending || !!reader.lightFlight || reader.light?.dirty === true,
      },
      updates: {
        fwCurrent: $("fw-online-current").textContent, fwLatest: $("fw-online-latest").textContent,
        fwSummary: $("fw-online-status").textContent || $("fw-online-state").textContent,
        fwCanFlash: !$("fw-online-flash").disabled,
        fwCanRetry: !$("fw-online-retry").hidden && !$("fw-online-retry").disabled,
        studioPercent: Number.isFinite(percent) ? Math.min(100, Math.max(0, percent)) : null,
        studioCurrent: $("studio-update-current").textContent,
        studioLatest: $("studio-update-latest").textContent,
        studioState: $("studio-update-state").dataset.state,
        studioSummary: $("studio-update-status").textContent || $("studio-update-state").textContent,
        studioNotes: studioNotes(),
        studioMeta: $("studio-update-meta").textContent,
        studioCanInstall: !$("studio-update-start").disabled,
        studioStateText: $("studio-update-state").textContent,
      },
      zoneNames: [...names],
      thresholds: ctx?.thresholds.slice() ?? [],
      primeThresholds: prime?.thresholds.slice() ?? [],
      curvaMode: ctx?.status?.mode ?? null,
      uiLocked: !!(onlineUpdate.active || primeFlashing || inputLocked ||
        (!top && (primeTest || listening !== null))),
    };
  }

  const validZone = (i) => Number.isInteger(i) && i >= 0 && i < names.length;
  function getZoneSensitivity(i) {
    if (!validZone(i)) return null;
    if (!presetAvailable()) return null;
    if (caps.has("touch-prime")) return prime?.thresholds[i] ?? null;
    if (caps.has("touch-curva") && config && !curvaZoneOff(i) && !curvaZoneOff(i, draft))
      return M.thresholdDisplay(config.threshold[i]);
    return null;
  }

  // Coalesce repeats per zone. Never use the auto-saving inline editors for
  // a preview. A revert replaces a queued value and follows any in-flight write.
  const pending = new Map(), originals = new Map();
  let writing = null, writingEpoch;
  async function flushRam(epoch) {
    try {
      while (pending.size) {
        await sleep(60);
        if (epoch !== editEpoch || !presetAvailable()) return false;
        const [[index, { threshold, revert }]] = pending;
        pending.delete(index);
        if (getZoneSensitivity(index) === threshold &&
            (!revert || originals.get(index)?.epoch !== epoch)) continue;
        const ok = await run(async () => {
          if (caps.has("touch-prime")) {
            const zones = [{ index, threshold }];
            const { actual, bad } = await writePrimeZones(zones, false);
            if (epoch !== editEpoch) return false;
            otherRamDirty = true;
            adoptPrime(actual, zones);
            return !bad;
          }
          if (originals.get(index)?.epoch !== epoch)
            originals.set(index, { epoch, raw: config.threshold[index] });
          const raw = revert ? originals.get(index).raw : null;
          await applyThresholds([index], threshold, raw, true);
          if (revert) originals.delete(index);
          return epoch === editEpoch && getZoneSensitivity(index) === threshold;
        });
        if (!ok) return false;
      }
      return true;
    } finally {
      pending.clear();
      writing = null;
    }
  }
  function queueSensitivity(index, threshold, revert) {
    if (writing && writingEpoch !== editEpoch) return Promise.resolve(false);
    if (getZoneSensitivity(index) === null) return Promise.resolve(false);
    writingEpoch = editEpoch;
    pending.set(index, { threshold, revert });
    return (writing ??= flushRam(editEpoch));
  }
  async function afterRam(fn, needsDevice = true) {
    const epoch = editEpoch;
    if (writing && !(await writing)) return false;
    if (epoch !== editEpoch || (needsDevice && $(caps.has("touch") ? "save-config" : "keys-save").disabled))
      return false;
    return !!(await runAfterInline(async () => {
      if (epoch !== editEpoch) return false;
      return (await fn(epoch)) !== false && epoch === editEpoch;
    }));
  }

  // Cabinet previews never use applyPreset(), which persists immediately.
  // Keep the exact custom thresholds, gates and gains for a lossless cancel.
  function capturePreset() {
    if (!presetAvailable() || inlineFlushPromise || pendingInline.size || pendingPrime.size) return null;
    if (caps.has("touch-prime")) {
      if (primeChanges().length) return null;
      return { epoch: editEpoch, zones: prime.thresholds.map((threshold, index) => ({
        index, threshold, gate: prime.gates[index], gain: prime.gains[index],
      })) };
    }
    if (draft.threshold.some((raw, i) => raw !== config.threshold[i])) return null;
    return { epoch: editEpoch, raw: [...config.threshold], picked: curvaPickedLevel() };
  }
  function previewPreset(level, restore) {
    if (!presetAvailable() || (restore ? restore.epoch !== editEpoch :
      !Number.isInteger(level) || Math.abs(level) > 5)) return Promise.resolve(false);
    return afterRam(async (epoch) => {
      if (caps.has("touch-prime")) {
        const gates = factoryGates(prime.fw);
        const zones = restore?.zones ?? P.presetThresholds(level).map((threshold, index) => ({
          index, threshold, gate: gates[index], gain: P.FACTORY.gains[index],
        }));
        const { actual, bad } = await writePrimeZones(zones, false);
        if (epoch !== editEpoch) return false;
        otherRamDirty = true;
        adoptPrime(actual, zones);
        return !bad;
      }
      const threshold = restore?.raw ?? M.curvaPresetThresholds(curvaEffectiveBase(), level);
      const actual = await api.call("action", "apply", { ...config, threshold });
      if (epoch !== editEpoch) return false;
      config = structuredClone(actual);
      draft.threshold = [...actual.threshold];
      otherRamDirty = true;
      curvaPresetLevel = { key: curvaBaseKey(), level: restore ? restore.picked : level };
      renderThresholds();
      return threshold.every((value, i) => actual.threshold[i] === value);
    });
  }

  // Drive the same controls as the desktop. Disabled inputs must stay inert
  // even for synthetic events (dispatchEvent does not check disabled).
  function editControl(id, value, event) {
    const el = $(id);
    if (value === undefined || el.disabled) return;
    if (el.options && ![...el.options].some((o) => !o.disabled && o.value === String(value))) return;
    if (el.type === "checkbox") el.checked = value;
    else el.value = String(value);
    el.dispatchEvent(new Event(event, { bubbles: true }));
  }
  function setDelay(kind, ms) {
    if (kind !== "touch" && kind !== "button") return;
    editControl("delay-" + kind + "-input", clampDelayUi(ms), "input");
  }
  function setLighting({ color, brightness, onConnect, keepOn, idleEffect, timeout }) {
    if (lightSaving || !Caps.visible("leds idle", caps)) return;
    if (color !== undefined) setPickerTargetColor("light", color);
    editControl("light-brightness", brightness, "input");
    editControl("light-on-connect", onConnect, "change");
    // Selecting an effect enables keep-on. An explicit switch wins, so a
    // complete snapshot with keepOn=false can restore the sleep timeout.
    if (idleEffect !== undefined)
      [...$("idle-effect-tabs").querySelectorAll("[data-effect]")]
        .find((el) => el.dataset.effect === idleEffect)?.click();
    editControl("light-keep-on", keepOn, "change");
    editControl("light-timeout", timeout, "change");
  }
  function setReaderLighting({ color, brightness, flashOnScan, keepOn, idleEffect, timeout }) {
    // The hidden colour field is output-only. Use the native picker's validator.
    if (color !== undefined && !$("reader-open-color").disabled)
      setPickerTargetColor("reader", color);
    editControl("reader-light-brightness", brightness, "input");
    editControl("reader-flash-on-tap", flashOnScan, "change");
    // An effect wakes the light. Apply explicit sleep settings afterwards.
    if (idleEffect !== undefined)
      [...$("reader-effect-tabs").querySelectorAll("[data-reader-effect]")]
        .find((el) => el.dataset.readerEffect === idleEffect)?.click();
    editControl("reader-keep-on", keepOn, "change");
    editControl("reader-sleep-minutes", timeout, "change");
  }

  const actions = Object.freeze({
    setDelay,
    resetDelay: () => $("delay-reset").click(),
    saveDelay: () => $("delay-apply").click(),
    setLighting,
    openColorPicker: () => $("open-color").click(),
    savePreferences: () => $("save-preferences").click(),
    setReaderLighting,
    openReaderColorPicker: () => $("reader-open-color").click(),
    saveReaderLighting: () => $("reader-light-save").click(),
    setReaderPollPref: (val) => editControl("reader-poll-pref", val, "change"),
    probeReader: () => $("reader-probe").click(),
    setReaderMode: (val) => [...$("reader-mode-tabs").querySelectorAll("[data-reader-mode]")]
      .find((el) => el.dataset.readerMode === val)?.click(),
    checkStudioUpdate: () => $("update-refresh").click(),
    startStudioUpdate: () => $("studio-update-start").click(),
    openStudioUpdate: () => $("update-badge").click(),
    startOnlineFwFlash: () => $("fw-online-flash").click(),
    chooseLocalFw() {
      if ($("choose-firmware").disabled) return;
      if ($("fw-local-section").hidden) $("fw-online-early-local").click();
      $("choose-firmware").click();
    },
    setPage(name) {
      if (typeof name === "string" && $("page-" + name)?.classList.contains("page"))
        choosePage(name);
    },
    enterCabinetMode: () => api.call("enter-cabinet-mode"),
    exitCabinetMode: () => api.call("exit-cabinet-mode"),
    toggleCabinetMode: () => api.call("toggle-cabinet-mode"),
    minimizeWindow: () => api.call("minimize-window"),
    closeWindow: () => api.call("close-window"),
    selectZone(index) {
      if (validZone(index)) selectTouch(index, false);
    },
    getZoneSensitivity,
    beginTune() { originals.clear(); },
    finishTune() {
      if (originals.size && config && backend === "curva") {
        const before = [...config.threshold];
        for (const [i, entry] of originals)
          if (entry.epoch === editEpoch) before[i] = entry.raw;
        rebaseCurvaAfterEdit(before, config.threshold);
        renderPresetBar();
      }
      originals.clear();
    },
    setZoneSensitivityRam: (index, value) => queueSensitivity(index, value, false),
    revertZoneSensitivity: (index, snapshotValue) => queueSensitivity(index, snapshotValue, true),
    getPresetLevel: activePresetLevel,
    capturePreset,
    applyPresetLevel: (level) => previewPreset(level),
    revertPreset: (restore) => previewPreset(null, restore),
    saveToDeviceFlash: () => afterRam(() => saveConfig(true)),
    saveChanges: (except) => afterRam(async () => {
      await saveUnsavedItems(M.unsavedItems(unsavedState(last, true)).filter(({ id }) => id !== except));
    }, false),
    openFieldCheck,
    closeFieldCheck,
    resetFieldCheck: () => $("fc-reset").click(),
    openLatencyMeter: () => $("open-latency-meter").click(),
    startLatencyMeter: () => $("meter-start").click(),
    applyLatencyMeter: () => $("meter-apply").click(),
    previewLatencyRecommendation() {
      if (!meter.summary) return;
      setDelay("touch", meter.summary.recommendedTouchDelayMs);
      setDelay("button", meter.summary.recommendedButtonDelayMs);
    },
    closeLatencyMeter: () => $("meter-close").click(),
    openZeroDrift: () => $("curva-zero-drift-btn").click(),
    openAutoCalibrate: () => $(caps.has("touch-prime") ? "prime-optimise" : "curva-calibrate-auto").click(),
    getDialogState,
    toast,
  });
  $("cabinet-mode-btn").addEventListener("click", async () => {
    try {
      const result = await actions.enterCabinetMode();
      if (result?.ok === false && result.reason === "landscape")
        toast("请先将窗口移至竖屏显示器再开启机台全屏模式", true);
    } catch (error) {
      toast(error.message, true);
    }
  });
  // Piggyback on the existing window-state handler. No desktop subscription
  // or cloned telemetry while the shell is absent.
  function onCabinetEnter(start) {
    startCabinet = start;
    if (cabinetWindowState?.shell === "cabinet") start(cabinetWindowState);
  }
  return Object.freeze({ getSnapshot, subscribe, actions, onCabinetEnter });
})();
