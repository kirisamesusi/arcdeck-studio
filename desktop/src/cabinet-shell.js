// Portrait controller. The renderer owns the device and all native dialogs.
(function (root) {
  "use strict";
  const bridge = root.__arcdeckCabinetBridge;
  if (!bridge) return;
  const { PAGES, CALIBRATION_ITEMS } = root.ArcDeckCabinetStates;
  const Input = root.ArcDeckCabinetInput;
  const actions = bridge.actions;
  const $ = (id) => document.getElementById(id);
  const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
  const wrap = (i, n) => n ? ((i % n) + n) % n : 0;
  const ALIGN_KEY = "arcdeck.portraitAlign.v2";
  const defaults = () => ({ topY: 0, circleY: 0, circleScale: 1 });
  const forms = ["settings", "reader", "update"];
  const flash = "#fw-online-flash, #enter-boot, #install-firmware, #prime-fw-flash, #fw-online-retry";
  const save = "[data-cab-save], #reader-light-save, #save-preferences";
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
    let tune, jelly, pending, stickyZone, owned, phase, mouse, lastHold;
    let locked = false, disposed = false, queued = false, switching = false;
    let dangerous = false, writeFlash = false, mask = 0, keysAt = -Infinity;
    let frameId, refreshed = 0, paintedView, acceptedDirty;
    const input = Input.createCabinetInput({
      state: saved ? "overview" : "align", onAction: dispatch,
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
    function snapshot() {
      snap = bridge.getSnapshot(owned);
      input.setZoneExclusions(snap.faultZones, snap.disabledZones);
      input.setUiLock(locked || snap.uiLocked);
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
    function render() {
      if (disposed) return;
      const { state: stateName, gate, activeHold, view } = input.snapshot();
      const gateCtx = /-(wait|sampling)$/.test(stateName) ? { stickyWait: !!gate?.stickyWait } : null;
      const tuneCtx = tune && { zone: tune.zone, value: tune.values.get(tune.zone),
        dirty: tune.orig.get(tune.zone) !== tune.values.get(tune.zone) };
      const common = { stateName, snapshot: snap };
      views.renderTopBody({ ...common, gateCtx, tuneCtx, keys: view.keys });
      views.renderCircleContent({ ...common, cursor, groupIndex, alignV2,
        stickyZone: gate?.stickyWait || stateName === "sticky-alert" ? stickyZone : null,
        dirtyReason: pending?.reason, uacPending: false });
      const form = forms.includes(stateName);
      const list = form ? views.getFocusables() : [];
      if (form && list.length) cursor = wrap(cursor, list.length);
      const nextTarget = list[cursor];
      const danger = stateName === "dirty-confirm" || stateName === "modal-confirm" ||
        !!nextTarget?.matches(stateName === "update" ? flash : save);
      const write = stateName === "zero-drift-options" && $("curva-zd-save-ref").checked;
      // Re-resolve only when the binding or its exact destination changes.
      // Re-entering on every frame would disarm held keys and repeats.
      if (danger !== dangerous || write !== writeFlash || (form && target !== nextTarget)) {
        dangerous = danger;
        writeFlash = write;
        target = nextTarget;
        mouse = null;
        input.setState(stateName, { page, dangerous, writeFlash, phase });
      }
      renderHold(activeHold);
      views.renderEdgeArcs(mask);
    }
    function nativePage(name) {
      if (snap.page === name) return;
      switching = true;
      try { actions.setPage(name); } finally { switching = false; }
    }
    function go(name, index = 0, group = 0) {
      if (disposed) return;
      blur();
      mouse = target = phase = null;
      cursor = index;
      groupIndex = group;
      dangerous = writeFlash = false;
      if (PAGES.includes(name)) {
        if (page !== name) acceptedDirty = null;
        page = name;
      }
      if (name === "menu") acceptedDirty = null;
      input.setState(name, { page });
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
            !element.isConnected || element.disabled || hold) mouse = null;
        else if (elapsed >= binding.holdMs) {
          mouse = null;
          consumed = element;
          if (Number.isInteger(zone)) dispatch("tune.open", { zone });
          else input.activateKey(key, true, now);
        } else if (elapsed >= (binding.silentMs || 0)) {
          const delay = binding.silentMs || 0;
          hold = { kind: Number.isInteger(zone) ? "zone" : "key", key, zone, label: binding.label,
            progress: (elapsed - delay) / (binding.holdMs - delay) };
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
      if (!snap.dirty || (scope && acceptedDirty === scope)) return proceed();
      const previous = { name: state(), cursor, groupIndex };
      pending = { reason: reason + "前还有改动未保存。可长按 4 保存，按 3 不保存继续，按 5 取消。",
        proceed, previous, scope };
      go("dirty-confirm");
    }
    function answerDirty(yes) {
      if (!pending) return;
      const { previous, proceed, scope } = pending;
      pending = null;
      go(previous.name, previous.cursor, previous.groupIndex);
      if (yes) {
        proceed();
        acceptedDirty = scope;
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
      if (kind === "field-check" || kind === "latency-meter") go(kind);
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
      } else if (kind === "auto-cal") {
        // The optimiser owns subsequent touches (including the required
        // test presses) and pauses the PRIME levels stream during capture.
        input.setState("auto-cal-sampling", { nativeSampling: true });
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
      // The native COM preview owns the actual plan and the one-use approval.
      // Only its own confirmation may receive hardware input while it is open.
      if (!owned && state() === "settings" && $("com-confirm").open) {
        owned = "com-confirm";
        return go("modal-confirm");
      }
      if (!owned) return;
      if (!$(owned).open) {
        const next = owned === "com-confirm" ? "settings" : "calibration";
        closeTool();
        go(next);
      } else if (owned === tools["latency-meter"]) {
        const result = document.querySelector("#meter-results:not([hidden])");
        const next = result ? "result" : bridge.getSnapshot(owned).meterActive ? "running" : "idle";
        if (phase === next) return;
        phase = next;
        input.setState("latency-meter", { phase });
        if (result) input.lockConfirmKeys(800);
      } else if (owned === tools["zero-drift"]) {
        if (!$("curva-zd-result").hidden && state() !== "zero-drift-result")
          go("zero-drift-result");
        else if ($(owned).dataset.phase === "sampling" && input.snapshot().gate)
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
        guard("自动校准", () => gate(kind), "calibration");
      } else openTool(kind);
    }

    function group(index) {
      if (state() === "update" && index === 0)
        return guard("固件更新", () => go("update"), "update");
      go(state(), 0, index);
    }
    function adjustControl(step) {
      const el = target;
      if (state() === "update") return group(1 - groupIndex);
      if (el?.matches("select")) {
        const options = [...el.options].filter((o) => !o.disabled && !o.hidden);
        if (!options.length) return;
        options[wrap(options.indexOf(el.selectedOptions[0]) + step, options.length)].selected = true;
      } else if (el?.matches("input[type=number], input[type=range]")) {
        if (step > 0) el.stepUp();
        else el.stepDown();
      } else if (el?.matches("input[type=radio], input[type=checkbox]")) el.click();
      else if (state() === "settings") return group(1 - groupIndex);
      else return move(step);
      if (el.matches("select, input[type=number], input[type=range]"))
        for (const name of ["input", "change"]) el.dispatchEvent(new Event(name, { bubbles: true }));
      schedule();
    }
    function move(step) {
      const name = state();
      const count = name === "menu" ? PAGES.length : name === "calibration"
        ? CALIBRATION_ITEMS.length - Number(snap.backend !== "curva")
        : name === "zero-drift-options" ? 2 : views.getFocusables().length;
      cursor = wrap(cursor + step, count);
      if (name === "zero-drift-options" && $(checks[cursor]).disabled) cursor = 1 - cursor;
      render();
    }
    let allowedClick;
    function clickNative(el) {
      if (!el?.isConnected || el.disabled) return;
      allowedClick = el;
      try { el.click(); } finally { allowedClick = null; }
      schedule();
    }
    function activateControl(held) {
      if (!target || target.disabled || !target.isConnected ||
          views.getFocusables()[cursor] !== target) return schedule();
      const el = target;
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
      if (disposed || locked) return;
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
        case "menu.pick": case "menu.open": return navigate(PAGES[data.index ?? cursor]);
        case "page.prev": case "page.next":
          return navigate(PAGES[wrap(PAGES.indexOf(page) + (action === "page.next" ? 1 : -1), PAGES.length)]);
        case "menu.next": case "calibration.next": case "zeroDrift.next":
        case "settings.next": case "reader.next": case "update.next": return move(1);
        case "menu.prev": case "calibration.prev": case "zeroDrift.prev":
        case "settings.prev": case "reader.prev": case "update.prev": return move(-1);
        case "tune.open":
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
          if (tune) {
            actions.finishTune();
            tune = null;
          }
          stickyZone = data.zone;
          return render();
        case "sticky.dismiss": return go("overview");
        case "sticky.reset":
          go("overview");
          if (snap.backend === "curva") openCalibration(CALIBRATION_ITEMS.indexOf("zero-drift"));
          else warn("该设备不支持零漂复位。");
          return;
        case "calibration.pick": case "calibration.open": return openCalibration(data.index ?? cursor);
        case "fieldCheck.reset": return actions.resetFieldCheck();
        case "fieldCheck.finish": case "latency.close":
          if (closeTool()) go("calibration");
          return;
        case "latency.start": actions.startLatencyMeter(); return schedule();
        case "latency.apply": return actions.applyLatencyMeter();
        case "zeroDrift.set": cursor = data.index; return render();
        case "zeroDrift.toggle": $(checks[cursor]).click(); return render();
        case "zeroDrift.cancel": return go("calibration");
        case "zeroDrift.confirm": return gate("zero-drift");
        case "gate.stickyWait": stickyZone = data.zones[0]; return render();
        case "gate.ready": return openTool(data.kind); // force also arrives here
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
          return name === "zero-drift-result" ? options() : gate("auto-cal");
        case "settings.group": case "update.group": return group(data.index);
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
        case "dirty.confirm": return commit(actions.saveChanges, () => answerDirty(true));
        case "dirty.discard": return answerDirty(true);
        case "dirty.cancel": return answerDirty(false);
      }
    }

    function onUiAction(action, data) {
      if (disposed || locked) return;
      blur();
      if (action === "arc.click") return input.activateKey(data.key);
      if (["sticky.dismiss", "sticky.reset", "dirty.confirm", "zeroDrift.confirm"].includes(action))
        return input.activateKey(action === "sticky.dismiss" ? 5 : 4);
      dispatch(action, data);
    }
    function pickControl(el) {
      if (!forms.includes(state()) || !content.contains(el)) return;
      const i = views.getFocusables().indexOf(el);
      if (i >= 0 && target !== el) {
        cursor = i;
        render();
      }
    }
    let consumed;
    function pointerDown(event) {
      if (event.button !== 0 || !event.isPrimary || locked) return;
      consumed = null;
      const element = event.target.closest(".cab-arc-key, button, #topology .sensor");
      if (!element || element.disabled) return;
      if (element.matches("#topology .sensor") && state() === "overview") {
        if (!snap.connected || input.snapshot().uiLock || !input.snapshot().foreground) return;
        mouse = { element, zone: Number(element.dataset.index), start: performance.now(),
          binding: root.ArcDeckCabinetStates.ZONE_HOLD, view: input.snapshot().view };
        return;
      }
      if (element.matches(flash + ", " + save)) pickControl(element);
      const key = Number(element.dataset.key || (element.matches(flash + ", " + save) ? 4 : 0));
      const { view, foreground, lockUntil } = input.snapshot();
      const binding = view.keys[key];
      if (!binding?.holdMs || !foreground || performance.now() < lockUntil) return;
      mouse = { key, binding, start: performance.now(), element, view };
    }
    function captureClick(event) {
      const el = event.target.closest("button, select, input, summary, .cab-arc-key, #topology .sensor");
      if (!el || el === allowedClick) return;
      if (el === consumed || (locked && el.closest(".cab-circle, .cab-top"))) {
        consumed = null;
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
      if (forms.includes(state()) && content.contains(el)) {
        pickControl(el);
        if (el.matches(flash + ", " + save)) {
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
