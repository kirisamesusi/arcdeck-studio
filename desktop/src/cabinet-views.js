/* Cabinet shell, view layer: builds .cab-top / .cab-circle and moves (never
   clones) native nodes into them. No input handling, no device calls.
   CSP is style-src 'self': only custom properties and SVG geometry are dynamic. */
(function (root) {
  "use strict";

  const SVG = "http://www.w3.org/2000/svg";
  const C = 710; // centre of the 1420-unit circle
  const KEYS = [1, 2, 3, 4, 5, 6, 7, 8];
  const ZD_ITEMS = ["rebuildBaseline", "writeFlash"];
  const ZD_NATIVE = ["curva-zd-rebuild", "curva-zd-save-ref"];
  const CONTROLS = "button, select, input, textarea, summary";
  const OVERVIEW = new Set(["overview", "jelly", "sticky-alert", "align"]);
  const NEEDS_DEVICE = new Set(["calibration", "zero-drift-options", "settings", "reader", "advanced"]);
  const TOP_DIALOGS = ["field-check-dialog", "latency-meter", "curva-zero-drift-dialog", "prime-optimiser"];
  const MENU = [
    ["overview", "设备概览", "实时电平与灵敏度", "M4 13a8 8 0 0 1 16 0M12 13l4-4M4 18h16"],
    ["calibration", "校准体验", "体检、延迟与校准", "M12 3v4M12 17v4M3 12h4M17 12h4M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6"],
    ["settings", "基础设置", "端口、角色与灯光", "M4 7h10M18 7h2M4 17h2M10 17h10M16 5v4M8 15v4"],
    ["reader", "读卡器", "刷卡检测与灯光", "M3 6h18v12H3ZM3 10h18M7 15h4"],
    ["update", "固件与更新", "手台与上位机版本", "M12 4v11M8 11l4 4 4-4M5 20h14"],
    ["advanced", "高级设置", "需要键盘和鼠标", "M8 6l-5 6 5 6M16 6l5 6-5 6M13 5l-2 14"],
  ];
  const CALIBRATION = [
    ["overview", "实战体检", "看滑星轨迹与断触", "M3 12h4l3-7 4 14 3-7h4"],
    ["reader", "输入延迟与节拍器自测", "跟节拍测内外屏延迟", "M12 7v5l3 2M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18"],
    ["calibration", "一键校准", "按提示自动匹配灵敏度", "M5 19 16 8M14 4v3M19 9h3M18 4l2-2M9 5l1 2"],
    ["update", "零漂复位", "空载时重新校正基线", "M4 12a8 8 0 1 0 3-6M4 4v4h4"],
  ];
  const INFO = {
    menu: ["主菜单", "用 3 / 6 键选择，4 键进入；也可以直接点下方卡片。"],
    calibration: ["校准体验", "选择一项检测或校准，开始前请先松开所有按键和触摸区。"],
    "field-check": ["实战体检", "在下方圆盘上滑动或打一段，观察轨迹与断触。"],
    "latency-meter": ["输入延迟自测", "跟着节拍同时触发，完成后会给出内外屏延迟建议。"],
    "zero-drift-options": ["零漂复位", "选好选项后按 4 确认，随后把双手移开屏幕。"],
    "zero-drift-wait": ["请移开双手", "确认圆盘空载后会自动开始采样。"],
    "zero-drift-sampling": ["正在采样", "请不要触碰圆盘和按键。"],
    "zero-drift-result": ["零漂复位结果", "按 4 完成，按 5 重新来一次。"],
    "auto-cal-wait": ["请移开双手", "确认圆盘空载后会自动开始校准。"],
    "auto-cal-sampling": ["正在校准", "请按上屏提示操作。"],
    "auto-cal-result": ["一键校准结果", "按 4 完成，按 5 重新来一次。"],
    settings: ["基础设置", "调整端口、玩家角色、去抖和灯光；改动保存后断电不丢。"],
    reader: ["读卡器", "检测刷卡、切换模式并调整读卡器灯光。"],
    update: ["固件与更新", "更新手台固件或 ArcDeck Studio；刷写时不要拔线或断电。"],
    "advanced-confirm": ["进入高级设置", "高级设置需要键盘和鼠标操作。"],
    advanced: ["高级设置", "请用键盘和鼠标操作；长按 5 键 2.5 秒退出。"],
    "dirty-confirm": ["有改动没保存", "请在下方确认如何处理。"],
    "com-uac-confirm": ["需要管理员权限", "修改 COM 口时 Windows 会弹出授权窗口。"],
    "modal-confirm": ["确认端口变更", "请核对下方端口清单，长按 4 确认应用，按 5 取消。"],
  };
  const CONFIRM = {
    "advanced-confirm": {
      title: "进入高级设置？",
      text: "这里包含 34 区参数、按键映射和配置文件，需要用键盘和鼠标操作。长按 5 键 2.5 秒可随时退出。",
      yes: ["advanced.enter", "进入高级设置"],
      no: ["advanced.cancel", "取消返回"],
    },
    "sticky-alert": {
      title: "分区可能粘连",
      text: "持续处于触发状态。请先擦干屏幕并移开双手；仍未恢复时可进行零漂复位。",
      yes: ["sticky.reset", "进入零漂复位"],
      no: ["sticky.dismiss", "暂不处理"],
    },
    "dirty-confirm": {
      title: "还有改动没保存",
      text: "继续操作前请确认，未写入设备的改动会在断电后丢失。",
      yes: ["dirty.confirm", "长按保存并继续"],
      no: ["dirty.cancel", "取消"],
    },
    "com-uac-confirm": {
      title: "需要管理员权限",
      text: "确认后 Windows 会弹出授权窗口，请用鼠标点“是”。",
      yes: ["comUac.confirm", "确认"],
      no: ["comUac.cancel", "取消"],
    },
  };

  const $ = (id) => document.getElementById(id);
  const clamp01 = (n) => Math.min(1, Math.max(0, Number(n) || 0));
  const isCurva = (s) => s?.backend === "curva";
  const setText = (el, value) => {
    const next = String(value ?? "");
    if (el.textContent !== next) el.textContent = next;
  };
  function fill(el, attrs, children) {
    for (const [name, value] of Object.entries(attrs || {})) {
      if (value === undefined || value === null || value === false) continue;
      if (name === "onclick") el.addEventListener("click", value);
      else el.setAttribute(name, value === true ? "" : value);
    }
    el.append(...children.filter((c) => c !== null && c !== undefined));
    return el;
  }
  const h = (tag, attrs, ...children) => fill(document.createElement(tag), attrs, children);
  const s = (tag, attrs, ...children) => fill(document.createElementNS(SVG, tag), attrs, children);
  const div = (cls, ...children) => h("div", { class: cls }, ...children);
  const button = (label, onclick, cls, attrs) =>
    h("button", { type: "button", class: cls, onclick, ...attrs }, label);

  // Angles run clockwise from 12 o'clock.
  const at = (r, deg) => {
    const a = (deg * Math.PI) / 180;
    return (C + r * Math.sin(a)).toFixed(2) + " " + (C - r * Math.cos(a)).toFixed(2);
  };
  const arc = (r, from, to) => `A ${r} ${r} 0 0 ${to > from ? 1 : 0} ${at(r, to)}`;

  /* Moves real nodes. A comment holds the original place until restore(). */
  function createPortal() {
    const mounted = new Map();
    let serial = 0;
    const pageName = (el) => (el.classList.contains("page") ? el.id.replace(/^page-/, "") : null);
    function mount(el, slot) {
      if (!el || !slot || el.contains(slot)) return false;
      if (document.querySelector("dialog[open]") || slot.closest("dialog[open]") ||
          el.closest("dialog[open]") || el.querySelector("dialog[open]")) return false;
      if (!mounted.has(el)) {
        if (slot.contains(el)) return true; // came along with a mounted ancestor
        if (!el.parentNode) return false;
        const mark = document.createComment("cab-portal:" + (el.id || "node-" + ++serial));
        el.before(mark);
        mounted.set(el, mark);
      }
      if (el.parentNode !== slot) slot.append(el);
      if (pageName(el)) el.classList.add("active");
      return true;
    }
    function restore(el) {
      const mark = mounted.get(el);
      if (!mark) return false;
      if (el.closest("dialog[open]") || el.querySelector("dialog[open]")) return false;
      mounted.delete(el);
      el.removeAttribute("data-cab-focus");
      el.querySelectorAll("[data-cab-focus]").forEach((n) => n.removeAttribute("data-cab-focus"));
      if (pageName(el)) el.classList.toggle("active", document.body.dataset.page === pageName(el));
      if (mark.parentNode) mark.replaceWith(el);
      else console.warn("Cabinet portal lost its placeholder", mark.data);
      return true;
    }
    const restoreWithin = (slot) =>
      [...mounted.keys()].reverse().forEach((el) => slot.contains(el) && restore(el));
    const restoreAll = () => [...mounted.keys()].reverse().forEach(restore);
    return { mount, restore, restoreAll, restoreWithin };
  }

  function createCabinetDOM({ onUiAction = () => {} } = {}) {
    const States = root.ArcDeckCabinetStates;
    const UI = root.ArcDeckUI;
    const html = document.documentElement;
    const portal = createPortal();
    const rootVars = new Set();
    const act = (name, payload) => () => onUiAction(name, payload);
    const setVar = (name, value) => {
      if (value === null) return;
      html.style.setProperty(name, value);
      rootVars.add(name);
    };
    const px = (n) => (Number.isFinite(n) ? n + "px" : null);
    const setRoot = (name, value) => {
      if (value === null || value === undefined) html.removeAttribute(name);
      else if (html.getAttribute(name) !== String(value)) html.setAttribute(name, value);
    };

    /* ---------- skeleton ---------- */
    const status = h("span", { class: "cab-status", role: "status" }, h("span"));
    const modeBadge = h("span", { class: "cab-mode-badge", hidden: true });
    const dirtyBadge = h("span", { class: "cab-dirty-badge", hidden: true });
    const holdLabel = h("span", { class: "cab-hold-label" });
    const holdPill = div("cab-hold-pill", h("span", { class: "cab-hold-fill" }), holdLabel);
    const win = (id, label, text) =>
      button(text, act("win." + id), "cab-win-btn", { "data-win": id, "aria-label": label, title: label });
    const jellySlot = div("cab-jelly-slot");
    const menuButton = button("主菜单", act("menu.show"), "cab-win-btn");
    const toolButtons = div("cab-window");
    const side = div("cab-side");
    const levelList = h("ol", { class: "cab-levels", "aria-label": "34 区实时电平" });
    const overviewPanel = div("cab-overview-panel", jellySlot, side, levelList);
    const tunePanel = div("cab-tune-panel");
    const infoPanel = h("section", { class: "cab-zone-card", hidden: true });
    const topBody = div("cab-top-body", overviewPanel, tunePanel, infoPanel);
    const top = div("cab-top",
      div("cab-topbar",
        h("strong", { class: "cab-brand" }, "ArcDeck"), status, modeBadge, dirtyBadge, holdPill,
        menuButton, toolButtons,
        div("cab-window", win("exit", "退出全屏", "退出全屏"), win("min", "最小化", "—"), win("close", "关闭", "✕"))),
      topBody);

    const stageSlot = h("div"); // first child: the disc paints below everything else
    const content = div("cab-circle-content");
    const edgeArcs = KEYS.map((k) => h("div", { class: "cab-edge-arc", "data-key": k }));
    const holdRing = div("cab-zone-hold-ring");
    const alignOverlay = div("cab-align-overlay", div("cab-align-ring"), div("cab-align-cross"));
    // The overlay ignores the pointer, so its clickable card is a sibling.
    const alignOut = [0, 1, 2].map(() => h("output"));
    const alignCard = h("section", { class: "cab-align-card", hidden: true, "aria-label": "画面对准" },
      h("h2", {}, "让虚线圆环贴合圆盘边缘"),
      h("p", {}, "2 / 7 缩放，3 / 6 上下移动，准星应落在圆盘正中。"),
      div("cab-align-readout", alignOut[0], alignOut[1]),
      div("cab-align-readout", alignOut[2]),
      div("cab-align-readout",
        button("确认保存", act("align.save"), "primary"),
        button("恢复默认 / 退出", act("align.reset"))));
    const alertCard = h("section", { class: "cab-align-card", hidden: true, role: "alertdialog", "aria-label": "分区粘连提醒" });
    // Outline text on the rim, no plate: zones stay visible underneath.
    const hintText = s("textPath", { href: "#cab-hint-path", startOffset: "50%" });
    const hintStrip = h("div", { class: "cab-hint-strip", role: "status", hidden: true },
      s("svg", { viewBox: "0 0 1420 1420", width: "100%", height: "100%", "pointer-events": "none" },
        s("path", { id: "cab-hint-path", d: `M ${at(700, 240)} ${arc(700, 240, 120)}`, fill: "none" }),
        s("text", {
          "text-anchor": "middle", "font-size": 24, fill: "#fffdf9", stroke: "#14101f",
          "stroke-width": 6, "stroke-linejoin": "round", "paint-order": "stroke",
        }, hintText)));
    const arcLayer = s("svg", {
      class: "cab-arc-layer", viewBox: "0 0 1420 1420", width: "100%", height: "100%", hidden: true,
    });
    const circle = div("cab-circle",
      stageSlot, hintStrip, content, ...edgeArcs, holdRing, alignOverlay, alignCard, alertCard, arcLayer);
    document.body.append(top, circle);
    for (const id of TOP_DIALOGS) $(id)?.setAttribute("data-cab-slot", "top");

    /* ---------- live data ---------- */
    let sensors = [];
    let bars = [];
    let tune = null; // live nodes of the tuning panel
    let zoneCard = null;
    let state = "overview";
    let tuneZone = null;
    let destroyed = false;

    const zoneName = (snap, i) => snap?.zoneNames?.[i] ?? (Number.isInteger(i) ? "#" + (i + 1) : "—");
    function threshold(snap, i) {
      if (!isCurva(snap)) return snap?.primeThresholds?.[i] ?? null;
      const raw = snap.thresholds?.[i];
      return Number.isFinite(raw) ? (UI?.thresholdDisplay?.(raw) ?? null) : null;
    }
    function releaseOf(snap, value) {
      if (!isCurva(snap) || !Number.isInteger(value) || value < 1 || value > 999 || !UI) return null;
      return UI.thresholdDisplay(Math.round((UI.thresholdRaw(value) * 13) / 20));
    }
    // One scale for all bars, so trigger lines stay comparable between zones.
    function fullScale(snap) {
      let max = 0;
      for (let i = 0; i < 34; i++) max = Math.max(max, threshold(snap, i) || 0);
      return isCurva(snap) ? Math.min(999, Math.max(200, max * 2)) : Math.min(255, Math.max(40, max * 2));
    }
    // snapshot.live wins; else read what the renderer already published. Its
    // numbers have the channel map and the staleness check applied.
    function live(snap, i) {
      if (!snap?.connected) return { level: null, on: false };
      const level = snap.live ? snap.live.level?.[i] : Number.parseFloat($("delta-" + i)?.textContent);
      const on = snap.live ? snap.live.active?.[i] : sensors[i]?.classList.contains("touch-on");
      return { level: Number.isFinite(level) ? level : null, on: !!on };
    }
    function selectedZone(snap) {
      if (Number.isInteger(snap?.selectedZone)) return snap.selectedZone;
      const picked = sensors.findIndex((el) => el.classList.contains("selected"));
      if (picked >= 0) return picked;
      const strongest = snap?.zoneNames?.indexOf($("stats-zone")?.textContent) ?? -1;
      return strongest >= 0 ? strongest : null;
    }
    function rawBase(snap, zone) {
      if (snap.live?.raw) return [snap.live.raw[zone], snap.live.baseline?.[zone]];
      if (snap.map && snap.last?.raw) return [snap.last.raw[snap.map[zone]], snap.last.baseline?.[snap.map[zone]]];
      return $("stats-zone")?.textContent === zoneName(snap, zone)
        ? [$("stats-raw")?.textContent, $("stats-baseline")?.textContent] : [];
    }
    const track = () => h("span", { class: "cab-level-track" },
      h("span", { class: "cab-level-fill" }), h("span", { class: "cab-level-on" }), h("span", { class: "cab-level-off" }));
    // cabinet.css reads --d (level) and --t (trigger); --cab-d is the circle size.
    function setBar(bar, name, value) {
      const next = clamp01(value).toFixed(3);
      if (bar[name] === next) return;
      bar[name] = next;
      bar.el.style.setProperty(name, next);
    }
    function setData(el, name, value) {
      if (value === null) el.removeAttribute(name);
      else if (el.getAttribute(name) !== value) el.setAttribute(name, value);
    }
    function updateLiveLevels(snap) {
      if (destroyed || !snap) return;
      if (!sensors[0]?.isConnected) sensors = [...document.querySelectorAll("#topology .sensor")];
      if (state === "tune") {
        if (!tune) return;
        const { level, on } = live(snap, tuneZone);
        setBar(tune.bar, "--d", (level ?? 0) / tune.scale);
        setData(tune.bar.el, "data-on", String(on));
        setText(tune.level, level ?? "—");
        return;
      }
      if (!OVERVIEW.has(state)) return;
      const zone = selectedZone(snap);
      const scale = fullScale(snap);
      bars.forEach((bar, i) => {
        const { level, on } = live(snap, i);
        setBar(bar, "--d", (level ?? 0) / scale);
        setBar(bar, "--t", (threshold(snap, i) || 0) / scale);
        setData(bar.el, "data-on", String(on));
        setData(bar.el, "aria-current", i === zone ? "true" : null);
        const off = !snap.connected || snap.disabledZones?.includes(i);
        setData(bar.el, "data-level", off ? "off" : snap.faultZones?.includes(i) ? "fault" : null);
      });
      if (!zoneCard) return;
      const has = zone !== null;
      const { level, on } = has ? live(snap, zone) : { level: null, on: false };
      const [raw, base] = has ? rawBase(snap, zone) : [];
      setText(zoneCard.name, has ? zoneName(snap, zone) : "点选分区");
      setText(zoneCard.value, level ?? "—");
      setText(zoneCard.raw, raw ?? "—");
      setText(zoneCard.base, base ?? "—");
      setText(zoneCard.trigger, has ? (threshold(snap, zone) ?? "—") : "—");
      setText(zoneCard.state,
        !has ? "点下方圆盘选择"
          : snap.disabledZones?.includes(zone) ? "已禁用"
            : snap.faultZones?.includes(zone) ? "ITO 掉线 / 不健康"
              : level === null ? "等待数据" : on ? "已触发" : "未触发");
    }

    /* ---------- top screen ---------- */
    function applyGeometry(cabinet, alignV2) {
      if (cabinet) {
        setVar("--cab-top-h", px(cabinet.topVisibleH));
        setVar("--cab-beam-bottom", px(cabinet.beamBottom));
        setVar("--cab-circle-size", px(cabinet.circleDiameter));
        setVar("--cab-circle-x", px(cabinet.circleX));
        setVar("--cab-circle-bottom", px(cabinet.circleBottom));
      }
      const { topY = 0, circleY = 0, circleScale = 1 } = alignV2 || {};
      setVar("--cab-align-top-y", px(topY));
      setVar("--cab-align-circle-y", px(circleY));
      setVar("--cab-align-circle-scale", circleScale > 0 ? String(circleScale) : "1");
    }
    function renderTopBar({ connected, backend, stateName, modeText, dirtyCount = 0, activeHold } = {}) {
      status.dataset.tone = connected ? "ok" : "error";
      const device = backend === "curva" ? "Curva" : backend?.startsWith("prime") ? "PRIME" : "手台";
      setText(status.firstChild, connected ? device + " 已连接" : "未连接");
      modeBadge.hidden = !modeText;
      modeBadge.dataset.mode = /只读/.test(modeText || "") ? "readonly" : "normal";
      setText(modeBadge, modeText);
      dirtyBadge.hidden = !dirtyCount;
      setText(dirtyBadge, dirtyCount + " 项未保存");
      holdPill.dataset.active = String(!!activeHold);
      holdPill.style.setProperty("--hold", clamp01(activeHold?.progress).toFixed(3));
      setText(holdLabel, activeHold ? "继续按住：" + activeHold.label
        : stateName === "overview" ? "长按 1+8 主菜单 · 2+7 全局灵敏度 · 4+5 退出"
          : stateName === "advanced" ? "长按 5 键 2.5 秒退出高级设置" : INFO[stateName]?.[0] ?? "");
    }
    function keybar(name, keys = States?.STATES[name]?.keys ?? {}) {
      return div("cab-keybar", ...[8, 7, 6, 5, 4, 3, 2, 1].filter((k) => keys[k]).map((k) =>
        h("span", { class: "cab-keybar-item" }, h("b", { class: "cab-key-no" }, String(k)), keys[k].label)));
    }
    function offlineCard() {
      const card = div("cab-offline-card",
        h("strong", {}, "还没有连接手台"),
        h("p", {}, "请检查 USB 线，然后用鼠标选择接口并点“连接”。"));
      portal.mount(document.querySelector(".connection-panel"), card);
      return card;
    }
    let sideKey = null;
    function renderOverview(snap) {
      portal.mount($("prime-preset-bar"), jellySlot);
      jellySlot.classList.toggle("is-active", state === "jelly");
      if (!bars.length) {
        bars = Array.from({ length: 34 }, (_, i) => {
          const el = h("li", { class: "cab-level" }, track(), h("b", {}, zoneName(snap, i)));
          return { el };
        });
        levelList.append(...bars.map((bar) => bar.el));
      }
      bars.forEach((bar, i) => setText(bar.el.lastChild, zoneName(snap, i)));
      levelList.querySelectorAll(".cab-level-off").forEach((el) => { el.hidden = !isCurva(snap); });
      const key = !snap.connected ? "offline" : isCurva(snap) ? "curva" : "prime";
      if (sideKey === key) return;
      sideKey = key;
      portal.restoreWithin(side);
      zoneCard = null;
      if (key === "offline") return void side.replaceChildren(offlineCard());
      const card = (zoneCard = {
        name: h("strong", { class: "cab-zone-name" }), value: h("span", { class: "cab-zone-value" }),
        raw: h("dd"), base: h("dd"), trigger: h("dd"), state: h("dd"),
      });
      const row = (label, dd) => h("div", {}, h("dt", {}, label), dd);
      side.replaceChildren(h("section", { class: "cab-zone-card" },
        h("p", { class: "cab-caption" }, "当前分区 · 长按圆盘可微调"),
        div("cab-zone-head", card.name, card.value),
        h("dl", { class: "cab-facts" },
          // PRIME publishes no raw / baseline: leave the rows out, never fake them.
          ...(key === "curva" ? [row("Raw", card.raw), row("Base", card.base)] : []),
          row("触发线", card.trigger), row("状态", card.state))));
    }
    function renderTune(snap, ctx = {}) {
      tuneZone = Number.isInteger(ctx.zone) ? ctx.zone : selectedZone(snap);
      const value = ctx.value ?? threshold(snap, tuneZone);
      if (!tune) {
        const liveBox = div("cab-tune-live", h("p", { class: "cab-caption" }, "实时电平"), track());
        tune = {
          name: h("strong", { class: "cab-tune-zone-name" }),
          number: h("output", { class: "cab-tune-number" }),
          press: h("span", { class: "cab-tune-line", "data-line": "press" }),
          release: h("span", { class: "cab-tune-line", "data-line": "release" }),
          level: h("span", { class: "cab-tune-level" }),
          bar: { el: liveBox },
        };
        liveBox.append(tune.level);
        tunePanel.replaceChildren(
          div("cab-tune-zone", h("p", { class: "cab-caption" }, "正在微调"), tune.name),
          div("cab-tune-value", h("p", { class: "cab-caption" }, "灵敏度触发值（越小越灵敏）"), tune.number,
            div("cab-tune-lines", tune.press, tune.release)),
          liveBox, keybar("tune"));
      }
      const release = releaseOf(snap, value);
      tune.scale = Math.max(fullScale(snap), (value || 0) * 1.25);
      setText(tune.name, zoneName(snap, tuneZone));
      setText(tune.number, value ?? "—");
      tune.number.dataset.dirty = String(!!ctx.dirty);
      setText(tune.press, "触发 " + (value ?? "—"));
      tune.release.hidden = release === null;
      tune.bar.el.querySelector(".cab-level-off").hidden = release === null;
      setText(tune.release, "释放 " + release);
      setBar(tune.bar, "--t", (value || 0) / tune.scale);
    }
    function renderInfo(ctx = {}, keys) {
      const [title, text] = INFO[state] ?? ["ArcDeck", ""];
      const native = state === "zero-drift-result" ? $("curva-zd-result-text")?.textContent.trim() : "";
      const rows = Array.isArray(ctx.rows) ? ctx.rows : [];
      infoPanel.replaceChildren(
        h("p", { class: "cab-caption" }, "ArcDeck 机台模式"),
        h("h1", { class: "cab-zone-name" }, ctx.title || title),
        h("p", { class: "cab-caption" }, ctx.text || native || text),
        h("dl", { class: "cab-facts" }, ...rows.map(([k, v]) =>
          h("div", {}, h("dt", {}, String(k)), h("dd", {}, String(v ?? "—"))))),
        ...(Object.keys(keys ?? States?.STATES[state]?.keys ?? {}).length ? [keybar(state, keys)] : []));
    }
    function renderTopBody({ stateName, snapshot = {}, tuneCtx, gateCtx, calCtx, keys } = {}) {
      menuButton.hidden = stateName !== "overview";
      if (toolButtons.dataset.state !== stateName) {
        toolButtons.dataset.state = stateName;
        const key = (label, k) => button(label, act("arc.click", { key: k }), "cab-win-btn", { "data-key": k });
        toolButtons.replaceChildren(...(stateName === "field-check"
          ? [key("长按完成", 4), key("长按重置", 5)]
          : /-(wait|sampling)$/.test(stateName) ? [key("按漂移继续", 4), key("取消", 5)]
            : stateName === "advanced" ? [key("长按退出高级", 5)] : []));
      }
      if (gateCtx && toolButtons.firstChild) toolButtons.firstChild.hidden = !gateCtx.stickyWait;
      state = stateName;
      setRoot("data-cab-state", state);
      const overview = OVERVIEW.has(state);
      overviewPanel.hidden = !overview;
      infoPanel.hidden = overview || state === "tune";
      const frozen = !!document.querySelector("dialog[open]");
      if (!frozen && !overview && sideKey === "offline") {
        // Free the connection panel for the circle's own offline card.
        portal.restoreWithin(side);
        side.replaceChildren();
        sideKey = null;
      }
      if (!frozen && overview && contentKey !== null) clearContent();
      if (overview) {
        if (!frozen) renderOverview(snapshot);
      }
      else if (state === "tune") renderTune(snapshot, tuneCtx);
      else renderInfo(gateCtx || calCtx || {}, keys);
      updateLiveLevels(snapshot);
    }

    /* ---------- rim ---------- */
    let arcSignature = "";
    let plates = new Map();
    let litMask = 0;
    let heldKey = null;
    function paintPlate(key) {
      const plate = plates.get(key);
      if (!plate) return;
      const lit = !!(litMask & (1 << (key - 1)));
      const held = heldKey === key;
      plate.g.classList.toggle("is-lit", lit && !held);
      setData(plate.g, "data-holding", held ? "true" : null);
      // --cab-plate and the text colour come from .cab-arc-key in cabinet.css.
      plate.path.setAttribute("fill", held ? "#fffdf9" : lit ? "var(--mint)" : "var(--cab-plate)");
    }
    function buildPlate(key, binding) {
      const mid = key * 45 - 22.5;
      const dir = mid > 90 && mid < 270 ? -1 : 1; // keep lower labels upright
      const danger = !!binding.hold && !binding.tap;
      const d = `M ${at(634, mid - 18)} ${arc(634, mid - 18, mid + 18)} L ${at(680, mid + 18)} ${arc(680, mid + 18, mid - 18)} Z`;
      // No plate crosses an axis, so its corners are its horizontal extent.
      const xs = [634, 680].flatMap((r) => [mid - 18, mid + 18].map((a) => Number.parseFloat(at(r, a))));
      const x = Math.min(...xs) - 2;
      const w = Math.max(...xs) + 2 - x;
      const [nx, ny] = at(657, mid - dir * 14.5).split(" ");
      const labelR = dir > 0 ? 650 : 664;
      const path = s("path", {
        d, "stroke-width": 4, "stroke-linejoin": "round",
        stroke: danger ? "var(--ad-warn-border)" : key === 5 ? "var(--cab-line)" : "var(--cab-candy-line)",
      });
      const go = act("arc.click", { key });
      const g = s("g", {
        class: "cab-arc-key", "data-key": key, "data-danger": danger ? "true" : null,
        role: "button", tabindex: 0, "aria-label": key + " 键：" + binding.label, onclick: go,
      },
      path,
      s("clipPath", { id: "cab-clip-" + key }, s("path", { d })),
      // The nested viewport gives .cab-arc-fill's scaleX() a local left edge.
      s("g", { "clip-path": `url(#cab-clip-${key})`, "pointer-events": "none" },
        s("svg", { x, y: 0, width: w, height: 1420, viewBox: `0 0 ${w} 1420` },
          s("rect", { class: "cab-arc-fill", width: w, height: 1420, fill: "var(--yellow)" }))),
      s("circle", { cx: nx, cy: ny, r: 17, fill: "none", stroke: "currentColor", "stroke-width": 3 }),
      s("text", { class: "cab-arc-no", x: nx, y: ny, dy: "0.35em", "text-anchor": "middle", fill: "currentColor" }, String(key)),
      s("path", { id: "cab-label-" + key, fill: "none", d: `M ${at(labelR, mid - dir * 11)} ${arc(labelR, mid - dir * 11, mid + dir * 17)}` }),
      s("text", { class: "cab-arc-label", "text-anchor": "middle", fill: "currentColor" },
        s("textPath", { href: "#cab-label-" + key, startOffset: "50%" }, binding.label)));
      g.addEventListener("keydown", (event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        go();
      });
      plates.set(key, { g, path });
      return g;
    }
    function renderArcKeys(view, activeHold) {
      if (!view) return;
      setRoot("data-cab-arc", view.arcMode);
      setRoot("data-cab-disc", String(!!view.disc));
      setRoot("data-cab-page", view.page);
      const visible = view.arcMode !== "hidden";
      const keys = visible ? KEYS.filter((k) => view.keys?.[k]) : [];
      const signature = JSON.stringify(keys.map((k) => [k, view.keys[k].label, !!view.keys[k].hold, !!view.keys[k].tap]));
      arcLayer.toggleAttribute("hidden", !visible);
      if (signature !== arcSignature) {
        arcSignature = signature;
        plates = new Map();
        arcLayer.replaceChildren(...keys.map((k) => buildPlate(k, view.keys[k])));
      }
      heldKey = activeHold?.kind === "key" ? activeHold.key : null;
      for (const [key, plate] of plates) {
        plate.g.style.setProperty("--hold", heldKey === key ? clamp01(activeHold.progress).toFixed(3) : "0");
        paintPlate(key);
      }
    }
    function renderEdgeArcs(buttonMask = 0) {
      litMask = buttonMask & 0xff;
      const disc = html.getAttribute("data-cab-disc") === "true";
      edgeArcs.forEach((el, i) => el.classList.toggle("is-lit", disc && !!(litMask & (1 << i))));
      plates.forEach((_, key) => paintPlate(key));
    }
    function renderZoneHoldRing(activeHold, regions) {
      const label = activeHold?.kind === "zone" && regions?.[activeHold.zone]?.label;
      holdRing.classList.toggle("is-active", !!label);
      if (!label) return;
      // 900-unit topology, 800-unit disc.
      holdRing.style.setProperty("--hold-x", (label[0] - 50) / 8 + "%");
      holdRing.style.setProperty("--hold-y", (label[1] - 50) / 8 + "%");
      holdRing.style.setProperty("--hold", clamp01(activeHold.progress).toFixed(3));
    }

    /* ---------- circle content ---------- */
    let contentKey = null;
    let zdBoxes = [];
    function clearContent() {
      portal.restoreWithin(content);
      content.querySelectorAll("[data-cab-focus]").forEach((n) => n.removeAttribute("data-cab-focus"));
      content.replaceChildren();
      zdBoxes = [];
      contentKey = null;
    }
    const getFocusables = () => [...content.querySelectorAll(CONTROLS)]
      .filter((el) => !el.disabled && el.getClientRects().length > 0);
    function tiles(items, action, cols) {
      return h("div", { class: "cab-menu-grid", "data-cols": cols },
        ...items.map(([page, title, text, d], index) =>
          h("button", { type: "button", class: "cab-menu-tile", "data-cab-page": page, onclick: act(action, { index }) },
            h("span", { class: "cab-menu-icon", "aria-hidden": "true" }, s("svg", { viewBox: "0 0 24 24" }, s("path", { d }))),
            h("strong", { class: "cab-menu-title" }, title), h("small", {}, text))));
    }
    const tabs = (labels, group, action) => h("div", { class: "row", role: "group", "aria-label": "切换分组" },
      ...labels.map((label, index) => button(label, act(action, { index }), index === group ? "primary" : null,
        { "aria-pressed": String(index === group) })));
    function confirmBody(name, extra, pending) {
      const def = CONFIRM[name];
      return [
        h(name === "sticky-alert" ? "h2" : "strong", {}, def.title),
        h("p", {}, extra || def.text),
        div("cab-align-readout",
          button(pending ? "等待 Windows 授权…" : def.yes[1], act(def.yes[0]), "primary", { disabled: pending, "data-key": 4 }),
          name === "dirty-confirm" ? button("不保存继续", act("dirty.discard")) : null,
          button(def.no[1], act(def.no[0]), null, { disabled: pending })),
      ];
    }
    function zeroDriftOptions() {
      const labels = [
        ["重建基线", "当前读数整体偏移时使用；请确保屏幕干燥、没有触碰。"],
        ["写入 Flash 可信空载参考", "断电后仍保留。确认键会变为长按。"],
      ];
      zdBoxes = ZD_NATIVE.map((id, index) => {
        const box = h("input", { type: "checkbox" });
        box.addEventListener("change", () => {
          setNative(index, box.checked);
          syncZeroDrift();
          onUiAction("zeroDrift.set", {
            index, checked: box.checked, rebuildBaseline: zdBoxes[0].checked, writeFlash: zdBoxes[1].checked,
          });
        });
        return box;
      });
      return h("section", { class: "card" }, h("h2", {}, "零漂复位选项"),
        ...zdBoxes.map((box, i) => h("label", { class: "zd-save-ref" }, box,
          h("span", {}, h("strong", {}, labels[i][0]), h("small", {}, labels[i][1])))),
        div("row", button("开始复位", act("zeroDrift.confirm"), "primary", { "data-key": 4 }), button("取消", act("zeroDrift.cancel"))));
    }
    // The native change handler owns the rules between the two options.
    function setNative(index, checked) {
      const native = $(ZD_NATIVE[index]);
      if (!native || native.disabled || native.checked === checked) return;
      native.checked = checked;
      native.dispatchEvent(new Event("change", { bubbles: true }));
    }
    function syncZeroDrift(checks, cursor) {
      if (checks) ZD_ITEMS.forEach((id, i) => {
        const value = Array.isArray(checks) ? checks[i] : checks[id];
        if (typeof value === "boolean") setNative(i, value);
      });
      zdBoxes.forEach((box, i) => {
        const native = $(ZD_NATIVE[i]);
        box.checked = !!native?.checked;
        box.disabled = !native || native.disabled;
        const row = box.closest("label");
        row.hidden = !!native?.closest("label")?.hidden;
        if (cursor !== undefined) setData(row, "data-cab-focus", i === cursor ? "true" : null);
      });
    }
    function buildContent(name, group, snap, dirtyReason, uacPending) {
      const mount = (el) => portal.mount(el, content);
      if (CONFIRM[name])
        return content.append(div("cab-offline-card",
          ...confirmBody(name, name === "dirty-confirm" ? dirtyReason : null, name === "com-uac-confirm" && uacPending)));
      if (name === "menu") return content.append(tiles(MENU, "menu.pick"));
      if (name === "update") content.append(tabs(["固件更新", "上位机更新"], group, "update.group"));
      if (!snap.connected && NEEDS_DEVICE.has(name))
        return content.append(offlineCard());
      if (name === "calibration") {
        const curva = isCurva(snap);
        const items = CALIBRATION.slice(0, curva ? 4 : 3).map((item) => [...item]);
        if (!curva && !snap.primeThresholds?.length) items[1][2] = "纯键版：跳过 A 区触摸，只测按键";
        content.append(tiles(items, "calibration.pick", 2));
      } else if (name === "zero-drift-options") content.append(zeroDriftOptions());
      else if (name === "settings") {
        content.append(tabs(["端口与角色", "灯光"], group, "settings.group"));
        if (group === 1) {
          mount(document.querySelector(".lighting-card"));
          return void mount($("save-preferences"));
        }
        mount(document.querySelector(".com-card"));
        if (snap.backend === "prime-touch-only") return;
        const fields = div("config-general");
        content.append(h("section", { class: "card" }, h("h2", {}, "玩家角色与去抖"), fields));
        for (const id of ["role", "debounce"]) portal.mount($(id)?.closest("label"), fields);
        fields.append(button("长按保存到设备", act("arc.click", { key: 4 }), "primary", { "data-cab-save": true, "data-key": 4 }));
      } else if (name === "reader") mount($("page-reader"));
      else if (name === "update" && group === 0) {
        // BOOTSEL disconnects the serial device before the local write.
        if (!snap.connected) content.append(offlineCard());
        mount($("fw-online-title")?.closest(".card"));
        mount($("fw-local-section"));
        if (!content.contains($("update-target"))) mount($("update-target")?.closest(".card"));
      } else if (name === "update") {
        content.append(h("section", { class: "card" }, h("h2", {}, "ArcDeck Studio"),
          h("p", { "data-cab-studio": true }),
          div("row",
            button("立即检查", () => $("update-refresh")?.click()),
            button("打开上位机更新", () => $("update-badge")?.click(), "primary"))));
      } else if (name === "advanced") {
        content.append(h("p", { class: "cab-caption" }, "请用键盘和鼠标操作，向下滚动查看全部。长按 5 键 2.5 秒退出。"));
        mount($("page-config"));
        mount($("page-advanced"));
      }
    }
    function markCursor(name, cursor) {
      const items = [...content.querySelectorAll(".cab-menu-tile")];
      if (items.length) return items.forEach((el, i) => setData(el, "aria-current", i === cursor ? "true" : null));
      if (!["settings", "reader", "update"].includes(name) || !Number.isInteger(cursor)) return;
      const list = getFocusables();
      const target = list.length ? list[((cursor % list.length) + list.length) % list.length] : null;
      content.querySelectorAll("[data-cab-focus]").forEach((el) => el !== target && el.removeAttribute("data-cab-focus"));
      if (!target || target.dataset.cabFocus === "true") return;
      target.dataset.cabFocus = "true";
      target.scrollIntoView({ block: "nearest" });
    }
    function renderCircleContent({
      stateName: name, snapshot = {}, cursor = 0, groupIndex = 0, zdChecks, alignV2, stickyZone, dirtyReason, uacPending,
    } = {}) {
      const disc = !!States?.STATES[name]?.disc;
      setRoot("data-cab-state", name);
      setRoot("data-cab-disc", String(disc));
      const sticky = Number.isInteger(stickyZone) ? zoneName(snapshot, stickyZone) : null;

      alignCard.hidden = name !== "align";
      if (name === "align") {
        const { topY = 0, circleY = 0, circleScale = 1 } = alignV2 || {};
        setText(alignOut[0], `缩放 ${(circleScale * 100).toFixed(1)}%`);
        setText(alignOut[1], `圆盘 ${circleY > 0 ? "+" : ""}${circleY} px`);
        setText(alignOut[2], `上屏 ${topY > 0 ? "+" : ""}${topY} px`);
      }
      const alertKey = name === "sticky-alert" ? String(sticky) : null;
      alertCard.hidden = alertKey === null;
      if (alertKey !== null && alertCard.dataset.zone !== alertKey) {
        alertCard.dataset.zone = alertKey;
        alertCard.replaceChildren(...confirmBody(name, (sticky ?? "有分区") + " " + CONFIRM[name].text));
      }
      const gate = /-(wait|sampling)$/.exec(name)?.[1];
      hintStrip.hidden = !gate;
      if (gate) setText(hintText, gate === "sampling" ? "采样中，请勿触碰 · 5 取消"
        : sticky ? `${sticky} 仍在触发 · 4 按漂移继续 · 5 取消` : "请移开双手，保持空载 · 5 取消");

      // Never clear a slot or cache an unbuilt page during a native dialog.
      if (document.querySelector("dialog[open]")) return;
      if (disc) {
        if (contentKey !== null) clearContent();
        portal.mount($("topology")?.closest(".touch-stage"), stageSlot);
        return;
      }
      const key = [name, groupIndex, !!snapshot.connected, snapshot.backend, !!snapshot.primeThresholds?.length,
        dirtyReason, !!uacPending].join("|");
      if (key !== contentKey) {
        clearContent();
        contentKey = key;
        buildContent(name, groupIndex, snapshot, dirtyReason, uacPending);
        content.scrollTop = 0;
      }
      // choosePage() in the renderer may have hidden a mounted page again.
      content.querySelectorAll(":scope > .page:not(.active)").forEach((el) => el.classList.add("active"));
      const studio = content.querySelector("[data-cab-studio]");
      if (studio) setText(studio, $("update-badge")?.title || "当前版本 " + ($("update-badge-text")?.textContent ?? "—"));
      if (name === "zero-drift-options") syncZeroDrift(zdChecks, cursor);
      else markCursor(name, cursor);
    }

    function destroy() {
      if (destroyed) return;
      destroyed = true;
      portal.restoreAll();
      top.remove();
      circle.remove();
      for (const id of TOP_DIALOGS) $(id)?.removeAttribute("data-cab-slot");
      for (const name of ["state", "page", "disc", "arc"]) html.removeAttribute("data-cab-" + name);
      for (const name of rootVars) html.style.removeProperty(name);
    }

    return Object.freeze({
      portal: Object.freeze({
        mount: portal.mount,
        restore: portal.restore,
        restoreAll() {
          portal.restoreAll();
          contentKey = sideKey = null; // the next render mounts again
        },
      }),
      elements: Object.freeze({ top, circle, content }),
      applyGeometry, renderTopBar, renderArcKeys, renderEdgeArcs, renderZoneHoldRing,
      renderTopBody, renderCircleContent, updateLiveLevels, getFocusables, destroy,
    });
  }

  const api = Object.freeze({ createCabinetDOM });
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.ArcDeckCabinetViews = api;
})(typeof window === "undefined" ? globalThis : window);
