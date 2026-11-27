"use strict";
const $ = (id) => document.getElementById(id),
  api = window.curva,
  M = window.CurvaUI,
  C = window.CurvaColor;
const names = window.CurvaTopology.regions.map((r) => r.name);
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
let touchSelection = null;
let comAvailable = false;
let currentCom = null;
let comEpoch = 0;
let psocLinkReady = false;
let inventory = { boards: [], primes: [] },
  connectPath = "",
  connectedBackend = null,
  lastBoard = null,
  refreshing = false;
let lightingStatus = null,
  selectedEffect = "solid";
let prefs = M.preferences(),
  reportedPresence = null,
  observedPresence = 0,
  listening = null,
  inlineTimer,
  editEpoch = 0,
  fileMetadata = { latency: { touch: 0, button: 0 } },
  toastTimer;
const pendingInline = new Map(),
  selected = new Set();
function text(id, value) {
  $(id).textContent = value;
}
function toast(message, error = false) {
  text("toast", message);
  $("toast").classList.toggle("error", error);
  $("toast").hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($("toast").hidden = true), 5000);
}
async function run(fn) {
  if (busy) return;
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
function controls() {
  document
    .querySelectorAll(".edit")
    .forEach((el) => (el.disabled = !connected || busy));
  document
    .querySelectorAll(".key-bind")
    .forEach((el) => (el.disabled = !connected || busy));
  for (const id of ["read-config", "export-config"])
    $(id).disabled = !connected || busy;
  $("import-config").disabled = !connected || busy;
  $("connect").hidden = connected;
  $("disconnect").hidden = !connected;
  $("connect").disabled = busy || !$("ports").value;
  $("ports").disabled = connected || busy;
  $("refresh").disabled = busy;
  $("disconnect").disabled = busy;
  const prime = connectedBackend === "prime";
  $("adapt-com").disabled = !connected || sim || busy || !comAvailable || prime;
  $("psoc-baud").disabled = $("apply-psoc-baud").disabled =
    !connected || busy || !psocLinkReady;
  $("batch-selected").disabled = !connected || busy || !selected.size || prime;
  const board = selectedBoard();
  $("bind-board").disabled =
    connected || busy || !board?.path || !board.serial || board.live >= 0;
  for (const id of ["calibrate", "batch-all", "batch-threshold", "psoc-format"])
    $(id).disabled = !connected || busy || prime;
  $("enter-boot").disabled = !connected || sim || !imageReady || busy;
  $("install-firmware").disabled = connected || !imageReady || busy;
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
    .forEach((el) => (el.disabled = !connected || busy || prime));
}
function activeMask() {
  return M.presence(reportedPresence, observedPresence, prefs);
}
function clearLive() {
  document
    .querySelectorAll(".sensor")
    .forEach((el) => el.classList.remove("touch-on", "button-on"));
  for (let i = 0; i < 34; i++) {
    text("sensor-intensity-" + i, "—");
    text("delta-" + i, "—");
    $("strength-" + i).value = 0;
  }
  document
    .querySelectorAll(".function-key")
    .forEach((el) => el.classList.remove("on"));
  text(
    "stat-link",
    connectedBackend === "prime" ? "由 ArcDeck IO 读取" : "已断开",
  );
}
function choosePage(name) {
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
      settings: "设置",
      update: "固件与更新",
      wave: "高级诊断",
    }[name],
  );
  if (name === "wave") draw();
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
function makeInlineEditor(group, index, x, y) {
  const slot = addSVG(
    "foreignObject",
    { x: x - 29, y: y + 6, width: 58, height: 28, class: "threshold-editor" },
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
    if (input.value !== "" && input.checkValidity())
      pendingInline.set(index, Number(input.value));
    else pendingInline.delete(index);
    scheduleInline();
  });
  input.addEventListener("keydown", (event) => {
    event.stopPropagation();
    if (event.key === "Enter") {
      event.preventDefault();
      if (input.value === "" || !input.checkValidity())
        toast("请输入 1～999 的整数", true);
      else flushInline();
    }
    if (event.key === "Escape") {
      event.preventDefault();
      pendingInline.delete(index);
      input.value = M.thresholdDisplay(draft.threshold[index]) || "";
      input.blur();
    }
  });
  input.addEventListener("blur", () => {
    if (!connected || !draft) return;
    if (input.value === "" || !input.checkValidity()) {
      pendingInline.delete(index);
      input.value = M.thresholdDisplay(draft.threshold[index]) || "";
      toast("请输入 1～999 的整数", true);
    }
    scheduleInline();
  });
}
function scheduleInline(delay = 400) {
  clearTimeout(inlineTimer);
  if (pendingInline.size && connected)
    inlineTimer = setTimeout(flushInline, delay);
}
async function flushInline() {
  clearTimeout(inlineTimer);
  if (!connected || !pendingInline.size) return;
  if (busy) {
    scheduleInline(100);
    return;
  }
  const edits = new Map(pendingInline),
    epoch = editEpoch;
  let applied = false;
  await run(async () => {
    const next = structuredClone(config);
    for (const [index, display] of edits)
      next.threshold[index] = M.thresholdRaw(display);
    try {
      const actual = await api.call("action", "apply", next);
      if (epoch !== editEpoch) return;
      config = structuredClone(actual);
      applied = true;
      for (const [index] of edits)
        draft.threshold[index] = actual.threshold[index];
      toast("灵敏度已生效；保存到设备后断电保留。");
    } finally {
      if (epoch === editEpoch) {
        for (const [index, display] of edits)
          if (pendingInline.get(index) === display) {
            pendingInline.delete(index);
            $("zone-threshold-" + index).value =
              M.thresholdDisplay(draft.threshold[index]) || "";
          }
        renderThresholds();
      }
    }
  });
  scheduleInline();
  return applied;
}
function makeUI() {
  const svg = $("topology");
  svg.setAttribute("viewBox", window.CurvaTopology.viewBox);
  svg.addEventListener("click", (event) => {
    if (event.target.closest(".zone-threshold")) return;
    const matrix = svg.getScreenCTM();
    if (!matrix) return;
    const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(
      matrix.inverse(),
    );
    // Resolve the filled contour, including clicks away from the text labels.
    const zone = [...svg.querySelectorAll("path.zone")].find((path) =>
      path.isPointInFill(point),
    );
    if (zone) selectTouch(Number(zone.parentElement.dataset.index));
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
  for (const r of window.CurvaTopology.regions) {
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
    if (i < 8)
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
    addSVG("text", { x, y: y - 5, class: "sensor-name" }, g).textContent =
      r.name;
    makeInlineEditor(g, i, x, y);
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
        selectTouch(i);
      }
    });
  }
  for (let i = 0; i < 6; i++) {
    const tile = document.createElement("div");
    tile.className = "function-key absent";
    tile.id = "function-" + i;
    const label = document.createElement("span");
    label.textContent = "功能 " + (i + 1);
    const button = document.createElement("button");
    button.className = "key-bind";
    button.id = "bind-" + i;
    button.textContent = "—";
    button.disabled = true;
    button.title = "监听键盘，修改此功能键";
    button.addEventListener("click", () => {
      if (!connected || busy) return;
      listening = i;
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
    const cells = [check, names[i], mapping, threshold, "—"];
    cells.forEach((v, k) => {
      const td = document.createElement("td");
      if (k === 1) {
        td.className = "logical-zone";
        const dot = document.createElement("span");
        dot.className = "zone-dot";
        dot.dataset.group = names[i][0];
        dot.setAttribute("aria-hidden", "true");
        td.append(dot, document.createTextNode(v));
      } else if (typeof v === "string") td.textContent = v;
      else td.append(v);
      if (k === 4) {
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
}
function renderMapping() {
  if (!draft) return;
  for (let i = 0; i < 34; i++) $("map-" + i).value = draft.map[i];
}
function renderThresholds() {
  if (!draft) return;
  for (let i = 0; i < 34; i++) {
    const d = M.thresholdDisplay(draft.threshold[i]);
    $("threshold-" + i).value = d || "";
    $("threshold-" + i).placeholder = d ? "" : "停用";
    text("sensor-value-" + i, d || "停用");
    const editor = $("zone-threshold-" + i);
    if (!pendingInline.has(i) && document.activeElement !== editor)
      editor.value = d || "";
  }
}
function renderFunctionKeys() {
  const mask = activeMask(),
    fresh = connected && received && Date.now() - received < 500;
  for (let i = 0; i < 6; i++) {
    const tile = $("function-" + i);
    tile.classList.toggle("absent", !(mask & (1 << (i + 8))));
    tile.classList.toggle("on", !!(fresh && last.buttons & (1 << (i + 8))));
    tile.classList.toggle("listening", listening === i);
    text(
      "bind-" + i,
      listening === i ? "请按键…" : draft ? M.keyName(draft.key[i + 8]) : "—",
    );
  }
}
function renderPresence() {
  const mask = activeMask();
  text(
    "stat-inputs",
    connected
      ? M.countBits(mask & 255) +
          " 个按键 / " +
          M.countBits(mask >> 8) +
          " 个功能键"
      : "待识别",
  );
  text(
    "presence-hint",
    !connected
      ? "连接后识别"
      : prefs.presenceMode === "manual"
        ? "手动指定"
        : reportedPresence === null
          ? "首次按下后识别"
          : "设备报告的连接状态",
  );
  for (let i = 0; i < 8; i++) {
    $("button-divider-" + i).toggleAttribute(
      "hidden",
      !(connected && mask & (1 << i)),
    );
  }
  renderFunctionKeys();
}
function refreshSelection() {
  document.querySelectorAll(".sensor").forEach((el, i) => {
    const touch = touchSelection === i,
      checked = selected.has(i);
    el.classList.toggle("selected", touch);
    el.setAttribute("aria-pressed", String(touch));
    $("select-" + i).checked = checked;
    $("row-" + i).classList.toggle("selected", checked);
  });
  text(
    "selection-label",
    touchSelection === null ? "未选择分区" : names[touchSelection],
  );
  text("table-selection-count", "已选 " + selected.size + " 个分区");
  controls();
}
function toggleSelection(i) {
  if (selected.has(i)) selected.delete(i);
  else selected.add(i);
  refreshSelection();
}
function selectTouch(i) {
  if (touchSelection !== i) document.activeElement?.blur();
  touchSelection = i;
  refreshSelection();
  if (connected && page === "overview") {
    const editor = $("zone-threshold-" + i);
    editor.focus({ preventScroll: true });
    editor.select();
  }
}
function fill(c) {
  clearTimeout(inlineTimer);
  pendingInline.clear();
  document.activeElement?.blur();
  config = structuredClone(c);
  draft = structuredClone(c);
  $("role").value = c.role;
  renderComTargets();
  $("psoc-format").value = c.psocFormat;
  renderMapping();
  renderThresholds();
  renderFunctionKeys();
  refreshSelection();
}
function onConnection(s) {
  clearTimeout(inlineTimer);
  pendingInline.clear();
  editEpoch++;
  connected = s.connected;
  connectPath = s.path || "";
  connectedBackend = connected ? s.backend || "psoc" : null;
  comEpoch++;
  psocLinkReady = false;
  $("psoc-link-controls").hidden =
    !connected || s.info?.psocLink !== 1 || connectedBackend === "prime";
  if (!$("psoc-link-controls").hidden) {
    text(
      "firmware-capabilities",
      (s.info.touchModel === 161 ? "触摸：v1.6.1 判定" : "触摸：当前固件") +
        (s.info.ioHid === 1 ? " · 游戏 IO：HID 接口" : ""),
    );
    const epoch = comEpoch;
    api
      .call("action", "psoc-link-read")
      .then((value) => {
        if (connected && epoch === comEpoch && value.supported) {
          $("psoc-baud").value = value.baud;
          psocLinkReady = true;
          controls();
        }
      })
      .catch((error) => {
        if (connected && epoch === comEpoch) toast(error.message, true);
      });
  }
  lightingStatus = connected
    ? { supported: s.info.lightingPolicy === 1 }
    : null;
  currentCom = null;
  sim = !!s.sim;
  reportedPresence =
    connected && Number.isInteger(s.info.inputPresenceMask)
      ? s.info.inputPresenceMask
      : null;
  observedPresence = 0;
  received = 0;
  last = null;
  rows = [];
  listening = null;
  selected.clear();
  touchSelection = null;
  $("connection").className = connected ? "connected" : "";
  text("connection", connected ? "已连接" : "未连接");
  if (connected) {
    fill(s.config);
    text(
      "device-detail",
      s.info.serial + " · " + s.info.version + " · " + s.info.bootRole + "P",
    );
    text("current-version", s.info.version);
    text("footer-message", "设备已连接");
  } else {
    text("device-detail", "连接设备。");
    text("current-version", "未连接");
    text("footer-message", "等待连接");
    clearLive();
    text("diagnostics", "设备已断开");
  }
  renderComTargets();
  refreshSelection();
  renderPresence();
  renderLightingNote();
  renderDeck();
  controls();
  if (connected && !sim) refreshCurrentCom().catch(() => {});
}
function renderComTargets() {
  const role = currentCom?.role || config?.role;
  text("com-role", connected ? role + "P" : "待连接");
  for (const [kind, id] of [
    ["touch", "com-touch"],
    ["lighting", "com-lighting"],
    ["management", "com-management"],
  ])
    text(id, currentCom?.current[kind] || "—");
}
async function refreshCurrentCom() {
  const epoch = comEpoch;
  const serial = $("device-detail").textContent;
  const value = await api.call("com-current");
  if (
    connected &&
    epoch === comEpoch &&
    serial === $("device-detail").textContent
  ) {
    currentCom = value;
    renderComTargets();
  }
}
function showComStatus(state) {
  text("com-progress", state.message || "正在适配…");
  $("com-progress").classList.toggle("error", state.ok === false);
  const plan = state.plan;
  if (plan) {
    $("com-details").hidden = false;
    const lines = [
      `${plan.role}P：触摸 ${plan.touch} / 灯光 ${plan.lighting} / 管理 ${plan.management}`,
    ];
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
function render(s) {
  if (!config) return;
  const prime = connectedBackend === "prime";
  const fresh =
    connected && !prime && Date.now() - received < 500 && s.psocOnline;
  observedPresence |= s.buttons;
  text("stat-link", prime ? "由 ArcDeck IO 读取" : fresh ? "已连接" : "已断开");
  text("stat-frames", s.frames);
  text("stat-errors", s.errors + " / " + s.overflow);
  const mask = activeMask();
  document.querySelectorAll(".sensor").forEach((el, i) => {
    el.classList.toggle("touch-on", fresh && s.active[i]);
    el.classList.toggle(
      "button-on",
      connected &&
        Date.now() - received < 500 &&
        i < 8 &&
        !!(mask & (1 << i)) &&
        !!(s.buttons & (1 << i)),
    );
    const source = config.map[i],
      value = M.intensity(s.raw[source], s.baseline[source]);
    text("sensor-intensity-" + i, fresh ? value : "—");
    text("delta-" + i, fresh ? value : "—");
    $("strength-" + i).value = fresh ? value : 0;
  });
  renderPresence();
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
      (s.dirty ? "RAM 参数未保存" : "已保存 / 默认值"),
  );
  text(
    "config-status",
    s.dirty
      ? "设备中有未保存参数，保存后断电保留。"
      : "参数已保存或正在使用默认值。",
  );
}
function snapshot(s) {
  if (!connected) return;
  received = Date.now();
  last = s;
  render(s);
  renderDeck();
  if (!paused && connectedBackend !== "prime") {
    if (rows.length === 3000) rows.shift();
    rows.push([s.uptime, ...s.raw, ...s.baseline]);
    text("capture-count", rows.length + " / 3000 帧");
  }
  if (page === "wave") draw();
}
function ensureInput(id) {
  const el = $(id);
  if (el.value === "" || !el.checkValidity())
    throw Error("请输入 1～999 的整数");
  return Number(el.value);
}
async function applyThresholds(indices, display) {
  if (!indices.length) throw Error("请先选择至少一个分区");
  const raw = M.thresholdRaw(display),
    next = structuredClone(config);
  indices.forEach((i) => (next.threshold[i] = raw));
  const actual = await api.call("action", "apply", next);
  config = structuredClone(actual);
  indices.forEach((i) => (draft.threshold[i] = actual.threshold[i]));
  renderThresholds();
  refreshSelection();
  toast("已应用到 " + indices.length + " 个分区；保存后断电保留。");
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
    lightIdleMinutes: Number($("light-timeout").value),
    lightIdleMode: $("light-keep-on").checked ? selectedEffect : "sleep",
    lightingConfigured: prefs.lightingConfigured,
  });
}
function renderLightChoices() {
  const keep = $("light-keep-on").checked;
  $("light-timeout").disabled = keep;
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
  colorPointer = null;
function setPickerColor(color, preserveHsv = false) {
  if (!preserveHsv) pickerHsv = C.fromHex(color, pickerHsv.h);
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
function usePickerColor(color) {
  if (!/^#[0-9a-f]{6}$/i.test(color)) {
    text("color-error", "请输入 #RRGGBB 格式的颜色");
    return;
  }
  $("light-color").value = color.toLowerCase();
  renderLightChoices();
  $("color-picker").close();
}
$("open-color").addEventListener("click", () => {
  setPickerColor($("light-color").value);
  $("color-picker").querySelector("details").open = false;
  $("color-picker").showModal();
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
  b.style.backgroundColor = color;
  b.setAttribute("aria-label", color);
  b.addEventListener("click", () => usePickerColor(color));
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
$("color-picker").addEventListener("click", (e) => {
  if (e.target === $("color-picker")) {
    const r = e.target.getBoundingClientRect();
    if (
      e.clientX < r.left ||
      e.clientX > r.right ||
      e.clientY < r.top ||
      e.clientY > r.bottom
    )
      e.target.close();
  }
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
  ctx.font = '13px "DM Mono"';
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
  for (let i = 0; i <= 4; i++) {
    const y = 20 + (i * (h - 50)) / 4;
    ctx.strokeStyle = "#eadfcc";
    ctx.beginPath();
    ctx.moveTo(65, y);
    ctx.lineTo(w - 15, y);
    ctx.stroke();
    ctx.fillStyle = "#6b6280";
    ctx.fillText(
      Math.round(high - ((high - low) * i) / 4).toString(),
      8,
      y + 4,
    );
  }
  for (const [offset, color] of [
    [35, "#218468"],
    [1, "#497fca"],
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
  ctx.fillStyle = "#6b6280";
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
  const backend = connectedBackend || board?.backend;
  const model =
    backend === "prime"
      ? "Prime Zero"
      : backend === "psoc"
        ? "Curva Zero"
        : "ArcDeck";
  text("deck-model", model);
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
    const keys = board?.offline
      ? "离线"
      : recent || (board?.live >= 0 && board.live & 1)
        ? "在线"
        : board?.live >= 0
          ? "无输入帧"
          : board || connected
            ? "已发现，未验证输入"
            : "未发现";
    const touch =
      backend === "prime"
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
  picker.replaceChildren(new Option("恢复自动识别", "auto"));
  if (!board?.declaresPrime)
    picker.add(new Option("固定此 RP2040（不绑定 PRIME）", "psoc"));
  for (const prime of inventory.primes) {
    const sameHub = board?.hub && board.hub === prime.hub;
    picker.add(
      new Option(
        `${prime.port} · PRIME${sameHub ? " · 同一 USB Hub" : ""} · ${prime.location}`,
        prime.location,
      ),
    );
  }
  if ([...picker.options].some((option) => option.value === before))
    picker.value = before;
}
async function refresh() {
  if (refreshing) return;
  refreshing = true;
  try {
    const picker = $("ports");
    const before = connectPath || picker.value;
    const identity = selectedBoard();
    inventory = await api.call("inventory");
    const ports = inventory.boards.filter((board) => board.path);
    picker.replaceChildren(
      new Option(ports.length ? "选择管理接口" : "未发现 RP2040 管理接口", ""),
    );
    for (const port of ports) picker.add(new Option(port.label, port.path));
    const same = identity?.serial
      ? ports.filter(
          (port) =>
            port.serial === identity.serial && port.role === identity.role,
        )
      : ports.filter((port) => port.path === before);
    if (same.length === 1) picker.value = same[0].path;
    else if (!identity?.serial) {
      const eligible = ports.filter((port) => port.selected === true);
      if (
        eligible.length === 1 ||
        (inventory.unavailable && ports.length === 1)
      )
        picker.value = (eligible[0] || ports[0]).path;
    }
    lastBoard = ports.find((port) => port.path === picker.value) || lastBoard;
    renderBindingChoices();
    renderDeck();
    controls();
  } finally {
    refreshing = false;
  }
}
function bind(id, fn) {
  $(id).addEventListener("click", async () => {
    if (busy) return;
    if (id !== "disconnect" && pendingInline.size) {
      if (!(await flushInline())) return;
      if (pendingInline.size) return;
    }
    return run(fn);
  });
}
makeUI();
document
  .querySelectorAll("nav button")
  .forEach((btn) =>
    btn.addEventListener("click", () => choosePage(btn.dataset.page)),
  );
$("open-diagnostics").addEventListener("click", () => choosePage("wave"));
$("close-diagnostics").addEventListener("click", () => choosePage("overview"));
bind("refresh", refresh);
bind("toggle-maximize", () => api.call("toggle-maximize"));
bind("connect", async () => {
  if (!$("ports").value) throw Error("请先选择管理接口");
  await api.call("connect", $("ports").value);
});
bind("disconnect", () => api.call("disconnect"));
$("ports").addEventListener("change", () => {
  lastBoard =
    inventory.boards.find(
      (board) => board.path && board.path === $("ports").value,
    ) || null;
  renderBindingChoices();
  renderDeck();
  controls();
});
bind("bind-board", async () => {
  if (await api.call("bind-board", $("ports").value, $("deck-binding").value)) {
    toast("游戏绑定已保存；重启游戏生效。");
    await refresh();
  }
});
bind("adapt-com", async () => {
  if (pendingInline.size) throw Error("请等待灵敏度修改完成后再适配端口");
  if (Number($("role").value) !== config.role)
    throw Error("1P／2P 还有未应用的编辑，请先应用参数、保存并复位设备");
  $("com-restart").hidden = true;
  $("com-details").hidden = true;
  text("com-log", "");
  showComStatus({ message: "正在读取设备角色并检查端口…" });
  try {
    const preview = await api.call("com-preview");
    currentCom = { role: preview.plan.role, current: preview.current };
    renderComTargets();
    if (!(await confirmCom(preview))) {
      showComStatus({ message: "已取消，端口未修改。" });
      return;
    }
    const result = await api.call("com-apply", preview.token);
    showComStatus(result);
    toast(
      result.ok ? result.message : result.error || result.message,
      !result.ok,
    );
    await refresh();
    await refreshCurrentCom();
  } catch (e) {
    showComStatus({ ok: false, message: e.message });
    throw e;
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
  ]) {
    const row = document.createElement("div");
    row.className = "com-change-row";
    for (const value of [
      label,
      preview.current[kind],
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
  dialog.showModal();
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
bind("calibrate", async () => {
  await api.call("action", "calibrate");
  toast("全局基线已重新采集，请保持面板无接触。");
});
bind("apply-psoc-baud", async () => {
  const value = await api.call(
    "action",
    "psoc-link-apply",
    Number($("psoc-baud").value),
  );
  $("psoc-baud").value = value.baud;
  toast("触摸接收速率已应用并保存，请检查采集状态。");
});
$("clear-selection").addEventListener("click", () => {
  document.activeElement?.blur();
  touchSelection = null;
  refreshSelection();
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
bind("read-config", async () => {
  fill(await api.call("action", "read"));
  toast("参数已读取");
});
bind("apply-config", async () => {
  fill(await api.call("action", "apply", currentDraft()));
  toast("参数已应用并读回核对；保存后断电保留。");
});
bind("save-config", async () => {
  const c = currentDraft(),
    actual = await api.call("action", "read");
  if (
    !Object.keys(c).every(
      (k) => JSON.stringify(c[k]) === JSON.stringify(actual[k]),
    )
  )
    throw Error("还有未应用的编辑，请先应用参数");
  await api.call("action", "save");
  toast("设备参数已保存");
});
bind("export-config", async () => {
  if (
    await api.call(
      "export-config",
      currentDraft(),
      fileMetadata,
      $("config-format").value,
    )
  )
    toast("配置已导出");
});
bind("import-config", async () => {
  const imported = await api.call("import-config", currentDraft());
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
    const index = listening;
    listening = null;
    run(async () => {
      const next = structuredClone(config);
      next.key[8 + index] = usage;
      const actual = await api.call("action", "apply", next);
      config = structuredClone(actual);
      draft.key[8 + index] = actual.key[8 + index];
      renderFunctionKeys();
      toast(
        "功能 " +
          (index + 1) +
          " 已绑定 " +
          M.keyName(usage) +
          "；保存后断电保留。",
      );
    });
  },
  true,
);
$("presence-mode").addEventListener(
  "change",
  () => ($("presence-inputs").hidden = $("presence-mode").value !== "manual"),
);
$("light-brightness").addEventListener("input", () =>
  text("brightness-value", $("light-brightness").value + "%"),
);
bind("save-preferences", async () => {
  prefs = await api.call("save-preferences", collectPreferences());
  showPreferences();
  renderPresence();
  renderLightingNote();
  toast("软件设置已保存");
});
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
bind("choose-firmware", async () => {
  const image = await api.call("choose-firmware");
  if (image) {
    imageReady = true;
    text("target-version", image.version);
    $("firmware-detail").hidden = false;
    text(
      "firmware-detail",
      image.name +
        "\n" +
        image.bytes +
        " 字节\nSHA-256 " +
        image.sha256 +
        "\n校验通过，尚未写入。",
    );
    toast("固件校验通过");
  }
});
bind("enter-boot", async () => {
  await api.call("enter-boot");
  toast("等待 BOOTSEL 启动盘出现");
});
bind("install-firmware", async () => {
  const result = await api.call("install-firmware");
  if (result) toast(result.message);
});
api.on("connection", onConnection);
api.on("snapshot", snapshot);
api.on("fault", (message) => toast(message, true));
api.on("update-result", (result) => toast(result.message, !result.ok));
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
});
setInterval(() => {
  if (connected && received && Date.now() - received > 500) clearLive();
}, 250);
setInterval(() => {
  if (
    !busy &&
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
  comAvailable = (await api.call("com-capabilities")).available;
  prefs = await api.call("load-preferences");
  showPreferences();
  await refresh();
});
