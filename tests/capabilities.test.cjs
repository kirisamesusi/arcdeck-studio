"use strict";
// §6.2 page-level visibility matrix for curva / prime-combo / prime-keys-only /
// prime-touch-only, checked against the real index.html markup and the
// renderer's generated SVG <foreignObject> editors.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Caps = require("../desktop/src/capabilities.js");

const src = path.join(__dirname, "../desktop/src");
const html = fs.readFileSync(path.join(src, "index.html"), "utf8");
const renderer = fs.readFileSync(path.join(src, "renderer.js"), "utf8");

// Minimal HTML tree builder: enough for this file's well-formed markup.
const VOID = new Set([
  "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta",
  "source", "track", "wbr",
]);
function parse(text) {
  const root = { tag: "#root", attrs: {}, children: [], parent: null };
  let node = root;
  const body = text.replace(/<!--[\s\S]*?-->/g, "");
  const re = /<(\/?)([a-zA-Z][\w-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/g;
  for (let m; (m = re.exec(body)); ) {
    const [, close, rawTag, rest] = m,
      tag = rawTag.toLowerCase();
    if (close) {
      let n = node;
      while (n && n.tag !== tag) n = n.parent;
      if (n) node = n.parent;
      continue;
    }
    const attrs = {};
    for (const a of rest.matchAll(/([^\s=/]+)(?:\s*=\s*("([^"]*)"|'([^']*)'|[^\s>]+))?/g))
      attrs[a[1]] = a[3] ?? a[4] ?? a[2] ?? "";
    const el = { tag, attrs, children: [], parent: node };
    node.children.push(el);
    if (!VOID.has(tag) && !/\/\s*$/.test(rest)) node = el;
  }
  return root;
}
const tree = parse(html);
function* walk(n) {
  yield n;
  for (const c of n.children) yield* walk(c);
}
const all = [...walk(tree)];
const byId = (id) => {
  const el = all.find((n) => n.attrs.id === id);
  assert.ok(el, "#" + id + " exists");
  return el;
};
// Effective visibility: the element and all its ancestors pass the matrix.
function shown(el, caps) {
  for (let n = el; n; n = n.parent)
    if ("data-cap" in n.attrs && !Caps.visible(n.attrs["data-cap"], caps))
      return false;
  return true;
}
const capsOf = (backend) => Caps.capabilities(backend, { desktop: true });
const BACKENDS = ["curva", "prime-combo", "prime-keys-only", "prime-touch-only"];
// Expected visibility per §6.2 (true = shown).
const MATRIX = {
  // 1. overview
  "curva-calibrate-auto": [true, false, false, false],
  "prime-optimise": [false, true, false, true],
  "prime-preset-bar": [true, true, false, true],
  topology: [true, true, false, true],
  // touch statistics: Curva Raw + Baseline; PRIME combo Shaped Level + bitmask;
  // prime-touch-only Shaped Level + Trigger only (§6.2 matrix, no fake 0)
  "touch-stats": [true, true, false, true],
  "stats-raw": [true, false, false, false],
  "stats-baseline": [true, false, false, false],
  "stats-level": [false, true, false, true],
  "stats-trigger": [true, true, false, true],
  "stats-mask": [false, true, false, false],
  "key-matrix": [false, false, true, false],
  "function-keys": [true, true, true, false],
  // 2. config
  "threshold-table": [true, true, false, true],
  "batch-threshold": [true, false, false, false],
  "prime-batch-gate": [false, true, false, true],
  "key-config": [true, true, true, false],
  // 3. lighting & input delay
  "delay-card": [true, true, true, true],
  "delay-touch-input": [true, true, false, true],
  "delay-button-input": [true, true, true, false],
  "open-latency-meter": [true, true, false, false],
  "light-color": [true, true, true, false],
  // 4. advanced
  "advanced-diagnostics": [true, false, false, false],
  waveform: [true, false, false, false],
  "export-csv": [true, false, false, false],
  "presence-mode": [true, true, true, false],
  "save-presence": [true, true, true, false],
  "psoc-link-controls": [true, false, false, false],
  "psoc-format": [true, false, false, false],
  "prime-advanced-card": [false, true, false, true],
  // Capability-wise still PRIME-only; the whole section is additionally
  // hidden in the frontend (see "PRIME firmware update is hidden" below).
  "prime-fw-choose": [false, true, false, true],
  "choose-firmware": [true, true, true, false],
  "adapt-com": [true, true, false, true],
  role: [true, true, true, false],
  // ArcDeck IO game binding: PRIME (combo / keys-only / touch-only) only.
  "deck-binding-card": [false, true, true, true],
  "deck-binding": [false, true, true, true],
  "bind-board": [false, true, true, true],
};

test("ArcDeck IO game binding shows on PRIME and idle, never on Curva or the web host", () => {
  const card = byId("deck-binding-card");
  assert.equal(shown(card, Caps.capabilities("none", { desktop: true })), true, "idle");
  assert.equal(shown(card, capsOf("curva")), false, "curva");
  for (const b of ["prime-combo", "prime-keys-only", "prime-touch-only"]) {
    assert.equal(shown(card, capsOf(b)), true, b);
    assert.equal(shown(card, Caps.capabilities(b, {})), false, b + " (web)");
  }
});

test("every backend resolves to the documented capability set", () => {
  assert.deepEqual(Caps.BACKENDS, BACKENDS);
  const has = (b, t) => Caps.capabilities(b).has(t);
  assert.ok(has("curva", "psoc-link") && has("curva", "touch-curva"));
  for (const b of ["prime-combo", "prime-keys-only", "prime-touch-only"]) {
    assert.ok(!has(b, "psoc-link"), b);
    assert.ok(!has(b, "touch-curva"), b);
    assert.ok(!has(b, "serial-curva"), b);
  }
  assert.ok(has("prime-combo", "touch-prime") && has("prime-combo", "keys"));
  assert.ok(!has("prime-keys-only", "touch") && has("prime-keys-only", "keys-only"));
  assert.ok(has("prime-touch-only", "no-keys") && !has("prime-touch-only", "leds"));
  assert.ok(!has("prime-touch-only", "uf2"));
  assert.ok(Caps.capabilities("none").has("idle"));
  assert.ok(Caps.capabilities("curva", { desktop: true }).has("desktop"));
  assert.ok(Caps.capabilities("curva", {}).has("web"));
});

test("connection states map onto the four hardware backends", () => {
  const curvaInfo = { product: "ArcDeck Curva Zero", psocLink: 1 },
    keysInfo = { product: "ArcDeck Prime Zero Keys", touchSupported: 0, psocLink: 0 };
  assert.equal(Caps.resolveBackend({ connected: false }), "none");
  assert.equal(Caps.resolveBackend({ connected: true, backend: "prime-combo" }), "prime-combo");
  assert.equal(Caps.resolveBackend({ connected: true, info: curvaInfo }), "curva");
  assert.equal(Caps.resolveBackend({ connected: true, info: keysInfo }), "prime-keys-only");
  assert.equal(
    Caps.resolveBackend({ connected: true, info: keysInfo, prime: { connected: true } }),
    "prime-combo",
  );
  assert.equal(
    Caps.resolveBackend({ connected: true, info: null, prime: { connected: true } }),
    "prime-touch-only",
  );
  // A Curva on the same hub as a PRIME Touch is still a Curva.
  assert.equal(Caps.declaresPrimeKeys(curvaInfo), false);
  assert.equal(Caps.declaresPrimeKeys(keysInfo), true);
});

test("data-cap token rules: any positive token, no negated token", () => {
  const caps = new Set(["touch", "touch-prime"]);
  assert.equal(Caps.visible("", caps), true);
  assert.equal(Caps.visible("touch-curva idle", caps), false);
  assert.equal(Caps.visible("touch idle", caps), true);
  assert.equal(Caps.visible("!touch-prime", caps), false);
  assert.equal(Caps.visible("touch !keys", caps), true);
});

test("index.html follows the §6.2 isolation matrix for all four backends", () => {
  for (const [id, expected] of Object.entries(MATRIX))
    BACKENDS.forEach((backend, k) =>
      assert.equal(
        shown(byId(id), capsOf(backend)),
        expected[k],
        `#${id} on ${backend}`,
      ),
    );
});

test("threshold table columns: Curva and PRIME columns never coexist", () => {
  const headers = all.filter((n) => n.tag === "th" && "data-cap" in n.attrs);
  const curvaCols = headers.filter((h) => /touch-curva/.test(h.attrs["data-cap"])),
    primeCols = headers.filter((h) => /touch-prime/.test(h.attrs["data-cap"]));
  assert.equal(curvaCols.length, 2);
  assert.equal(primeCols.length, 3);
  for (const backend of BACKENDS) {
    const caps = capsOf(backend);
    const c = curvaCols.some((h) => shown(h, caps)),
      p = primeCols.some((h) => shown(h, caps));
    assert.ok(!(c && p), backend);
  }
  // Generated row cells carry the same tokens as their headers.
  assert.match(renderer, /2: "touch-curva idle",\s*3: "touch-curva idle",\s*4: "touch-prime",\s*5: "touch-prime",\s*6: "touch-prime"/);
});

test("SVG <foreignObject> editors are capability-gated and start hidden", () => {
  const blocks = [...renderer.matchAll(/"foreignObject",\s*\{([\s\S]*?)\}/g)].map((m) => m[1]);
  assert.equal(blocks.length, 2);
  const tokens = blocks.map((b) => /"data-cap": "([^"]+)"/.exec(b)?.[1]).sort();
  assert.deepEqual(tokens, ["touch-curva", "touch-prime"]);
  for (const b of blocks) assert.match(b, /hidden: ""/);
  // Neither editor is visible without a connected touch backend.
  for (const t of tokens) assert.equal(Caps.visible(t, Caps.capabilities("none")), false);
  assert.equal(Caps.visible("touch-curva", capsOf("prime-combo")), false);
  assert.equal(Caps.visible("touch-prime", capsOf("curva")), false);
  assert.equal(Caps.visible("touch-prime", capsOf("prime-keys-only")), false);
});

test("PWM / FET case-light controls are gone from every page", () => {
  assert.doesNotMatch(html, /pwm|fet-output|case-light|框体/i);
  assert.doesNotMatch(renderer, /\bpwm\b|fet_output/i);
});

test("style.css enforces CJK font fallback on every non-CJK font rule and prevents zone-cell select overflow", () => {
  const css = fs.readFileSync(path.join(src, "style.css"), "utf8");
  for (const block of css.replace(/\/\*[\s\S]*?\*\//g, "").split("}")) {
    if (block.includes("@font-face")) continue;
    for (const decl of block.match(/(?:font-family|font)\s*:[^;]+/g) || []) {
      if (/(DM Mono|ZCOOL KuaiLe|Fredoka)/.test(decl)) {
        assert.match(decl, /Noto Sans SC/, `missing Noto Sans SC fallback in: ${decl.trim()}`);
        assert.match(decl, /Microsoft YaHei/, `missing Microsoft YaHei fallback in: ${decl.trim()}`);
        assert.doesNotMatch(decl, /monospace\s*$/, `trailing monospace fallback in: ${decl.trim()}`);
      }
    }
  }
  assert.match(css, /\.zone-cell\s*>\s*select\s*\{[\s\S]*?min-width:\s*0/);
  assert.match(html, /<span class="preset-end">低<\/span>/);
  assert.match(html, /<span class="preset-end">高<\/span>/);
  // PRIME combo adapts all three ports (PRIME touch + RP2040 lighting & management);
  // prime-touch-only shows only touch.
  for (const id of ["com-lighting", "com-management"]) {
    assert.equal(shown(byId(id), capsOf("curva")), true, `#${id} on curva`);
    assert.equal(shown(byId(id), capsOf("prime-combo")), true, `#${id} on prime-combo`);
    assert.equal(shown(byId(id), capsOf("prime-touch-only")), false, `#${id} on prime-touch-only`);
  }
});

test("config file formats are offered per backend only", () => {
  const select = byId("config-format");
  const options = select.children.filter((c) => c.tag === "option");
  const offered = (b) =>
    options.filter((o) => shown(o, capsOf(b))).map((o) => o.attrs.value);
  assert.deepEqual(offered("curva"), ["ini", "legacy-ini", "json"]);
  assert.deepEqual(offered("prime-combo"), ["prime-json"]);
  assert.deepEqual(offered("prime-touch-only"), ["prime-json"]);
  assert.deepEqual(offered("prime-keys-only"), ["keys-json"]);
});

test("top navigation splits settings into basic and advanced and absorbs diagnostics", () => {
  const nav = all.find((n) => n.tag === "nav");
  assert.ok(nav, "<nav> exists");
  const pages = nav.children
    .filter((c) => c.tag === "button")
    .map((b) => b.attrs["data-page"]);
  assert.deepEqual(pages, ["overview", "config", "settings", "reader", "advanced", "update"]);
  assert.equal(all.find((n) => n.attrs.id === "open-diagnostics"), undefined);
  assert.equal(all.find((n) => n.attrs.id === "page-wave"), undefined);
  const inside = (id, pageId) => {
    for (let n = byId(id); n; n = n.parent) if (n.attrs.id === pageId) return true;
    return false;
  };
  for (const id of ["pairing-guide", "adapt-com", "light-color", "save-preferences"])
    assert.ok(inside(id, "page-settings"), `#${id} belongs in #page-settings`);
  for (const id of [
    "deck-binding",
    "bind-board",
    "advanced-diagnostics",
    "waveform",
    "export-csv",
    "diagnostics",
    "presence-mode",
    "save-presence",
    "psoc-format",
    "psoc-link-controls",
    "prime-advanced-card",
    "prime-fw-choose",
  ])
    assert.ok(inside(id, "page-advanced"), `#${id} belongs in #page-advanced`);
});

test("PRIME firmware update is hidden in the frontend while its handlers stay wired", () => {
  const section = byId("prime-fw-section");
  assert.ok("hidden" in section.attrs, "#prime-fw-section carries a static hidden");
  // No data-cap on the section or its ancestors up to the PRIME card, so
  // syncCapabilities (which only toggles [data-cap] nodes) never un-hides it.
  assert.ok(!("data-cap" in section.attrs));
  for (const id of ["prime-fw-choose", "prime-fw-flash", "prime-fw-detail", "prime-fw-verdict", "prime-fw-progress"]) {
    let n = byId(id);
    while (n && n !== section) n = n.parent;
    assert.equal(n, section, `#${id} lives inside the hidden section`);
  }
  assert.match(renderer, /bind\("prime-fw-choose", choosePrimeFirmware\)/);
  assert.match(renderer, /bind\("prime-fw-flash", flashPrime\)/);
  assert.doesNotMatch(html, /PRIME 固件更新”中写入/, "no UI path points at the hidden section");
});

test("header shows ALPHA 15 on #update-badge with #update-refresh and hides duplicate #page-title", () => {
  const ub = byId("update-badge");
  assert.ok(ub, "#update-badge exists");
  assert.ok(byId("update-refresh"), "#update-refresh exists");
  assert.match(html, /id="update-badge"[\s\S]{0,400}ALPHA 15/);
  assert.doesNotMatch(html, /alpha\.1[34]\b|ALPHA 1[34]\b/, "no stale alpha.13 / alpha.14 strings in index.html");
  assert.doesNotMatch(html, /ALPHA 1</);
  const badge = byId("page-title");
  assert.ok("hidden" in badge.attrs);
});

test("Studio version 0.1.0-alpha.15 is in sync across package.json, README, index.html, ui-model and mock-host", () => {
  const V = "0.1.0-alpha.15";
  const root = path.join(__dirname, "..");
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "desktop/package.json"), "utf8"));
  assert.equal(pkg.version, V);
  const readme = fs.readFileSync(path.join(root, "README.md"), "utf8");
  assert.ok(readme.includes("`" + V + "`"), "README names the Studio version");
  assert.equal(require("../desktop/src/ui-model.js").STUDIO_VERSION, V);
  assert.match(html, new RegExp(`<footer>\\s*ArcDeck Studio <span>${V.replace(/\./g, "\\.")}</span`));
  assert.match(html, new RegExp(`id="studio-update-current">${V.replace(/\./g, "\\.")}<`));
  const mock = fs.readFileSync(path.join(src, "mock-host.js"), "utf8");
  assert.match(mock, /minStudioVersion: "0\.1\.0-alpha\.15"/);
  // The drill's "newer Studio" offer must stay ahead of the shipped version.
  const next = /DRILL_STUDIO_NEXT = "([^"]+)"/.exec(mock)[1];
  assert.equal(require("../desktop/src/ui-model.js").compareVersions(next, V), 1);
});

test("配置文件 card is always expanded (no details / 收起 toggle)", () => {
  const card = all.find((n) => /\bconfig-file-card\b/.test(n.attrs.class || ""));
  assert.ok(card);
  const inCard = [...walk(card)];
  assert.ok(!inCard.some((n) => n.tag === "details" || n.tag === "summary"));
  assert.ok(!inCard.some((n) => /config-file-toggle/.test(n.attrs.class || "")));
  for (const id of ["import-config", "config-format", "export-config"])
    assert.ok(inCard.includes(byId(id)), `#${id} inside the config card`);
});

// ---- syncCapabilities on a tiny fake DOM ----
function fakeDom() {
  const nodes = [];
  function el(tag, attrs = {}, parent = null) {
    const n = {
      tag,
      attrs: { ...attrs },
      parent,
      disabled: Object.hasOwn(attrs, "disabled"),
      getAttribute: (k) => (k in n.attrs ? n.attrs[k] : null),
      hasAttribute: (k) => k in n.attrs,
      setAttribute: (k, v) => (n.attrs[k] = String(v)),
      removeAttribute: (k) => delete n.attrs[k],
      toggleAttribute(k, on) {
        if (on) n.attrs[k] = "";
        else delete n.attrs[k];
      },
      closest(sel) {
        assert.equal(sel, "[data-cap][hidden]");
        for (let p = n; p; p = p.parent)
          if ("data-cap" in p.attrs && "hidden" in p.attrs) return p;
        return null;
      },
    };
    nodes.push(n);
    return n;
  }
  const FORM = new Set(["input", "select", "textarea", "button"]);
  const scope = {
    querySelectorAll(sel) {
      if (sel === "[data-cap]") return nodes.filter((n) => "data-cap" in n.attrs);
      if (sel === "[data-cap-lock]") return nodes.filter((n) => "data-cap-lock" in n.attrs);
      assert.match(sel, /^\[data-cap\]\[hidden\] :is\(/);
      return nodes.filter((n) => FORM.has(n.tag) && n.closest("[data-cap][hidden]"));
    },
  };
  return { el, scope };
}

test("syncCapabilities hides, inerts and force-disables leaked controls", () => {
  const { el, scope } = fakeDom();
  const psoc = el("section", { "data-cap": "psoc-link" }),
    baud = el("select", {}, psoc),
    fo = el("foreignObject", { "data-cap": "touch-curva" }),
    input = el("input", {}, fo),
    keep = el("button", { disabled: "" }, psoc),
    prime = el("article", { "data-cap": "prime" }),
    open = el("button", {}, prime);
  // Prime combo: Curva-only nodes hidden and their controls disabled, even
  // if a later page update tries to enable them.
  Caps.syncCapabilities(scope, capsOf("prime-combo"), () => {
    baud.disabled = false;
    input.disabled = false;
  });
  assert.ok(psoc.hasAttribute("hidden") && psoc.hasAttribute("inert"));
  assert.ok(fo.hasAttribute("hidden"));
  assert.equal(baud.disabled, true);
  assert.equal(input.disabled, true);
  assert.equal(keep.disabled, true);
  assert.ok(!prime.hasAttribute("hidden"));
  assert.equal(open.disabled, false);
  // Back to Curva: previously enabled controls are restored, disabled stay so.
  Caps.syncCapabilities(scope, capsOf("curva"));
  assert.ok(!psoc.hasAttribute("hidden") && !psoc.hasAttribute("inert"));
  assert.equal(baud.disabled, false);
  assert.equal(input.disabled, false);
  assert.equal(keep.disabled, true);
  assert.ok(prime.hasAttribute("hidden"));
  assert.equal(open.disabled, true);
});
