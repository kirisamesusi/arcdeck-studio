// In-browser simulation host for the "mock" Transport. Lets the unchanged UI
// be reviewed for every backend without hardware:
//   index.html?transport=mock&backend=curva|prime-combo|prime-keys-only|prime-touch-only
//   &scenario=dual-1p   two boards both reporting 1P (role-switch wizard)
//   &scenario=bad-md5   PRIME firmware picker returns a non-whitelisted image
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
    const keys = backend !== "prime-touch-only",
      touchPrime = backend.startsWith("prime") && backend !== "prime-keys-only",
      start = Date.now();
    const boards = keys
      ? (scenario === "dual-1p" ? [1, 2] : [1]).map((n) => ({
          role: 1,
          serial: "MOCK00000000000" + n,
          declaresPrime: backend !== "curva",
          path: "MOCK" + n,
          location: "PCIROOT(0)#USB(" + n + ")",
          hub: "HUB" + n,
          hid: true,
          live: -1,
          pinned: false,
          selected: scenario !== "dual-1p",
          primePort: "",
          pairNeeded: false,
          primeLocation: "",
        }))
      : [];
    // A PRIME board without Prime Keys is opened through its own handle.
    const primes = touchPrime
      ? [
          {
            port: "COM9",
            location: "PCIROOT(0)#USB(1)#USB(4)",
            hub: "HUB1",
            ...(keys ? {} : { path: "PRIME:1" }),
          },
        ]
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
    let current = null,
      config = defaults(),
      pressed = null,
      tapUntil = 0,
      liveTimer = null,
      streamTimer = null;
    const board = () => boards.find((b) => b.path === current);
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
    const raw = () =>
      Array.from({ length: 34 }, (_, i) =>
        Math.round(
          3 + 3 * Math.abs(Math.sin((Date.now() - start) / 170 + i)) +
            (pressed === i ? 44 + 6 * Math.sin(Date.now() / 90) : 0),
        ),
      );
    function snapshot() {
      const t = Date.now() - start;
      // dual-1p: the simulated player keeps tapping the second board only.
      const buttons =
        scenario !== "dual-1p"
          ? 1 << (Math.floor(t / 600) % 10)
          : Date.now() < tapUntil ||
              (current === "MOCK2" && Math.floor(t / 400) % 3 === 0)
            ? 1
            : 0;
      const curva = backend === "curva";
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
        raw: Array.from({ length: 34 }, (_, i) =>
          curva
            ? Math.round(14000 + i * 57 + (Math.floor(t / 600) % 34 === i ? 3400 : 0))
            : 0,
        ),
        baseline: Array.from({ length: 34 }, (_, i) => (curva ? 14000 + i * 57 : 0)),
        active: Array.from(
          { length: 34 },
          (_, i) => curva && Math.floor(t / 600) % 34 === i,
        ),
      };
    }
    function state() {
      return {
        connected: true,
        sim: true,
        backend,
        path: current,
        info: keys ? info() : null,
        config: keys ? structuredClone(config) : null,
        prime: touchPrime
          ? { connected: true, fw: prime.fw, port: primes[0].port, location: primes[0].location }
          : null,
      };
    }
    function levels() {
      const r = raw();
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
            timers.setTimeout(() => (b.role = config.role), 1500);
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
          return { supported: true, saved: true, lightColor: "#579bff" };
        case "lighting-apply":
          return { supported: true, saved: true, ...arg };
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
              backend: b.declaresPrime ? "prime" : "psoc",
              label: `${b.path} · ${b.declaresPrime ? "Prime Zero" : "Curva Zero"} · ${b.role}P · ${b.serial.slice(-6)}`,
            })),
            primes,
          };
        case "ports":
          return boards;
        case "connect": {
          const path = args[0];
          if (keys ? !boards.some((b) => b.path === path) : !String(path).startsWith("PRIME:"))
            throw Error("请选择模拟设备");
          stop();
          current = path;
          config = { ...defaults(), role: board()?.role || 1 };
          if (keys)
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
          if (!current) throw Error("尚未连接设备");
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
        case "migrate-binding":
          return false;
        case "prime-read":
          if (!touchPrime || !current) throw Error("未连接 PRIME 触摸板");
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
          return {
            token: "mock-image",
            name: r.filename,
            size: r.size,
            md5: scenario === "bad-md5" ? "0".repeat(32) : r.md5,
            sha256: r.sha256,
          };
        }
        case "prime-firmware-flash":
          for (let i = 1; i <= 10; i++)
            timers.setTimeout(
              () => emit("prime-flash-progress", { stage: i < 10 ? "write" : "done", percent: i * 10 }),
              i * 150,
            );
          return { started: true };
        default:
          return unsupported();
      }
    }
    const host = {
      capabilities: { desktop: true, prime: touchPrime, mock: true },
      handle: (op, args) => handle.call(host, op, args),
      hint(kind, data) {
        if (kind === "press") pressed = Number.isInteger(data) ? data : null;
        if (kind === "tap") tapUntil = Date.now() + 800;
      },
    };
    return host;
  }
  if (typeof module !== "undefined" && module.exports) module.exports = { create };
  else root.ArcDeckMockHost = { create };
})(typeof window === "undefined" ? globalThis : window);
