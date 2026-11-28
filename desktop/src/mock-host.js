// In-browser simulation host for the "mock" Transport. Lets the unchanged UI
// be reviewed for every backend without hardware:
//   index.html?transport=mock&backend=curva|prime-combo|prime-keys-only|prime-touch-only
//   &scenario=dual-1p    two boards both reporting 1P (role-switch wizard)
//   &scenario=dual-1p-2p two 1P boards plus one 2P (wizard must refuse: 2P taken)
//   &scenario=diy-hub    two Prime Keys + two PRIME Touch on one external hub
//                        (pairing guide; the player keeps touching PRIME:2)
//   &scenario=diy-hub-busy  same, but PRIME:1 cannot be opened (game holds it)
//   &scenario=bad-md5    PRIME firmware picker returns a non-whitelisted image
// Development aid only; excluded from the release package.
(function (root) {
  "use strict";
  // Browser: globals from the page's <script> tags; Node tests: CommonJS.
  const load = (name, file) =>
    root[name] || (typeof require === "function" ? require(file) : undefined);
  const P = () => load("ArcDeckPrime", "./prime-model.js");
  const UI = () => load("ArcDeckUI", "./ui-model.js");
  const defaults = () => ({
    threshold: Array(34).fill(2000),
    map: Array.from({ length: 34 }, (_, i) => i),
    key: [26, 8, 7, 6, 27, 29, 4, 20, 58, 59, 60, 61, 62, 63],
    role: 1,
    activeHigh: 0,
    debounceMs: 2,
    psocFormat: 0,
  });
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
    // Same shape as docs/TRANSPORT.md "prime-advanced-read".
    const prime = {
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
        // 0x5B answered with 16 bytes: the eighth delay is unknown.
        aDelay: [0, 0, 0, 0, 0, 0, 0, null],
        zoneFilter: Array(34).fill(3),
      },
      dirty: false,
    };
    // PRIME .bin picked by "prime-firmware-choose" and the flash stages the
    // simulated board went through (tests: refused images never reach erase).
    let chosen = null,
      picks = 0;
    const hidLog = [];
    let current = null,
      config = defaults(),
      delayState = { buttonDelayMs: 0, touchDelayMs: 0 },
      pressed = null,
      curvaCal = false,
      tapUntil = 0,
      liveTimer = null,
      streamTimer = null;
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
      version: "0.2.0-mock",
      serial: board()?.serial || "MOCKPRIME",
      protocol: 1,
      schema: 1,
      flash: 2097152,
      bootRole: board()?.role || 1,
      inputPresenceMask: 1023,
      lightingPolicy: 1,
      ioHid: 1,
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
      const buttons =
        count === 1
          ? 1 << (Math.floor(t / 600) % 10)
          : Date.now() < tapUntil ||
              (current === "MOCK2" && Math.floor(t / 400) % 3 === 0)
            ? 1
            : 0;
      const curva = backend === "curva";
      const pressPhys =
        curva && curvaCal && Number.isInteger(pressed) && pressed >= 0 && pressed < 34
          ? config.map[pressed]
          : null;
      const rawArr = Array.from({ length: 34 }, (_, i) => {
        if (!curva) return 0;
        const base = 14000 + i * 57;
        if (curvaCal) {
          const noise = Math.round(12 + 12 * Math.abs(Math.sin(t / 170 + i)));
          const touch =
            pressPhys === i ? Math.round(3200 + 180 * Math.sin(t / 90)) : 0;
          return base + noise + touch;
        }
        return Math.round(base + (Math.floor(t / 600) % 34 === i ? 3400 : 0));
      });
      const baseArr = Array.from({ length: 34 }, (_, i) =>
        curva ? 14000 + i * 57 : 0,
      );
      return {
        uptime: t,
        frames: curva ? Math.floor(t / 5) : 0,
        errors: 0,
        overflow: 0,
        age: curva ? 3 : 0xffffffff,
        buttons,
        calibrated: curva,
        maintenance: false,
        dirty: false,
        game: false,
        psocOnline: curva,
        raw: rawArr,
        baseline: baseArr,
        active: Array.from({ length: 34 }, (_, i) => {
          if (!curva) return false;
          if (curvaCal)
            return rawArr[config.map[i]] - baseArr[config.map[i]] > config.threshold[i];
          return Math.floor(t / 600) % 34 === i;
        }),
      };
    }
    function state() {
      return {
        connected: true,
        sim: true,
        backend: touchOnly() ? "prime-touch-only" : backend,
        path: current,
        info: touchOnly() ? null : info(),
        config: touchOnly() ? null : structuredClone(config),
        prime: hasTouch()
          ? { connected: true, fw: prime.fw, port: primeOf().port, location: primeOf().location }
          : null,
      };
    }
    function levels() {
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
      liveTimer = streamTimer = null;
      curvaCal = false;
      pressed = null;
      clearBucket(flashTimers);
    }
    function dispose() {
      stop();
      clearBucket(boardTimers);
      current = null;
    }
    const unsupported = () => {
      throw Error("模拟模式不支持此操作");
    };
    function action(name, arg) {
      switch (name) {
        case "read":
          return structuredClone(config);
        case "apply":
          if (backend !== "curva") {
            const keep = ["threshold", "map", "psocFormat"];
            if (keep.some((k) => JSON.stringify(arg[k]) !== JSON.stringify(config[k])))
              throw Error("Prime Keys 不支持修改触摸阈值、映射或数据格式");
          }
          config = structuredClone(arg);
          return structuredClone(config);
        case "save": {
          const b = board();
          if (b && config.role !== b.role)
            schedule(boardTimers, () => (b.role = config.role), 1500);
          return true;
        }
        case "calibrate":
          if (backend !== "curva") throw Error("当前硬件不支持 PSoC 校准");
          return true;
        case "psoc-link-read":
          return backend === "curva" ? { supported: true, baud: 230400 } : { supported: false };
        case "psoc-link-apply":
          if (backend !== "curva") throw Error("设备不支持此触摸速率");
          return { supported: true, baud: arg };
        case "lighting-read":
          return { supported: true, saved: true, lightColor: "#579bff", lightBrightness: 50 };
        case "lighting-apply":
          return { supported: true, saved: true, ...arg };
        case "delay-read":
          return {
            supported: true,
            saved: true,
            dirty: false,
            maxDelayMs: 1000,
            buttonDelayMs: delayState.buttonDelayMs,
            touchDelayMs: backend === "curva" ? delayState.touchDelayMs : 0,
          };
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
          delayState = { buttonDelayMs, touchDelayMs };
          return {
            supported: true,
            saved: true,
            dirty: false,
            maxDelayMs: 1000,
            ...delayState,
          };
        }
        case "maintenance":
        case "lights":
          return true;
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
          current = path;
          config = { ...defaults(), role: board()?.role || 1 };
          if (!touchOnly())
            liveTimer = timers.setInterval(() => emit("snapshot", snapshot()), 40);
          const s = state();
          emit("connection", s);
          return s;
        }
        case "disconnect":
          stop();
          current = null;
          emit("connection", { connected: false });
          return true;
        case "action":
          if (!current || touchOnly()) throw Error("尚未连接 RP2040 管理接口");
          return action(args[0], args[1]);
        case "load-preferences":
          return UI().preferences();
        case "save-preferences":
          return UI().validatePreferences(args[0]);
        case "com-capabilities":
          return { available: false };
        case "com-current":
          return null;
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
        case "prime-read":
          if (!current || !hasTouch()) throw Error("未连接 PRIME 触摸板");
          return {
            fw: prime.fw,
            thresholds: [...prime.thresholds],
            gates: [...prime.gates],
            gains: [...prime.gains],
            dirty: prime.dirty,
          };
        case "prime-zone-apply": {
          const { zones, save } = args[0] || {};
          P().validateZones(zones, prime.fw);
          for (const z of zones) {
            if (z.threshold !== undefined) prime.thresholds[z.index] = z.threshold;
            if (z.gate !== undefined) {
              prime.gates[z.index] = z.gate;
              prime.gains[z.index] = z.gain;
            }
          }
          prime.dirty = !save;
          return handle("prime-read", []);
        }
        case "prime-save":
          prime.dirty = false;
          return true;
        case "prime-reload":
          prime.dirty = false;
          return handle("prime-read", []);
        case "prime-stream":
          timers.clearInterval(streamTimer);
          streamTimer = args[0]
            ? timers.setInterval(() => emit("prime-levels", levels()), 40)
            : null;
          return !!args[0];
        case "prime-raw":
          return { raw: raw(), t: Date.now() };
        case "prime-advanced-read":
          return { fw: prime.fw, ...structuredClone(prime.advanced) };
        case "prime-advanced-apply": {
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
          if (
            request.size !== image.size ||
            request.md5 !== image.md5 ||
            request.sha256 !== image.sha256 ||
            !P().verifyFirmware(image).ok
          )
            throw Error("固件 MD5 校验未通过，为防止变砖已禁止写入");
          hidLog.push("isp", "erase", "write", "verify", "reboot");
          for (let i = 1; i <= 10; i++)
            schedule(
              flashTimers,
              () => emit("prime-flash-progress", { stage: i < 10 ? "write" : "done", percent: i * 10 }),
              i * 150,
            );
          return { started: true };
        }
        default:
          return unsupported();
      }
    }
    const host = {
      capabilities: { desktop: true, prime: touchPrime || diy, mock: true, rolePreflight: true },
      hidLog,
      handle: (op, args) => handle.call(host, op, args),
      dispose,
      hint(kind, data) {
        if (kind === "press") pressed = Number.isInteger(data) ? data : null;
        if (kind === "curva-cal") curvaCal = !!data;
        if (kind === "tap") tapUntil = Date.now() + 800;
        if (kind === "touch-board" && typeof data === "string") touchTarget = data;
      },
    };
    return host;
  }
  if (typeof module !== "undefined" && module.exports) module.exports = { create };
  else root.ArcDeckMockHost = { create };
})(typeof window === "undefined" ? globalThis : window);
