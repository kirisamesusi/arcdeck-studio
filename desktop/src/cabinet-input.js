(function (root) {
  "use strict";
  const commonJS = typeof module !== "undefined" && module.exports;
  const model = commonJS ? require("./cabinet-states.js") : root.ArcDeckCabinetStates;
  const { resolve, COMBOS, COMBO_WINDOW_MS, ZONE_HOLD } = model;
  const STALE_MS = 300,
    TILE_SETTLE_MS = 30,
    STICKY_MS = 10000;
  const KEYS = Array.from({ length: 8 }, (_, i) => i + 1);
  const ZONES = Array.from({ length: 34 }, (_, i) => i);
  const bit = (k) => 1 << (k - 1);

  // Physical code survives IME translation (including key === "Process").
  // Text/numeric editing and native dialogs own their own input filtering.
  function shouldInterceptKeydown({
    shellActive,
    state,
    uiLock,
    mappedCodes,
    eventKey,
    eventCode,
    isTextInput,
  }) {
    if (!shellActive || uiLock || isTextInput || !mappedCodes) return false;
    const view =
      typeof state === "string"
        ? Object.hasOwn(model.STATES, state) && model.STATES[state]
        : (state?.view ?? state);
    if (!view || view.isAdvanced || view.lockAllKeys || view.dialog) return false;
    const matches = (id) => !!id && (mappedCodes.has?.(id) ?? mappedCodes.includes?.(id));
    return !!(matches(eventCode) || matches(eventKey));
  }

  // All times are monotonic milliseconds in the same clock domain. UI owns
  // device writes, page content and asynchronous results. Use setState(name,
  // { phase, row, dangerous, page }, t) when these change.
  function createCabinetInput({
    now = () => performance.now(),
    onAction = () => {},
    onStateChange = () => {},
    resolveTile,
    onTouchingTile = () => {},
    state = "overview",
    uiLock = false,
    faultZones = [],
    disabledZones = [],
  } = {}) {
    let foreground = true,
      context = {},
      dialogView = null,
      view = resolve(state, { uiLock });
    let keys = 0,
      zones = [],
      keysAt = -Infinity,
      touchAt = -Infinity;
    let blockedKeys = 0,
      lockUntil = -Infinity;
    const blockedZones = new Set();
    let gesture = null,
      zoneHold = null,
      tile = null,
      tileEnabled = true,
      activeHold = null;
    let excluded = new Set([...faultZones, ...disabledZones]);
    const litSince = new Map(),
      stickyZones = new Set(),
      dismissedStickyZones = new Set();
    let alertZone = null,
      tuneOrigin = null,
      gate = null;
    let changed = false;
    if (view.postLockMs && !view.resultKeys) lockUntil = now() + view.postLockMs;

    function snapshot() {
      return {
        state,
        view,
        foreground,
        uiLock,
        activeHold: activeHold && { ...activeHold },
        stickyZones: [...stickyZones],
        dismissedStickyZones: [...dismissedStickyZones],
        alertZone,
        gate: gate && { ...gate },
        lockUntil,
      };
    }
    function publish() {
      if (!changed) return;
      changed = false;
      onStateChange(snapshot());
    }
    function refresh() {
      view = dialogView && !uiLock ? dialogView :
        resolve(state, { ...context, uiLock, stickyWait: !!gate?.stickyWait });
      changed = true;
    }
    // Modal keys temporarily replace the bindings without losing the page,
    // result phase, edit session or a pending confirmation beneath the modal.
    function setDialogView(next, t = now()) {
      if (dialogView === next) return;
      disarm();
      dialogView = next;
      if (gate) interruptGate(t);
      refresh();
      publish();
    }
    function clearHold() {
      if (activeHold) changed = true;
      activeHold = null;
    }
    function clearTile() {
      if (!tile) return;
      tile = null;
      onTouchingTile(-1);
    }
    const tilePage = () => state === "menu" || state === "calibration";
    function disarmZones(all = false) {
      clearTile();
      for (const z of all ? ZONES : zones) blockedZones.add(z);
    }
    function setTileTouchEnabled(enabled) {
      if (tileEnabled === enabled) return;
      tileEnabled = enabled;
      if (tilePage()) disarmZones();
    }
    function disarm(all = false) {
      gesture = zoneHold = null;
      disarmZones(all);
      clearHold();
      blockedKeys |= all ? 255 : keys;
    }
    function lockConfirmKeys(ms = 800, t = now()) {
      lockUntil = t + ms;
      blockedKeys |= keys & 0x18;
      if (gesture?.mask & 0x18) {
        gesture = null;
        clearHold();
      }
      changed = true;
      publish();
    }
    function enter(name, options, t) {
      const next = resolve(name, options);
      // Selecting another result row must not restart the post-beat lock.
      const enteringResult = name !== state || context.phase !== options.phase;
      disarm();
      if (name !== "sticky-alert") alertZone = null;
      if (name !== "tune") tuneOrigin = null;
      if (name !== "overview" && name !== "tune" && name !== "sticky-alert") litSince.clear();
      if (gate && (options.nativeSampling || name !== gate.kind + "-" + gate.phase)) gate = null;
      state = name;
      context = { ...options, page: next.page ?? view.page };
      if (options.uiLock !== undefined) uiLock = !!options.uiLock;
      refresh();
      if (view.postLockMs && enteringResult && (!view.resultKeys || options.phase === "result"))
        lockUntil = t + view.postLockMs;
    }
    function setState(name, options = {}, t = now()) {
      enter(name, options, t);
      publish();
    }
    function resetStreams(t) {
      disarm(true);
      keys = 0;
      zones = [];
      keysAt = touchAt = -Infinity;
      litSince.clear();
      tuneOrigin = null;
      if (gate) interruptGate(t);
      refresh();
      publish();
    }
    function setForeground(active, t = now()) {
      if (foreground === !!active) return;
      foreground = !!active;
      resetStreams(t);
    }
    function resetConnection(t = now()) {
      gate = null;
      stickyZones.clear();
      dismissedStickyZones.clear();
      alertZone = null;
      lockUntil = -Infinity;
      resetStreams(t);
    }
    function setUiLock(locked, t = now()) {
      if (uiLock === !!locked) return;
      uiLock = !!locked;
      disarm();
      litSince.clear();
      if (gate) interruptGate(t);
      refresh();
      publish();
    }
    function setZoneExclusions(faults = [], disabled = []) {
      excluded = new Set([...faults, ...disabled]);
      for (const z of excluded) litSince.delete(z);
      // An exclusion change is never a physical release. A newly faulty
      // contact cannot confirm a vote or rearm while it is still down.
      if (tile && [...tile.contacts, ...zones].some((z) => excluded.has(z) && !blockedZones.has(z)))
        disarmZones();
      if (zoneHold && excluded.has(zoneHold.zone)) {
        zoneHold = null;
        clearHold();
        publish();
      }
    }

    // A gate is armed only by startConditionGate. Never infer an empty
    // panel from a keys-only stream, a missed frame or a background pause.
    function waitForPanel(kind, t, retries) {
      gate = { kind, phase: "wait", started: t, quietSince: null, stickyWait: false, retries };
      if (t - touchAt <= STALE_MS && !zones.length) gate.quietSince = t;
      enter(kind + "-wait", {}, t);
    }
    function startConditionGate(kind, t = now()) {
      if (kind !== "zero-drift" && kind !== "auto-cal") throw new RangeError("Unknown gate kind");
      waitForPanel(kind, t, 0);
      publish();
    }
    function interruptGate(t) {
      const { kind, phase, retries } = gate;
      if (phase === "sampling" && retries) {
        gate = null;
        enter("calibration", {}, t);
        onAction("gate.failed", { kind });
        return;
      }
      const retry = phase === "sampling";
      waitForPanel(kind, t, retries + Number(retry));
      if (retry) onAction("gate.retry", { kind });
    }
    function sample(t, forced) {
      gate.phase = "sampling";
      gate.stickyWait = false;
      enter(gate.kind + "-sampling", {}, t);
      onAction("gate.ready", { kind: gate.kind, forced, zones: [...zones] });
    }
    function advanceGate(t) {
      if (gate?.phase !== "wait" || t - touchAt > STALE_MS) return;
      const elapsed = t - gate.started;
      if (zones.length) {
        if (gate.quietSince !== null) changed = true;
        gate.quietSince = null;
        if (elapsed >= 8000 && !gate.stickyWait) {
          gate.stickyWait = true;
          blockedKeys |= keys & bit(4);
          refresh();
          onAction("gate.stickyWait", { kind: gate.kind, zones: [...zones] });
        }
      } else {
        if (gate.stickyWait) {
          gate.stickyWait = false;
          refresh();
        }
        if (gate.quietSince === null) changed = true;
        gate.quietSince ??= t;
        if (elapsed >= 2000 && t - gate.quietSince >= 800) sample(t, false);
      }
    }

    function dispatch(action, payload, t) {
      if (action === "gate.force") {
        if (gate?.stickyWait && zones.length) sample(t, true);
        return;
      }
      if (action === "gate.cancel") {
        payload.kind = gate?.kind ?? state.split("-").slice(0, -1).join("-");
        enter(payload.kind === "zero-drift" ? "zero-drift-options" : "calibration", {}, t);
      }
      if (action === "tune.open") {
        tuneOrigin = payload.zone;
        enter("tune", {}, t);
      }
      if (action === "sticky.dismiss" || action === "sticky.reset") {
        payload.zone = alertZone;
        if (action === "sticky.dismiss" && zones.includes(alertZone))
          dismissedStickyZones.add(alertZone);
        enter(action === "sticky.dismiss" ? "overview" : "zero-drift-options", {}, t);
      }
      const target = {
        "menu.show": "menu",
        "menu.close": "overview",
        "jelly.open": "jelly",
        "tune.cancel": "overview",
        "jelly.cancel": "overview",
        "advanced.enter": "advanced",
        "advanced.exit": "menu",
        "advanced.cancel": "menu",
        "calibration.back": "menu",
        "delay.back": "calibration",
        "autoCal.cancel": "calibration",
        "latency.close": "delay-config",
      }[action];
      if (target) enter(target, {}, t);
      onAction(action, payload);
    }

    // Both kinds use one clock. The visible countdown starts after silence.
    function advanceHold(h, t, released = false) {
      const { binding, start, ...payload } = h;
      const { hold, implicitHold, silentMs = 0, holdMs, label } = binding;
      const elapsed = t - start;
      if (elapsed >= holdMs) {
        disarm();
        dispatch(hold || implicitHold, payload, t);
      } else if (released) {
        clearHold();
        if (binding.tap) dispatch(binding.tap, payload, t);
      } else if (elapsed >= silentMs) {
        activeHold = { ...payload, label, progress: (elapsed - silentMs) / (holdMs - silentMs) };
        changed = true;
      }
    }
    function advanceKey(t, released = false) {
      const g = gesture;
      if (!g) return;
      if (released) gesture = null;
      const { binding, start, key, combo } = g;
      if (binding.hold || binding.implicitHold) {
        const h = { binding, start, ...(combo ? { kind: "combo", combo } : { kind: "key", key }) };
        advanceHold(h, t, released);
        return;
      }
      if (!binding.tap || (binding.onRelease && !released)) return;
      if (g.sent && (released || !binding.repeat || t < g.next)) return;
      if (!released && t < g.due) return;
      const repeat = !!g.sent;
      g.sent = true;
      g.next = t + (repeat ? 100 : 450);
      dispatch(binding.tap, { key, repeat }, t);
    }
    function readKeys(oldKeys, t) {
      blockedKeys &= keys;
      if (t < lockUntil) blockedKeys |= keys & 0x18;
      if (gesture && (keys & gesture.mask) !== gesture.mask) {
        blockedKeys |= keys & gesture.mask;
        advanceKey(t, true);
      }
      const down = keys & ~blockedKeys;
      if (!(down & ~oldKeys)) return;
      if (tile) disarmZones();
      const pressed = KEYS.filter((k) => down & bit(k));
      const combo = pressed.join("+");
      const first = gesture;
      gesture = zoneHold = null;
      clearHold();
      if (pressed.length > 1) {
        const simultaneous = !(down & oldKeys);
        if (
          view.allowCombos.includes(combo) &&
          (simultaneous || (first && !first.sent && t - first.start <= COMBO_WINDOW_MS))
        ) {
          gesture = { combo, start: t, mask: down, binding: COMBOS[combo] };
        } else blockedKeys |= down;
        return;
      }
      const key = pressed[0],
        binding = view.keys[key];
      const paired = view.allowCombos.some((pair) => pair.split("+").includes(String(key)));
      // Reserve the first half even on overview, where no single tap exists.
      if (binding || paired)
        gesture = {
          key,
          start: t,
          mask: down,
          binding: binding || {},
          due: t + (paired ? COMBO_WINDOW_MS : (binding.deferMs ?? 0)),
        };
    }
    function updateZones(next, t) {
      const rising = next.some((z) => !zones.includes(z));
      zones = next;
      touchAt = t;
      if (!zones.includes(tuneOrigin)) tuneOrigin = null;
      for (const z of ZONES) {
        if (zones.includes(z)) continue;
        blockedZones.delete(z);
        if (stickyZones.delete(z)) changed = true;
        if (dismissedStickyZones.delete(z)) changed = true;
        litSince.delete(z);
      }
      return rising;
    }
    const validZone = (z) => !blockedZones.has(z) && !excluded.has(z) &&
      !stickyZones.has(z) && !dismissedStickyZones.has(z);
    function advanceTile(t) {
      if (!resolveTile || !tileEnabled || !tilePage()) return;
      if (!tile && !zones.length) return;
      for (const z of zones) if (excluded.has(z)) blockedZones.add(z);
      const active = zones.filter(validZone);
      if (!tile && !active.length) return;
      tile ??= { due: t + TILE_SETTLE_MS, contacts: new Set(), index: null };
      // Freeze even a miss until all valid contacts lift. A partial release
      // must not turn a tie into a second vote for the remaining tile.
      if (tile.index === null) {
        for (const z of active) tile.contacts.add(z);
        if (t >= tile.due) {
          tile.index = resolveTile([...tile.contacts]);
          if (tile.index >= 0) onTouchingTile(tile.index);
        }
      }
      if (active.length) return;
      const { index, contacts } = tile;
      clearTile();
      if (Number.isInteger(index) && index >= 0) onAction("tile.tap", { index, zones: [...contacts] });
    }
    function advanceZones(t) {
      // A single stuck channel can enter tune at 3 s. Continue watching
      // that original overview contact until release, even across this hop.
      if (!view.allowZoneHold && tuneOrigin === null) return;
      if (zones.length > 3) {
        litSince.clear();
        if (zoneHold) clearHold();
        zoneHold = null;
        return;
      }
      // Do not discard another channel's elapsed time while showing the
      // first prompt. Dismissal and physical release are per channel.
      for (const z of zones) {
        if (excluded.has(z) || dismissedStickyZones.has(z) || stickyZones.has(z)) continue;
        if (blockedZones.has(z) && !litSince.has(z)) continue;
        if (!view.allowZoneHold && z !== tuneOrigin) continue;
        if (!litSince.has(z)) litSince.set(z, t);
        if (t - litSince.get(z) >= STICKY_MS) {
          stickyZones.add(z);
          alertZone = z;
          enter("sticky-alert", {}, t);
          onAction("sticky.prompt", { zone: z });
          return;
        }
      }
      const candidates = zones.filter(validZone);
      const zone = candidates[0];
      const eligible = view.allowZoneHold && !gesture && candidates.length === 1;
      if (!eligible || zoneHold?.zone !== zone) {
        if (zoneHold) clearHold();
        zoneHold = null;
      }
      if (eligible) {
        zoneHold ??= { kind: "zone", zone, start: t, binding: ZONE_HOLD };
        advanceHold(zoneHold, t);
      }
    }
    // Check BEFORE accepting a reconnect frame too, in case tick was paused.
    // A synthetic release must never execute a pending tap or rearm a held key.
    function expire(t) {
      if (keysAt !== -Infinity && t - keysAt > STALE_MS) {
        blockedKeys |= keys;
        keys = 0;
        keysAt = -Infinity;
        if (gesture) clearHold();
        gesture = null;
      }
      if (touchAt !== -Infinity && t - touchAt > STALE_MS) {
        disarmZones();
        zones = [];
        touchAt = -Infinity;
        litSince.clear();
        if (zoneHold) clearHold();
        zoneHold = null;
        if (gate) interruptGate(t);
      }
    }
    function advance(t, rising = false) {
      if (!view.lockAllKeys) {
        // Cancel wins even on the frame that would start or invalidate a sample.
        const sampling = gate?.phase === "sampling";
        advanceKey(t);
        if (!dialogView) {
          if (sampling && rising && gate?.phase === "sampling") interruptGate(t);
          advanceGate(t);
          advanceZones(t);
          advanceTile(t);
        }
      }
      publish();
    }
    function tick(t = now()) {
      if (!foreground) return;
      expire(t);
      advance(t);
    }
    // Accept snapshot {buttons, active} or field-check {keys, touch}.
    // Keys are a low-byte bitmask (bit 0 = key 1), touch is 34 flags
    // indexed 0..33. PRIME can deliver the two streams independently.
    function ingestTelemetry(frame, t = now()) {
      if (!foreground) return;
      expire(t);
      const mask = frame.buttons ?? frame.keys,
        touch = frame.active ?? frame.touch;
      const previous = keys;
      if (Number.isInteger(mask)) {
        keysAt = t;
        keys = mask & 255;
      }
      const rising =
        touch?.length === 34 &&
        updateZones(
          ZONES.filter((z) => touch[z]),
          t,
        );
      if (view.lockAllKeys) {
        blockedKeys = keys;
        for (const z of zones) blockedZones.add(z);
      } else if (Number.isInteger(mask)) readKeys(previous, t);
      advance(t, rising);
    }

    // Mouse plates use the same transitions, sticky suppression and result
    // lock as hardware. A click never substitutes for a completed hold.
    function activateKey(key, held = false, t = now()) {
      expire(t);
      if (!foreground || view.lockAllKeys || (t < lockUntil && (key === 4 || key === 5))) return publish();
      const binding = view.keys[key];
      const action = held ? binding?.hold ?? binding?.implicitHold : binding?.tap;
      if (!action) return publish();
      disarm();
      dispatch(action, { key }, t);
      publish();
    }
    return {
      snapshot,
      activateKey,
      setState,
      setDialogView,
      setUiLock,
      setForeground,
      resetConnection,
      setZoneExclusions,
      setTileTouchEnabled,
      ingestTelemetry,
      tick,
      startConditionGate,
      lockConfirmKeys,
    };
  }

  const api = { createCabinetInput, shouldInterceptKeydown };
  if (commonJS) module.exports = api;
  else root.ArcDeckCabinetInput = api;
})(typeof window === "undefined" ? globalThis : window);
