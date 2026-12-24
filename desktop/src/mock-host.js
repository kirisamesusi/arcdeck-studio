// In-browser simulation host for the "mock" Transport. Lets the unchanged UI
// be reviewed for every backend without hardware:
//   index.html?transport=mock&backend=curva|prime-combo|prime-keys-only|prime-touch-only
//   &scenario=dual-1p    two boards both reporting 1P (role-switch wizard)
//   &scenario=dual-1p-2p two 1P boards plus one 2P (wizard must refuse: 2P taken)
//   &scenario=diy-hub    two Prime Keys + two PRIME Touch on one external hub
//                        (pairing guide; the player keeps touching PRIME:2)
//   &scenario=diy-hub-busy  same, but PRIME:1 cannot be opened (game holds it)
//   &scenario=bad-md5    PRIME firmware picker returns a non-whitelisted image
//   &scenario=prime-save-retry  first Flash readback differs, second succeeds
//   &scenario=prime-save-fail   all three Flash readbacks differ
//   &scenario=prime-advanced-unsupported  optional PRIME reads are rejected
//   &scenario=curva-fault  Curva ITO zero-drift fails on A4 + B5 (fault mask)
//   &scenario=curva-nobase Curva ITO boots without a trusted Flash reference
//   &scenario=curva-rebuild 11 latched zones on a replaced panel; no auto taps.
//                           hint("curva-buttons", mask) drives physical key bits.
//   &scenario=curva-old-fw Curva firmware without the P1/P2 extensions:
//                        capabilities.curvaZoneDisable false, snapshot
//                        curvaStream: null, curva-ito-status / zero-drift
//                        faultCodes: null (legacy faultZones only)
//   Two-stage boot calibration + physical isolation (cmd30 0x04 extension):
//   every Curva except curva-old-fw reports curva-ito-status.stage (0..6),
//   isolatedPhysMask (decimal string, 34-bit) and isolatedZones (logical,
//   mapped through the running map); curva-old-fw reports all three as null.
//   &scenario=curva-bootcal  boot calibration walks 1 等待空载 → 2 前段估基 →
//                        3 后段复验 → 4 全部通过 over ~4 s after start
//   &scenario=curva-isolate  boot ends in stage 5: physical channels 0 and 33
//                        isolated (D1 + B1 on the Curva Zero map; exercises
//                        the >32-bit BigInt path); a full two-stage retry
//                        keeps them isolated until hint("curva-bootcal",
//                        { isolatedPhys: [] }) "repairs" the panel
//   &scenario=curva-pause    boot ends in stage 6 (10 s global pause); one
//                        full two-stage retry recovers to stage 4
//   hint("curva-bootcal", { stage?, isolatedPhys? }) switches these live.
//   &scenario=update-conflict  manifest lists the running firmware 0.2.0
//                        twice with different SHA-256 (发布异常, never flashable)
// Curva also reports capabilities.curvaZoneDisable, snapshot.curvaStream
// (firmware 20 ms / 300 Hz windows) and curva-ito-status.faultCodes (34 × 0..4).
// Every Curva except curva-old-fw and curva-optical also models cmd1
// capability bit 6 (curva_button_presence): each snapshot carries
// buttonPresenceMask = 0x3f00 | live A1..A8 presence (default all plugged;
// hint("curva-presence", 0..255) hot-plugs). Absent keys never report a
// press. curva-optical keeps the legacy optical-lab path (field omitted).
// Every Curva except curva-old-fw also reports capabilities.curvaWeakBoost:
// curva-ito-status and curva-zero-drift carry weakMask / weakZones /
// weakBoostMask / weakBoostZones. An enabled, non-isolated zone is weak when
// its threshold is < 500 or its channel is noisy (B3 by default);
// hint("curva-weak", { noisyZones: [...] }) replaces the noisy set and the
// action curva-weak-boost { zone, enabled: null | true | false } sets the
// RAM override (kept across reconnects, like the firmware).
// Online update drill (docs/ONLINE_UPDATE_ARCHITECTURE.md §四.2 / §五.2):
//   ops update-check / studio-update-start / firmware-online-flash /
//   update-job-status work without a board (flashing needs a connected
//   RP2040), never write a device, push update-progress (download → verify →
//   flash → reconnect) + update-result, and mark every reply `drill: true`.
//   Default: no new version (history 0.1.8 / 0.1.9 / 0.2.0 for downgrades).
//   &scenario=update-available  Studio + firmware offers newer than running
//   &scenario=update-offline    update-check fails at once (DNS / network)
//   &scenario=update-slow       update-check answers after 8 s (skeleton →
//                               connecting → online)
//   &scenario=update-hang       update-check answers after 75 s (60 s local
//                               fallback first)
//   &scenario=update-verify-fail / update-reconnect-timeout  firmware fault
//   hint("update", { mode, fault, delayMs }) switches any of these live.
//   firmware-online-flash [offerId, serial, false | { resume }, policy]:
//   "saved" refuses while any section is dirty (code unsaved-changes);
//   "discard" boots back to the Flash copies; no policy = legacy RAM replay.
// Unsaved sections (cmd2 section flags; null on curva-old-fw): snapshot.dirty /
// linkDirty / lightingDirty / delayDirty / nfcLightDirty / itoDirty.
//   hint("unsaved", { main, link, lighting, delay, nfcLight }) marks sections
//   as changed before this connection; hint("device-busy", true) refuses every
//   Flash save (game running / key held), so applies stay in RAM.
// Native window close (io/studio_close.hpp): hint("close-request") = the user
// clicked X; `closeState` tells what the host window did.
// Development aid only; excluded from the release package.
(function (root) {
  "use strict";
  // Browser: globals from the page's <script> tags; Node tests: CommonJS.
  const load = (name, file) =>
    root[name] || (typeof require === "function" ? require(file) : undefined);
  const P = () => load("ArcDeckPrime", "./prime-model.js");
  const UI = () => load("ArcDeckUI", "./ui-model.js");
  const zoneNames = () =>
    load("ArcDeckTopology", "./topology.js").regions.map(({ name }) => name);
  const CONFIG_LIMIT = 32768;
  const PRIME_CONFIG = { product: "arcdeck-prime-v1", formats: ["prime-json"] };
  const CONFIG_TYPES = {
    curva: { product: "arcdeck-curva-v1", formats: ["ini", "legacy-ini", "json"] },
    "prime-combo": PRIME_CONFIG,
    "prime-touch-only": PRIME_CONFIG,
    "prime-keys-only": { product: "arcdeck-prime-keys-v1", formats: ["keys-json"] },
  };
  const KEY_FIELDS = ["key", "role", "activeHigh", "debounceMs"];
  const DEVICE_FIELDS = {
    Role: "role",
    ActiveHigh: "activeHigh",
    DebounceMs: "debounceMs",
    PsocFormat: "psocFormat",
  };
  const keyName = (i) => (i < 8 ? `Main${i + 1}` : `Function${i - 7}`);
  const inRange = (value, min, max) =>
    Number.isInteger(value) && value >= min && value <= max;
  const selectFields = (value, fields) =>
    Object.fromEntries(fields.map((key) => [key, value?.[key]]));
  function configData(value) {
    const { threshold, map, key, role, activeHigh, debounceMs, psocFormat } = value ?? {};
    const ints = (array, length, max) =>
      Array.isArray(array) && array.length === length && [...array].every((v) => inRange(v, 0, max));
    if (
      !ints(threshold, 34, 65535) || !ints(map, 34, 33) || new Set(map).size !== 34 ||
      !ints(key, 14, 221) || !inRange(role, 1, 2) || !inRange(activeHigh, 0, 16383) ||
      !inRange(debounceMs, 0, 20) || !inRange(psocFormat, 0, 1)
    )
      throw Error("配置无效：检查 34 路阈值、映射排列、按键及接口参数");
    return {
      threshold: [...threshold], map: [...map], key: [...key],
      role, activeHigh, debounceMs, psocFormat,
    };
  }
  function primePreset(value) {
    const copy = (values) => (Array.isArray(values) ? [...values] : values);
    return P().validateParams({
      thresholds: copy(value?.thresholds),
      gates: copy(value?.gates),
      gains: copy(value?.gains),
    });
  }
  function configMetadata(latency) {
    const { touch, button } = latency ?? { touch: 0, button: 0 };
    if (!inRange(touch, 0, 9) || !inRange(button, 0, 9))
      throw Error("旧版延迟字段应为 0～9 的整数");
    return { latency: { touch, button } };
  }
  // The browser cannot load config-file.cjs. Use the WebView2 file schema
  // from studio_config.cpp and share the UI's threshold and PRIME validators.
  function serializeConfig(value, metadata, format, type) {
    if (!type.formats.includes(format)) throw Error("配置文件格式与当前硬件不匹配");
    const doc = { schema: 1, product: type.product };
    if (format === "prime-json")
      return JSON.stringify({ ...doc, prime: primePreset(value) }) + "\n";
    const config = configData(value);
    if (format === "keys-json")
      return JSON.stringify({ ...doc, keys: selectFields(config, KEY_FIELDS) }) + "\n";
    const legacy = configMetadata(metadata?.latency);
    if (format === "json") return JSON.stringify({ ...doc, config, legacy }) + "\n";

    const full = format === "ini";
    if (!full && config.threshold.includes(65535)) throw Error("旧版 INI 无法保存停用分区");
    const names = zoneNames();
    const { thresholdDisplay } = UI();
    const lines = [
      "[Curva Settings]", `Version=${full ? "1" : "v0.8b"}`, "",
      "[Thresholds]",
      ...names.map((name, i) => `${name}=${thresholdDisplay(config.threshold[i])}`), "",
      "[TouchSheet]",
      ...names.map((_, channel) => `Channel${channel}=${names[config.map.indexOf(channel)]}`), "",
      "[Latency]", `TouchLatency=${legacy.latency.touch}`, `ButtonLatency=${legacy.latency.button}`,
    ];
    if (full)
      lines.push(
        "", "[ArcDeck Studio]", "Schema=1", `Product=${type.product}`,
        "", "[RawThresholds]", ...names.map((name, i) => `${name}=${config.threshold[i]}`),
        "", "[Device]", ...Object.entries(DEVICE_FIELDS).map(([k, field]) => `${k}=${config[field]}`),
        "", "[Keys]", ...config.key.map((v, i) => `${keyName(i)}=${v}`),
      );
    return lines.join("\r\n") + "\r\n";
  }
  function iniSections(text) {
    const sections = new Map();
    let entries;
    for (const source of text.split("\n")) {
      const line = source.trim();
      if (!line || /^[;#]/.test(line)) continue;
      const section = /^\[([^\]]+)\]$/.exec(line);
      if (section) {
        const name = section[1].trim().toLowerCase();
        if (!name || sections.has(name)) throw Error("INI 包含无效或重复分组");
        entries = new Map();
        sections.set(name, entries);
      } else {
        const split = line.indexOf("=");
        const key = line.slice(0, split).trim().toLowerCase();
        if (!entries || split < 1 || entries.has(key)) throw Error("INI 包含无效或重复字段");
        entries.set(key, line.slice(split + 1).trim());
      }
    }
    return sections;
  }
  function iniInteger(section, key) {
    const text = section?.get(key.toLowerCase());
    const value = Number(text);
    if (!/^\d+$/.test(text ?? "") || !Number.isSafeInteger(value)) throw Error(`INI 字段无效 ${key}`);
    return value;
  }
  function parseCurvaIni(text, base, product) {
    const sections = iniSections(text);
    const extension = sections.get("arcdeck studio"), thresholds = sections.get("thresholds"),
      sheet = sections.get("touchsheet"), raw = sections.get("rawthresholds"),
      keys = sections.get("keys"), device = sections.get("device"), latency = sections.get("latency");
    if (extension && (extension.get("product") !== product || iniInteger(extension, "Schema") !== 1))
      throw Error("INI 型号或版本不匹配");
    if (!extension && (raw || keys || device))
      throw Error("INI 扩展参数缺少 ArcDeck Studio 型号和版本标记");
    if (thresholds?.size !== 34 || sheet?.size !== 34)
      throw Error("INI 必须包含完整的 34 路 Thresholds 和 TouchSheet");
    if (extension && (raw?.size !== 34 || keys?.size !== 14))
      throw Error("INI 缺少完整原始阈值或按键参数");

    const names = zoneNames();
    const { thresholdDisplay, thresholdRaw } = UI();
    const threshold = names.map((name) => {
      const display = iniInteger(thresholds, name);
      if (!extension) return thresholdRaw(display);
      const value = iniInteger(raw, name);
      if (thresholdDisplay(value) !== display) throw Error("INI 原始阈值与显示值不一致");
      return value;
    });
    const channels = names.map((_, i) => sheet.get(`channel${i}`)?.toUpperCase());
    const map = names.map((name) => channels.indexOf(name));
    const config = { ...base, threshold, map };
    if (extension) {
      config.key = Array.from({ length: 14 }, (_, i) => iniInteger(keys, keyName(i)));
      for (const [name, field] of Object.entries(DEVICE_FIELDS))
        config[field] = iniInteger(device, name);
    }
    const metadata = configMetadata(latency && {
      touch: iniInteger(latency, "TouchLatency"), button: iniInteger(latency, "ButtonLatency"),
    });
    return {
      config: configData(config), metadata, format: extension ? "ini" : "legacy-ini",
      note: "已载入配置，应用参数后生效",
    };
  }
  function parseConfig(source, base, type) {
    if (
      typeof source !== "string" || source.length > CONFIG_LIMIT ||
      new TextEncoder().encode(source).length > CONFIG_LIMIT
    )
      throw Error("配置文件过大或内容无效");
    const text = source.trim();
    if (!text.startsWith("{")) {
      if (type !== CONFIG_TYPES.curva) throw Error("当前硬件只支持 ArcDeck JSON 配置");
      return parseCurvaIni(text, base, type.product);
    }
    const doc = JSON.parse(text);
    if (doc.schema !== 1 || doc.product !== type.product)
      throw Error("配置文件版本或型号与当前硬件不符");
    if (type === PRIME_CONFIG)
      return { prime: primePreset(doc.prime), format: "prime-json", note: "PRIME 预设已载入" };
    if (type === CONFIG_TYPES["prime-keys-only"])
      return {
        config: configData({ ...base, ...selectFields(doc.keys, KEY_FIELDS) }),
        format: "keys-json", note: "按键配置已载入",
      };
    return {
      config: configData(doc.config), metadata: configMetadata(doc.legacy?.latency),
      format: "json", note: "完整配置已载入",
    };
  }
  const defaults = (curvaZero) => ({
    threshold: Array(34).fill(2000),
    map: curvaZero ? [...UI().CURVA_ZERO_MAP] : Array.from({ length: 34 }, (_, i) => i),
    key: [26, 8, 7, 6, 27, 29, 4, 20, 58, 59, 60, 61, 62, 63],
    role: 1,
    activeHigh: 0,
    debounceMs: 2,
    psocFormat: 0,
  });
  // ---- Online update drill catalogue (ONLINE_UPDATE_ARCHITECTURE.md §二.2) ----
  // Manifest-shaped entries with host offerIds; nothing is downloaded and no
  // device is written. A drill flash only changes the simulated fwVersion.
  const MOCK_FIRMWARE_VERSION = "0.2.0",
    DRILL_STUDIO_NEXT = "0.1.0-alpha.24",
    DRILL_FIRMWARE_NEXT = "0.2.1",
    DRILL_FIRMWARE_FLOOR = "0.1.9",
    DRILL_TICK_MS = 120,
    DRILL_STEP = 25;
  const DRILL_FIRMWARE_HISTORY = Object.freeze({
    "curva-zero": Object.freeze([
      { version: "0.1.8", bytes: 168960, changelog: ["Curva Zero 首个公开测试版固件"] },
      { version: "0.1.9", bytes: 171008, changelog: ["修复 BOOTSEL 指令偶发无响应", "按键去抖默认 2 ms"] },
      { version: "0.2.0", bytes: 174080, changelog: ["新增 ITO 稳星模式与零漂复位", "支持 300Hz 实时推流与独立禁用分区", "支持 PN532 Aime 读卡器"] },
    ]),
    "prime-keys": Object.freeze([
      { version: "0.1.8", bytes: 118784, changelog: ["Prime 按键板首个公开测试版固件"] },
      { version: "0.1.9", bytes: 120832, changelog: ["修复 BOOTSEL 指令偶发无响应", "优化 8 键去抖与 HID 回报节拍"] },
      { version: "0.2.0", bytes: 122880, changelog: ["Prime 按键板低延迟固件基线", "支持按键延迟环与灯效亮度校准", "支持 PN532 Aime 读卡器"] },
    ]),
  });
  const DRILL_FIRMWARE_LATEST = Object.freeze({
    "curva-zero": Object.freeze({
      version: DRILL_FIRMWARE_NEXT,
      bytes: 175104,
      changelog: ["优化 ITO 稳星抗干扰", "重连后自动恢复灵敏度与按键映射", "修复长按功能键偶发重复触发"],
    }),
    "prime-keys": Object.freeze({
      version: DRILL_FIRMWARE_NEXT,
      bytes: 123904,
      changelog: ["优化 Prime 按键板 USB 休眠唤醒稳定性", "重连后自动恢复按键映射与灯光配置", "修复长按功能键偶发重复触发"],
    }),
  });
  const UPDATE_MODES = Object.freeze({
    "update-available": "available",
    "update-offline": "offline",
    "update-slow": "slow",
    "update-hang": "hang",
  });
  const UPDATE_FAULTS = Object.freeze({
    "update-verify-fail": "verify",
    "update-reconnect-timeout": "reconnect",
  });
  const UPDATE_DELAYS = Object.freeze({ slow: 8000, hang: 75000 });
  const DRILL_STAGES = Object.freeze({
    firmware: Object.freeze(["download", "verify", "flash", "reconnect"]),
    studio: Object.freeze(["download", "verify", "restart"]),
  });
  const DRILL_FAULT_STAGE = Object.freeze({ verify: "verify", reconnect: "reconnect" });
  function create({ backend = "curva", scenario = "", emit, timers = root }) {
    const diy = scenario === "diy-hub" || scenario === "diy-hub-busy";
    // Loose parts on one hub never auto-pair: each Keys board connects alone.
    if (diy) backend = "prime-keys-only";
    const keys = backend !== "prime-touch-only",
      touchPrime = backend.startsWith("prime") && backend !== "prime-keys-only",
      start = Date.now();
    const count = { "dual-1p": 2, "dual-1p-2p": 3, "diy-hub": 2, "diy-hub-busy": 2 }[scenario] || 1;
    const boards = keys
      ? Array.from({ length: count }, (_, i) => ({
          role: diy ? i + 1 : scenario === "dual-1p-2p" && i === 2 ? 2 : 1,
          serial: "MOCK00000000000" + (i + 1),
          declaresPrime: backend !== "curva",
          psocLink: backend === "curva" ? 1 : 0,
          path: "MOCK" + (i + 1),
          location: "PCIROOT(0)#USB(" + (i + 1) + ")",
          hub: diy ? "HUBX" : "HUB" + (i + 1),
          hid: true,
          live: -1,
          pinned: false,
          primePort: "",
          pairNeeded: diy,
          primeLocation: "",
        }))
      : [];
    // A PRIME board without Prime Keys is opened through its own handle.
    const primes =
      touchPrime || diy
        ? Array.from({ length: diy ? 2 : 1 }, (_, i) => ({
            port: "COM" + (9 + i),
            location: "PCIROOT(0)#USB(1)#USB(" + (4 + i) + ")",
            hub: diy ? "HUBX" : "HUB1",
            ...(keys && !diy ? {} : { path: "PRIME:" + (i + 1) }),
          }))
        : [];
    const d = P().ADVANCED_DEFAULTS;
    // Same shape as docs/TRANSPORT.md "prime-advanced-read". One per PRIME
    // board (keyed by USB location, which survives COM renumbering), so the
    // two touch panels of a DIY hub never share thresholds or dirty state.
    const newPrime = () => ({
      fw: "4.28",
      thresholds: [...P().FACTORY.thresholds],
      gates: [...P().FACTORY.gates],
      gains: [...P().FACTORY.gains],
      advanced: {
        reportRateHz: d.reportRateHz,
        filterShift: d.filterShift,
        adaptive: d.adaptive,
        agc: d.agc,
        recipe: 35,
        baseline: { enabled: d.baselineEnabled, step: d.baselineStep },
        baseTune: {
          idleDiv: d.baseIdleDiv,
          touchDiv: d.baseTouchDiv,
          quietPct: d.baseQuietPct,
        },
        accLut: P().FACTORY.accLut.map((p) => [...p]),
        aDelay: Array(8).fill(0),
        zoneFilter: Array(34).fill(3),
      },
      dirty: false,
    });
    const primeBoards = new Map();
    function primeSettings({ thresholds, gates, gains, advanced }) {
      return structuredClone({ thresholds, gates, gains, advanced });
    }
    function primeState() {
      const key = primeOf()?.location || "MOCKPRIME";
      if (!primeBoards.has(key)) {
        const prime = newPrime();
        prime.saved = primeSettings(prime);
        primeBoards.set(key, prime);
      }
      return primeBoards.get(key);
    }
    function connectedPrime() {
      if (!current || !hasTouch()) throw Error("未连接 PRIME 触摸板");
      return primeState();
    }
    function savePrime(prime) {
      const expected = primeSettings(prime);
      const readback = ({ thresholds, gates, gains, advanced }) =>
        JSON.stringify([
          thresholds, gates, gains, advanced.agc, advanced.baseline, advanced.zoneFilter, advanced.accLut,
        ]);
      const expectedReadback = readback(expected);
      prime.dirty = true;
      for (let attempt = 1; attempt <= 3; attempt++) {
        prime.saved = structuredClone(expected);
        if (scenario === "prime-save-fail" || (scenario === "prime-save-retry" && attempt === 1))
          prime.saved.thresholds[0] ^= 1;
        const actual = structuredClone(prime.saved);
        Object.assign(prime, actual);
        if (readback(actual) === expectedReadback) {
          prime.dirty = false;
          return true;
        }
        // The fault scenarios only corrupt threshold 0.
        if (attempt < 3) prime.thresholds[0] = expected.thresholds[0];
      }
      throw Error("PRIME 保存后回读连续 3 次不一致，已停止擦写 Flash，请检查连接后重新读取参数");
    }
    // PRIME .bin picked by "prime-firmware-choose" and the flash stages the
    // simulated board went through (tests: refused images never reach erase).
    let chosen = null,
      picks = 0;
    let lastConfigExport = null,
      cancelConfigPick = null;
    const hidLog = [];
    let current = null,
      pressed = null,
      curvaCal = false,
      curvaButtons = 0,
      // Physically plugged A1..A8 optical keys (wiring survives reconnects).
      curvaKeysPresent = 0xff,
      tapUntil = 0,
      liveTimer = null,
      streamTimer = null;
    const NFC_MODULES = ["absent", "probing", "ready", "error"],
      NFC_MODES = ["aime", "passthrough"],
      NFC_POLL_PREFS = ["auto", "felica", "typea"],
      NFC_CARD_TYPES = ["aic", "aime_mifare", "tunion", "suica", "unknown"],
      NFC_IDLE_MODES = ["sleep", "solid", "breathe", "gradient"],
      NFC_SLEEP_MINUTES = [1, 3, 5, 10, 30];
    // Reader state, reader lighting and simulated COM numbers belong to one
    // physical board: keep them per serial so switching 1P → 2P never leaks
    // the previous board's card, presence flag or port assignment.
    const nfcBoards = new Map();
    const deviceKey = () =>
      board()?.serial ||
      (current ? String(current) : boards[0]?.serial || "MOCKPRIME");
    function nfcDevice() {
      const key = deviceKey();
      if (!nfcBoards.has(key))
        nfcBoards.set(key, {
          status: {
            supported: true,
            module: "ready",
            mode: "aime",
            pollPref: "auto",
            studioScan: false,
            eventSeq: 0,
            cardPresent: false,
            gameActive: false,
            card: null,
          },
          light: {
            supported: true,
            color: "#7ce3c6",
            brightness: 65,
            flashOnTap: true,
            idleMode: "breathe",
            sleepMinutes: 5,
            state: "idle",
            dirty: false,
            saved: true,
          },
          savedLight: null, // Flash copy while light.dirty (null = same as light)
          com: {
            touch: "COM20",
            lighting: "COM36",
            management: "COM35",
            nfc: "COM37",
          },
        });
      return nfcBoards.get(key);
    }
    const nfc = () => nfcDevice().status;
    const nfcLightOf = () => nfcDevice().light;
    const comOf = () => nfcDevice().com;
    // Running/saved keys and thresholds, input delays, lighting policy and
    // PSoC link speed are per board too: reconnecting keeps what that board
    // holds, and nothing leaks from one simulated board into another.
    const boardStates = new Map();
    // Curva ITO 稳星 state (docs/CURVA_ITO_ULTIMATE_SPEC.md §2): persisted
    // mode, trusted baseline / Flash reference and the zones the simulated
    // panel keeps failing a confirmed-empty calibration on.
    const replacement = backend === "curva" && scenario === "curva-rebuild";
    const opticalLab = backend === "curva" && scenario === "curva-optical";
    let optical = null;
    const oldPanelOffset = (ito, i) => ito.replaced && (i < 10 || i === 18) ? 5296 : 0;
    function newIto() {
      const base = Array.from({ length: 34 }, (_, i) => 14000 + i * 57);
      if (replacement) base[18] = 41544;
      return {
        replaced: replacement,
        mode: 2,
        savedMode: 2,
        haveBase: scenario !== "curva-nobase",
        calibrating: false,
        faultZones: [],
        badZones: scenario === "curva-fault" ? [3, 12] : [],
        // Injected cmd30 fault codes (hint "curva-ito" { faultCodes }); null
        // derives them from faultZones (code 3, 16-frame range over limit).
        faultCodes: null,
        gap8ms: 0,
        gap100ms: 0,
        base,
        refBase: scenario === "curva-nobase" ? Array(34).fill(0) : [...base],
        drift: 0,
        // Two-stage boot calibration (firmware Phase 1). Physical channels,
        // never logical zones: a remap moves the isolated zone with them.
        bootStart: Date.now(),
        bootTimeline: scenario === "curva-bootcal",
        isolatedPhys: scenario === "curva-isolate" ? [0, 33] : [],
        paused: scenario === "curva-pause",
        stageOverride: null,
        // Weak-zone auto boost: injected noisy channels (logical zones; B3
        // demo by default, hint "curva-weak" replaces them) feed the
        // firmware verdict together with any threshold < 500, and the
        // per-zone RAM override from `curva-weak-boost` (zone → true /
        // false) survives reconnects like the real firmware RAM.
        noisyZones: [10],
        boostOverride: {},
      };
    }
    const oldCurvaFw = scenario === "curva-old-fw",
      // cmd1 capMask & 64: live main-key presence in the snapshot.
      buttonPresence = backend === "curva" && !oldCurvaFw && !opticalLab,
      bootScenario = backend === "curva" &&
        ["curva-bootcal", "curva-isolate", "curva-pause"].includes(scenario);
    // Boot-calibration view of one board: { stage, phys, zones } or null on
    // old firmware. Transient stages have not decided any isolation yet.
    const BOOT_TIMELINE = [[1000, 1], [2500, 2], [4000, 3]];
    function bootView(ito) {
      if (oldCurvaFw) return null;
      let stage = ito.stageOverride;
      if (stage === null && ito.bootTimeline) {
        const elapsed = Date.now() - ito.bootStart;
        stage = BOOT_TIMELINE.find(([until]) => elapsed < until)?.[1] ?? null;
      }
      if (stage === null) stage = ito.paused ? 6 : ito.isolatedPhys.length ? 5 : 4;
      const phys = stage === 5 ? ito.isolatedPhys : [];
      const map = boardState().config.map;
      return { stage, phys, zones: map.flatMap((p, i) => (phys.includes(p) ? [i] : [])) };
    }
    function bootFields(ito) {
      const view = bootView(ito);
      if (!view) return { stage: null, isolatedPhysMask: null, isolatedZones: null };
      // 34-bit mask as the host sends it: a decimal string (BigInt-safe).
      const mask = view.phys.reduce((m, p) => m | (1n << BigInt(p)), 0n);
      return { stage: view.stage, isolatedPhysMask: mask.toString(), isolatedZones: view.zones };
    }
    // cmd30 fault codes: 0 OK, 1 timeout / PSoC lost, 2 bad channel,
    // 3 16-frame range over limit, 4 drift over limit. A disabled zone
    // (threshold 65535) always reports 0, like the firmware.
    // Old firmware has no cmd30 codes: like the real host the field is
    // present and null (never omitted).
    function itoFaultCodes(ito) {
      if (oldCurvaFw) return null;
      const threshold = boardState().config.threshold,
        isolated = bootView(ito)?.zones ?? [];
      return Array.from({ length: 34 }, (_, i) => {
        if (threshold[i] === 65535) return 0;
        // An isolated physical channel failed the raw re-check: bad channel.
        return ito.faultCodes?.[i] || (isolated.includes(i) ? 2 : ito.faultZones.includes(i) ? 3 : 0);
      });
    }
    // Weak-zone auto boost (capabilities.curvaWeakBoost; firmware
    // refresh_weak): only enabled, non-isolated zones are eligible; an
    // eligible zone is weak when its threshold is below WEAK_ON_LIMIT (500)
    // or its channel is noisy; classic mode (0) boosts nothing; an override
    // replaces the firmware verdict.
    const weakBoost = backend === "curva" && !oldCurvaFw,
      WEAK_ON_LIMIT = 500;
    function weakEligible(ito, zone) {
      const t = boardState().config.threshold[zone];
      return t !== 0 && t !== 65535 && !(bootView(ito)?.zones ?? []).includes(zone);
    }
    function weakFields(ito) {
      if (!weakBoost) return {};
      const threshold = boardState().config.threshold,
        zones = Array.from({ length: 34 }, (_, z) => z).filter((z) => weakEligible(ito, z)),
        weak = zones.filter((z) => threshold[z] < WEAK_ON_LIMIT || ito.noisyZones.includes(z)),
        boost = ito.mode === 0 ? [] : zones.filter((z) =>
          Object.hasOwn(ito.boostOverride, z) ? ito.boostOverride[z] : weak.includes(z)),
        mask = (list) => list.reduce((m, z) => m | (1n << BigInt(z)), 0n).toString();
      return { weakMask: mask(weak), weakZones: weak, weakBoostMask: mask(boost), weakBoostZones: boost };
    }
    function itoStatus(ito) {
      const t = Date.now() - start,
        boot = bootFields(ito);
      return {
        mode: ito.mode,
        dirty: itoDirty(ito),
        haveBase: ito.haveBase,
        calibrating: ito.calibrating || (boot.stage >= 1 && boot.stage <= 3),
        faultZones: [...new Set([...ito.faultZones, ...(boot.isolatedZones ?? [])])]
          .filter((i) => boardState().config.threshold[i] !== 65535)
          .sort((a, b) => a - b),
        ...boot,
        faultCodes: itoFaultCodes(ito),
        gap8ms: ito.gap8ms,
        gap100ms: ito.gap100ms,
        base: [...ito.base],
        d: Array.from({ length: 34 }, (_, i) =>
          Math.round(
            oldPanelOffset(ito, i) + (ito.badZones.includes(i) ? 160 : 6) * Math.sin(t / 170 + i) +
              (pressed === i ? 3200 : 0),
          ),
        ),
        refBase: [...ito.refBase],
        ...weakFields(ito),
      };
    }
    function curvaIto() {
      if (backend !== "curva") throw Error("当前硬件不支持 Curva ITO 稳星");
      return boardState().ito;
    }
    function boardState() {
      const key = deviceKey();
      if (!boardStates.has(key)) {
        const initial = { ...defaults(backend === "curva" && !oldCurvaFw), role: board()?.role || 1 },
          delay = { buttonDelayMs: 0, touchDelayMs: 0 },
          lighting = { lightColor: "#579bff", lightBrightness: 50 };
        // Every section has its own RAM copy, Flash copy and dirty flag.
        boardStates.set(key, {
          config: structuredClone(initial),
          savedConfig: structuredClone(initial),
          dirty: false,
          delay: { ...delay },
          savedDelay: { ...delay },
          delayDirty: false,
          lighting: { ...lighting },
          savedLighting: { ...lighting },
          lightingDirty: false,
          psocBaud: 230400,
          savedPsocBaud: 230400,
          linkDirty: false,
          ito: newIto(),
          // Running RP2040 firmware; a drill flash changes only this field.
          fwVersion: MOCK_FIRMWARE_VERSION,
        });
      }
      return boardStates.get(key);
    }
    // ---- Unsaved sections (firmware cmd2 section flags) ----
    // hint("device-busy"): the firmware refuses maintenance, i.e. every save.
    let deviceBusy = false;
    const itoDirty = (ito) =>
      backend === "curva" && !oldCurvaFw ? ito.mode !== ito.savedMode : null;
    function requireIdleDevice() {
      if (deviceBusy) throw Error("设备正忙，请退出游戏并松开按键后重试");
    }
    function sectionFlags() {
      const st = boardState();
      return {
        dirty: st.dirty,
        linkDirty: backend === "curva" && !oldCurvaFw ? st.linkDirty : null,
        lightingDirty: oldCurvaFw ? null : st.lightingDirty,
        delayDirty: oldCurvaFw ? null : st.delayDirty,
        nfcLightDirty: oldCurvaFw ? null : nfcLightOf().dirty,
        itoDirty: itoDirty(st.ito),
      };
    }
    // Lighting policy and delays: apply saves by itself unless the board is
    // busy, then the section stays dirty until <section>-save.
    function applySection(st, field, value) {
      st[field] = structuredClone(value);
      if (deviceBusy) st[field + "Dirty"] = true;
      else saveSection(st, field);
    }
    const SAVED_FIELDS = { lighting: "savedLighting", delay: "savedDelay" };
    function saveSection(st, field) {
      requireIdleDevice();
      st[SAVED_FIELDS[field]] = structuredClone(st[field]);
      st[field + "Dirty"] = false;
      return true;
    }
    const delayState = (st) => ({
      supported: true,
      saved: !st.delayDirty,
      dirty: st.delayDirty,
      maxDelayMs: 1000,
      buttonDelayMs: st.delay.buttonDelayMs,
      touchDelayMs: backend === "curva" ? st.delay.touchDelayMs : 0,
    });
    // Reboot after a flash: every section loads its Flash copy. Unless the
    // user chose "discard", the host replays (and saves) the backed-up config
    // and delays first; it never backs up the other sections.
    function rebootBoard(key, policy) {
      const st = boardStates.get(key),
        nfcBoard = nfcBoards.get(key);
      if (policy !== "discard") {
        st.savedConfig = structuredClone(st.config);
        st.savedDelay = { ...st.delay };
      }
      st.config = structuredClone(st.savedConfig);
      st.delay = { ...st.savedDelay };
      st.lighting = structuredClone(st.savedLighting);
      st.psocBaud = st.savedPsocBaud;
      st.ito.mode = st.ito.savedMode;
      st.ito.boostOverride = {};
      st.dirty = st.delayDirty = st.lightingDirty = st.linkDirty = false;
      if (nfcBoard) {
        Object.assign(nfcBoard.light, nfcBoard.savedLight, { dirty: false, saved: true });
        nfcBoard.savedLight = null;
      }
    }
    // ---- Native window close handshake (io/studio_close.hpp CloseGuard) ----
    const windowClose = { enabled: false, sequence: 0, pending: 0, held: false, closed: false };
    function requestClose() {
      if (runningJob() || windowClose.closed) return; // the host ignores X while updating
      if (!windowClose.enabled) {
        windowClose.closed = true;
        return;
      }
      if (windowClose.pending) return; // held: the real host asks natively
      windowClose.pending = ++windowClose.sequence;
      emit("close-requested", { requestId: windowClose.pending });
    }
    function closeControl(op, args) {
      if (op === "close-guard") {
        if (args.length) throw Error("关闭拦截无需参数");
        windowClose.enabled = true;
        return true;
      }
      if (args.length !== 1 || !args[0] || args[0] !== windowClose.pending)
        throw Object.assign(Error("关闭请求已失效"), { code: "stale-close" });
      windowClose.held = op === "hold-close";
      if (windowClose.held) return true;
      windowClose.pending = 0;
      if (op === "close-window") {
        if (runningJob())
          throw Object.assign(Error("设备操作尚未完成，请稍后重试"), { code: "busy" });
        windowClose.closed = true;
      }
      return true;
    }
    let reviewedCom = null,
      comTickets = 0;
    const flashTimers = new Set(),
      boardTimers = new Set();
    function schedule(bucket, fn, ms) {
      let id;
      id = timers.setTimeout(() => {
        bucket.delete(id);
        fn();
      }, ms);
      bucket.add(id);
      return id;
    }
    function clearBucket(bucket) {
      for (const id of bucket) timers.clearTimeout(id);
      bucket.clear();
    }
    // ---- Online update drill state (all replies carry drill: true) ----
    const updateDrill = {
      mode: UPDATE_MODES[scenario] || (UPDATE_FAULTS[scenario] ? "available" : "latest"),
      // One-shot fault: fires once, so "重试本步" can then succeed.
      fault: UPDATE_FAULTS[scenario] || "",
      delayMs: null,
      studio: UI().STUDIO_VERSION,
      offers: new Map(), // offerId → { kind, target, version }
      jobs: new Map(),
      active: null,
      jobSeq: 0,
    };
    const updateTimers = new Set(),
      updateWaits = new Set();
    function drillWait(ms) {
      return new Promise((resolve, reject) => {
        const waiter = { reject };
        updateWaits.add(waiter);
        schedule(updateTimers, () => {
          updateWaits.delete(waiter);
          resolve();
        }, ms);
      });
    }
    const firmwareTargetOf = () => (backend === "curva" ? "curva-zero" : "prime-keys");
    const targetLabel = (target) => (target === "curva-zero" ? "Curva Zero" : "Prime 按键板");
    function drillOffer(kind, target, release, extra = {}) {
      const offerId = `drill-${target}-${release.version}`;
      updateDrill.offers.set(offerId, { kind, target, version: release.version });
      return {
        offerId,
        version: release.version,
        bytes: release.bytes,
        sha256: "d1".repeat(32),
        md5: "5e".repeat(16),
        changelog: [...release.changelog],
        ...extra,
      };
    }
    function drillFirmware(target) {
      const list = [...(DRILL_FIRMWARE_HISTORY[target] || DRILL_FIRMWARE_HISTORY["curva-zero"])];
      if (updateDrill.mode !== "latest")
        list.push(DRILL_FIRMWARE_LATEST[target] || DRILL_FIRMWARE_LATEST["curva-zero"]);
      const newest = list[list.length - 1].version;
      const extra = (r) => ({
        recommended: r.version === newest,
        minDowngradeVersion: DRILL_FIRMWARE_FLOOR,
        minStudioVersion: "0.1.0-alpha.23",
      });
      const offers = list.map((r) => drillOffer("firmware", target, r, extra(r)));
      // 发布异常 drill: the running version re-published with another hash.
      if (scenario === "update-conflict") {
        const running = list.find((r) => r.version === MOCK_FIRMWARE_VERSION);
        const offerId = `drill-${target}-${running.version}-republished`;
        updateDrill.offers.set(offerId, { kind: "firmware", target, version: running.version });
        offers.push({ ...drillOffer("firmware", target, running, extra(running)), offerId, sha256: "e2".repeat(32) });
      }
      return offers;
    }
    async function updateCheck() {
      const { mode } = updateDrill;
      if (mode === "offline") {
        await drillWait(updateDrill.delayMs ?? 150);
        throw Object.assign(
          Error("模拟演练：无法解析更新服务器域名（DNS 失败），请检查网络"),
          { code: "dns" },
        );
      }
      await drillWait(updateDrill.delayMs ?? UPDATE_DELAYS[mode] ?? 300);
      updateDrill.offers.clear();
      const newer =
        mode !== "latest" && UI().compareVersions(DRILL_STUDIO_NEXT, updateDrill.studio) === 1;
      return {
        status: "ok",
        drill: true,
        checkedAt: new Date().toISOString(),
        studio: { current: updateDrill.studio },
        studioOffer: newer
          ? drillOffer("studio", "studio", {
              version: DRILL_STUDIO_NEXT,
              bytes: 8200000,
              changelog: ["新增在线固件更新与上位机自更新", "固件页支持版本历史与可逆降级", "修复竖屏下通知遮挡挡板"],
            })
          : null,
        firmwareOffers: {
          "curva-zero": drillFirmware("curva-zero"),
          "prime-keys": drillFirmware("prime-keys"),
        },
      };
    }
    const jobView = (job) => ({
      jobId: job.jobId,
      kind: job.kind,
      offerId: job.offerId,
      version: job.version,
      stage: job.stage,
      percent: job.percent,
      state: job.state,
      code: job.code,
      message: job.message,
      drill: true,
    });
    function runningJob() {
      const job = updateDrill.jobs.get(updateDrill.active);
      return job?.state === "running" ? job : null;
    }
    function endJob(job, ok, code, message) {
      if (job.state !== "running") return;
      job.state = ok ? "done" : "failed";
      job.code = code;
      job.message = message;
      emit("update-result", { jobId: job.jobId, ok, code, message, stage: job.stage, drill: true });
    }
    function startJob(kind, offerId, offer, extra = {}, resumeFrom = 0) {
      if (runningJob()) throw Error("已有更新任务进行中，请等待完成");
      const stages = DRILL_STAGES[kind];
      const job = {
        jobId: "drill-job-" + ++updateDrill.jobSeq,
        kind,
        offerId,
        target: offer.target,
        version: offer.version,
        stageIndex: resumeFrom,
        stage: stages[resumeFrom],
        percent: 0,
        state: "running",
        code: "",
        message: "",
        ...extra,
      };
      updateDrill.jobs.set(job.jobId, job);
      updateDrill.active = job.jobId;
      schedule(updateTimers, () => {
        emit("update-progress", { jobId: job.jobId, stage: job.stage, percent: 0, drill: true });
        schedule(updateTimers, () => stepJob(job), DRILL_TICK_MS);
      }, 0);
      return { jobId: job.jobId, drill: true };
    }
    function stepJob(job) {
      if (job.state !== "running") return;
      const stages = DRILL_STAGES[job.kind];
      job.percent = Math.min(100, job.percent + DRILL_STEP);
      if (
        job.kind === "firmware" &&
        updateDrill.fault &&
        DRILL_FAULT_STAGE[updateDrill.fault] === job.stage &&
        job.percent >= 50
      ) {
        const fault = updateDrill.fault;
        updateDrill.fault = "";
        return fault === "verify"
          ? endJob(job, false, "sha256-mismatch", "演练：SHA-256 与已签名清单不符，已停止；设备未被写入")
          : endJob(job, false, "reconnect-timeout", "演练：等待设备重连超时，请检查 USB 线后重试本步");
      }
      emit("update-progress", { jobId: job.jobId, stage: job.stage, percent: job.percent, drill: true });
      if (job.percent < 100) return schedule(updateTimers, () => stepJob(job), DRILL_TICK_MS);
      if (job.stageIndex === stages.length - 1) return completeJob(job);
      job.stageIndex++;
      job.stage = stages[job.stageIndex];
      job.percent = 0;
      emit("update-progress", { jobId: job.jobId, stage: job.stage, percent: 0, drill: true });
      schedule(updateTimers, () => stepJob(job), DRILL_TICK_MS);
    }
    function completeJob(job) {
      if (job.kind === "studio") {
        updateDrill.studio = job.version;
        return endJob(
          job,
          true,
          "ok",
          `演练完成：ArcDeck Studio v${job.version} 已就绪；正式版会自动重启切换（模拟模式不替换程序文件）`,
        );
      }
      // "Reconnect" = the same simulated board, now reporting the new version.
      if (current !== job.path || deviceKey() !== job.device)
        return endJob(job, false, "device-changed", "设备连接已变化，演练已中止（模拟模式未写入设备）");
      rebootBoard(job.device, job.policy);
      boardStates.get(job.device).fwVersion = job.version;
      emit("connection", state());
      endJob(
        job,
        true,
        "ok",
        `演练完成：${targetLabel(job.target)} 已更新到 v${job.version} 并通过重连校验（模拟模式未写入任何设备）`,
      );
    }
    // args like io/online_update.cpp firmware_flash_options: the third is the
    // forced-reflash boolean (drill: { resume }), the fourth the policy.
    function firmwareOnlineFlash(offerId, serial, options, policy) {
      if (options !== undefined && typeof options !== "boolean" && typeof options?.resume !== "string")
        throw Error("刷机参数无效");
      if (policy !== undefined && policy !== "saved" && policy !== "discard")
        throw Error("刷机配置选项无效");
      if (!current || touchOnly()) throw Error("请先连接带 RP2040 的 ArcDeck 设备");
      const offer = updateDrill.offers.get(offerId);
      if (!offer || offer.kind !== "firmware")
        throw Error("所选固件不在最新已签名清单中，请重新检查更新");
      if (offer.target !== firmwareTargetOf())
        throw Error("固件型号与当前设备不符，已拒绝写入");
      if (serial !== info().serial) throw Error("设备序列号已变化，请重新检查更新");
      if (UI().compareVersions(offer.version, DRILL_FIRMWARE_FLOOR) === -1)
        throw Error(`低于最低可降级版本 v${DRILL_FIRMWARE_FLOOR}，已拒绝写入`);
      if (policy === "saved" && Object.values(sectionFlags()).includes(true))
        throw Object.assign(Error("设备仍有未保存的设置，请先保存或选择放弃改动"), {
          code: "unsaved-changes",
        });
      // "重试本步": resume a failed job of the same offer at its failed stage.
      const failed = updateDrill.jobs.get(options?.resume);
      const resumeFrom =
        failed?.kind === "firmware" && failed.state === "failed" && failed.offerId === offerId
          ? failed.stageIndex
          : 0;
      boardState(); // the board record the drill will "reconnect" to
      return startJob("firmware", offerId, offer, { path: current, device: deviceKey(), policy }, resumeFrom);
    }
    const board = () => boards.find((b) => b.path === current);
    // Connected straight to a PRIME board (prime-touch-only or DIY pairing).
    const touchOnly = () => String(current ?? "").startsWith("PRIME:");
    const hasTouch = () => touchPrime || touchOnly();
    const primeOf = () => primes.find((p) => p.path === current) || primes[0];
    // DIY scenarios: the PRIME board the simulated player keeps touching
    // (hint "touch-board" moves the hand, e.g. to pair the second kit).
    let touchTarget = "PRIME:2";
    const touching = () =>
      diy && current === touchTarget && Math.floor((Date.now() - start) / 400) % 3 === 0;
    const info = () => ({
      product: backend === "curva" ? "Curva RP2040-Zero" : "ArcDeck Prime Zero Keys",
      version: boardState().fwVersion,
      serial: board()?.serial || "MOCKPRIME",
      protocol: 1,
      schema: 1,
      flash: 2097152,
      bootRole: board()?.role || 1,
      inputPresenceMask: backend === "curva" && !oldCurvaFw ? 0x3fff : 1023,
      lightingPolicy: 1,
      ioHid: 1,
      nfc: 1,
      ...(backend === "curva"
        ? { touchModel: 161, psocLink: 1 }
        : { touchBackend: "prime", touchSupported: 0, psocLink: 0 }),
    });
    const raw = (zone = pressed) =>
      Array.from({ length: 34 }, (_, i) =>
        Math.round(
          3 + 3 * Math.abs(Math.sin((Date.now() - start) / 170 + i)) +
            (zone === i ? 44 + 6 * Math.sin(Date.now() / 90) : 0),
        ),
      );
    function snapshot() {
      const t = Date.now() - start;
      // Multi-board scenarios: the simulated player keeps tapping MOCK2 only.
      const presenceMask = buttonPresence ? 0x3f00 | (curvaKeysPresent & 0xff) : null;
      const buttons = (presenceMask ?? 0x3fff) & (
        replacement || opticalLab ? curvaButtons : count === 1
          ? 1 << (Math.floor(t / 600) % (backend === "curva" && !oldCurvaFw ? 14 : 10))
          : Date.now() < tapUntil ||
              (current === "MOCK2" && Math.floor(t / 400) % 3 === 0)
            ? 1
            : 0);
      const curva = backend === "curva";
      const config = curva ? boardState().config : null;
      // Hint and demo presses address logical zones; snapshot RAW is physical.
      const zone = curvaCal ? pressed : Math.floor(t / 600) % 34;
      const pressPhys = curva && Number.isInteger(zone) ? config.map[zone] : null;
      const rawArr = Array.from({ length: 34 }, (_, i) => {
        if (!curva) return 0;
        const base = 14000 + i * 57;
        if (curvaCal) {
          const noise = Math.round(12 + 12 * Math.abs(Math.sin(t / 170 + i)));
          const touch =
            pressPhys === i ? Math.round(3200 + 180 * Math.sin(t / 90)) : 0;
          return base + noise + touch;
        }
        return Math.round(base + (pressPhys === i ? 3400 : 0));
      });
      const baseArr = Array.from({ length: 34 }, (_, i) =>
        curva ? 14000 + i * 57 : 0,
      );
      if (replacement) {
        const { ito } = boardState();
        config.map.forEach((ch, i) => {
          baseArr[ch] = ito.base[i];
          rawArr[ch] = ito.base[i] + oldPanelOffset(ito, i) + (pressed === i ? 3200 : 0);
        });
      }
      // Like the real host: the key is always present, null on old firmware
      // (and on boards without the Curva stream).
      const curvaStream = curva && !oldCurvaFw ? streamWindows(t) : null;
      return {
        uptime: t,
        frames: curva ? Math.floor(t / 5) : 0,
        errors: 0,
        overflow: 0,
        age: curva ? 3 : 0xffffffff,
        buttons,
        calibrated: curva,
        maintenance: false,
        ...sectionFlags(),
        game: false,
        psocOnline: curva,
        raw: rawArr,
        baseline: baseArr,
        active: Array.from({ length: 34 }, (_, i) => {
          if (!curva) return false;
          return rawArr[config.map[i]] - baseArr[config.map[i]] > config.threshold[i];
        }),
        curvaStream,
        ...(opticalLab ? { curvaOptical: optical && { ...optical } } : {}),
        // Like the real host: present only with cmd1 capMask & 64.
        ...(presenceMask === null ? {} : { buttonPresenceMask: presenceMask }),
      };
    }
    // snapshot.curvaStream: the firmware's 20 ms windows (6 raw frames at
    // 300 Hz) since the previous snapshot, at most 8 kept like the host
    // queue. `generation` changes on every connect; hint "curva-stream"
    // { gap: true } marks one host-queue overflow.
    let streamGen = 0,
      streamSeq = 0,
      streamWindowAt = null,
      streamGapOnce = false;
    const STREAM_WINDOW_MS = 20,
      STREAM_KEEP = 8;
    function streamWindows(t) {
      const threshold = boardState().config.threshold,
        ito = boardState().ito,
        zones = Array.from({ length: 34 }, (_, i) => i);
      if (streamWindowAt === null) streamWindowAt = t - STREAM_WINDOW_MS;
      const due = Math.max(0, Math.floor((t - streamWindowAt) / STREAM_WINDOW_MS));
      streamWindowAt += due * STREAM_WINDOW_MS;
      const frames = [];
      for (let k = 0; k < due; k++) {
        const w = t - (due - 1 - k) * STREAM_WINDOW_MS,
          valid = !!ito.haveBase;
        frames.push({
          seq: streamSeq++,
          samples: 6,
          valid,
          peak: zones.map((i) =>
            !valid || threshold[i] === 65535
              ? 0
              : pressed === i
                ? Math.round(3200 + 180 * Math.sin(w / 90))
                : Math.round(10 + 8 * Math.abs(Math.sin(w / 170 + i))),
          ),
          range16: zones.map((i) =>
            !valid || threshold[i] === 65535
              ? 0
              : Math.round(
                  (ito.badZones.includes(i) ? 420 : 14) +
                    6 * Math.abs(Math.sin(w / 230 + i)),
                ),
          ),
        });
      }
      const gap = streamGapOnce || frames.length > STREAM_KEEP;
      streamGapOnce = false;
      return { generation: streamGen, gap, frames: frames.slice(-STREAM_KEEP) };
    }
    function state() {
      return {
        connected: true,
        sim: true,
        backend: touchOnly() ? "prime-touch-only" : backend,
        path: current,
        info: touchOnly() ? null : info(),
        // P2-02: firmware accepts threshold 65535 as "zone disabled" in every
        // touch mode (old firmware rewrites it to 65534 in ITO 稳星).
        capabilities:
          backend === "curva" && !touchOnly()
            ? { curvaZoneDisable: !oldCurvaFw, curvaRebuild: !oldCurvaFw,
                curvaWeakBoost: weakBoost,
                ...(opticalLab ? { curvaOpticalLab: true } : {}) } : {},
        config: touchOnly() ? null : structuredClone(boardState().config),
        prime: hasTouch()
          ? {
              connected: true,
              fw: primeState().fw,
              port: primeOf().port,
              location: primeOf().location,
            }
          : null,
      };
    }
    function levels() {
      const prime = primeState();
      // Zone 9 (gate 10, gain 50) crosses its factory threshold when touched.
      const r = raw(touching() ? 9 : pressed);
      const lv = r.map((v, i) =>
        P().displayLevel(v, prime.gates[i], prime.gains[i]),
      );
      return {
        levels: lv,
        active: lv.map((v, i) => v > prime.thresholds[i]),
      };
    }
    function stop() {
      timers.clearInterval(liveTimer);
      timers.clearInterval(streamTimer);
      cancelConfigPick?.();
      liveTimer = streamTimer = null;
      curvaCal = false;
      curvaButtons = 0;
      optical = null;
      pressed = null;
      // A picked PRIME image and a simulated tap belong to this session only.
      chosen = null;
      tapUntil = 0;
      // Only a connected RP2040 has a reader session to end; when idle this
      // must not touch whichever board deviceKey() would fall back to.
      if (current && !touchOnly()) nfc().studioScan = false;
      clearBucket(flashTimers);
      // A drill flash belongs to the link it started on.
      const job = runningJob();
      if (job?.kind === "firmware")
        endJob(job, false, "device-changed", "设备连接已变化，演练已中止（模拟模式未写入设备）");
    }
    function dispose() {
      stop();
      clearBucket(boardTimers);
      clearBucket(updateTimers);
      for (const waiter of updateWaits) waiter.reject(Error("模拟宿主已关闭"));
      updateWaits.clear();
      reviewedCom = null;
      current = null;
      Object.assign(windowClose, { enabled: false, pending: 0, held: false });
    }
    const unsupported = () => {
      throw Error("模拟模式不支持此操作");
    };
    // Browser / WebView2 export: prefer the native "Save As" dialog so the
    // user picks the path. Cancel resolves false (no toast, no error); only
    // runtimes without showSaveFilePicker (or that refuse it, e.g. missing
    // user activation) fall back to an <a download>.
    async function saveConfigAs(exported, ini) {
      if (typeof root.showSaveFilePicker === "function") {
        let handle = null;
        try {
          handle = await root.showSaveFilePicker({
            suggestedName: exported.filename,
            types: [
              ini
                ? { description: "ArcDeck INI 配置", accept: { "text/plain": [".ini"] } }
                : { description: "ArcDeck JSON 配置", accept: { "application/json": [".json"] } },
            ],
          });
        } catch (error) {
          if (error?.name === "AbortError") return false;
          throw error;
        }
        if (handle) {
          const writable = await handle.createWritable();
          try {
            await writable.write(exported.text);
            await writable.close();
          } catch (error) {
            await Promise.resolve(writable.abort?.()).catch(() => {});
            throw error;
          }
          return true;
        }
      }
      downloadConfig(exported, ini);
      return true;
    }
    function downloadConfig({ filename, text }, ini) {
      const link = root.document.createElement("a");
      const blob = new root.Blob([text], {
        type: ini ? "text/plain;charset=utf-8" : "application/json",
      });
      const url = root.URL.createObjectURL(blob);
      try {
        link.hidden = true;
        link.href = url;
        link.download = filename;
        root.document.body.append(link);
        link.click();
      } finally {
        link.remove();
        timers.setTimeout(() => root.URL.revokeObjectURL(url), 0);
      }
    }
    async function pickConfigFile(type) {
      if (!root.document) return null;
      if (cancelConfigPick) throw Error("已有配置文件选择正在进行");
      const input = root.document.createElement("input");
      input.type = "file";
      input.accept = type === CONFIG_TYPES.curva ? ".ini,.json" : ".json";
      input.hidden = true;
      const file = await new Promise((resolve, reject) => {
        let focusTimer = null;
        const cleanup = () => {
          cancelConfigPick = null;
          input.removeEventListener("cancel", onCancel);
          input.removeEventListener("change", onChange);
          root.removeEventListener("focus", onFocus);
          if (focusTimer !== null) timers.clearTimeout(focusTimer);
          input.remove();
        };
        const finish = (selected) => {
          cleanup();
          resolve(selected);
        };
        const onCancel = () => finish(null);
        const onChange = () => finish(input.files?.[0] ?? null);
        // Some runtimes restore window focus without emitting cancel. Give
        // a successful selection time to deliver its change event first.
        const onFocus = () => {
          focusTimer = timers.setTimeout(onCancel, 300);
        };
        cancelConfigPick = onCancel;
        try {
          input.addEventListener("cancel", onCancel);
          input.addEventListener("change", onChange);
          root.addEventListener("focus", onFocus, { once: true });
          root.document.body.append(input);
          if (typeof input.showPicker === "function") input.showPicker();
          else input.click();
        } catch (error) {
          cleanup();
          reject(error);
        }
      });
      if (!file) return null;
      if (file.size > CONFIG_LIMIT) throw Error("配置文件过大或内容无效");
      return file.text();
    }
    async function configFile(op, args) {
      if (!current) throw Error("请先连接要导入或导出配置的设备");
      const target = touchOnly() ? "prime-touch-only" : backend;
      if (!Object.hasOwn(CONFIG_TYPES, target)) throw Error("当前硬件不支持配置文件");
      const type = CONFIG_TYPES[target];
      if (op === "export-config") {
        const [value, metadata, format] = args;
        const selected = format ?? "ini";
        const text = serializeConfig(value, metadata, selected, type);
        const ini = selected === "ini" || selected === "legacy-ini";
        const exported = Object.freeze({
          ok: true, filename: ini ? "arcdeck-config.ini" : "arcdeck-config.json", text,
        });
        lastConfigExport = exported;
        return root.document ? saveConfigAs(exported, ini) : exported;
      }

      const generation = streamGen;
      const base = type === PRIME_CONFIG ? null : structuredClone(args[0] ?? boardState().config);
      // Headless callers can pass text, null, or a callback returning either.
      const source = args[1];
      const text = await (source === undefined
        ? pickConfigFile(type)
        : typeof source === "function" ? source() : source);
      if (text == null) return null;
      if (!current || streamGen !== generation) throw Error("连接已变化，请重新发起文件操作");
      return parseConfig(text, base, type);
    }
    function action(name, arg) {
      const st = boardState();
      switch (name) {
        case "snapshot":
          return snapshot();
        case "read":
          return structuredClone(st.config);
        case "apply":
          requireIdleDevice();
          if (backend !== "curva") {
            const keep = ["threshold", "map", "psocFormat"];
            if (keep.some((k) => JSON.stringify(arg[k]) !== JSON.stringify(st.config[k])))
              throw Error("Prime Keys 不支持修改触摸阈值、映射或数据格式");
          }
          st.config = structuredClone(arg);
          st.dirty = true;
          // Old firmware in ITO 稳星 turns the disable sentinel into an
          // always-on noise floor (the UI must notice the read-back mismatch).
          if (backend === "curva" && oldCurvaFw && st.ito.mode === 2)
            st.config.threshold = st.config.threshold.map((v) => (v === 65535 ? 65534 : v));
          return structuredClone(st.config);
        case "save": {
          requireIdleDevice();
          const b = board();
          st.savedConfig = structuredClone(st.config);
          st.dirty = false;
          // Capture now: by the time the simulated reboot fires the page may
          // be connected to (and editing) a different board.
          const nextRole = st.config.role;
          if (b && nextRole !== b.role)
            schedule(boardTimers, () => (b.role = nextRole), 1500);
          return true;
        }
        case "calibrate":
          if (backend !== "curva") throw Error("当前硬件不支持 PSoC 校准");
          return true;
        case "psoc-link-read":
          return backend === "curva" ? { supported: true, baud: st.psocBaud } : { supported: false };
        case "psoc-link-apply":
          if (backend !== "curva" || ![230400, 222222].includes(arg))
            throw Error("设备不支持此触摸速率");
          requireIdleDevice();
          st.psocBaud = st.savedPsocBaud = arg;
          st.linkDirty = false;
          return { supported: true, baud: arg };
        case "psoc-link-save":
          if (backend !== "curva") throw Error("当前手台没有 PSoC 触摸链路");
          requireIdleDevice();
          st.savedPsocBaud = st.psocBaud;
          st.linkDirty = false;
          return true;
        case "lighting-apply":
          applySection(st, "lighting", arg);
        // falls through: both reply with what the board holds now
        case "lighting-read":
          return {
            supported: true,
            ...structuredClone(st.lighting),
            saved: !st.lightingDirty,
            dirty: st.lightingDirty,
          };
        case "lighting-save":
          return saveSection(st, "lighting");
        case "delay-save":
          return saveSection(st, "delay");
        case "delay-read":
          return delayState(st);
        case "delay-apply": {
          const buttonDelayMs = arg?.buttonDelayMs ?? 0;
          const touchDelayMs = backend === "curva" ? (arg?.touchDelayMs ?? 0) : 0;
          if (
            !Number.isInteger(buttonDelayMs) ||
            buttonDelayMs < 0 ||
            buttonDelayMs > 1000 ||
            !Number.isInteger(touchDelayMs) ||
            touchDelayMs < 0 ||
            touchDelayMs > 1000
          )
            throw Error("输入延迟参数无效（范围 0～1000 ms）");
          applySection(st, "delay", { buttonDelayMs, touchDelayMs });
          return delayState(st);
        }
        case "maintenance":
        case "lights":
          return true;
        case "curva-ito-status":
          return itoStatus(curvaIto());
        case "curva-optical": {
          if (!opticalLab) throw Error("当前设备不支持光眼检测实验");
          const selected = arg?.mask;
          if (!inRange(selected, 0, 255) || (selected !== 255 && (selected & (selected - 1))) ||
              (selected && arg?.rested !== true)) throw Error("请确认已松开");
          if (selected && curvaButtons) throw Error("手台忙碌，请退出游戏并松开按键");
          optical = { selected, ready: 0, down: 0, verified: 0, present: 0, floating: 0, paused: false };
          return { ...optical };
        }
        case "curva-ito-mode": {
          const ito = curvaIto();
          if (
            ![0, 1, 2].includes(arg?.mode) ||
            (arg.save !== undefined && typeof arg.save !== "boolean")
          )
            throw Error("Curva 触摸模式参数无效");
          requireIdleDevice();
          ito.mode = arg.mode;
          if (arg.save === true) ito.savedMode = arg.mode;
          return itoStatus(ito);
        }
        case "curva-zero-drift": {
          const ito = curvaIto();
          if (arg != null && (typeof arg !== "object" || Array.isArray(arg)))
            throw Error("零漂复位参数无效");
          if (arg?.saveRef !== undefined && typeof arg.saveRef !== "boolean")
            throw Error("零漂复位参数无效");
          if (arg?.rebuild !== undefined && typeof arg.rebuild !== "boolean")
            throw Error("重建基线参数无效");
          if (arg?.rebuild && (oldCurvaFw || ito.mode !== 2))
            throw Error("当前固件或触摸模式不支持重建基线");
          if (curvaButtons || (ito.replaced && !arg?.rebuild))
            throw Error("手台忙碌，请退出游戏并松开按键");
          // New firmware: zero-drift IS the full two-stage empty-panel
          // re-calibration. It lifts a global pause, but an isolated
          // physical channel stays isolated until it really passes
          // (hint "curva-bootcal" { isolatedPhys: [] } = panel repaired).
          if (!oldCurvaFw) {
            ito.stageOverride = null;
            ito.bootTimeline = false;
            ito.paused = false;
          }
          const isolatedNow = bootView(ito)?.zones ?? [];
          // Inject a changing touch as a range error. A truly steady press
          // is NOT distinguishable from a new baseline on physical hardware.
          // A disabled zone (threshold 65535) is skipped by the firmware, so
          // it can never fail the calibration (and always reports code 0).
          const threshold = st.config.threshold;
          const faultZones = [
            ...new Set([
              ...ito.badZones,
              ...(Array.isArray(ito.faultCodes)
                ? ito.faultCodes.flatMap((c, i) => (c ? [i] : []))
                : []),
              ...(Number.isInteger(pressed) && pressed >= 0 && pressed < 34
                ? [pressed]
                : []),
              ...isolatedNow,
            ]),
          ]
            .filter((z) => threshold[z] !== 65535)
            .sort((a, b) => a - b);
          const oldBase = [...ito.base];
          // Isolated zones are reported through the boot fields, not as a
          // sticky legacy fault (they follow the physical channel).
          ito.faultZones = faultZones.filter((z) => !isolatedNow.includes(z));
          // Same shape and key order as the real host (studio_backend.cpp);
          // the boot fields ride along only in the boot scenarios so the
          // long-standing default reply shape stays as before. The weak-
          // boost fields follow the capability instead, like the host
          // (appended last whenever curvaWeakBoost is supported); a weak
          // zone never fails the calibration (code 0).
          const bootReply = () => (bootScenario ? bootFields(ito) : {});
          const weakReply = () => weakFields(ito);
          if (faultZones.length)
            return {
              ok: false,
              faultZones,
              ...bootReply(),
              faultCodes: itoFaultCodes(ito),
              oldBase,
              newBase: oldBase,
              savedRef: false,
              ...weakReply(),
            };
          ito.drift++;
          ito.base = oldBase.map((v, i) =>
            threshold[i] === 65535 ? v
              : replacement ? v + oldPanelOffset(ito, i) : v + ((i + ito.drift) % 5) - 2,
          );
          ito.replaced = false;
          ito.haveBase = true;
          const savedRef = arg?.saveRef === true;
          if (savedRef) ito.refBase = [...ito.base];
          return {
            ok: true,
            faultZones: [],
            ...bootReply(),
            faultCodes: itoFaultCodes(ito),
            oldBase,
            newBase: [...ito.base],
            savedRef,
            ...weakReply(),
          };
        }
        case "curva-weak-boost": {
          const ito = curvaIto();
          if (!weakBoost) throw Error("当前固件不支持逐区弱区增强");
          const zone = arg?.zone,
            enabled = arg?.enabled;
          if (!inRange(zone, 0, 33) || !(enabled === null || typeof enabled === "boolean"))
            throw Error("弱区增强参数无效");
          // Firmware refusal 3: busy, calibrating or the panel is touched.
          const boot = bootView(ito);
          if (curvaButtons || Number.isInteger(pressed) || ito.calibrating ||
              (boot && boot.stage >= 1 && boot.stage <= 3))
            throw Error("手台忙碌，请松开面板后重试");
          // Firmware refusal 4: classic mode, disabled or isolated zone.
          if (!weakEligible(ito, zone) || ito.mode === 0)
            throw Error("经典模式、已禁用或已隔离的分区不支持弱区增强");
          if (enabled === null) delete ito.boostOverride[zone];
          else ito.boostOverride[zone] = enabled;
          return itoStatus(ito);
        }
        case "nfc-status":
          return structuredClone(nfc());
        case "nfc-probe":
          if (nfc().mode === "passthrough") nfc().mode = "aime";
          return structuredClone(nfc());
        case "nfc-mode":
          if (!NFC_MODES.includes(arg?.mode)) throw Error("读卡器工作模式无效");
          if (arg.mode === "passthrough" && nfc().module === "absent")
            throw Error("读卡器模块未就绪或当前模式不支持");
          nfc().mode = arg.mode;
          if (arg.mode === "passthrough") nfc().studioScan = false;
          return structuredClone(nfc());
        case "nfc-poll-pref":
          if (!NFC_POLL_PREFS.includes(arg?.pollPref))
            throw Error("读卡器轮询偏好无效");
          nfc().pollPref = arg.pollPref;
          return structuredClone(nfc());
        case "nfc-scan":
          if (typeof arg?.enabled !== "boolean")
            throw Error("读卡器主动检测开关参数无效");
          if (
            arg.enabled &&
            (nfc().module !== "ready" || nfc().mode === "passthrough")
          )
            throw Error("读卡器模块未就绪或当前模式不支持");
          if (arg.enabled && nfc().gameActive)
            throw Error("游戏正在使用读卡器");
          nfc().studioScan = arg.enabled;
          return structuredClone(nfc());
        case "nfc-light-get":
          return structuredClone(nfcLightOf());
        case "nfc-light-apply": {
          if (
            !arg ||
            typeof arg !== "object" ||
            Array.isArray(arg) ||
            typeof arg.color !== "string" ||
            !/^#[0-9a-fA-F]{6}$/.test(arg.color) ||
            !Number.isInteger(arg.brightness) ||
            arg.brightness < 0 ||
            arg.brightness > 100 ||
            typeof arg.flashOnTap !== "boolean" ||
            !NFC_IDLE_MODES.includes(arg.idleMode) ||
            !NFC_SLEEP_MINUTES.includes(arg.sleepMinutes)
          )
            throw Error("读卡器灯光参数无效");
          const color = arg.color.toLowerCase();
          if (
            color !== nfcLightOf().color ||
            arg.brightness !== nfcLightOf().brightness ||
            arg.flashOnTap !== nfcLightOf().flashOnTap ||
            arg.idleMode !== nfcLightOf().idleMode ||
            arg.sleepMinutes !== nfcLightOf().sleepMinutes
          ) {
            nfcDevice().savedLight ??= structuredClone(nfcLightOf());
            nfcLightOf().color = color;
            nfcLightOf().brightness = arg.brightness;
            nfcLightOf().flashOnTap = arg.flashOnTap;
            nfcLightOf().idleMode = arg.idleMode;
            nfcLightOf().sleepMinutes = arg.sleepMinutes;
            nfcLightOf().dirty = true;
            nfcLightOf().saved = false;
          }
          return structuredClone(nfcLightOf());
        }
        case "nfc-light-save":
          // Like the host: a busy board answers saved: false, never throws.
          if (deviceBusy) return { ...structuredClone(nfcLightOf()), saved: false };
          nfcDevice().savedLight = null;
          nfcLightOf().dirty = false;
          nfcLightOf().saved = true;
          return structuredClone(nfcLightOf());
        default:
          return unsupported();
      }
    }
    async function handle(op, args) {
      switch (op) {
        case "hello":
          return { v: 1, host: "mock", capabilities: this?.capabilities };
        case "inventory":
          return {
            boards: boards.map((b) => ({
              ...b,
              // Like the host: a role held by two boards has no game entry.
              selected: boards.filter((o) => o.role === b.role).length === 1,
              backend: b.declaresPrime ? "prime" : "psoc",
              label: `${b.path} · ${b.declaresPrime ? "Prime Zero" : "Curva Zero"} · ${b.role}P · ${b.serial.slice(-6)}`,
            })),
            primes: primes.map((p) => ({ ...p })),
          };
        case "ports":
          return boards;
        case "connect": {
          const path = args[0];
          if (!boards.some((b) => b.path === path) && !primes.some((p) => p.path && p.path === path))
            throw Error("请选择模拟设备");
          if (scenario === "diy-hub-busy" && path === "PRIME:1")
            throw Error("PRIME 游戏串口正在使用，请先退出游戏");
          stop();
          reviewedCom = null;
          current = path;
          // New link: the host bumps the stream generation and restarts seq.
          streamGen++;
          streamSeq = 0;
          streamWindowAt = null;
          streamGapOnce = false;
          if (!touchOnly())
            liveTimer = timers.setInterval(() => emit("snapshot", snapshot()), 40);
          const s = state();
          emit("connection", s);
          return s;
        }
        case "disconnect":
          stop();
          reviewedCom = null;
          current = null;
          emit("connection", { connected: false });
          return true;
        case "action":
          if (!current || touchOnly()) throw Error("尚未连接 RP2040 管理接口");
          return action(args[0], args[1]);
        case "import-config":
        case "export-config":
          return configFile(op, args);
        case "load-preferences":
          return UI().preferences();
        case "save-preferences":
          return UI().validatePreferences(args[0]);
        case "com-capabilities":
          return { available: false };
        case "com-current": {
          if (!current) return null;
          if (touchOnly())
            return { current: { touch: primeOf().port, nfc: null }, role: 1, nfcReady: false };
          if (backend === "prime-keys-only") return {};
          const nfcReady = nfc().module === "ready";
          return {
            current: {
              touch: touchPrime ? primeOf().port : comOf().touch,
              lighting: comOf().lighting,
              management: comOf().management,
              nfc: nfcReady ? comOf().nfc : null,
            },
            serial: board()?.serial || "",
            role: board()?.role || 1,
            nfcReady,
          };
        }
        case "com-preview": {
          if (!current || backend === "prime-keys-only")
            throw Error("COM 适配需要端口助手和可用的游戏串口");
          const role = touchOnly() ? Number(args?.[0] || 1) : board()?.role || 1;
          if (role !== 1 && role !== 2) throw Error("设备角色无效");
          const nfcReady = !touchOnly() && nfc().module === "ready";
          const cur = touchOnly()
            ? { touch: primeOf().port, nfc: null }
            : {
                touch: touchPrime ? primeOf().port : comOf().touch,
                lighting: comOf().lighting,
                management: comOf().management,
                nfc: nfcReady ? comOf().nfc : null,
              };
          const plan = {
            role,
            serial: touchOnly() ? null : board()?.serial || "",
            touch: role === 1 ? "COM3" : "COM4",
            lighting: touchOnly() ? null : role === 1 ? "COM21" : "COM22",
            management: touchOnly() ? null : comOf().management,
            nfc: nfcReady ? (role === 1 ? "COM1" : "COM2") : null,
            changes: [],
            stale: [],
            claims: [],
            needsAdmin: false,
          };
          for (const [kind, label] of [
            ["touch", touchOnly() || touchPrime ? `PRIME Touch ${role}P` : `ArcDeck ${role}P 触摸`],
            ["lighting", `ArcDeck ${role}P 灯光`],
            ["nfc", `ArcDeck ${role}P 读卡器`],
          ]) {
            if (!plan[kind] || cur[kind] === plan[kind]) continue;
            plan.changes.push({
              id: `MOCK\\${kind.toUpperCase()}`,
              from: cur[kind],
              to: plan[kind],
              kind,
              label,
              friendly: `${label} (${plan[kind]})`,
            });
          }
          plan.needsAdmin = plan.changes.length > 0;
          const ticket = "mock-com-" + ++comTickets;
          reviewedCom = {
            token: ticket,
            includeNfc: nfcReady,
            plan,
            current: cur,
            path: current,
            device: deviceKey(),
            role: touchOnly() ? null : board()?.role || 1,
          };
          return { token: ticket, plan, current: cur };
        }
        case "com-apply": {
          const review = reviewedCom;
          reviewedCom = null;
          if (!review || args?.[0] !== review.token)
            throw Error("COM 适配方案已过期，请重新预览");
          // Same re-checks as the WebView2 host: the ticket belongs to one
          // board/role, and a reader plan requires module == ready right now.
          if (
            review.path !== current ||
            review.device !== deviceKey() ||
            (review.role !== null && review.role !== (board()?.role || 1)) ||
            (review.includeNfc && nfc().module !== "ready")
          )
            throw Error("COM 适配目标已变化");
          const { plan } = review;
          if (touchOnly()) {
            primeOf().port = plan.touch;
          } else {
            if (touchPrime) primeOf().port = plan.touch;
            else comOf().touch = plan.touch;
            if (plan.lighting) comOf().lighting = plan.lighting;
            if (plan.management) comOf().management = plan.management;
            if (plan.nfc) comOf().nfc = plan.nfc;
          }
          return { ok: true, plan, reconnected: true, message: "端口适配完成" };
        }
        case "toggle-maximize":
          return false;
        case "migrate-binding": {
          const { serial, from, to, check } = args[0] || {};
          if (!check) return false; // the simulator never pins p1.ini / p2.ini
          // Same preflight as the WebView2 host (io/studio_backend.cpp migrate).
          const b = boards.find((x) => x.serial === serial);
          if (!b || b.role !== from) throw Error("所选手台已变化，请刷新后重试");
          if (boards.some((x) => x.role === to && x.serial !== serial))
            throw Error(`${to}P 已有其他手台在线；双打最多两台，请先拔下多余的手台`);
          return { ok: true, migrate: false };
        }
        case "prime-read": {
          const prime = connectedPrime();
          return {
            fw: prime.fw,
            thresholds: [...prime.thresholds],
            gates: [...prime.gates],
            gains: [...prime.gains],
            dirty: prime.dirty,
          };
        }
        case "prime-zone-apply": {
          const prime = connectedPrime();
          const { zones, save } = args[0] || {};
          P().validateZones(zones, prime.fw);
          for (const z of zones) {
            if (z.threshold != null) prime.thresholds[z.index] = z.threshold;
            if (z.gate != null) {
              prime.gates[z.index] = z.gate;
              prime.gains[z.index] = z.gain;
            }
          }
          prime.dirty = true;
          if (save === true) savePrime(prime);
          return handle("prime-read", []);
        }
        case "prime-save":
          return savePrime(connectedPrime());
        case "prime-reload": {
          const prime = connectedPrime();
          Object.assign(prime, structuredClone(prime.saved), { dirty: false });
          return handle("prime-read", []);
        }
        case "prime-stream":
          timers.clearInterval(streamTimer);
          streamTimer = args[0]
            ? timers.setInterval(() => emit("prime-levels", levels()), 40)
            : null;
          return !!args[0];
        case "prime-raw":
          return { raw: raw(), t: Date.now() };
        case "prime-advanced-read": {
          const prime = connectedPrime();
          const advanced = structuredClone(prime.advanced);
          const optionalReadsRejected = scenario === "prime-advanced-unsupported";
          if (optionalReadsRejected) advanced.baseTune = null;
          if (optionalReadsRejected || !P().features(prime.fw).aDelay) advanced.aDelay.fill(null);
          // The mock device uses the short 0x5B reply, which omits the last delay.
          advanced.aDelay[7] = null;
          return { fw: prime.fw, ...advanced };
        }
        case "prime-advanced-apply": {
          const prime = connectedPrime();
          const { key, value } = args[0] || {};
          P().validateAdvanced(key, value, prime.fw);
          // A-zone delays: null entries are not written (unknown stays unknown).
          prime.advanced[key] =
            key === "aDelay"
              ? value.map((v, i) => v ?? prime.advanced.aDelay[i])
              : structuredClone(value);
          prime.dirty = true;
          return handle("prime-advanced-read", []);
        }
        case "prime-manifest-fetch":
          throw Error("模拟模式离线：无法连接固件服务器");
        case "prime-firmware-choose": {
          const r = P().BUILTIN_MANIFEST.releases[0];
          chosen = {
            token: "mock-image-" + ++picks,
            name: r.filename,
            size: r.size,
            md5: scenario === "bad-md5" ? "0".repeat(32) : r.md5,
            sha256: r.sha256,
          };
          return { ...chosen };
        }
        case "prime-firmware-flash": {
          // Same order as the WebView2 host (io/prime.cpp flash): the picked
          // image must still be the one offered and pass the MD5 + SHA-256
          // whitelist before the board is switched to ISP, let alone erased.
          const request = args[0] || {},
            image = chosen;
          chosen = null;
          if (!hasTouch() || !image || request.token !== image.token)
            throw Error("PRIME 固件或设备已变化，请重新选择");
          const verified = P().verifyFirmware(image);
          if (
            request.size !== image.size ||
            request.md5 !== image.md5 ||
            request.sha256 !== image.sha256 ||
            !verified.ok
          )
            throw Error("固件 MD5 校验未通过，为防止变砖已禁止写入");
          hidLog.push("isp", "erase", "write", "verify", "reboot");
          const runningVersion = primeState().fw,
            versionVerified = verified.release.internalVer === runningVersion;
          for (let i = 1; i < 10; i++)
            schedule(
              flashTimers,
              () => emit("prime-flash-progress", { stage: "write", percent: i * 10 }),
              i * 150,
            );
          schedule(flashTimers, () => emit("prime-flash-progress", {
            stage: "done",
            percent: 100,
            runningVersion,
            versionVerified,
            coolDownSec: 10,
            note: versionVerified
              ? `写入与运行版本均已校验（内部版本 ${runningVersion}）`
              : `写入已校验，但白名单未提供内部版本，运行版本 ${runningVersion} 未比对`,
          }), 1500);
          return { started: true };
        }
        // ---- Online update drill (§四.2): no board needed except to flash ----
        case "update-check":
          return updateCheck();
        case "studio-update-start": {
          const offerId = args?.[0];
          const offer = updateDrill.offers.get(offerId);
          if (!offer || offer.kind !== "studio")
            throw Error("所选版本不在最新已签名清单中，请重新检查更新");
          return startJob("studio", offerId, offer);
        }
        case "firmware-online-flash":
          if (args?.length > 4) throw Error("刷机参数数量无效");
          return firmwareOnlineFlash(args?.[0], args?.[1], args?.[2], args?.[3]);
        case "close-guard":
        case "hold-close":
        case "cancel-close":
        case "close-window":
          return closeControl(op, args ?? []);
        case "update-job-status": {
          const job = updateDrill.jobs.get(args?.[0] ?? updateDrill.active);
          if (!job) throw Error("更新任务不存在");
          return jobView(job);
        }
        default:
          return unsupported();
      }
    }
    const host = {
      capabilities: {
        desktop: true, prime: touchPrime || diy, mock: true, rolePreflight: true,
        closeGuard: true, discardFirmwareChanges: true,
      },
      hidLog,
      get closeState() {
        const { enabled, pending, held, closed } = windowClose;
        return { enabled, pending, held, closed };
      },
      get lastConfigExport() {
        return lastConfigExport;
      },
      handle: (op, args) => handle.call(host, op, args),
      dispose,
      hint(kind, data) {
        if (kind === "press") pressed = Number.isInteger(data) ? data : null;
        if (kind === "curva-cal") curvaCal = !!data;
        if (kind === "close-request") requestClose();
        if (kind === "device-busy") deviceBusy = data === true;
        if (kind === "unsaved" && data && typeof data === "object" && current && !touchOnly()) {
          const st = boardState();
          for (const [name, field] of [
            ["main", "dirty"], ["link", "linkDirty"], ["lighting", "lightingDirty"], ["delay", "delayDirty"],
          ])
            if (typeof data[name] === "boolean") st[field] = data[name];
          if (typeof data.nfcLight === "boolean")
            Object.assign(nfcLightOf(), { dirty: data.nfcLight, saved: !data.nfcLight });
        }
        if (opticalLab && optical?.selected && kind === "curva-optical") Object.assign(optical, data);
        if ((replacement || opticalLab) && kind === "curva-buttons" && inRange(data, 0, 0x3fff))
          curvaButtons = data;
        // Hot-plug A1..A8 optical keys (bit i = A(i+1) plugged).
        if (buttonPresence && kind === "curva-presence" && inRange(data, 0, 0xff))
          curvaKeysPresent = data;
        // Curva ITO fault injection:
        // { badZones?, gap8ms?, gap100ms?, haveBase?, faultCodes? }.
        if (kind === "curva-ito" && backend === "curva" && data && typeof data === "object") {
          const ito = boardState().ito;
          if (Array.isArray(data.badZones))
            ito.badZones = data.badZones.filter((z) => Number.isInteger(z) && z >= 0 && z < 34);
          if (Number.isInteger(data.gap8ms) && data.gap8ms >= 0) ito.gap8ms = data.gap8ms;
          if (Number.isInteger(data.gap100ms) && data.gap100ms >= 0) ito.gap100ms = data.gap100ms;
          if (typeof data.haveBase === "boolean") ito.haveBase = data.haveBase;
          // faultCodes: 34 × 0..4 to inject, or null to derive from faultZones.
          if (data.faultCodes === null) ito.faultCodes = null;
          else if (
            Array.isArray(data.faultCodes) &&
            data.faultCodes.length === 34 &&
            data.faultCodes.every((c) => Number.isInteger(c) && c >= 0 && c <= 4)
          )
            ito.faultCodes = [...data.faultCodes];
        }
        // Boot calibration: { stage?: int | null, isolatedPhys?: phys[] }.
        // Any integer stage is passed through (7+ exercises "未知").
        if (kind === "curva-bootcal" && backend === "curva" && !oldCurvaFw && data && typeof data === "object") {
          const ito = boardState().ito;
          if (data.stage === null) ito.stageOverride = null;
          else if (Number.isInteger(data.stage) && data.stage >= 0) ito.stageOverride = data.stage;
          if (Array.isArray(data.isolatedPhys))
            ito.isolatedPhys = [...new Set(data.isolatedPhys.filter((p) => inRange(p, 0, 33)))].sort((a, b) => a - b);
          if (typeof data.paused === "boolean") ito.paused = data.paused;
          ito.bootTimeline = false;
        }
        // Weak-zone verdict: { noisyZones?: logical[] } (or a bare array)
        // replaces the injected noisy channels; low thresholds (< 500) are
        // judged weak on their own from the live config.
        if (kind === "curva-weak" && backend === "curva" && weakBoost) {
          const zones = Array.isArray(data) ? data : data?.noisyZones;
          if (Array.isArray(zones))
            boardState().ito.noisyZones = [...new Set(zones.filter((z) => inRange(z, 0, 33)))].sort((a, b) => a - b);
        }
        // Online update drill: { mode?, fault?, delayMs? } (null resets).
        if (kind === "update" && data && typeof data === "object") {
          if (["latest", ...Object.values(UPDATE_MODES)].includes(data.mode))
            updateDrill.mode = data.mode;
          if (data.fault === null || data.fault === "") updateDrill.fault = "";
          else if (Object.hasOwn(DRILL_FAULT_STAGE, data.fault)) updateDrill.fault = data.fault;
          if (data.delayMs === null) updateDrill.delayMs = null;
          else if (Number.isInteger(data.delayMs) && data.delayMs >= 0)
            updateDrill.delayMs = data.delayMs;
        }
        if (kind === "curva-stream" && data?.gap === true) streamGapOnce = true;
        if (kind === "tap") tapUntil = Date.now() + 800;
        if (kind === "touch-board" && typeof data === "string") touchTarget = data;
        if (kind === "nfc-module" && NFC_MODULES.includes(data)) {
          nfc().module = data;
          if (data !== "ready") {
            nfc().studioScan = false;
            nfc().cardPresent = false;
          }
        }
        if (kind === "nfc-tap") {
          if (!data) {
            nfc().cardPresent = false;
            return;
          }
          if (!NFC_CARD_TYPES.includes(data.type)) return;
          nfc().eventSeq =
            nfc().eventSeq >= 65535 ? 1 : nfc().eventSeq + 1;
          nfc().cardPresent =
            data.cardPresent !== undefined ? !!data.cardPresent : true;
          const hasBalance = !!data.hasBalance;
          nfc().card = {
            type: data.type,
            id: String(data.id ?? ""),
            hasBalance,
            balance: hasBalance ? data.balance : null,
            currency: hasBalance ? data.currency : null,
          };
        }
      },
    };
    return host;
  }
  if (typeof module !== "undefined" && module.exports) module.exports = { create };
  else root.ArcDeckMockHost = { create };
})(typeof window === "undefined" ? globalThis : window);
