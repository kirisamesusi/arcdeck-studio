// Portrait controller. The renderer owns the device and all native dialogs.
(function (root) {
  "use strict";
  const bridge = root.__arcdeckCabinetBridge;
  if (!bridge) return;
  const { PAGES, CALIBRATION_ITEMS, resolve } = root.ArcDeckCabinetStates;
  const Input = root.ArcDeckCabinetInput;
  const actions = bridge.actions;
  const $ = (id) => document.getElementById(id);
  const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
  const wrap = (i, n) => n ? ((i % n) + n) % n : 0;
  const ALIGN_KEY = "arcdeck.portraitAlign.v2";
  const defaults = () => ({ topY: 0, circleY: 0, circleScale: 1 });
  const forms = ["settings", "reader", "update"];
  const hasRows = (name, phase) => forms.includes(name) || name === "delay-config" ||
    (name === "latency-meter" && phase === "result");
  const rowId = (el) => el?.dataset.cabRow || el?.dataset.cabAction || el?.id;
  const disabled = (el) => !el || el.disabled || el.getAttribute?.("aria-disabled") === "true";
  const flash = "#fw-online-flash, #enter-boot, #install-firmware, #prime-fw-flash, #fw-online-retry";
  const save = "[data-cab-save], #reader-light-save, #save-preferences";
  const guardedButton = flash + ", " + save + ", .cab-pill-action";
  const holdRows = new Set(["light.save", "readerLight.save", "update.flashOnline", "update.installStudio",
    "dirty.discard", "dirty.confirm"]);
  const modal = resolve("modal-confirm");
  const dialogViews = {
    "fw-flash-confirm": resolve("firmware-confirm"),
    "studio-update-dialog": resolve("studio-confirm"),
    "unsaved-dialog": resolve("dirty-confirm"),
    "color-picker": { ...modal, keys: { 5: modal.keys[5] } },
  };
  const unsavedButtons = {
    "dirty.confirm": "unsaved-save", "dirty.discard": "unsaved-discard", "dirty.cancel": "unsaved-cancel",
  };
  const unsavedHoldKey = (id) => id === "unsaved-discard" ? 3 : id === "unsaved-save" ? 4 : 0;
  const numeric = 'input[type="number"], input[inputmode="numeric"]';
  const tools = {
    "field-check": "field-check-dialog", "latency-meter": "latency-meter",
    "zero-drift": "curva-zero-drift-dialog", "auto-cal": "prime-optimiser",
  };
  const checks = ["curva-zd-rebuild", "curva-zd-save-ref"];
  function readAlign() {
    try {
      const a = JSON.parse(root.localStorage.getItem(ALIGN_KEY));
      if (a && [a.topY, a.circleY, a.circleScale].every(Number.isFinite))
        return { topY: a.topY, circleY: clamp(a.circleY, -200, 200),
          circleScale: clamp(a.circleScale, 0.85, 1.1) };
    } catch {}
    return null;
  }

  function mount(windowState) {
    const html = document.documentElement;
    const controller = new AbortController();
    const listen = (el, name, fn, capture = false) =>
      el.addEventListener(name, fn, { capture, signal: controller.signal });
    const saved = readAlign();
    let alignV2 = saved || defaults();
    let snap = bridge.getSnapshot();
    const previousPage = snap.page;
    let cursor = 0, groupIndex = 0, target = null, page = "overview";
    let tune, jelly, pending, stickyZone, owned, overlay = null, phase, mouse, lastHold;
    let locked = false, disposed = false, queued = false, switching = false;
    let dangerous = false, mask = 0, keysAt = -Infinity;
    let frameId, refreshed = 0, paintedView, acceptedDirty;
    const input = Input.createCabinetInput({
      now: () => performance.now(), state: saved ? "overview" : "align", onAction: dispatch,
      resolveTile: (zones) => views.resolveTileFromZones(zones, root.ArcDeckTopology?.regions),
      onTouchingTile: (index) => views.setTouchingTile(index),
    });
    const state = () => input.snapshot().state;
    const views = root.ArcDeckCabinetViews.createCabinetDOM({ onUiAction });
    const { content } = views.elements;
    const observer = new MutationObserver(schedule);
    const unsubscribe = bridge.subscribe(receive);
    const warn = (text) => actions.toast(text, true);
    const blur = () => {
      if (state() !== "advanced") document.activeElement?.blur();
    };
    const tileTouchEnabled = () => snap.connected && snap.backend !== "prime-keys-only";
    function snapshot() {
      snap = bridge.getSnapshot(overlay || owned);
      input.setTileTouchEnabled(tileTouchEnabled());
      input.setZoneExclusions(snap.faultZones, snap.disabledZones);
      input.setUiLock((locked && !overlay) || snap.uiLocked);
    }
    function renderHold(hold) {
      const { state: stateName, view } = input.snapshot();
      const modeText = snap.backend === "curva" && snap.curvaMode != null
        ? $("curva-touch-mode")?.selectedOptions[0]?.textContent : "";
      views.renderTopBar({ ...snap, modeText, stateName, activeHold: hold });
      views.renderArcKeys(view, hold);
      views.renderZoneHoldRing(hold, root.ArcDeckTopology?.regions);
      paintedView = view;
      lastHold = hold;
    }
    function render(restoreFocus = true) {
      if (disposed) return;
      const { state: stateName, gate } = input.snapshot();
      const gateCtx = /-(wait|sampling)$/.test(stateName) ? { stickyWait: !!gate?.stickyWait } : null;
      const tuneCtx = tune && { zone: tune.zone, value: tune.values.get(tune.zone),
        dirty: tune.orig.get(tune.zone) !== tune.values.get(tune.zone) };
      const common = { stateName, snapshot: snap };
      const paint = () => views.renderCircleContent({ ...common, cursor, groupIndex, alignV2,
        phase, stickyZone: gate?.stickyWait || stateName === "sticky-alert" ? stickyZone : null,
        dirtyReason: pending?.reason, uacPending: false });
      paint();
      const form = hasRows(stateName, phase);
      const list = form ? views.getFocusables() : [];
      const anchor = restoreFocus && rowId(target);
      if (list.length) {
        const found = anchor ? list.findIndex((el) => rowId(el) === anchor) : -1;
        const index = found >= 0 ? found : clamp(cursor, 0, list.length - 1);
        if (index !== cursor) {
          cursor = index;
          paint();
        }
      }
      const nextTarget = list[cursor];
      const id = rowId(nextTarget);
      const danger = stateName === "modal-confirm" ||
        holdRows.has(id) ||
        !!nextTarget?.matches(stateName === "update" ? flash : save);
      // A row can be rebuilt or shifted while a key is held.
      if (danger !== dangerous || target !== nextTarget) {
        const sameRow = id && rowId(target) === id && danger === dangerous;
        dangerous = danger;
        target = nextTarget;
        mouse = null;
        if (!sameRow) input.setState(stateName, { page, dangerous, phase, row: cursor, rowId: id });
      }
      const { view, activeHold } = input.snapshot();
      views.renderTopBody({ ...common, gateCtx, tuneCtx, keys: view.keys });
      views.updateLiveLevels(snap);
      // Periodic snapshot refreshes must not clear the pointer progress between frames.
      renderHold(activeHold ?? (mouse?.view === view ? mouse.hold : null));
      views.renderEdgeArcs(mask);
    }
    function nativePage(name) {
      if (snap.page === name) return;
      switching = true;
      try { actions.setPage(name); } finally { switching = false; }
    }
    function go(name, index = 0, group = 0, nextPhase) {
      if (disposed) return;
      blur();
      mouse = target = null;
      phase = nextPhase;
      cursor = index;
      groupIndex = group;
      dangerous = false;
      if (PAGES.includes(name)) {
        if (page !== name) acceptedDirty = null;
        page = name;
      }
      if (name === "menu") acceptedDirty = null;
      input.setState(name, { page, row: cursor, phase });
      if (!input.snapshot().view.dialog)
        nativePage(forms.includes(name) || name === "advanced" ? name : "overview");
      snapshot();
      render();
    }
    function schedule() {
      if (disposed || queued) return;
      queued = true;
      queueMicrotask(() => {
        queued = false;
        if (disposed) return;
        syncNative();
        snapshot();
        render();
      });
    }
    function receive(type, data) {
      if (disposed) return;
      if (type === "window-state") {
        if (data.shell !== "cabinet") return destroy();
        windowState = data;
        views.applyGeometry(data.cabinet, alignV2);
      } else if (type === "telemetry") {
        const now = performance.now();
        const keys = data.buttons ?? data.keys;
        if (Number.isInteger(keys)) {
          keysAt = now;
          mask = keys & 255;
          views.renderEdgeArcs(mask);
        }
        if (data.live) snap.live = data.live;
        // The six function bits share the button report. Keep the mapped
        // labels without cloning the full device snapshot on every frame.
        if (data.functionKeys) snap.functionKeys = data.functionKeys;
        else if (Number.isInteger(data.buttons) && snap.functionKeys)
          snap.functionKeys = snap.functionKeys.map((key, i) =>
            ({ ...key, pressed: !!(data.buttons & (1 << (8 + i))) }));
        input.ingestTelemetry(data, now);
        views.updateLiveLevels(snap);
      } else if (type === "connection") {
        tune = jelly = pending = acceptedDirty = null;
        mask = 0;
        input.resetConnection();
        foreground();
        if (owned) closeTool();
        if (!["align", "overview", "menu", ...forms].includes(state())) go("overview");
        schedule();
      } else if (type === "preset") {
        if (state() === "overview") dispatch("jelly.open");
        if (state() === "jelly" && !locked) changePreset(data);
      } else if (type === "page" && !switching) {
        if (state() !== "advanced" && !owned && !locked && !pending &&
            ["overview", "menu", ...forms, "calibration"].includes(state()))
          navigate(data === "config" ? "advanced" : data);
        else schedule();
      } else if (type === "state" || type === "capabilities") schedule();
    }
    function foreground(event) {
      const active = !document.hidden && (event?.type === "focus" ||
        (event?.type !== "blur" && document.hasFocus()));
      if (!active) {
        mouse = null;
        mask = 0;
        views.renderEdgeArcs(0);
      }
      input.setForeground(active);
      schedule();
    }
    function tick(now) {
      if (disposed) return;
      frameId = requestAnimationFrame(tick);
      if (now - refreshed > 250) {
        refreshed = now;
        schedule(); // dirty flags, mapped keys, stale data and focusable controls
      }
      if (mask && now - keysAt > 300) views.renderEdgeArcs(mask = 0);
      input.tick(now);
      const current = input.snapshot();
      let hold = current.activeHold;
      if (mouse) {
        const { key, binding, start, element, view, zone } = mouse;
        const elapsed = now - start;
        if (view !== current.view || current.uiLock || !current.foreground ||
            !element.isConnected || disabled(element) || hold) mouse = null;
        else if (elapsed >= binding.holdMs) {
          mouse = null;
          consumed = element;
          if (Number.isInteger(zone)) dispatch("tune.open", { zone });
          else input.activateKey(key, true, now);
        } else if (elapsed >= (binding.silentMs || 0)) {
          const delay = binding.silentMs || 0;
          mouse.hold = { kind: Number.isInteger(zone) ? "zone" : "key", key, zone, label: binding.label,
            progress: (elapsed - delay) / (binding.holdMs - delay) };
          hold = mouse.hold;
        }
      }
      if (hold || lastHold || paintedView !== current.view) renderHold(hold);
    }

    // Do not advance to a destructive operation on a failed write, a replaced
    // device, or a continuation belonging to a previous fullscreen session.
    async function commit(work, done) {
      if (locked || disposed) return;
      const epoch = snap.epoch;
      locked = true;
      mouse = null;
      input.setUiLock(true);
      let success = false;
      try {
        const ok = await work();
        if (disposed || bridge.getSnapshot(owned).epoch !== epoch) return;
        if (ok === false || ok?.ok === false) warn("操作未完成，请检查设备状态后重试。");
        else success = true;
      } catch (error) {
        if (!disposed) warn(error.message);
      } finally {
        locked = false;
        schedule();
      }
      // A continuation may itself start a guarded operation (save then exit).
      // Release this lock first, and never clear the continuation's lock.
      if (success) done?.();
    }
    function guard(reason, proceed, scope) {
      snapshot();
      if (!snap.dirty || (scope && acceptedDirty === scope) ||
          (scope === "delay" && snap.delays?.otherDirty === false)) return proceed();
      const previous = { name: state(), cursor, groupIndex, phase };
      pending = { reason: reason + "前还有改动未保存。",
        proceed, previous, scope };
      go("dirty-confirm");
    }
    function answerDirty(yes) {
      if (!pending) return;
      const { previous, proceed, scope } = pending;
      pending = null;
      go(previous.name, previous.cursor, previous.groupIndex, previous.phase);
      if (yes) {
        proceed();
        acceptedDirty = scope === "delay" ? null : scope;
      }
    }
    function navigate(name) {
      if (!PAGES.includes(name)) return;
      if (name === "advanced") return go("advanced-confirm");
      if (name === "calibration" || name === "update")
        return guard(name === "update" ? "固件更新" : "进入校准", () => go(name), name);
      go(name);
    }
    function adjustAlignment(action) {
      const scale = Number(action === "align.grow") - Number(action === "align.shrink");
      const y = Number(action === "align.down") - Number(action === "align.up");
      alignV2.circleScale = clamp(Math.round(alignV2.circleScale * 200) + scale, 170, 220) / 200;
      alignV2.circleY = clamp(alignV2.circleY + 2 * y, -200, 200);
      if (action === "align.reset") alignV2 = defaults();
      views.applyGeometry(windowState.cabinet, alignV2);
      if (action === "align.save") {
        try { root.localStorage.setItem(ALIGN_KEY, JSON.stringify(alignV2)); }
        catch { return warn("无法保存对准参数，请检查本机存储权限。"); }
      }
      if (action === "align.save" || action === "align.reset") go("overview");
      else render();
    }

    function selectZone(zone, step = 1) {
      snapshot();
      for (let n = 0; n < 34; n++, zone = wrap(zone + step, 34)) {
        if (snap.faultZones.includes(zone) || snap.disabledZones.includes(zone)) continue;
        const value = actions.getZoneSensitivity(zone);
        if (!Number.isInteger(value)) continue;
        if (!tune.orig.has(zone)) {
          tune.orig.set(zone, value);
          tune.values.set(zone, value);
        }
        tune.zone = zone;
        actions.selectZone(zone);
        render();
        return;
      }
      actions.finishTune();
      tune = null;
      go("overview");
      warn("没有可调节的分区。");
    }
    function adjustZone(step) {
      const { zone, values, writes } = tune;
      if (snap.faultZones.includes(zone) || snap.disabledZones.includes(zone))
        return selectZone(zone);
      const curva = snap.backend === "curva";
      const value = clamp(values.get(zone) + step, curva ? 1 : 0, curva ? 999 : 255);
      if (values.get(zone) === value) return;
      values.set(zone, value);
      // The bridge coalesces all repeats for this zone over its 60 ms window.
      writes.set(zone, actions.setZoneSensitivityRam(zone, value));
      render();
    }
    function changePreset(value) {
      const edit = jelly;
      edit.changed = true;
      edit.value = clamp(value, -5, 5);
      if (edit.writing) return;
      edit.writing = (async () => {
        let level;
        do {
          level = edit.value;
          if (!(await actions.applyPresetLevel(level))) return false;
        } while (!disposed && jelly === edit && level !== edit.value);
        return true;
      })().catch(() => false).then((ok) => {
        edit.ok = ok;
        edit.writing = null;
        if (!disposed && !ok) warn("档位未能写入，请重试或取消还原。");
        return ok;
      });
    }
    function finishEdit(cancel, persist, done = () => go("overview")) {
      const edit = tune || jelly;
      if (!edit) return;
      commit(async () => {
        if (edit.orig instanceof Map) {
          const writes = cancel ? [...edit.writes.keys()].map((zone) =>
            actions.revertZoneSensitivity(zone, edit.orig.get(zone))) : [...edit.writes.values()];
          if ((await Promise.all(writes)).includes(false)) return false;
        } else {
          if (edit.writing) await edit.writing;
          if (disposed || jelly !== edit) return false;
          if (cancel && edit.changed) {
            if (!(await actions.revertPreset(edit.restore))) return false;
          } else if (!edit.ok) return false;
        }
        if (disposed || (edit !== tune && edit !== jelly)) return false;
        return !persist || actions.saveToDeviceFlash();
      }, () => {
        if (tune) actions.finishTune();
        tune = jelly = null;
        done();
      });
    }

    function options() {
      for (const id of checks) $(id).checked = false;
      go("zero-drift-options", $(checks[0]).disabled ? 1 : 0);
    }
    function openTool(kind) {
      owned = tools[kind];
      $(owned).setAttribute("data-cab-slot", "top");
      if (kind === "zero-drift") go("zero-drift-wait");
      else if (kind === "field-check" || kind === "latency-meter") go(kind);
      else render(); // slot must be set before the native dialog opens
      const selected = checks.map((id) => $(id).checked);
      const open = {
        "field-check": actions.openFieldCheck, "latency-meter": actions.openLatencyMeter,
        "zero-drift": actions.openZeroDrift, "auto-cal": actions.openAutoCalibrate,
      };
      open[kind]();
      if (!$(owned).open) {
        $(owned).removeAttribute("data-cab-slot");
        owned = null;
        warn("当前设备或运行状态不支持这项操作。");
        return go("calibration");
      }
      if (kind === "zero-drift") {
        // Native open resets both boxes. Restore in order, as switching
        // rebuild intentionally clears the opt-in for writing Flash.
        checks.forEach((id, i) => {
          const el = $(id);
          if (!el.disabled) {
            el.checked = selected[i];
            el.dispatchEvent(new Event("change", { bubbles: true }));
          }
        });
        $("curva-zd-start").click();
        if ($(owned).dataset.phase !== "counting") {
          closeTool();
          warn("当前无法启动零漂复位。");
          return options();
        }
      } else if (kind === "auto-cal") {
        // The optimiser owns subsequent touches (including the required
        // test presses) and pauses the PRIME levels stream during capture.
        input.setState("auto-cal-sampling", { nativeSampling: true });
        // The native opener releases its busy flag after its async handler.
        queueMicrotask(() => {
          if (!disposed && owned === tools["auto-cal"] && $(owned).open &&
              !$("opt-start").hidden) $("opt-start").click();
        });
      }
      blur();
      schedule();
    }
    function closeTool() {
      const id = owned;
      if (!id) return true;
      if ($(id).open) {
        if (id === "com-confirm") $("com-confirm-cancel").click();
        else if (id === tools["field-check"]) actions.closeFieldCheck();
        else if (id === tools["latency-meter"]) actions.closeLatencyMeter();
        else $(id === tools["auto-cal"] ? "opt-cancel" : "curva-zd-cancel").click();
      }
      if ($(id).open) return false;
      $(id).removeAttribute("data-cab-slot");
      owned = null;
      blur();
      return true;
    }
    function syncNative() {
      const top = actions.getDialogState()?.id;
      const next = Object.hasOwn(dialogViews, top) ? top : null;
      if (overlay !== next) {
        overlay = next;
        mouse = null;
        input.setDialogView(dialogViews[overlay] ?? null);
      }
      if (overlay || (pending && owned === tools["latency-meter"])) return;
      // The native COM preview owns the actual plan and the one-use approval.
      // Only its own confirmation may receive hardware input while it is open.
      if (!owned && state() === "settings" && $("com-confirm").open) {
        owned = "com-confirm";
        return go("modal-confirm");
      }
      if (!owned) return;
      if (!$(owned).open) {
        const next = owned === "com-confirm" ? "settings" :
          owned === tools["latency-meter"] ? "delay-config" : "calibration";
        closeTool();
        go(next);
      } else if (owned === tools["latency-meter"]) {
        const result = document.querySelector("#meter-results:not([hidden])");
        const next = result ? "result" : bridge.getSnapshot(owned).meterActive ? "running" : "idle";
        if (phase === next) return;
        phase = next;
        cursor = result ? views.getFocusables().findIndex((el) => rowId(el) === "delay.applyRecommended") : 0;
        // The result DOM is created during render, after this transition.
        if (result && cursor < 0) {
          const { delays } = bridge.getSnapshot(owned);
          cursor = Number(delays.touchSupported) + Number(delays.buttonSupported);
        }
        input.setState("latency-meter", { phase, row: cursor });
      } else if (owned === tools["zero-drift"]) {
        if (!$("curva-zd-result").hidden && state() !== "zero-drift-result")
          go("zero-drift-result");
        else if ($(owned).dataset.phase === "sampling" && state() === "zero-drift-wait")
          input.setState("zero-drift-sampling", { nativeSampling: true });
      } else if (owned === tools["auto-cal"]) {
        const result = !$("opt-results").hidden;
        if (result && state() !== "auto-cal-result") go("auto-cal-result");
        if (!result && state() === "auto-cal-result") go("auto-cal-sampling");
      }
    }
    function gate(kind) {
      blur();
      stickyZone = null;
      input.startConditionGate(kind);
      render();
    }
    function openCalibration(index) {
      const kind = CALIBRATION_ITEMS[index];
      if (!snap.connected || !kind) return;
      if (kind === "zero-drift") {
        if (snap.backend === "curva") {
          if ($("curva-zero-drift-btn").disabled) return warn("当前设备或运行状态不支持零漂复位。");
          guard("零漂复位", options, "calibration");
        }
      } else if (kind === "auto-cal") {
        if (snap.backend !== "curva" && !snap.primeThresholds.length)
          return warn("请先连接触摸板。");
        guard("自动校准", () => go("auto-cal-confirm"), "calibration");
      } else if (kind === "delay-config") {
        go(kind);
      } else openTool(kind);
    }

    function group(index) {
      if (state() === "update" && index === 0 && snap.dirty && acceptedDirty !== "update")
        return guard("固件更新", () => go("update"), "update");
      cursor = 0;
      groupIndex = index;
      snapshot();
      render(false);
    }
    function actionable() {
      if (disabled(target) || !target.isConnected || views.getFocusables()[cursor] !== target) return false;
      const id = rowId(target);
      if (id?.startsWith("readerLight.")) return !bridge.getSnapshot().readerLighting?.saving;
      if (id?.startsWith("light.")) return !bridge.getSnapshot().lighting?.saving;
      return true;
    }
    function adjustControl(step) {
      const el = target;
      if (!actionable()) return schedule();
      if (el.dataset.cabRow) {
        const button = el.querySelector(`[data-cab-step="${step}"], .cab-pill-switch`);
        if (button) {
          if (!disabled(button)) button.click();
          return;
        }
        const choices = [...el.querySelectorAll(".cab-pill-seg button:enabled, .cab-pill-swatch:enabled")];
        const index = choices.findIndex((b) => b.getAttribute("aria-pressed") === "true");
        const next = index < 0 && step < 0 ? choices.length - 1 : wrap(index + step, choices.length);
        if (!disabled(choices[next])) choices[next].click();
        return;
      }
      if (el?.matches("select")) {
        const options = [...el.options].filter((o) => !o.disabled && !o.hidden);
        if (!options.length) return;
        options[wrap(options.indexOf(el.selectedOptions[0]) + step, options.length)].selected = true;
      } else if (el?.matches("input[type=number], input[type=range]")) {
        if (step > 0) el.stepUp();
        else el.stepDown();
      } else if (el?.matches("input[type=radio], input[type=checkbox]")) el.click();
      else {
        const tabs = el?.closest('[role="group"], [role="tablist"]');
        if (!tabs || !el.matches("[aria-pressed], [role=tab]")) return;
        const choices = [...tabs.querySelectorAll("button:not(:disabled)")];
        const current = choices.findIndex((b) => b.matches('[aria-pressed="true"], [aria-selected="true"]'));
        choices[wrap(current + step, choices.length)]?.click();
      }
      if (el.matches("select, input[type=number], input[type=range]"))
        for (const name of ["input", "change"]) el.dispatchEvent(new Event(name, { bubbles: true }));
      schedule();
    }
    function adjustDelay(kind, delta) {
      const { delays } = bridge.getSnapshot(owned);
      if (!delays[kind + "Supported"]) return;
      actions.setDelay(kind, delays[kind + "Ms"] + delta);
      schedule();
    }
    function move(step) {
      const name = state();
      const count = name === "menu" ? PAGES.length : name === "calibration"
        ? CALIBRATION_ITEMS.length - Number(snap.backend !== "curva")
        : name === "zero-drift-options" ? 2 : views.getFocusables().length;
      cursor = wrap(cursor + step, count);
      if (name === "zero-drift-options" && $(checks[cursor]).disabled) cursor = 1 - cursor;
      render(false);
    }
    let allowedClick;
    function clickNative(el) {
      if (!el?.isConnected || disabled(el)) return;
      allowedClick = el;
      try { el.click(); } finally { allowedClick = null; }
      schedule();
    }
    function activateControl(held) {
      if (!actionable()) return schedule();
      const el = target;
      const id = rowId(el);
      if (id === "light.color" || id === "readerLight.color") return;
      if (holdRows.has(id)) {
        if (held) dispatch(id);
        return;
      }
      if (el.dataset.cabRow) {
        const button = el.querySelector(".cab-pill-action, .cab-pill-switch");
        if (!button) return adjustControl(1);
        if (!disabled(button)) button.click();
        return;
      }
      if (el.matches(flash)) {
        if (held) guard("固件更新", () => clickNative(el), "update");
      } else if (el.matches(save)) {
        if (!held) return;
        if (el.hasAttribute("data-cab-save")) commit(actions.saveChanges);
        else clickNative(el);
      } else if (el.matches("select, input[type=number], input[type=range]")) adjustControl(1);
      else el.click();
    }
    function requestExit(close) {
      const leave = () => commit(close ? actions.closeWindow : actions.exitCabinetMode);
      const check = () => guard(close ? "关闭窗口" : "退出机台", leave);
      if (tune || jelly) return finishEdit(false, false, () => { go("overview"); check(); });
      if (owned) {
        if (!closeTool()) return warn("请等待设备操作完成。");
        go("calibration");
      }
      if (state().endsWith("-wait")) go("calibration");
      if (!pending) check();
    }

    function dispatch(action, data = {}) {
      if (disposed) return;
      if (overlay) {
        if (actions.getDialogState()?.id !== overlay) return schedule();
        if (overlay === "unsaved-dialog") {
          const id = unsavedButtons[action];
          if (id) clickNative($(id));
          return;
        }
        if (overlay === "color-picker") {
          if (action === "modal.cancel") clickNative($("color-cancel"));
          return;
        }
        if (!action.startsWith(overlay === "fw-flash-confirm" ? "firmware." : "studio.")) return;
      } else if (locked) return;
      const name = state();
      switch (action) {
        case "win.min": return commit(actions.minimizeWindow);
        case "win.close": return requestExit(true);
        case "win.exit": case "cabinet.exit": return requestExit(false);
        case "align.up": case "align.down": case "align.grow": case "align.shrink":
        case "align.save": case "align.reset": return adjustAlignment(action);
        case "menu.show": case "advanced.cancel": case "advanced.exit":
        case "settings.back": case "reader.back": case "update.back": case "calibration.back":
          return go("menu", PAGES.indexOf(page));
        case "advanced.enter": return go("advanced");
        case "menu.close": return go("overview");
        case "tile.tap": {
          if (name !== "menu" && name !== "calibration") return;
          // A dialog, device change or ITO fault can precede the next scheduled refresh.
          const { epoch, backend } = snap;
          snapshot();
          if (snap.uiLocked || !tileTouchEnabled() || snap.epoch !== epoch || snap.backend !== backend ||
              data.zones.some((z) => snap.faultZones.includes(z) || snap.disabledZones.includes(z))) return;
          if (data.index === cursor) return dispatch(name === "menu" ? "menu.open" : "calibration.open");
          cursor = data.index;
          return render(false);
        }
        case "menu.pick": case "menu.open": return navigate(PAGES[data.index ?? cursor]);
        case "page.prev": case "page.next":
          return navigate(PAGES[wrap(PAGES.indexOf(page) + (action === "page.next" ? 1 : -1), PAGES.length)]);
        case "menu.next": case "calibration.next": case "zeroDrift.next":
        case "settings.next": case "reader.next": case "update.next": return move(1);
        case "menu.prev": case "calibration.prev": case "zeroDrift.prev":
        case "settings.prev": case "reader.prev": case "update.prev": return move(-1);
        case "tune.open":
          snapshot();
          if (!actions.capturePreset()) {
            go("overview");
            return warn("请先连接触摸板并应用或保存待编辑的灵敏度参数。");
          }
          if (!snap.connected || !Number.isInteger(data.zone) || data.zone < 0 || data.zone >= 34 ||
              snap.faultZones.includes(data.zone) || snap.disabledZones.includes(data.zone) ||
              !Number.isInteger(actions.getZoneSensitivity(data.zone))) {
            go("overview");
            return warn("当前分区不可调节。");
          }
          actions.beginTune();
          tune = { orig: new Map(), values: new Map(), writes: new Map() };
          if (name !== "tune") go("tune");
          return selectZone(data.zone);
        case "tune.inc": case "tune.dec": return adjustZone(action === "tune.inc" ? 1 : -1);
        case "tune.nextZone": case "tune.prevZone": {
          const step = action === "tune.nextZone" ? 1 : -1;
          return selectZone(wrap(tune.zone + step, 34), step);
        }
        case "jelly.open": {
          const restore = actions.capturePreset();
          if (!restore) {
            warn("请先连接触摸板并应用待编辑的灵敏度参数。");
            return go("overview");
          }
          const orig = actions.getPresetLevel();
          jelly = { orig, restore, value: orig ?? 0, ok: true };
          return go("jelly");
        }
        case "jelly.inc": case "jelly.dec":
          return changePreset(jelly.value + (action === "jelly.inc" ? 1 : -1));
        case "tune.cancel": case "jelly.cancel":
          // The input model has already navigated. Keep the edit recoverable
          // until every original value has been acknowledged by the device.
          input.setState(tune ? "tune" : "jelly");
          return finishEdit(true, false);
        case "tune.applyRam": case "jelly.applyRam": return finishEdit(false, false);
        case "device.saveFlash":
          if (forms.includes(name)) return activateControl(true);
          return finishEdit(false, true);
        case "sticky.prompt":
          stickyZone = data.zone;
          return render();
        case "sticky.dismiss": return go(tune ? "tune" : "overview");
        case "sticky.reset":
          if (tune) {
            input.setState("tune");
            return finishEdit(true, false, () => dispatch("sticky.reset"));
          }
          go("overview");
          if (snap.backend === "curva") openCalibration(CALIBRATION_ITEMS.indexOf("zero-drift"));
          else warn("该设备不支持零漂复位。");
          return;
        case "calibration.pick": case "calibration.open": return openCalibration(data.index ?? cursor);
        case "fieldCheck.reset": return actions.resetFieldCheck();
        case "fieldCheck.finish":
          if (closeTool()) go("calibration");
          return;
        case "delay.next": return move(1);
        case "delay.prev": return move(-1);
        case "delay.inc": case "delay.dec": return adjustControl(action === "delay.inc" ? 1 : -1);
        case "delay.step": return adjustDelay(data.kind, data.delta);
        case "delay.back": return go("calibration", CALIBRATION_ITEMS.indexOf("delay-config"));
        case "delay.reset": case "delay.save": case "delay.applyRecommended":
          if (!actionable() || (action === "delay.applyRecommended" && (phase !== "result" || !snap.meter))) return;
          return guard("保存延迟", () => {
            if (!actionable()) return;
            if (action === "delay.reset") return actions.resetDelay();
            if (action === "delay.applyRecommended") actions.previewLatencyRecommendation();
            return actions.saveDelay();
          }, "delay");
        case "delay.meter": case "latency.start":
          if (hasRows(name, phase) && !actionable()) return;
          if (!owned) openTool("latency-meter");
          if (owned === tools["latency-meter"]) {
            actions.startLatencyMeter();
            syncNative();
            schedule();
          }
          return;
        case "delay.exit": case "latency.close":
          if (closeTool()) go("delay-config");
          return;
        case "latency.apply": if (actionable()) actions.previewLatencyRecommendation(); return schedule();
        case "autoCal.confirm": return guard("启动自动校准", () => gate("auto-cal"), "calibration");
        case "autoCal.cancel": return go("calibration", CALIBRATION_ITEMS.indexOf("auto-cal"));
        case "zeroDrift.set": cursor = data.index; return render();
        case "zeroDrift.toggle": $(checks[cursor]).click(); return render();
        case "zeroDrift.cancel": return go("calibration");
        // Curva already owns a three-second countdown and its own sampling
        // checks. Never arm the telemetry gate on top of that timer.
        case "zeroDrift.confirm": return guard("零漂复位", () => openTool("zero-drift"), "calibration");
        case "gate.stickyWait": stickyZone = data.zones[0]; return render();
        case "gate.ready":
          // A new edit during the quiet period must be resolved before the
          // native sampler starts. Recheck quiet after the user responds.
          snapshot();
          if (snap.dirty && acceptedDirty !== "calibration") {
            go("auto-cal-confirm");
            return guard("启动自动校准", () => gate(data.kind), "calibration");
          }
          return openTool(data.kind);
        case "gate.retry": closeTool(); return render();
        case "gate.failed": closeTool(); warn("采样中断，请重新开始。"); return go("calibration");
        case "gate.cancel":
          if (!closeTool()) return go(data.kind + "-sampling");
          return data.kind === "zero-drift" ? options() : go("calibration");
        case "gate.finish":
          if (name === "auto-cal-result" && !$("opt-apply").hidden) return $("opt-apply").click();
          if (closeTool()) go("calibration");
          return;
        case "gate.reset":
          if (!closeTool()) return;
          return name === "zero-drift-result" ? options() : go("auto-cal-confirm");
        case "com.adapt": return guard("适配 COM 端口", () => go("com-uac-confirm"));
        case "light.toggle": return actions.setLighting({ [data.field]: !bridge.getSnapshot().lighting[data.field] });
        case "light.color": return actions.setLighting({ color: data.color });
        case "light.picker": return actions.openColorPicker();
        case "light.brightness":
          return actions.setLighting({ brightness: clamp(bridge.getSnapshot().lighting.brightness + data.delta, 0, 100) });
        case "light.effect": return actions.setLighting({ idleEffect: data.effect });
        case "light.timeout": return actions.setLighting({ timeout: data.minutes });
        case "light.save": return actions.savePreferences();
        case "readerLight.color": return actions.setReaderLighting({ color: data.color });
        case "readerLight.picker": return actions.openReaderColorPicker();
        case "readerLight.brightness": {
          const { brightness } = bridge.getSnapshot().readerLighting;
          return actions.setReaderLighting({ brightness: clamp(brightness + data.delta, 0, 100) });
        }
        case "readerLight.toggle":
          if (data.field !== "flashOnScan" && data.field !== "keepOn") return;
          return actions.setReaderLighting({ [data.field]: !bridge.getSnapshot().readerLighting[data.field] });
        case "readerLight.effect": return actions.setReaderLighting({ idleEffect: data.effect });
        case "readerLight.timeout": return actions.setReaderLighting({ timeout: data.minutes });
        case "readerLight.save": return actions.saveReaderLighting();
        case "reader.poll": return actions.setReaderPollPref(data.value);
        case "reader.mode": return actions.setReaderMode(data.value);
        case "reader.probe": return actions.probeReader();
        case "update.chooseLocal": return actions.chooseLocalFw();
        case "update.checkStudio": return actions.checkStudioUpdate();
        case "update.openStudio": {
          const { studioSummary, studioNotes } = bridge.getSnapshot().updates;
          return actions.toast([studioSummary, ...studioNotes].join(" · "));
        }
        case "update.installStudio":
          if (!bridge.getSnapshot().updates.studioCanInstall) return warn("当前没有可安装的更新。");
          return actions.startStudioUpdate();
        case "update.flashOnline": return guard("固件更新", actions.startOnlineFwFlash, "update");
        case "firmware.ack": return clickNative($("fw-confirm-ack"));
        case "firmware.go":
          if ($("fw-confirm-go").disabled) return warn("请先核对版本，并按 2 / 7 勾选确认。");
          return clickNative($("fw-confirm-go"));
        case "studio.go":
          if ($("studio-update-start").disabled) return warn("当前没有可安装的更新。");
          return clickNative($("studio-update-start"));
        case "studio.cancel": return clickNative($("studio-update-close"));
        case "firmware.cancel": return clickNative($("fw-confirm-cancel"));
        case "settings.group": case "reader.group": case "update.group": return group(data.index);
        case "settings.inc": case "reader.inc": case "update.inc": return adjustControl(1);
        case "settings.dec": case "reader.dec": case "update.dec": return adjustControl(-1);
        case "settings.confirm": case "reader.confirm": case "update.confirm": return activateControl(false);
        case "update.flash": return activateControl(true);
        case "comUac.cancel": return go("settings");
        case "comUac.confirm": go("settings"); return clickNative($("adapt-com"));
        case "modal.confirm": case "modal.cancel":
          if (owned === "com-confirm" && $("com-confirm").open)
            clickNative($(action === "modal.confirm" ? "com-confirm-apply" : "com-confirm-cancel"));
          return;
        case "dirty.confirm": return commit(() => actions.saveChanges(pending?.scope === "delay" ? "delay" : undefined),
          () => answerDirty(true));
        case "dirty.discard": return answerDirty(true);
        case "dirty.cancel": return answerDirty(false);
      }
    }

    function onUiAction(action, data) {
      if (disposed || (locked && !overlay)) return;
      if (overlay && action !== "arc.click") return;
      blur();
      if (action === "arc.click") return input.activateKey(data.key);
      if (action === "sticky.dismiss") return input.activateKey(5);
      if (action === "delay.exit") return input.activateKey(5);
      // Only a completed key or pointer hold may dispatch these rows.
      if (holdRows.has(action)) return;
      if (["sticky.reset", "zeroDrift.confirm", "autoCal.confirm", "delay.meter",
           "delay.reset", "delay.save", "delay.applyRecommended"].includes(action))
        return input.activateKey(4);
      dispatch(action, data);
      schedule();
    }
    function pickControl(el) {
      if (!hasRows(state(), phase)) return;
      const row = el.closest(".cab-pill-row") || el;
      const i = views.getFocusables().indexOf(row);
      if (i >= 0 && target !== row) {
        cursor = i;
        render(false);
      }
    }
    let consumed;
    function pointerDown(event) {
      if (event.button !== 0 || !event.isPrimary || (locked && overlay !== "unsaved-dialog")) return;
      consumed = null;
      const element = event.target.closest(".cab-arc-key, button, #topology .sensor");
      if (disabled(element)) return;
      // A native unsaved prompt can open inside a locked save/exit operation.
      const nativeKey = unsavedHoldKey(element.id);
      if (nativeKey && overlay !== "unsaved-dialog") return;
      if (element.matches("#topology .sensor") && state() === "overview") {
        if (!snap.connected || input.snapshot().uiLock || !input.snapshot().foreground) return;
        mouse = { element, zone: Number(element.dataset.index), start: performance.now(),
          binding: root.ArcDeckCabinetStates.ZONE_HOLD, view: input.snapshot().view };
        return;
      }
      const control = element.matches(guardedButton);
      if (control) pickControl(element);
      const key = nativeKey || Number(element.dataset.key || (control ? 4 : 0));
      const { view, foreground, lockUntil } = input.snapshot();
      const binding = view.keys[key];
      if (!binding?.holdMs || !foreground || performance.now() < lockUntil) return;
      mouse = { key, binding, start: performance.now(), element, view };
    }
    function captureClick(event) {
      const el = event.target.closest("button, select, input, summary, .cab-arc-key, #topology .sensor");
      if (!el || el === allowedClick) return;
      if (unsavedHoldKey(el.id) || el === consumed || (locked && el.closest(".cab-circle, .cab-top"))) {
        consumed = null;
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }
      if (owned === tools["latency-meter"] && el.id === "meter-close" &&
          event.isTrusted && performance.now() < input.snapshot().lockUntil) {
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }
      if (el.id === "adapt-com" && state() === "settings" && content.contains(el)) {
        event.preventDefault();
        event.stopImmediatePropagation();
        guard("适配 COM 端口", () => go("com-uac-confirm"));
        return;
      }
      if (hasRows(state(), phase) && (content.contains(el) || el.closest(".cab-delay-result-card"))) {
        pickControl(el);
        if (el.matches(guardedButton) && input.snapshot().view.keys[4]?.hold &&
            !input.snapshot().view.keys[4]?.tap) {
          event.preventDefault();
          event.stopImmediatePropagation();
          warn("请按住 2.5 秒确认。");
          return;
        }
      }
      if (state() !== "advanced" && el.matches("button, .cab-arc-key, #topology .sensor"))
        queueMicrotask(() => {
          if (!disposed && !document.querySelector("dialog[open]:not([data-cab-slot])")) blur();
        });
      schedule();
    }
    function keydown(event) {
      const { view, uiLock } = input.snapshot();
      if (Input.shouldInterceptKeydown({
        shellActive: !disposed, state: view, uiLock, mappedCodes: snap.mappedCodes,
        eventKey: event.key, eventCode: event.code,
        isTextInput: event.target.isContentEditable || event.target.matches?.("textarea, input:not([type]), input[type=text], " + numeric),
      })) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    }
    function destroy() {
      disposed = true;
      unsubscribe();
      controller.abort();
      observer.disconnect();
      cancelAnimationFrame(frameId);
      try {
        closeTool();
      } finally {
        try { views.destroy(); }
        finally { delete html.dataset.shell; }
      }
      if (previousPage && previousPage !== snap.page) actions.setPage(previousPage);
    }

    try {
      html.dataset.shell = "cabinet";
      views.applyGeometry(windowState.cabinet, alignV2);
      listen(root, "blur", foreground);
      listen(root, "focus", foreground);
      listen(document, "visibilitychange", foreground);
      for (const name of ["focusin", "focusout", "change", "close", "cancel"])
        listen(document, name, schedule, true);
      listen(root, "keydown", keydown, true);
      listen(document, "beforeinput", (event) => {
        if (state() !== "advanced" && !event.target.closest?.("dialog") &&
            event.target.matches?.(numeric) && event.data && /[^0-9]/.test(event.data))
          event.preventDefault();
      }, true);
      listen(document, "click", captureClick, true);
      listen(document, "pointerdown", pointerDown, true);
      for (const name of ["pointerup", "pointercancel", "pointermove"])
        listen(document, name, (event) => {
          if (mouse && (name !== "pointermove" || !mouse.element.contains(event.target))) mouse = null;
        }, true);
      observer.observe(document.body, { subtree: true, attributes: true, attributeFilter: ["open"] });
      for (const id of ["meter-results", "opt-results", "curva-zd-result", "curva-zero-drift-dialog"])
        observer.observe($(id), { attributes: true, attributeFilter: ["hidden", "data-phase"] });
      foreground();
      go(state());
      frameId = requestAnimationFrame(tick);
    } catch (error) {
      destroy();
      throw error;
    }
  }
  bridge.onCabinetEnter(mount);
})(window);
