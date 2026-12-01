// Backend capability matrix (ARCDECK_ROUNDTABLE_HANDOFF.md §6.2).
// DOM nodes declare `data-cap="a b !c"`: shown when any positive token is in
// the active set (or none are listed) and no `!token` is. Hidden nodes are
// removed from layout, made inert and have every form control disabled, so a
// greyed-out but still editable control (e.g. SVG <foreignObject>) cannot leak.
(function (root) {
  "use strict";
  const BACKENDS = Object.freeze([
    "curva",
    "prime-combo",
    "prime-keys-only",
    "prime-touch-only",
  ]);
  const MATRIX = Object.freeze({
    none: Object.freeze(["idle"]),
    curva: Object.freeze([
      "touch",
      "touch-curva",
      "curva-stats",
      "keys",
      "leds",
      "role",
      "serial-curva",
      "psoc-link",
      "uf2",
      "uf2-curva",
      "config-curva",
      "rp2040",
      "nfc",
    ]),
    "prime-combo": Object.freeze([
      "touch",
      "touch-prime",
      "prime",
      "keys",
      "leds",
      "role",
      "com-prime",
      "uf2",
      "uf2-prime-keys",
      "config-prime",
      "rp2040",
      "nfc",
    ]),
    "prime-keys-only": Object.freeze([
      "keys",
      "keys-only",
      "leds",
      "role",
      "uf2",
      "uf2-prime-keys",
      "config-keys",
      "rp2040",
      "nfc",
    ]),
    "prime-touch-only": Object.freeze([
      "touch",
      "touch-prime",
      "prime",
      "com-prime",
      "config-prime",
      "no-keys",
    ]),
  });
  const LABELS = Object.freeze({
    none: "ArcDeck",
    curva: "Curva 控制器",
    "prime-combo": "Prime 合一 (Touch + Keys)",
    "prime-keys-only": "Prime Keys",
    "prime-touch-only": "Prime Touch",
  });
  // UF2 target_kind accepted for each RP2040-bearing backend (§4.5 / §6.2).
  const UF2_KIND = Object.freeze({
    curva: 1,
    "prime-combo": 2,
    "prime-keys-only": 2,
  });
  const PRIME_KEYS_PRODUCTS = new Set(["ArcDeck Prime Zero Keys"]);
  function declaresPrimeKeys(info) {
    return (
      !!info &&
      (info.touchBackend === "prime" ||
        info.hwRole === "prime-keys" ||
        info.touchSupported === 0 ||
        PRIME_KEYS_PRODUCTS.has(info.product))
    );
  }
  // Normalises a host connection state to one of BACKENDS (or "none").
  // The WebView2 host reports `backend` directly; the Electron compatibility
  // host still reports the touch source ("psoc" | "prime") of the RP2040.
  function resolveBackend(state) {
    if (!state?.connected) return "none";
    if (BACKENDS.includes(state.backend)) return state.backend;
    const touch = !!state.prime?.connected;
    if (!state.info) return touch ? "prime-touch-only" : "none";
    const keys = state.backend === "prime" || declaresPrimeKeys(state.info);
    if (keys) return touch ? "prime-combo" : "prime-keys-only";
    return "curva";
  }
  // `env.nfcComReady` (NFC_READER_CONTRACT.md §4.3): true only when
  // `com-current` reports `nfcReady === true` with a string `current.nfc`,
  // i.e. the firmware module is ready and Windows enumerates a live MI_09.
  // It adds the 4th COM slot ("com-nfc"); the reader tab itself never
  // depends on it. Only RP2040 backends ("nfc") can own an MI_09 port.
  function capabilities(backend, env = {}) {
    const caps = new Set(
      typeof backend === "string" && Object.hasOwn(MATRIX, backend)
        ? MATRIX[backend]
        : MATRIX.none,
    );
    if (env.desktop) caps.add("desktop");
    else caps.add("web");
    if (env.nfcComReady === true && caps.has("nfc")) caps.add("com-nfc");
    return caps;
  }
  function visible(spec, caps) {
    const tokens = String(spec || "")
      .split(/\s+/)
      .filter(Boolean);
    const positive = tokens.filter((t) => !t.startsWith("!")),
      negative = tokens.filter((t) => t.startsWith("!")).map((t) => t.slice(1));
    if (negative.some((t) => caps.has(t))) return false;
    return !positive.length || positive.some((t) => caps.has(t));
  }
  const FORM = "input, select, textarea, button",
    HIDDEN = "[data-cap][hidden]",
    LOCK = "data-cap-lock";
  // 1. show/hide every [data-cap] node;
  // 2. give controls that left a hidden node back the disabled state they had
  //    before it was hidden ("lock" = was enabled, "keep" = was disabled);
  // 3. run `update` (the page's own enable/disable logic);
  // 4. force-disable every control still inside a hidden node, so no later
  //    render pass can leave an editable control behind a hidden capability.
  function syncCapabilities(scope, caps, update) {
    for (const el of scope.querySelectorAll("[data-cap]")) {
      const show = visible(el.getAttribute("data-cap"), caps);
      el.toggleAttribute("hidden", !show);
      el.toggleAttribute("inert", !show);
    }
    for (const el of scope.querySelectorAll("[" + LOCK + "]")) {
      if (el.closest(HIDDEN)) continue;
      if (el.getAttribute(LOCK) === "lock") el.disabled = false;
      el.removeAttribute(LOCK);
    }
    update?.();
    for (const el of scope.querySelectorAll(
      HIDDEN + " :is(" + FORM + "), " + HIDDEN + ":is(" + FORM + ")",
    )) {
      if (!el.hasAttribute(LOCK))
        el.setAttribute(LOCK, el.disabled ? "keep" : "lock");
      el.disabled = true;
    }
  }
  const api = {
    BACKENDS,
    MATRIX,
    LABELS,
    UF2_KIND,
    declaresPrimeKeys,
    resolveBackend,
    capabilities,
    visible,
    syncCapabilities,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.ArcDeckCaps = api;
})(typeof window === "undefined" ? globalThis : window);
