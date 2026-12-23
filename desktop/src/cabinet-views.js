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
    ["settings", "基础设置", "舞萌 COM 口与灯光", "M4 7h10M18 7h2M4 17h2M10 17h10M16 5v4M8 15v4"],
    ["reader", "读卡器", "刷卡检测与灯光", "M3 6h18v12H3ZM3 10h18M7 15h4"],
    ["update", "固件与更新", "手台与上位机版本", "M12 4v11M8 11l4 4 4-4M5 20h14"],
    ["advanced", "高级设置", "需要键盘和鼠标", "M8 6l-5 6 5 6M16 6l5 6-5 6M13 5l-2 14"],
  ];
  const CALIBRATION = [
    ["overview", "实战体检", "看滑星轨迹与断触", "M3 12h4l3-7 4 14 3-7h4"],
    ["reader", "延迟与节拍", "调整延迟，跟节拍自测", "M12 7v5l3 2M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18"],
    ["calibration", "一键校准", "按提示自动匹配灵敏度", "M5 19 16 8M14 4v3M19 9h3M18 4l2-2M9 5l1 2"],
    ["update", "零漂复位", "空载时重新校正基线", "M4 12a8 8 0 1 0 3-6M4 4v4h4"],
  ];
  const INFO = {
    menu: ["主菜单", "用 3 / 6 键选择，4 键进入；也可以直接点下方卡片。"],
    calibration: ["校准体验", "选择一项检测或校准，开始前请先松开所有按键和触摸区。"],
    "field-check": ["实战体检", "在下方圆盘上滑动或打一段，观察轨迹与断触。"],
    "delay-config": ["延迟与节拍", "3 / 6 选行，2 / 7 调整毫秒数，4 键执行当前行；节拍器自测需按住 4 键 2.5 秒。"],
    "auto-cal-confirm": ["一键校准", "长按 4 键 2.5 秒开始校准。"],
    "latency-meter": ["输入延迟自测", "跟着节拍同时触发，完成后会给出内外屏延迟建议。"],
    "zero-drift-options": ["零漂复位", "选好选项后长按 4 键 2.5 秒，随后把双手移开屏幕。"],
    "zero-drift-wait": ["请移开双手", "确认圆盘空载后会自动开始采样。"],
    "zero-drift-sampling": ["正在采样", "请不要触碰圆盘和按键。"],
    "zero-drift-result": ["零漂复位结果", "按 4 完成，按 5 重新来一次。"],
    "auto-cal-wait": ["请移开双手", "确认圆盘空载后会自动开始校准。"],
    "auto-cal-sampling": ["正在校准", "请按上屏提示操作。"],
    "auto-cal-result": ["一键校准结果", "按 4 完成，按 5 重新来一次。"],
    settings: ["基础设置", "调整舞萌 COM 口和灯光。"],
    reader: ["读卡器", "检测刷卡、切换模式并调整读卡器灯光。"],
    update: ["固件与更新", "更新手台固件或 ArcDeck Studio；刷写时不要拔线或断电。"],
    "advanced-confirm": ["进入高级设置", "高级设置需要键盘和鼠标操作。"],
    advanced: ["高级设置", "请用键盘和鼠标操作；长按 5 键 2.5 秒退出。"],
    "dirty-confirm": ["有改动没保存", "请在下方确认如何处理。"],
    "com-uac-confirm": ["需要管理员权限", "修改 COM 口时 Windows 会弹出授权窗口。"],
    "firmware-confirm": ["确认固件更新", "请核对版本并阅读提示。2 / 7 勾选确认，长按 4 开始刷写，5 取消。"],
    "studio-confirm": ["ArcDeck Studio 更新", "有可用更新时长按 4 开始安装，5 关闭。"],
    "modal-confirm": ["确认端口变更", "请核对下方端口清单，长按 4 确认应用，按 5 取消。"],
  };
  const PILL_PAGES = new Set(["delay-config", "settings", "reader", "update"]);
  const TILE_PAGES = new Set(["menu", "calibration"]);
  const TILE_SLACK = 12; // px around a tile that still count as a hit
  const FN_COUNT = 6;
  const DELAY_BAR_MS = 500; // full bar when the snapshot gives no delays.maxMs
  // The order matches .cab-pill-swatch[data-swatch] in cabinet.css.
  const SWATCHES = ["#579BFF", "#FF8FB8", "#7CE3C6", "#FFE07A", "#C3B0FF", "#FFB894", "#FF5C77", "#FFFFFF"];
  const EFFECTS = [["solid", "单色"], ["breathe", "呼吸"], ["gradient", "渐变"]];
  const TIMEOUTS = [1, 3, 5, 10, 30].map((n) => [n, n + "分"]);
  const POLLS = [["auto", "自动识别"], ["felica", "优先 FeliCa"], ["typea", "优先 Type-A"]];
  const HOLD = "长按 4 键 2.5s";
  const COM_PORTS = [["com-touch", "触摸"], ["com-lighting", "灯光"], ["com-management", "管理"], ["com-nfc", "读卡器"]];
  const CONFIRM = {
    "auto-cal-confirm": {
      title: "开始一键校准？",
      text: "长按 4 键 2.5 秒后移开双手，等待空载检测。",
      yes: ["autoCal.confirm", "长按开始校准"],
      no: ["autoCal.cancel", "取消"],
    },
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
      text: "可长按 4 保存，长按 3 不保存继续，按 5 取消。",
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
  const nativeText = (id) => {
    const el = $(id);
    return String(el?.selectedOptions?.[0]?.text ?? (el?.value || el?.textContent) ?? "").replace(/\s+/g, " ").trim();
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
    const fnKeys = Array.from({ length: FN_COUNT }, () => {
      const title = h("span", { class: "cab-fn-title" });
      const badge = h("span", { class: "cab-fn-badge" });
      return { el: h("div", { class: "cab-fn-key", role: "listitem" }, title, badge), title, badge };
    });
    const fnRow = h("div", { class: "cab-fn-row", role: "list", "aria-label": "功能键实时状态" }, ...fnKeys.map((key) => key.el));
    const overviewPanel = div("cab-overview-panel", jellySlot, side, div("cab-overview-right", levelList, fnRow));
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
    // A sibling of the content slot, which stays empty while the disc is bare.
    const resultCard = h("section", {
      class: "cab-align-card cab-delay-result-card", hidden: true, "aria-label": "延迟自测结果",
    });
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
      stageSlot, hintStrip, content, ...edgeArcs, holdRing, alignOverlay, alignCard, alertCard, resultCard, arcLayer);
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
      fnKeys.forEach(({ el, title, badge }, i) => {
        const key = snap.functionKeys?.[i];
        setText(title, key?.label ?? "功能键 " + (i + 1));
        setText(badge, key ? key.keyName || "未映射" : "—");
        el.classList.toggle("is-on", !!(snap.connected && key?.pressed));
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
    function dirtyStatus({ dirtyItems, connected }) {
      if (!dirtyItems?.length)
        return connected ? div("cab-dirty-clean", "✓ 当前所有设置均已保存") : null;
      const shown = dirtyItems.slice(0, 6);
      const more = dirtyItems.length - shown.length;
      return div("cab-dirty-list",
        h("strong", { class: "cab-dirty-label" }, "未保存的修改"),
        ...shown.map((detail) => h("span", { class: "cab-dirty-chip" }, detail)),
        more > 0 ? h("span", { class: "cab-dirty-chip" }, `+${more} 项`) : null,
        h("span", { class: "cab-dirty-hint" }, "在保存行或退出确认页长按 4 键 2.5s 保存"));
    }
    function renderInfo(ctx, keys, snapshot) {
      const [title, text] = INFO[state] ?? ["ArcDeck", ""];
      const native = state === "zero-drift-result" ? $("curva-zd-result-text")?.textContent.trim() : "";
      const rows = Array.isArray(ctx.rows) ? ctx.rows : [];
      const status = dirtyStatus(snapshot);
      infoPanel.replaceChildren(
        h("p", { class: "cab-caption" }, "ArcDeck 机台模式"),
        h("h1", { class: "cab-zone-name" }, ctx.title || title),
        h("p", { class: "cab-caption" }, ctx.text || native || text),
        h("dl", { class: "cab-facts" }, ...rows.map(([k, v]) =>
          h("div", {}, h("dt", {}, String(k)), h("dd", {}, String(v ?? "—"))))),
        ...(Object.keys(keys ?? States?.STATES[state]?.keys ?? {}).length ? [keybar(state, keys)] : []),
        ...(status ? [status] : []));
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
      if (gateCtx && toolButtons.firstChild) {
        toolButtons.firstChild.hidden = !gateCtx.stickyWait;
        toolButtons.lastChild.hidden = stateName === "zero-drift-sampling";
      }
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
      else renderInfo(gateCtx || calCtx || {}, keys, snapshot);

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
      // Keep the progress viewport within this plate, including its 4px stroke.
      const points = [634, 680].flatMap((r) => [mid - 18, mid, mid + 18].map((a) => at(r, a).split(" ").map(Number)));
      const xs = points.map(([x]) => x);
      const ys = points.map(([, y]) => y);
      const x = Math.min(...xs) - 2;
      const y = Math.min(...ys) - 2;
      const w = Math.max(...xs) + 2 - x;
      const h = Math.max(...ys) + 2 - y;
      const [nx, ny] = at(657, mid - dir * 14.5).split(" ");
      const labelR = dir > 0 ? 650 : 664;
      const path = s("path", {
        d, "stroke-width": 4, "stroke-linejoin": "round",
        stroke: danger ? "var(--ad-warn-border)" : key === 5 ? "var(--cab-line)" : "var(--cab-candy-line)",
      });
      const go = act("arc.click", { key });
      const g = s("g", {
        class: "cab-arc-key", "data-key": key, "data-danger": danger ? "true" : null,
        role: "button", tabindex: 0, "aria-label": key + " 键：" + binding.label,
        onclick: () => { g.blur(); go(); },
      },
      path,
      s("clipPath", { id: "cab-clip-" + key }, s("path", { d })),
      // The nested viewport gives .cab-arc-fill's scaleX() a local left edge.
      s("g", { "clip-path": `url(#cab-clip-${key})`, "pointer-events": "none" },
        s("svg", { x, y, width: w, height: h, viewBox: `0 0 ${w} ${h}` },
          s("rect", { class: "cab-arc-fill", width: w, height: h, fill: "var(--yellow)" }))),
      s("circle", { cx: nx, cy: ny, r: 17, fill: "none", stroke: "currentColor", "stroke-width": 3 }),
      s("text", { class: "cab-arc-no", x: nx, y: ny, dy: "0.35em", "text-anchor": "middle", fill: "currentColor" }, String(key)),
      s("path", { id: "cab-label-" + key, fill: "none", d: `M ${at(labelR, mid - dir * 11)} ${arc(labelR, mid - dir * 11, mid + dir * 17)}` }),
      s("text", { class: "cab-arc-label", "text-anchor": "middle", fill: "currentColor" },
        s("textPath", { href: "#cab-label-" + key, startOffset: "50%" }, binding.label)));
      g.addEventListener("mousedown", (event) => event.preventDefault());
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
    let pillSyncs = []; // live refreshers of the mounted pill page
    let resultSyncs = null;
    let resultCursor = 0;
    function clearContent() {
      portal.restoreWithin(content);
      content.querySelectorAll("[data-cab-focus]").forEach((n) => n.removeAttribute("data-cab-focus"));
      content.replaceChildren();
      zdBoxes = [];
      pillSyncs = [];
      contentKey = null;
    }
    const enabledRows = new WeakSet();
    let rowsBusy = false;
    function getFocusables() {
      const box = resultCard.hidden ? content : resultCard;
      // Native cards (reader lighting, local UF2, connection) share the
      // same order, but never expose a pill's children as separate rows.
      return [...box.querySelectorAll(".cab-pill-row, " + CONTROLS)].filter((el) => {
        if (el.closest("[hidden]")) return false;
        const pill = el.matches(".cab-pill-row");
        if (!pill && (el.closest(".cab-pill-row") || !el.getClientRects().length)) return false;
        const enabled = !el.disabled && !el.closest(".is-muted") && (!pill || !!el.querySelector("button:enabled"));
        if (enabled) enabledRows.add(el);
        else if (rowsBusy || el.dataset.cabRow === "update.checkStudio") return enabledRows.has(el);
        else enabledRows.delete(el);
        return enabled;
      });
    }
    function tiles(items, action, backend, cols) {
      const badge = backend === "prime-keys-only" ? "▶ 已选 · 4 进入" : "▶ 已选 · 再拍进入";
      return h("div", { class: "cab-menu-grid", "data-cols": cols },
        ...items.map(([page, title, text, d], index) => div("cab-tile-slot",
          h("button", { type: "button", class: "cab-menu-tile", "data-cab-page": page, onclick: act(action, { index }) },
            h("span", { class: "cab-menu-icon", "aria-hidden": "true" }, s("svg", { viewBox: "0 0 24 24" }, s("path", { d }))),
            h("strong", { class: "cab-menu-title" }, title), h("small", {}, text),
            h("span", { class: "cab-tile-badge", "aria-hidden": "true" }, badge)))));
    }
    const menuTiles = () => [...content.querySelectorAll(".cab-menu-tile")];
    /* Tile index under the touched zones, or -1. Needs a strict majority of the
       zones that hit any tile, so a hand across two tiles picks neither. */
    function resolveTileFromZones(zoneIndices, topologyRegions) {
      if (!TILE_PAGES.has(state) || !zoneIndices?.length || topologyRegions?.length !== 34) return -1;
      // Measure the fixed grid slots, independent of selection/press transforms.
      const rects = menuTiles().map((el) => el.parentElement.getBoundingClientRect());
      const disc = circle.getBoundingClientRect();
      if (!rects.length || !disc.width) return -1;
      const unit = disc.width / 800; // 900-unit topology, 800-unit disc
      const votes = rects.map(() => 0);
      let matched = 0;
      for (const zone of zoneIndices) {
        const label = topologyRegions[zone]?.label;
        if (!label) continue;
        const x = disc.left + (label[0] - 50) * unit;
        const y = disc.top + (label[1] - 50) * unit;
        let hit = -1;
        let nearest = Infinity;
        rects.forEach((r, i) => {
          if (!r.width || !r.height || x < r.left - TILE_SLACK || x > r.right + TILE_SLACK ||
              y < r.top - TILE_SLACK || y > r.bottom + TILE_SLACK) return;
          const distance = Math.hypot(x - (r.left + r.right) / 2, y - (r.top + r.bottom) / 2);
          if (distance < nearest) [hit, nearest] = [i, distance];
        });
        if (hit < 0) continue;
        votes[hit]++;
        matched++;
      }
      return votes.findIndex((count) => count > matched / 2);
    }
    // Pressed look while the hand is down; -1 or null clears every tile.
    function setTouchingTile(index) {
      menuTiles().forEach((el, i) => el.classList.toggle("is-touching", i === index));
    }
    const tabs = (labels, group, action) =>
      h("div", { class: "cab-pill-row", "data-cab-row": "group", role: "group", "aria-label": "切换分组" },
        div("cab-pill-seg", ...labels.map((label, index) =>
          button(label, act(action, { group: index, index }), "cab-pill-opt",
            { "aria-pressed": String(index === group), "data-cab-group": index }))));
    function confirmBody(name, prefix, pending) {
      const def = CONFIRM[name];
      return [
        h(name === "sticky-alert" ? "h2" : "strong", {}, def.title),
        h("p", {}, (prefix || "") + def.text),
        div("cab-align-readout",
          button(pending ? "等待 Windows 授权…" : def.yes[1], act(def.yes[0]), "primary", { disabled: pending, "data-key": 4 }),
          name === "dirty-confirm" ? button("长按不保存继续", act("dirty.discard"), null, { "data-key": 3 }) : null,
          button(def.no[1], act(def.no[0]), null, { disabled: pending })),
      ];
    }
    function zeroDriftOptions() {
      const labels = [
        ["重建基线", "当前读数整体偏移时使用；请确保屏幕干燥、没有触碰。"],
        ["写入 Flash 可信空载参考", "断电后仍保留。"],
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
        div("row", button("长按开始复位", act("zeroDrift.confirm"), "primary", { "data-key": 4 }), button("取消", act("zeroDrift.cancel"))));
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

    /* ---------- candy pills ---------- */
    const syncPills = (snap) => pillSyncs.forEach((sync) => sync(snap));
    const pillRow = (id, title, sub, ...controls) =>
      h("div", { class: "cab-pill-row", role: "group", "aria-label": title, "data-cab-row": id },
        div("cab-pill-meta", h("strong", { class: "cab-pill-title" }, title), h("small", { class: "cab-pill-sub" }, sub ?? "")),
        ...controls);
    const setSub = (row, text) => setText(row.firstChild.lastChild, text);
    const pillText = () => h("output", { class: "cab-pill-hex" }, "—");
    // Read-only row: same look, but never a stop for keys 3 / 6.
    function infoRow(...args) {
      const row = pillRow(...args);
      row.classList.remove("cab-pill-row");
      row.classList.add("cab-version");
      return row;
    }
    const pillAction = (label, name, attrs) =>
      button(label, act(name), "cab-pill-action", { "data-cab-action": name, ...attrs });
    // A busy row only locks its buttons: it keeps its look and the key focus.
    const setBusy = (row, busy) => setData(row, "aria-busy", busy ? "true" : null);
    function setMuted(row, muted) {
      const locked = muted || row.getAttribute("aria-busy") === "true";
      row.classList.toggle("is-muted", muted);
      setData(row, "aria-disabled", muted ? "true" : null);
      row.querySelectorAll("button").forEach((el) => { el.disabled = locked; });
    }
    // Save rows show the write state reported by the renderer, reason first.
    function setSaveState(row, light, idle) {
      const error = light?.saving ? "" : light?.error;
      setData(row, "data-tone", error ? "error" : null);
      setSub(row, light?.saving ? "正在保存，请稍候…" : error ? `写入失败：${error} · ${HOLD}重试` : idle);
    }
    function pillSeg(items, name, field) {
      const opts = items.map(([value, label]) =>
        button(label, act(name, { [field]: value }), "cab-pill-opt", { "data-value": value, "aria-pressed": "false" }));
      return {
        el: div("cab-pill-seg", ...opts),
        set: (value) => opts.forEach((el) => setData(el, "aria-pressed", String(el.dataset.value === String(value)))),
      };
    }
    function pillStepper(label, name, step, payload) {
      const num = h("output", { class: "cab-pill-num" });
      const bar = { el: h("span", { class: "cab-pill-bar", "aria-hidden": "true" }) };
      const go = (text, delta, verb) => button(text, act(name, { ...payload, delta }), "cab-pill-step",
        { "data-cab-step": delta < 0 ? "-1" : "1", "aria-label": verb + label });
      return {
        el: div("cab-pill-stepper", go("−", -step, "减少"), num, go("+", step, "增加"), bar.el),
        set(text, ratio) {
          setText(num, text);
          setBar(bar, "--cab-fill", ratio);
        },
      };
    }
    // pick(color) gives the click handler of one swatch.
    function pillSwatches(pick) {
      const items = SWATCHES.map((color, i) => button("", pick(color), "cab-pill-swatch",
        { "data-swatch": i, "aria-label": "颜色 " + color, "aria-pressed": "false" }));
      const hex = pillText();
      return {
        el: div("cab-pill-swatches", ...items),
        hex,
        set(value) {
          const color = String(value ?? "").toUpperCase();
          items.forEach((el, i) => setData(el, "aria-pressed", String(SWATCHES[i] === color)));
          setText(hex, color || "—");
        },
      };
    }
    function pillSwitch(label, onclick) {
      const el = button("", onclick, "cab-pill-switch",
        { role: "switch", "aria-checked": "false", "aria-label": label });
      return {
        el,
        set(on) {
          el.classList.toggle("is-on", on);
          setData(el, "aria-checked", String(on));
        },
      };
    }
    function delayRow(kind, title, sub) {
      const stepper = pillStepper(title, "delay.step", 1, { kind });
      const row = pillRow("delay." + kind, title, sub, stepper.el);
      const sync = ({ delays }) => {
        const ms = delays?.[kind + "Ms"];
        const usable = !!delays?.[kind + "Supported"] && Number.isFinite(ms);
        stepper.set(usable ? ms + " ms" : "不可用", usable ? ms / (delays.maxMs || DELAY_BAR_MS) : 0);
        setMuted(row, !usable);
      };
      return { row, sync };
    }
    function delayPage() {
      const touch = delayRow("touch", "A 区触摸延迟", "内屏触摸输入的延迟");
      const keys = delayRow("button", "主按键延迟", "外圈 8 颗主按键的延迟");
      const reset = pillRow("delay.reset", "延迟归零", "把可用的延迟恢复为 0 ms 并保存", pillAction("长按归零", "delay.reset"));
      const meter = pillRow("delay.meter", "节拍器延迟自测", "长按 2.5 秒开始，需同时连接触摸和按键", pillAction("长按开始自测", "delay.meter"));
      const save = pillRow("delay.save", "应用并保存延迟", "写入手台，断电后仍保留", pillAction("长按保存", "delay.save"));
      pillSyncs.push(touch.sync, keys.sync, () => {
        setMuted(reset, $("delay-reset").disabled);
        setMuted(meter, $("open-latency-meter").disabled);
        setMuted(save, $("delay-apply").disabled);
      });
      return div("cab-pill-list", touch.row, keys.row, reset, meter, save);
    }
    function buildResult() {
      const item = (label) => {
        const value = h("strong", { class: "cab-delay-result-value" });
        return { el: div("cab-delay-result-item", h("span", {}, label), value), value };
      };
      const diff = item("实测差值（触摸 − 按键）");
      const touchTip = item("推荐 A 区触摸延迟");
      const keyTip = item("推荐主按键延迟");
      const touch = delayRow("touch", "A 区触摸延迟");
      const keys = delayRow("button", "主按键延迟");
      const ms = (value) => (Number.isFinite(value) ? value + " ms" : "见上屏");
      resultCard.replaceChildren(h("h2", {}, "延迟自测结果"), diff.el, touchTip.el, keyTip.el, touch.row, keys.row,
        pillAction("点按预览 / 长按套用推荐并保存", "delay.applyRecommended"),
        pillAction("长按保存当前延迟", "delay.save"),
        pillAction("退出", "delay.exit"));
      return [touch.sync, keys.sync, ({ delays, meter }) => {
        resultCard.querySelector('[data-cab-action="delay.applyRecommended"]').disabled = !meter || !delays?.supported;
        resultCard.querySelector('[data-cab-action="delay.save"]').disabled = !delays?.supported;
        setText(diff.value, ms(meter?.diffMs));
        setText(touchTip.value, delays?.touchSupported ? ms(meter?.recommendedTouchDelayMs) : "不可用");
        setText(keyTip.value, delays?.buttonSupported ? ms(meter?.recommendedButtonDelayMs) : "不可用");
      }];
    }
    // Runs while the native meter dialog is open: it moves no native node.
    function syncResult(name, snap) {
      const native = $("meter-results");
      const show = name === "latency-meter" && !!native && !native.hidden;
      if (show) {
        resultSyncs ??= buildResult();
        resultSyncs.forEach((sync) => sync(snap));
      }
      resultCard.hidden = !show;
      if (show) focusAt(getFocusables(), resultCursor, resultCard);
    }
    function comPage() {
      const cards = COM_PORTS.map(([id, label]) => {
        const port = h("strong", { class: "cab-com-port" });
        const note = h("span", { class: "cab-com-state" });
        return { id, port, note, el: div("cab-com-card", h("span", { class: "cab-com-role" }, label), port, note) };
      });
      const role = pillText();
      const row = pillRow("com.adapt", "舞萌 COM 口适配", "", role, pillAction("应用一键适配", "com.adapt"));
      pillSyncs.push(() => {
        for (const { id, el, port, note } of cards) {
          const text = nativeText(id);
          const found = /COM\s*\d+/i.exec(text)?.[0].replace(/\s+/g, "").toUpperCase();
          const rest = text.replace(/COM\s*\d+/i, "").replace(/^[\s·:：,，—-]+|[\s·:：,，—-]+$/g, "");
          const known = /[^\s—-]/.test(text);
          const bad = known && (!found || /应为|未|冲突|错误|异常|失败|占用/.test(rest));
          setText(port, found ?? "—");
          setText(note, !known ? "等待读取" : rest || "已识别");
          setData(el, "data-tone", !known ? null : bad ? "error" : "ok");
        }
        setMuted(row, $("adapt-com").disabled);
        setText(role, nativeText("com-role") || "—");
        setSub(row, nativeText("com-progress") || "等待读取端口状态");
      });
      const list = div("cab-pill-list");
      portal.mount($("com-prime-role").closest("label"), list);
      list.append(row);
      return [div("cab-com-grid", ...cards.map((card) => card.el)), list];
    }
    function lightPage() {
      const swatches = pillSwatches((color) => act("light.color", { color }));
      const brightness = pillStepper("亮度", "light.brightness", 5);
      const onConnect = pillSwitch("连接检测", act("light.toggle", { field: "onConnect" }));
      const keepOn = pillSwitch("无控制信号时不休眠", act("light.toggle", { field: "keepOn" }));
      const effect = pillSeg(EFFECTS, "light.effect", "effect");
      const timeout = pillSeg(TIMEOUTS, "light.timeout", "minutes");
      const effectRow = pillRow("light.effect", "待机灯效", "开启“不休眠”后可用", effect.el);
      const timeoutRow = pillRow("light.timeout", "关游戏后休眠", "关闭“不休眠”后可用", timeout.el);
      const save = pillRow("light.save", "保存软件设置", "", pillAction("长按保存", "light.save", { "data-key": 4 }));
      const always = [
        pillRow("light.color", "检测与待机颜色", "", swatches.el, swatches.hex,
          button("色板精调", act("light.picker"), "cab-pill-opt")),
        pillRow("light.brightness", "全局亮度", "", brightness.el),
        pillRow("light.onConnect", "连接检测", "", onConnect.el),
        pillRow("light.keepOn", "无控制信号时不休眠", "", keepOn.el),
      ];
      pillSyncs.push(({ lighting }) => {
        const level = lighting?.brightness;
        const awake = !!lighting?.keepOn;
        swatches.set(lighting?.color);
        brightness.set(Number.isFinite(level) ? level + "%" : "—", (level || 0) / 100);
        onConnect.set(!!lighting?.onConnect);
        keepOn.set(awake);
        effect.set(awake ? lighting?.idleEffect : null);
        timeout.set(awake ? null : lighting?.timeout);
        for (const row of [...always, effectRow, timeoutRow, save]) setBusy(row, !!lighting?.saving);
        for (const row of [...always, save]) setMuted(row, false);
        setMuted(effectRow, !awake);
        setMuted(timeoutRow, awake);
        setSaveState(save, lighting, HOLD + "保存灯光与软件设置");
      });
      return div("cab-pill-list", ...always, effectRow, timeoutRow, save);
    }
    function readerScanPage() {
      const padSlot = div("cab-reader-pad-slot");
      portal.mount($("reader-stage"), padSlot);
      const kind = h("strong", { class: "cab-reader-kind" });
      const id = h("output", { class: "cab-reader-id" });
      const recent = div("cab-reader-recent");
      const poll = pillSeg(POLLS, "reader.poll", "value");
      const moduleState = pillText();
      const preference = pillRow("reader.poll", "识别偏好", "", poll.el);
      const probe = pillRow("reader.probe", "读卡器模块", "", moduleState, pillAction("重新检测模块", "reader.probe"));
      let signature = null;
      pillSyncs.push(({ reader }) => {
        setText(kind, nativeText("reader-card-title") || "等待刷卡");
        setText(id, nativeText("reader-id") || "—");
        poll.set(reader?.pollPref);
        setMuted(preference, $("reader-poll-pref").disabled);
        setMuted(probe, $("reader-probe").disabled);
        setText(moduleState, reader?.moduleText || "状态未知");
        setSub(probe, reader?.scanText);
        // Reuse the renderer's masked IDs and localized timestamps.
        const items = [...$("reader-recent-list").querySelectorAll("button")].slice(0, 3)
          .map((card) => [...card.children].map((part) => part.textContent));
        const next = JSON.stringify(items);
        if (next === signature) return;
        signature = next;
        recent.replaceChildren(...(items.length ? items : [["还没有刷卡记录"]])
          .map((parts) => h("div", {}, ...parts.map((part) => h("span", {}, part)))));
      });
      return [
        div("cab-reader-hero", padSlot, div("cab-reader-info", kind, id, recent)),
        div("cab-pill-list", preference, probe),
      ];
    }
    function readerModePage() {
      const seg = div("cab-pill-seg");
      const row = pillRow("reader.mode", "工作模式", "", seg);
      let signature = null;
      pillSyncs.push(() => {
        const native = [...($("reader-mode-tabs")?.querySelectorAll("button") ?? [])];
        const modes = native.map((el) =>
          [el.dataset.readerMode, el.querySelector("strong").textContent.trim()]);
        const next = JSON.stringify(modes);
        if (next !== signature) {
          signature = next;
          seg.replaceChildren(...modes.map(([value, label], index) =>
            button(label, act("reader.mode", { value, index }), "cab-pill-opt", { "data-value": value })));
        }
        setMuted(row, native.every((el) => el.disabled));
        setSub(row, nativeText("reader-mode-note"));
        native.forEach((el, i) => {
          const on = ["aria-pressed", "aria-selected", "aria-checked"].some((name) => el.getAttribute(name) === "true") ||
            ["active", "is-active", "selected", "primary"].some((name) => el.classList.contains(name));
          setData(seg.children[i], "aria-pressed", String(on));
          seg.children[i].disabled = el.disabled;
        });
      });
      // Eight rows and the tabs share 720px, so this list uses the dense rows.
      return div("cab-pill-list cab-pill-dense", row, ...readerLightRows());
    }
    function readerLightRows() {
      const swatches = pillSwatches((color) => act("readerLight.color", { color }));
      const brightness = pillStepper("读卡器亮度", "readerLight.brightness", 5);
      const flashOnScan = pillSwitch("刷卡反馈", act("readerLight.toggle", { field: "flashOnScan" }));
      const keepOn = pillSwitch("无控制信号时不休眠", act("readerLight.toggle", { field: "keepOn" }));
      const effect = pillSeg(EFFECTS, "readerLight.effect", "effect");
      const timeout = pillSeg(TIMEOUTS, "readerLight.timeout", "minutes");
      const effectRow = pillRow("readerLight.effect", "待机灯效", "开启“不休眠”后可用", effect.el);
      const timeoutRow = pillRow("readerLight.timeout", "无信号后休眠", "关闭“不休眠”后可用", timeout.el);
      const save = pillRow("readerLight.save", "保存读卡器灯光", "",
        pillAction("长按保存", "readerLight.save", { "data-key": 4 }));
      const always = [
        pillRow("readerLight.color", "读卡区颜色", "", swatches.el, swatches.hex,
          button("色板精调", act("readerLight.picker"), "cab-pill-opt")),
        pillRow("readerLight.brightness", "读卡器亮度", "", brightness.el),
        pillRow("readerLight.flashOnScan", "刷卡反馈", "识别到卡片时闪烁提示", flashOnScan.el),
        pillRow("readerLight.keepOn", "无控制信号时不休眠", "", keepOn.el),
      ];
      pillSyncs.push(({ readerLighting: light }) => {
        const level = light?.brightness;
        const awake = !!light?.keepOn;
        // "supported" also drops while a save is running: the rows are busy
        // then, not unavailable, so the key focus stays on the save row.
        const saving = !!light?.saving;
        const usable = !!light?.supported || saving;
        swatches.set(light?.color);
        brightness.set(Number.isFinite(level) ? level + "%" : "—", (level || 0) / 100);
        flashOnScan.set(!!light?.flashOnScan);
        keepOn.set(awake);
        effect.set(awake ? light?.idleEffect : null);
        timeout.set(awake ? null : light?.timeout);
        for (const row of [...always, effectRow, timeoutRow, save]) setBusy(row, saving);
        for (const row of [...always, save]) setMuted(row, !usable);
        setMuted(effectRow, !usable || !awake);
        setMuted(timeoutRow, !usable || awake);
        // Before the light was ever read, an error is a failed read, not a write.
        if (usable) setSaveState(save, light, [light.statusText, HOLD + "保存"].filter(Boolean).join(" · "));
        else {
          setData(save, "data-tone", light?.error ? "error" : null);
          setSub(save, light?.error || light?.statusText);
        }
      });
      return [...always, effectRow, timeoutRow, save];
    }
    // read(snap) gives { current, latest, status, notes }.
    function versionRow(id, title, read) {
      const versions = pillText();
      const row = infoRow(id, title, "", versions);
      pillSyncs.push((snap) => {
        const info = read(snap);
        setText(versions, (info.current || "—") + (info.latest && info.latest !== info.current ? " → " + info.latest : ""));
        setSub(row, [info.status, info.notes].filter(Boolean).join(" · ") || "尚未检查更新");
      });
      return row;
    }
    function firmwarePage(snap) {
      // Target, file picker and progress stay native: show them on demand.
      const local = button("选择 UF2 文件", () => {
        portal.mount($("fw-local-section"), content);
        if (!content.contains($("update-target"))) portal.mount($("update-target")?.closest(".card"), content);
        onUiAction("update.chooseLocal");
      }, "cab-pill-action");
      const online = pillRow("update.flashOnline", "在线自动更新", HOLD + "开始，免键鼠；刷写时不要拔线",
        pillAction("长按更新", "update.flashOnline", { "data-key": 4 }));
      const file = pillRow("update.chooseLocal", "本地 UF2 刷写", "需要键盘和鼠标", local);
      // The native button repeats the failed job, even when "在线自动更新" has
      // no newer version to offer. The shell already makes it a key 4 hold.
      const retry = infoRow("update.retryOnline", "重试在线更新", "");
      portal.mount($("fw-online-retry"), retry);
      pillSyncs.push(({ connected, updates }) => {
        retry.hidden = $("fw-online-retry").hidden;
        setSub(retry, updates?.fwCanRetry ? HOLD + "重试；刷写时不要拔线" : "暂时无法重试，请检查手台连接和网络");
        setMuted(online, !connected || !updates?.fwCanFlash);
        file.hidden = $("fw-local-section").hidden;
        setSub(file, $("fw-local-reason")?.textContent?.trim() || "在线更新不可用时降级，需要键盘和鼠标");
        setMuted(file, $("choose-firmware").disabled);
      });
      return div("cab-pill-list",
        versionRow("update.firmware", "手台固件", ({ updates }) => ({
          current: updates?.fwCurrent, latest: updates?.fwLatest, status: updates?.fwSummary,
        })),
        retry,
        online,
        file);
    }
    function studioPage() {
      const versions = pillText();
      const state = pillText();
      const info = infoRow("update.studioInfo", "ArcDeck Studio", "", versions, state);
      const list = h("ul", { class: "cab-update-notes" });
      const notes = infoRow("update.studioNotes", "更新日志", "", list);
      const check = pillRow("update.checkStudio", "检查更新", "查询上位机最新版本", pillAction("立即检查", "update.checkStudio"));
      const install = pillRow("update.installStudio", "在线自动更新", HOLD + "开始安装；启动失败自动回滚",
        pillAction("长按安装", "update.installStudio", { "data-key": 4 }));
      const bar = { el: h("span", { class: "cab-pill-bar", "aria-hidden": "true" }) };
      const percent = pillText();
      const job = infoRow("update.studioProgress", "更新进度", "", bar.el, percent);
      let signature = null;
      pillSyncs.push(({ updates }) => {
        // The last percent outlives its job; the native close button is
        // locked exactly while a Studio update runs.
        const done = updates?.studioPercent;
        job.hidden = !Number.isFinite(done) || !$("studio-update-close").disabled;
        setBar(bar, "--cab-fill", (done || 0) / 100);
        setText(percent, Math.round(done || 0) + "%");
        setSub(job, updates?.studioSummary);
        const { studioCurrent, studioLatest, studioStateText, studioMeta, studioSummary, studioNotes } = updates ?? {};
        const latest = studioLatest && studioLatest !== "—" && studioLatest !== studioCurrent;
        setText(versions, (studioCurrent || "—") + (latest ? " → " + studioLatest : ""));
        setText(state, studioStateText || "尚未检查");
        // While a job runs the summary is its progress: show it with the meta.
        const progress = studioSummary !== studioStateText ? studioSummary : "";
        setSub(info, [progress, studioMeta].filter(Boolean).join(" · ") || studioSummary);
        setMuted(check, $("update-refresh").disabled);
        setSub(check, $("update-refresh").title);
        setMuted(install, !updates?.studioCanInstall);
        const lines = studioNotes?.length ? studioNotes : ["暂无更新日志；配置与校准基准保留在 %LOCALAPPDATA%"];
        const next = JSON.stringify(lines);
        if (next === signature) return;
        signature = next;
        list.replaceChildren(...lines.map((line) => h("li", {}, line)));
      });
      return div("cab-pill-list", info, job, notes, check, install);
    }
    function buildContent(name, group, snap, dirtyReason, uacPending) {
      const mount = (el) => portal.mount(el, content);
      if (CONFIRM[name])
        return content.append(div("cab-offline-card",
          ...confirmBody(name, name === "dirty-confirm" ? dirtyReason : null, name === "com-uac-confirm" && uacPending)));
      if (name === "menu") return content.append(tiles(MENU, "menu.pick", snap.backend));
      const groups = States.STATES[name].groups;
      if (groups) content.append(tabs(groups, group, name + ".group"));
      if (!snap.connected && NEEDS_DEVICE.has(name))
        return content.append(offlineCard());
      if (name === "calibration") {
        const curva = isCurva(snap);
        const items = CALIBRATION.slice(0, curva ? 4 : 3).map((item) => [...item]);
        if (!curva && !snap.primeThresholds?.length) items[1][2] = "纯键版：仅可调整主按键延迟";
        content.append(tiles(items, "calibration.pick", snap.backend, 2));
      } else if (name === "zero-drift-options") content.append(zeroDriftOptions());
      else if (name === "delay-config") content.append(delayPage());
      else if (name === "settings") {
        if (group === 1) content.append(snap.lighting?.supported ? lightPage() :
          div("cab-offline-card", "当前设备不支持灯光设置。"));
        else content.append(...comPage());
      } else if (name === "reader") {
        if (group === 0) return content.append(...readerScanPage());
        content.append(readerModePage());
      } else if (name === "update") {
        // BOOTSEL disconnects the serial device before the local write.
        if (group === 0 && !snap.connected) content.append(offlineCard());
        content.append(group === 0 ? firmwarePage(snap) : studioPage());
      } else if (name === "advanced") {
        content.append(h("p", { class: "cab-caption" }, "请用键盘和鼠标操作，向下滚动查看全部。长按 5 键 2.5 秒退出。"));
        if (snap.backend?.startsWith("prime")) {
          const quick = div("row");
          content.append(quick);
          portal.mount($("prime-fullscreen-test"), quick);
        }
        mount($("page-config"));
        mount($("page-advanced"));
      }
    }
    function markCursor(name, cursor) {
      const items = menuTiles();
      if (items.length) return items.forEach((el, i) => setData(el, "aria-current", i === cursor ? "true" : null));
      if (PILL_PAGES.has(name)) focusAt(getFocusables(), cursor, content);
    }
    function focusAt(list, cursor, box) {
      if (!Number.isInteger(cursor)) return;
      const target = list.length ? list[((cursor % list.length) + list.length) % list.length] : null;
      box.querySelectorAll("[data-cab-focus]").forEach((el) => el !== target && el.removeAttribute("data-cab-focus"));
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
        alertCard.replaceChildren(...confirmBody(name, (sticky ?? "有分区") + " "));
      }
      const gate = /-(wait|sampling)$/.exec(name)?.[1];
      hintStrip.hidden = !gate;
      if (gate) setText(hintText, gate === "sampling" ? "采样中，请勿触碰 · 5 取消"
        : sticky ? `${sticky} 仍在触发 · 4 按漂移继续 · 5 取消` : "请移开双手，保持空载 · 5 取消");
      resultCursor = cursor;
      rowsBusy = snapshot.busy || snapshot.reader?.busy || snapshot.readerLighting?.saving || snapshot.lighting?.saving;
      syncResult(name, snapshot);

      // Never clear a slot or cache an unbuilt page during a native dialog.
      if (document.querySelector("dialog[open]") &&
          !(name === "dirty-confirm" && $("latency-meter").open)) {
        if (name === "update") syncPills(snapshot);
        return;
      }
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
      syncPills(snapshot);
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
      renderTopBody, renderCircleContent, updateLiveLevels, getFocusables,
      resolveTileFromZones, setTouchingTile, destroy,
    });
  }

  const api = Object.freeze({ createCabinetDOM });
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.ArcDeckCabinetViews = api;
})(typeof window === "undefined" ? globalThis : window);
