"use strict";
const {
  app,
  BrowserWindow,
  ipcMain,
  dialog,
  screen,
  Menu,
} = require("electron");
const {
  portraitZoom,
  cabinetGeometry,
  displaySignature,
  matchCabinetDisplay,
  resolveWindowShell,
} = require("./display-layout.cjs");
const fs = require("node:fs/promises");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { Device } = require("./device.cjs");
const { Discovery } = require("./discovery.cjs");
const { validateConfig } = require("./protocol.cjs");
const { parseConfigFile, serializeConfigFile } = require("./config-file.cjs");
const {
  validateUF2,
  installToBootsel,
  BOARD_NAMES,
  KIND_NAMES,
} = require("./uf2.cjs");
const { UF2_KIND } = require("./capabilities.js");
const { preferences, validatePreferences } = require("./ui-model.js");
const {
  ComPorts,
  adaptDevice,
  prepareDevice,
  currentPorts,
} = require("./com-ports.cjs");
const { randomUUID } = require("node:crypto");
let reviewedCom = null;
let pendingLighting = null,
  syncingLighting = false;
let lastLightingRetry = 0;
let queuedLighting = null;
let cabinetMode = { enabled: false, display: null };
async function storedPreferences(forUpdate = false) {
  try {
    const value = JSON.parse(
      await fs.readFile(
        path.join(app.getPath("userData"), "preferences.json"),
        "utf8",
      ),
    );
    return validatePreferences({
      ...value,
      lightingConfigured: value.lightingConfigured ?? true,
    });
  } catch (error) {
    // Never replace unreadable lighting preferences during a window-only edit.
    if (forUpdate && error.code !== "ENOENT") throw error;
    return preferences();
  }
}
async function syncLighting(value) {
  if (!device.transport || comAdapting) return;
  if (syncingLighting) {
    queuedLighting = value;
    return;
  }
  syncingLighting = true;
  const serial = device.info?.serial;
  try {
    const state = value?.lightingConfigured
      ? await device.action("lighting-apply", value)
      : await device.action("lighting-read");
    if (device.info?.serial !== serial) return;
    pendingLighting = state.supported && state.saved === false ? value : null;
    send("lighting-status", state);
  } catch (e) {
    if (device.info?.serial !== serial) return;
    pendingLighting = null;
    send("lighting-status", {
      supported: device.info?.lightingPolicy === 1,
      error: e.message,
    });
  } finally {
    syncingLighting = false;
    if (queuedLighting) {
      const next = queuedLighting;
      queuedLighting = null;
      await syncLighting(next);
    }
  }
}
const discovery = new Discovery({
  helper: app.isPackaged
    ? path.join(process.resourcesPath, "ArcDeckDiscover.exe")
    : path.join(__dirname, "../native/bin/ArcDeckDiscover.exe"),
  directory: path.join(
    process.env.LOCALAPPDATA || app.getPath("appData"),
    "ArcDeck",
  ),
});
const device = new Device(discovery);
let comAdapting = false;
if (process.argv.includes("--smoke-test"))
  app.setPath(
    "userData",
    path.join(app.getPath("temp"), "arcdeck-studio-smoke-" + process.pid),
  );
let win,
  image = null,
  expectedUpdate = null;
// Same window as io/firmware_image.hpp bootsel_record_window: a BOOTSEL record
// whose UF2 was never copied stops describing whatever is plugged in later.
const BOOTSEL_RECORD_MS = 60000;
function bootselRecord() {
  if (
    expectedUpdate &&
    !expectedUpdate.copied &&
    !(Date.now() - expectedUpdate.enteredAt <= BOOTSEL_RECORD_MS)
  )
    expectedUpdate = null;
  return expectedUpdate;
}
// Fire-and-forget pushes to the renderer; the window may already be gone.
function send(channel, ...args) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, ...args);
}
function resyncLighting() {
  storedPreferences()
    .then((value) => syncLighting(value))
    .catch(() => {});
}
const page = path.join(__dirname, "index.html");
function sender(event) {
  if (
    !win ||
    event.sender !== win.webContents ||
    event.senderFrame?.url !== pathToFileURL(page).href
  )
    throw Error("无效请求来源");
}
function handle(name, fn) {
  ipcMain.handle(name, async (event, ...args) => {
    sender(event);
    if (
      comAdapting &&
      !["load-preferences", "com-capabilities", "com-current"].includes(name)
    )
      throw Error("COM 口适配进行中，请等待完成");
    return fn(...args);
  });
}
for (const event of ["snapshot", "connection", "fault"])
  device.on(event, (data) => send(event, data));
device.on("connection", (state) => {
  pendingLighting = null;
  if (state.connected) resyncLighting();
  if (state.connected && !state.sim && expectedUpdate) {
    const update = expectedUpdate;
    // A record whose UF2 was never copied (aborted flash) only described
    // that BOOTSEL session: any real reconnect retires it without a verdict.
    if (!update.copied) {
      expectedUpdate = null;
      return;
    }
    const ok =
      state.info?.serial === update.serial &&
      state.info?.version === update.version;
    send("update-result", {
      ok,
      message: ok
        ? "重新连接成功，设备序列号和固件版本已核对"
        : "连接设备与更新目标不一致；请核对序列号和版本",
    });
    // The verdict is final once the flashed board itself is back; another
    // board connecting first leaves the record waiting for the real target.
    if (ok || state.info?.serial === update.serial) expectedUpdate = null;
  }
});
device.on("snapshot", (state) => {
  if (
    pendingLighting &&
    !state.game &&
    !state.buttons &&
    !comAdapting &&
    Date.now() - lastLightingRetry > 1000
  ) {
    lastLightingRetry = Date.now();
    syncLighting(pendingLighting).catch(() => {});
  }
});
handle("ports", () => device.ports());
handle("inventory", () => device.inventory());
handle("bind-board", async (port, target) => {
  if (device.transport) throw Error("请先断开 Studio 的管理连接");
  if (typeof port !== "string" || typeof target !== "string")
    throw Error("无效的 ArcDeck 绑定");
  const board = (await device.inventory()).boards.find(
    (entry) => entry.path === port,
  );
  if (!board) throw Error("RP2040 已变化，请刷新后重试");
  const prime = await discovery.verifyBinding(board, target);
  const detail = prime
    ? `PRIME ${prime.port}\n${prime.location}\n${board.hub && board.hub === prime.hub ? "与 RP2040 位于同一非根 USB Hub。请确认这是套装内的实际接线。" : "未确认同一内置 Hub；只有确认接线属于同一套装时才继续。"}`
    : target === "auto"
      ? "删除此角色的手动绑定，恢复自动识别。"
      : "固定此角色的 RP2040，不绑定 PRIME。";
  const result = await dialog.showMessageBox(win, {
    type: "question",
    title: "确认 ArcDeck 游戏绑定",
    message: `${board.role}P · RP2040 ${board.serial}`,
    detail: `${detail}\n保存后重新启动游戏生效。不会写入任一设备。`,
    buttons: ["取消", "确认绑定"],
    defaultId: 0,
    cancelId: 0,
  });
  if (result.response !== 1) return false;
  if (device.transport) throw Error("管理连接已变化，请重试");
  await discovery.bind(board, target);
  return true;
});
handle("migrate-binding", async (request) => {
  if (device.transport) throw Error("请先断开 Studio 的管理连接");
  const { serial, from, to, check } = request || {};
  // check=true: the dual-1P wizard's read-only preflight
  // (io/studio_backend.cpp migrate) — never touches p1.ini / p2.ini.
  if (check === true) return discovery.checkMigration(serial, from, to);
  return discovery.migrateRole(serial, from, to);
});
handle("connect", (p) => {
  if (p === "SIMULATOR" && !process.argv.includes("--smoke-test"))
    throw Error("端口无效");
  if (typeof p !== "string" || p.length > 200) throw Error("端口无效");
  return device.connect(p);
});
handle("disconnect", () => device.disconnect());
handle("toggle-maximize", () => {
  if (win.isMaximized()) win.unmaximize();
  else win.maximize();
  return win.isMaximized();
});
handle("action", (name, arg) => device.action(name, arg));
handle("com-capabilities", () => ({
  available: process.platform === "win32" && process.arch === "x64",
}));
function comBackend() {
  const helper = app.isPackaged
    ? path.join(process.resourcesPath, "ArcDeckPortHelper.exe")
    : path.join(__dirname, "../native/bin/ArcDeckPortHelper.exe");
  return new ComPorts(
    helper,
    path.join(app.getPath("userData"), "com-port-backups"),
  );
}
handle("com-current", async () => {
  if (!device.transport || device.sim || !device.info) return null;
  const info = { ...device.info },
    port = device.transport.path;
  const nfcStatus = await device
    .action("nfc-status")
    .catch(() => ({ supported: false }));
  const fwNfcReady = Boolean(
    nfcStatus?.supported && nfcStatus.module === "ready",
  );
  const current = currentPorts(await comBackend().inventory(), info, port, {
    fwNfcReady,
  });
  const nfcReady = Boolean(fwNfcReady && current.nfc);
  return { current, serial: info.serial, role: info.bootRole, nfcReady };
});
handle("com-preview", async () => {
  if (process.argv.includes("--smoke-test"))
    throw Error("自动检查不执行系统端口改号");
  if (device.backend !== "curva")
    throw Error("Prime 端口改号需要 WebView2 版 ArcDeck Studio");
  const prepared = await prepareDevice({ device, backend: comBackend() });
  const token = randomUUID();
  reviewedCom = { token, prepared, expires: Date.now() + 120000 };
  return { token, plan: prepared.plan, current: prepared.current };
});
handle("com-apply", async (token) => {
  if (process.platform !== "win32" || process.arch !== "x64")
    throw Error("COM 适配仅支持 Windows x64");
  if (process.argv.includes("--smoke-test"))
    throw Error("自动检查不执行系统端口改号");
  if (device.backend !== "curva")
    throw Error("Prime 端口改号需要 WebView2 版 ArcDeck Studio");
  const reviewed = reviewedCom;
  reviewedCom = null;
  if (!reviewed || token !== reviewed.token || Date.now() > reviewed.expires)
    throw Error("确认方案已过期，请重新应用");
  comAdapting = true;
  try {
    const backend = comBackend();
    return await adaptDevice({
      device,
      backend,
      prepared: reviewed.prepared,
      emit: (state) => send("com-status", state),
    });
  } finally {
    comAdapting = false;
    if (device.transport) resyncLighting();
  }
});
handle("load-preferences", async () => {
  return storedPreferences();
});
handle("save-preferences", async (value) => {
  value = validatePreferences(value);
  const clean = Object.fromEntries(
    Object.keys(preferences()).map((k) => [k, value[k]]),
  );
  clean.lightingConfigured = true;
  await writePreferences(clean);
  await syncLighting(clean);
  return clean;
});
// Saves are serialized and each uses its own temp file, so two overlapping
// saves can neither interleave bytes nor rename each other's half-written file.
let preferenceWrites = Promise.resolve();
function writePreferences(clean, nextMode) {
  const task = preferenceWrites.then(async () => {
    // Merge inside the queue so either kind of save sees the preceding write.
    const value = {
      ...(clean ?? (await storedPreferences(true))),
      cabinetMode: nextMode ?? cabinetMode,
    };
    const dir = app.getPath("userData");
    await fs.mkdir(dir, { recursive: true });
    const tmp = path.join(dir, `preferences.${randomUUID()}.tmp`);
    try {
      await fs.writeFile(tmp, JSON.stringify(value, null, 2), {
        encoding: "utf8",
        flag: "wx",
      });
      await fs.rename(tmp, path.join(dir, "preferences.json"));
      cabinetMode = value.cabinetMode;
    } finally {
      await fs.rm(tmp, { force: true }).catch(() => {});
    }
  });
  preferenceWrites = task.catch(() => {});
  return task;
}
const EXPORT_NAMES = {
  ini: "arcdeck-curva.ini",
  "legacy-ini": "arcdeck-curva-legacy.ini",
  json: "arcdeck-curva.json",
  "prime-json": "arcdeck-prime.json",
  "keys-json": "arcdeck-prime-keys.json",
};
handle("export-config", async (config, metadata, format = "ini") => {
  if (!device.backend) throw Error("请先连接设备");
  const content = serializeConfigFile(config, metadata, format, device.backend);
  const extension = format.endsWith("ini") ? "ini" : "json";
  const result = await dialog.showSaveDialog(win, {
    defaultPath: EXPORT_NAMES[format],
    filters: [{ name: "ArcDeck 配置", extensions: [extension] }],
  });
  if (result.canceled) return false;
  await fs.writeFile(result.filePath, content, "utf8");
  return true;
});
handle("import-config", async (base) => {
  if (!device.backend) throw Error("请先连接设备");
  validateConfig(base);
  const curva = device.backend === "curva";
  const result = await dialog.showOpenDialog(win, {
    properties: ["openFile"],
    filters: [
      {
        name: "ArcDeck 配置",
        extensions: curva ? ["ini", "json"] : ["json"],
      },
    ],
  });
  if (result.canceled) return null;
  if ((await fs.stat(result.filePaths[0])).size > 32768)
    throw Error("配置文件过大");
  return parseConfigFile(
    await fs.readFile(result.filePaths[0], "utf8"),
    base,
    device.backend,
  );
});
handle("export-csv", async (rows) => {
  if (
    !Array.isArray(rows) ||
    rows.length > 3000 ||
    rows.some(
      (r) =>
        !Array.isArray(r) ||
        r.length !== 69 ||
        r.some((v) => !Number.isFinite(v)),
    )
  )
    throw Error("采样数据无效");
  const result = await dialog.showSaveDialog(win, {
    defaultPath: "arcdeck-capture.csv",
    filters: [{ name: "CSV", extensions: ["csv"] }],
  });
  if (result.canceled) return false;
  const header = [
    "time_ms",
    ...Array.from({ length: 34 }, (_, i) => `raw_${i}`),
    ...Array.from({ length: 34 }, (_, i) => `baseline_${i}`),
  ];
  await fs.writeFile(
    result.filePath,
    "\uFEFF" + [header.join(","), ...rows.map((r) => r.join(","))].join("\r\n"),
    "utf8",
  );
  return true;
});
handle("choose-firmware", async () => {
  image = null;
  const result = await dialog.showOpenDialog(win, {
    properties: ["openFile"],
    filters: [{ name: "ArcDeck RP2040 UF2", extensions: ["uf2"] }],
  });
  if (result.canceled) return null;
  const file = result.filePaths[0];
  if ((await fs.stat(file)).size > 4 * 1024 * 1024) throw Error("UF2 文件过大");
  const bytes = await fs.readFile(file);
  let manifest = null;
  try {
    manifest = JSON.parse(await fs.readFile(file + ".json", "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") throw Error("同名 .uf2.json 清单无法解析");
  }
  // Identity comes from the embedded ArcDeckFwMeta; when a board is connected
  // the image must target exactly that hardware.
  const expectKind = device.backend ? UF2_KIND[device.backend] : undefined;
  if (device.backend && !expectKind) throw Error("当前硬件没有 RP2040 固件");
  const details = validateUF2(bytes, manifest, { expectKind });
  image = { bytes, details };
  return { ...details, name: path.basename(file) };
});
handle("install-firmware", async () => {
  // The image may be re-chosen while our dialogs are open: everything below
  // works on this snapshot and refuses if it was replaced mid-way.
  const selected = image;
  if (!selected) throw Error("请先选择并校验 UF2 固件");
  if (device.transport)
    throw Error("请进入 BOOTSEL 并等待设备断开后再选择启动盘");
  const crossHardware = () => {
    const record = bootselRecord();
    // Only a record whose UF2 is not copied yet gates this drive.
    const pending = record && !record.copied ? record : null;
    if (pending && pending.kind !== selected.details.targetKind)
      throw Error("所选固件与进入 BOOTSEL 的硬件不符，禁止跨硬件刷写");
    return pending;
  };
  crossHardware();
  const result = await dialog.showOpenDialog(win, {
    title: "选择 RP2040 BOOTSEL 启动盘根目录",
    properties: ["openDirectory"],
  });
  if (result.canceled) return false;
  if (image !== selected) throw Error("所选固件已变化，请重新选择并校验 UF2");
  if (device.transport)
    throw Error("请进入 BOOTSEL 并等待设备断开后再选择启动盘");
  const recorded = crossHardware();
  const root = path.resolve(result.filePaths[0]);
  if (!/^[A-Za-z]:\\$/.test(root)) throw Error("请选择启动盘根目录，例如 E:\\");
  const initialRootStat = await fs.stat(root).catch(() => null);
  // Same gate as the WebView2 host: Studio's BOOTSEL record (and CURRENT.UF2
  // if exposed) guards against cross-flashing; standard RP2040 ROM drives
  // without a BOOTSEL record ask the user to confirm the hardware model.
  const copied = await installToBootsel({
    fs,
    root,
    bytes: selected.bytes,
    targetKind: selected.details.targetKind,
    recorded: recorded?.kind || 0,
    verifyDrive: async () => {
      if (!initialRootStat) return false;
      const nowStat = await fs.stat(root).catch(() => null);
      return !!nowStat && nowStat.dev === initialRootStat.dev && nowStat.ino === initialRootStat.ino;
    },
    askModel: async () =>
      (
        await dialog.showMessageBox(win, {
          type: "question",
          buttons: ["取消", BOARD_NAMES[1], BOARD_NAMES[2]],
          defaultId: 0,
          cancelId: 0,
          title: "确认 BOOTSEL 板卡型号",
          message:
            "RP2040 ROM 启动盘不提供板载固件自识别信息（冷启动 BOOTSEL、空白板或其他固件），无法自动确认硬件。",
          detail: "请选择这块板实际的硬件；与所选 UF2 不符时不会写入。",
        })
      ).response,
    confirm: async () =>
      (
        await dialog.showMessageBox(win, {
          type: "question",
          buttons: ["取消", "写入固件"],
          defaultId: 0,
          cancelId: 0,
          title: "确认更新",
          message: `将 ${selected.details.version}（${KIND_NAMES[selected.details.targetKind]}）写入 ${root} 的 ${BOARD_NAMES[selected.details.targetKind]}`,
          detail:
            "启动盘本身不提供应用序列号。请仅连接要升级的这一块 RP2040-Zero；写入会替换它的现有固件。",
        })
      ).response === 1,
  });
  if (!copied) return false;
  // Only now does the record describe a flash whose result the next
  // reconnect should verify.
  if (recorded && expectedUpdate === recorded) recorded.copied = true;
  return {
    copied: true,
    message:
      "文件复制完成；等待设备重启并重新连接核对版本。复制成功不等于升级已确认。",
  };
});
handle("enter-boot", async () => {
  const selected = image;
  if (!selected) throw Error("请先校验固件");
  if (device.sim || !device.info) throw Error("请连接真实设备");
  if (UF2_KIND[device.backend] !== selected.details.targetKind)
    throw Error("所选固件与当前硬件不符，禁止跨硬件刷写");
  const serial = device.info.serial;
  // A new BOOTSEL session supersedes any older record; a failed BOOT command
  // must leave none behind (the cold-boot model confirmation then applies).
  expectedUpdate = null;
  await device.action("bootsel");
  expectedUpdate = {
    serial,
    version: selected.details.version,
    kind: selected.details.targetKind,
    enteredAt: Date.now(),
    copied: false,
  };
  return true;
});
app.whenReady().then(async () => {
  Menu.setApplicationMenu(null);
  const smoke = process.argv.includes("--smoke-test");
  const saved = (await storedPreferences()).cabinetMode;
  const sig = saved?.display;
  if (
    saved?.enabled === true &&
    sig?.portrait === true &&
    Number.isInteger(sig.id) &&
    sig.height > sig.width &&
    sig.width > 0
  )
    cabinetMode = { enabled: true, display: sig };
  const { workArea } = screen.getPrimaryDisplay();
  win = new BrowserWindow({
    show: !smoke,
    width: Math.min(1440, workArea.width),
    height: Math.min(1000, workArea.height),
    minWidth: Math.min(720, workArea.width),
    minHeight: Math.min(640, workArea.height),
    backgroundColor: "#FFF4E4",
    title: "ArcDeck Studio",
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      offscreen: smoke,
      backgroundThrottling: !smoke,
    },
  });
  win.on("close", (event) => {
    if (comAdapting) {
      event.preventDefault();
      send("com-status", {
        message: "COM 口适配进行中，请等待完成后关闭窗口。",
      });
    }
  });
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (e) => e.preventDefault());
  win.webContents.session.setPermissionRequestHandler((_w, _p, cb) =>
    cb(false),
  );
  const currentDisplay = () => screen.getDisplayMatching(win.getBounds());
  // Only exit fullscreen we entered ourselves. A TEST overlay may also be
  // fullscreen, independently of the user's cabinet preference.
  let activeId = null;
  let lastTargetId = null;
  const sendWindowState = () => {
    if (win.isDestroyed()) return;
    const display = currentDisplay();
    const fullScreen = win.isFullScreen();
    const maximized = win.isMaximized();
    const { shell, areaKind } = resolveWindowShell({
      display,
      isFullScreen: fullScreen,
      isMaximized: maximized,
      cabinetRequested: fullScreen && activeId === display.id,
    });
    win.webContents.send("window-state", {
      maximized,
      fullScreen,
      shell,
      portrait: display.size.height > display.size.width,
      cabinetEnabled: cabinetMode.enabled,
      cabinet: cabinetGeometry(
        display[areaKind],
        win.getContentBounds(),
        win.webContents.getZoomFactor(),
        fullScreen || maximized,
      ),
    });
  };
  const leaveCabinet = () => {
    if (activeId === null) return;
    activeId = null;
    if (win.isFullScreen()) win.setFullScreen(false);
  };
  const updateLayout = () => {
    if (win.isDestroyed()) return;
    let display = currentDisplay();
    if (
      activeId !== null &&
      (display.id !== activeId || !displaySignature(display).portrait)
    ) {
      leaveCabinet();
      display = currentDisplay();
    }
    const { width, height } = display.size;
    const zoom = portraitZoom(width, height);
    win.setMinimumSize(height > width ? 480 : 1000, 640);
    if (Math.abs(win.webContents.getZoomFactor() - zoom) > 0.001)
      win.webContents.setZoomFactor(zoom);
    sendWindowState();
  };
  const syncCabinet = (requested = false) => {
    if (win.isDestroyed()) return;
    const savedSig = cabinetMode.enabled ? cabinetMode.display : null;
    const target = matchCabinetDisplay(screen.getAllDisplays(), savedSig);
    // A metrics change on an unrelated monitor must not undo a manual move.
    const restore =
      target &&
      target.id !== activeId &&
      (requested || target.id !== lastTargetId);
    lastTargetId = target?.id ?? null;
    if (activeId !== lastTargetId) leaveCabinet();
    if (
      restore &&
      resolveWindowShell({
        display: target,
        cabinetRequested: requested,
        savedSig,
      }).shouldFullScreen
    ) {
      if (win.isMaximized()) win.unmaximize();
      // Set the normal bounds before Windows chooses the fullscreen monitor
      // and DPI. Keep the restored window inside the target work area.
      const area = target.workArea;
      win.setMinimumSize(480, 640);
      const normal = win.getBounds();
      const width = Math.min(normal.width, area.width);
      const height = Math.min(normal.height, area.height);
      win.setBounds({
        x: area.x + Math.floor((area.width - width) / 2),
        y: area.y + Math.floor((area.height - height) / 2),
        width,
        height,
      });
      if (currentDisplay().id === target.id) {
        activeId = target.id;
        win.setFullScreen(true);
      }
    }
    updateLayout();
  };
  const setCabinetMode = async (enabled) => {
    const display = displaySignature(currentDisplay());
    if (!display.portrait) return { ok: false, reason: "landscape" };
    await writePreferences(null, {
      enabled,
      display: enabled ? display : null,
    });
    syncCabinet(enabled);
    return { ok: true };
  };
  handle("enter-cabinet-mode", () => setCabinetMode(true));
  handle("exit-cabinet-mode", () => setCabinetMode(false));
  handle("toggle-cabinet-mode", () => setCabinetMode(activeId === null));
  handle("minimize-window", () => win.minimize());
  handle("close-window", () => win.close());
  win.on("maximize", sendWindowState);
  win.on("unmaximize", sendWindowState);
  win.on("enter-full-screen", updateLayout);
  win.on("leave-full-screen", () => {
    activeId = null;
    updateLayout();
  });
  if (!smoke) {
    let zoomTimer, displayTimer;
    const scheduleZoom = () => {
      clearTimeout(zoomTimer);
      zoomTimer = setTimeout(updateLayout, 200);
    };
    const scheduleDisplays = () => {
      clearTimeout(displayTimer);
      displayTimer = setTimeout(syncCabinet, 800);
    };
    const removed = (_event, display) => {
      if (display.id === lastTargetId) lastTargetId = null;
      scheduleDisplays();
    };
    win.on("move", scheduleZoom);
    win.on("resize", scheduleZoom);
    screen.on("display-added", scheduleDisplays);
    screen.on("display-removed", removed);
    screen.on("display-metrics-changed", scheduleDisplays);
    win.once("closed", () => {
      clearTimeout(zoomTimer);
      clearTimeout(displayTimer);
      screen.off("display-added", scheduleDisplays);
      screen.off("display-removed", removed);
      screen.off("display-metrics-changed", scheduleDisplays);
    });
    win.webContents.on("did-finish-load", () => syncCabinet());
  }
  win.loadFile(page);
  if (process.argv.includes("--smoke-test")) {
    win.webContents.once("did-finish-load", async () => {
      try {
        await require("./smoke.cjs").runSmoke(win, device, app.getPath("temp"));
        await device.disconnect();
        app.exit(0);
      } catch (e) {
        console.error("SMOKE FAIL", e);
        app.exit(1);
      }
    });
  }
});
app.on("window-all-closed", () => {
  device.disconnect().finally(() => app.quit());
});
app.on("before-quit", (event) => {
  if (comAdapting) event.preventDefault();
});
