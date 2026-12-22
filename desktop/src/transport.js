// Unified front-end Transport (ARCDECK_ROUNDTABLE_HANDOFF.md §6.5).
// renderer.js only talks to `ArcDeckTransport.create()`; it never touches
// Electron or Win32 APIs. Adapters, in selection order:
//   1. `?transport=<name>` override (mock | webview2 | electron | registered)
//   2. webview2  – window.chrome.webview, JSON envelope (docs/TRANSPORT.md):
//                  req {v:1,t:"req",id,op,args} → res {v:1,t:"res",id,ok,result|error}
//                  host push {v:1,t:"evt",op,data}
//   3. electron  – legacy preload bridge window.arcdeckHost (compatibility)
//   4. adapters registered with ArcDeckTransport.register() whose detect()
//      passes – reserved for a future WebSerial + WebHID tuning page
//   5. unavailable – read-only defaults so the UI still renders
(function (root) {
  "use strict";
  const PROTOCOL = 1;
  const OPS = Object.freeze([
    // Electron alpha.12 channels (unchanged names and argument order)
    "ports",
    "inventory",
    "bind-board",
    "connect",
    "disconnect",
    "action",
    "export-config",
    "import-config",
    "export-csv",
    "choose-firmware",
    "install-firmware",
    "enter-boot",
    "load-preferences",
    "save-preferences",
    "toggle-maximize",
    "enter-cabinet-mode",
    "exit-cabinet-mode",
    "toggle-cabinet-mode",
    "minimize-window",
    "com-capabilities",
    "com-current",
    "com-preview",
    "com-apply",
    // M2B additions
    "hello",
    "migrate-binding",
    "prime-read",
    "prime-zone-apply",
    "prime-save",
    "prime-reload",
    "prime-stream",
    "prime-raw",
    "prime-advanced-read",
    "prime-advanced-apply",
    "prime-manifest-fetch",
    "prime-firmware-choose",
    "prime-firmware-flash",
    // Online update (ONLINE_UPDATE_ARCHITECTURE.md §四.2)
    "update-check",
    "studio-update-start",
    "firmware-online-flash",
    "update-job-status",
    // Native window close interception (io/studio_close.hpp)
    "close-guard",
    "hold-close",
    "cancel-close",
    "close-window",
  ]);
  const EVENTS = Object.freeze([
    "snapshot",
    "connection",
    "fault",
    "update-progress",
    "update-result",
    "window-state",
    "com-status",
    "lighting-status",
    "prime-levels",
    "prime-flash-progress",
    "close-requested",
  ]);
  /* DEV_PREVIEW_START */
  // The window belongs to the real host even while a mock device is previewed.
  const WINDOW_OPS = new Set([
      "toggle-maximize", "close-guard", "hold-close", "cancel-close", "close-window",
      "enter-cabinet-mode", "exit-cabinet-mode", "toggle-cabinet-mode", "minimize-window",
    ]),
    WINDOW_EVENTS = new Set(["window-state", "close-requested"]);
  /* DEV_PREVIEW_END */
  // Ops that wait on the user (dialogs, UAC) or on long device work.
  const LONG_OPS = new Set([
    "bind-board",
    "export-config",
    "import-config",
    "export-csv",
    "choose-firmware",
    "install-firmware",
    "com-preview",
    "com-apply",
    "prime-firmware-choose",
    "prime-firmware-flash",
    // May outlive the 60 s local fallback; the page keeps waiting for it.
    "update-check",
  ]);
  const DEFAULT_TIMEOUT = 30000,
    LONG_TIMEOUT = 15 * 60000;
  const UNAVAILABLE = "未检测到 ArcDeck 桌面宿主（WebView2），此操作不可用";
  const registry = [];
  function register(name, factory) {
    if (
      typeof name !== "string" ||
      typeof factory?.detect !== "function" ||
      typeof factory.create !== "function"
    )
      throw Error("Transport 适配器无效");
    registry.push({ name, ...factory });
  }
  function toError(error) {
    const e = Error(
      typeof error === "string" ? error : error?.message || "宿主返回错误",
    );
    if (error && typeof error === "object" && "code" in error) e.code = error.code;
    return e;
  }
  function webview2Adapter(webview, emit, options = {}) {
    const pending = new Map(),
      timers = options.timers || root;
    let nextId = 1;
    webview.addEventListener("message", (event) => {
      let m = event.data;
      if (typeof m === "string")
        try {
          m = JSON.parse(m);
        } catch {
          return;
        }
      if (!m || m.v !== PROTOCOL) return;
      if (m.t === "res") {
        const entry = pending.get(m.id);
        if (!entry) return;
        pending.delete(m.id);
        timers.clearTimeout(entry.timer);
        if (m.ok) entry.resolve(m.result);
        else entry.reject(toError(m.error));
      } else if (m.t === "evt" && EVENTS.includes(m.op)) emit(m.op, m.data);
    });
    return {
      kind: "webview2",
      call(op, args) {
        const id = nextId++;
        return new Promise((resolve, reject) => {
          const timer = timers.setTimeout(
            () => {
              pending.delete(id);
              reject(Error("宿主应答超时：" + op));
            },
            LONG_OPS.has(op) ? LONG_TIMEOUT : DEFAULT_TIMEOUT,
          );
          pending.set(id, { resolve, reject, timer });
          try {
            webview.postMessage({ v: PROTOCOL, t: "req", id, op, args });
          } catch (error) {
            pending.delete(id);
            timers.clearTimeout(timer);
            reject(error);
          }
        });
      },
      pending: () => pending.size,
    };
  }
  function electronAdapter(host, emit) {
    for (const name of EVENTS) host.on(name, (data) => emit(name, data));
    return {
      kind: "electron",
      // main.cjs gates BOOTSEL writes on CURRENT.UF2 (uf2.cjs installToBootsel)
      capabilities: { desktop: true, prime: false, bootselVerify: true },
      call: (op, args) => host.call(op, ...args),
    };
  }
  // Hosts implemented in JS (mock simulator, unavailable defaults).
  function handlerAdapter(kind, host) {
    return {
      kind,
      capabilities: host.capabilities,
      call: async (op, args) => host.handle(op, args),
      dispose: host.dispose,
      hint: host.hint,
    };
  }
  function unavailableHost(env) {
    const prefs = () => env.ArcDeckUI?.preferences?.() ?? {};
    return {
      capabilities: { desktop: false, prime: false },
      handle(op, args) {
        switch (op) {
          case "hello":
            return { v: PROTOCOL, host: "unavailable" };
          case "inventory":
            return { boards: [], primes: [], unavailable: true };
          case "ports":
            return [];
          case "com-capabilities":
            return { available: false };
          case "load-preferences":
            return prefs();
          case "save-preferences":
            return env.ArcDeckUI?.validatePreferences?.(args[0]) ?? args[0];
          default:
            throw Error(UNAVAILABLE);
        }
      },
    };
  }
  function query(env) {
    try {
      return new URLSearchParams(env.location?.search || "");
    } catch {
      return new URLSearchParams();
    }
  }
  // One in-flight load per page and script: concurrent callers share it, so
  // the same <script> is never inserted twice. A failed load may be retried.
  const scriptLoads = new WeakMap();
  function loadScript(env, src) {
    let loads = scriptLoads.get(env);
    if (!loads) scriptLoads.set(env, (loads = new Map()));
    if (loads.has(src)) return loads.get(src);
    const promise = new Promise((resolve, reject) => {
      const s = env.document.createElement("script");
      s.src = src;
      s.onload = resolve;
      s.onerror = () => reject(Error("无法加载 " + src));
      env.document.head.append(s);
    }).catch((error) => {
      loads.delete(src);
      throw error;
    });
    loads.set(src, promise);
    return promise;
  }
  async function selectAdapter(env, emit, options) {
    const params = query(env),
      forced = options.kind || params.get("transport");
    if (forced === "mock") {
      if (!env.ArcDeckMockHost) await loadScript(env, "mock-host.js");
      const host = env.ArcDeckMockHost.create({
        backend: options.backend || params.get("backend") || "curva",
        scenario: options.scenario || params.get("scenario") || "",
        emit,
        timers: options.timers || env,
      });
      return handlerAdapter("mock", host);
    }
    const webview = env.chrome?.webview;
    if ((!forced || forced === "webview2") && webview)
      return webview2Adapter(webview, emit, options);
    if ((!forced || forced === "electron") && env.arcdeckHost)
      return electronAdapter(env.arcdeckHost, emit);
    for (const entry of registry)
      if ((!forced || forced === entry.name) && (await entry.detect(env)))
        return { kind: entry.name, ...(await entry.create(env, emit)) };
    return handlerAdapter("unavailable", unavailableHost(env));
  }
  function create(options = {}) {
    const env = options.env || root,
      listeners = new Map(EVENTS.map((name) => [name, new Set()]));
    const deliver = (name, data) => {
      for (const fn of listeners.get(name) || []) {
        try {
          fn(data);
        } catch (error) {
          env.console?.error?.(error);
        }
      }
    };
    let emit = deliver;
    /* DEV_PREVIEW_START */
    let realAdapter = null,
      activeAdapter = null,
      realKind = "pending",
      realCaps = { desktop: false, prime: false },
      previewEpoch = 0;
    const emitFor = (cell) => (name, data) => {
      if (
        activeAdapter &&
        cell.adapter !== activeAdapter &&
        !(WINDOW_EVENTS.has(name) && cell.adapter === realAdapter)
      )
        return;
      deliver(name, data);
    };
    const realCell = { adapter: null };
    emit = emitFor(realCell);
    /* DEV_PREVIEW_END */
    const facade = {
      kind: "pending",
      capabilities: { desktop: false, prime: false },
      on(name, fn) {
        if (!listeners.has(name)) throw Error("未知事件：" + name);
        listeners.get(name).add(fn);
        return () => listeners.get(name).delete(fn);
      },
      async call(op, ...args) {
        if (!OPS.includes(op)) throw Error("未知操作");
        const adapter = await facade.ready;
        /* DEV_PREVIEW_START */
        if (WINDOW_OPS.has(op) && realAdapter)
          return realAdapter.call(op, args);
        if (activeAdapter) return activeAdapter.call(op, args);
        /* DEV_PREVIEW_END */
        return adapter.call(op, args);
      },
      // Simulation-only side channel (e.g. "press" a zone in mock mode).
      hint(kind, data) {
        facade.ready
          .then((adapter) => {
            /* DEV_PREVIEW_START */
            if (activeAdapter) {
              activeAdapter.hint?.(kind, data);
              return;
            }
            /* DEV_PREVIEW_END */
            adapter.hint?.(kind, data);
          })
          .catch(() => {});
      },
      /* DEV_PREVIEW_START */
      async setPreview(mode) {
        // Validate before anything is torn down: a bad mode changes nothing.
        if (
          ![
            "real",
            "curva",
            "prime-combo",
            "prime-keys-only",
            "prime-touch-only",
          ].includes(mode)
        )
          throw Error("未知预览模式：" + mode);
        const epoch = ++previewEpoch;
        await facade.ready;
        if (epoch !== previewEpoch) return;
        const useReal = () => {
          activeAdapter = realAdapter;
          facade.kind = realKind;
          facade.capabilities = { ...realCaps };
        };
        // Detach the previous mock first (its late events are then dropped),
        // and dispose exactly that instance — never whatever is active after
        // the await, which may already be a newer adapter.
        const prev = activeAdapter;
        if (prev && prev !== realAdapter) {
          useReal();
          await prev.call("disconnect", []).catch(() => {});
          prev.dispose?.();
          if (epoch !== previewEpoch) return;
        }
        if (mode === "real") {
          useReal();
          return;
        }
        let host;
        try {
          if (!env.ArcDeckMockHost) await loadScript(env, "mock-host.js");
          if (epoch !== previewEpoch) return;
          const mockCell = { adapter: null };
          host = env.ArcDeckMockHost.create({
            backend: mode,
            scenario: "",
            emit: emitFor(mockCell),
            timers: options.timers || env,
          });
          const adapter = handlerAdapter("mock", host);
          mockCell.adapter = adapter;
          activeAdapter = adapter;
        } catch (error) {
          // Superseded: the newer call owns the routing. Otherwise fall back
          // cleanly to the real host before reporting the failure.
          if (epoch !== previewEpoch) return;
          host?.dispose?.();
          useReal();
          throw error;
        }
        facade.kind = "mock";
        facade.capabilities = {
          desktop: !!host.capabilities?.desktop,
          prime: !!host.capabilities?.prime,
          ...host.capabilities,
        };
      },
      /* DEV_PREVIEW_END */
    };
    facade.ready = (async () => {
      const adapter = await selectAdapter(env, emit, options);
      /* DEV_PREVIEW_START */
      realCell.adapter = adapter;
      realAdapter = activeAdapter = adapter;
      /* DEV_PREVIEW_END */
      let caps = adapter.capabilities;
      if (!caps)
        try {
          const hello = await adapter.call("hello", [
            { v: PROTOCOL, client: "arcdeck-studio" },
          ]);
          caps = hello?.capabilities;
        } catch {}
      facade.kind = adapter.kind;
      facade.capabilities = {
        desktop: !!(caps?.desktop ?? adapter.kind === "webview2"),
        prime: !!caps?.prime,
        ...caps,
      };
      /* DEV_PREVIEW_START */
      realKind = facade.kind;
      realCaps = { ...facade.capabilities };
      /* DEV_PREVIEW_END */
      return adapter;
    })();
    return facade;
  }
  const api = {
    PROTOCOL,
    OPS,
    EVENTS,
    LONG_OPS,
    UNAVAILABLE,
    register,
    create,
    webview2Adapter,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.ArcDeckTransport = api;
})(typeof window === "undefined" ? globalThis : window);
