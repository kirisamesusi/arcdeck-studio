#!/usr/bin/env node
// One-click green (portable) release: release/ArcDeckStudio-win64/
//
//   node scripts/package-release.mjs            assemble from existing build outputs
//   node scripts/package-release.mjs --build    rebuild native parts first
//                                               (io/build.ps1, host/build.ps1,
//                                                desktop/native/build.cjs)
//   --subset-noto     subset NotoSansSC.woff2 to GB2312 + UI text (fontTools)
//   --allow-missing   still write the folder when required artifacts are
//                     missing (exit code stays non-zero, MISSING is listed)
//
// Gates (handoff §7, §8.3 M2): every required artifact present, both RP2040
// UF2 targets carry the right embedded target_kind, the four cute fonts are
// byte-identical to desktop/src/fonts, no legacy curva-* naming, total < 15 MB.
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = path.join(root, "release", "ArcDeckStudio-win64");
const args = new Set(process.argv.slice(2));
const LIMIT = 15 * 1000 * 1000; // strictly below 15 MB (decimal, stricter than MiB)
const NOTO_SUBSET_AT = 13.5 * 1000 * 1000;
const FONT_TOOLS =
  process.env.ARCDECK_FONT_TOOLS ||
  "C:\\Users\\admin\\Documents\\Codex\\2026-10-26\\new-chat\\work\\font-tools";
// Cute fonts: kept 100 % unchanged (decision in §7.1).
const CUTE_FONTS = {
  "ZCOOLKuaiLe.woff2": 870868,
  "Fredoka.woff2": 86144,
  "DMMono-Medium.woff2": 20888,
  "DMMono-Regular.woff2": 20708,
};
// Front-end assets shipped to app/ (dev-only files such as mock-host.js,
// smoke.cjs, simulator.cjs and the Electron main process are excluded).
const FRONTEND = [
  "index.html",
  "style.css",
  "topology.js",
  "ui-model.js",
  "color-model.js",
  "prime-model.js",
  "capabilities.js",
  "deck-model.js",
  "transport.js",
  "renderer.js",
];
const LEGACY_NAME = /(^|[\\/])(curva|CurvaComHelper|CurvaStudio)/i;
const LEGACY_TEXT =
  /CurvaComHelper|CurvaStudio|curva-rp2040-zero|curva-studio|window\.curva\b|Curva(Topology|UI|Color)\b|CURVA\.UF2/;

const log = (...m) => console.log("[package]", ...m);
const missing = [];
const problems = [];
const rel = (p) => path.relative(root, p);
const sha256 = (file) =>
  crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");

function run(cmd, argv, opts = {}) {
  log(">", cmd, argv.join(" "));
  execFileSync(cmd, argv, { stdio: "inherit", windowsHide: true, cwd: root, ...opts });
}
function build() {
  const ps = ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File"];
  run("powershell", [...ps, path.join(root, "io", "build.ps1")]);
  run("powershell", [...ps, path.join(root, "host", "build.ps1")]);
  run(process.execPath, [path.join(root, "desktop", "native", "build.cjs")]);
}
function copy(from, to, { required = true } = {}) {
  if (!fs.existsSync(from)) {
    if (required) missing.push(rel(from));
    return false;
  }
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
  return true;
}
function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? walk(p) : [p];
  });
}

// GB2312 level 1 + 2 hanzi and symbols, plus every character the UI uses.
function subsetText() {
  const gb = new TextDecoder("gb18030");
  const chars = new Set();
  for (let hi = 0xa1; hi <= 0xf7; hi++)
    for (let lo = 0xa1; lo <= 0xfe; lo++) {
      if (hi >= 0xaa && hi <= 0xaf) continue; // unassigned rows
      const c = gb.decode(Uint8Array.of(hi, lo));
      if (c.length === 1 && c !== "\ufffd") chars.add(c);
    }
  for (let c = 0x20; c < 0x7f; c++) chars.add(String.fromCharCode(c));
  for (const name of FRONTEND)
    for (const c of fs.readFileSync(path.join(root, "desktop", "src", name), "utf8"))
      if (c.codePointAt(0) > 0x7f) chars.add(c);
  return [...chars].join("");
}
function subsetNoto(source, target) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "arcdeck-noto-"));
  try {
    const text = path.join(tmp, "chars.txt");
    fs.writeFileSync(text, subsetText(), "utf8");
    const site = [FONT_TOOLS, path.join(FONT_TOOLS, "site-packages")]
      .filter((p) => fs.existsSync(p))
      .join(path.delimiter);
    run(
      "python",
      [
        "-I",
        "-c",
        "import sys; sys.path[:0] = sys.argv[1].split(';'); " +
          "from fontTools.subset import main; sys.exit(main(sys.argv[2:]))",
        site,
        source,
        "--text-file=" + text,
        "--flavor=woff2",
        "--layout-features=*",
        "--output-file=" + target,
      ],
      { env: { ...process.env, PYTHONIOENCODING: "utf-8" } },
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function firmware() {
  const { validateUF2 } = require(path.join(root, "desktop", "src", "uf2.cjs"));
  const dirs = [
    path.join(root, "release", "firmware"),
    path.join(root, "firmware", "build", "curva-zero"),
    path.join(root, "firmware", "build", "prime-keys"),
  ].filter((d) => fs.existsSync(d));
  const found = new Map(); // targetKind → { file, info }
  for (const dir of dirs)
    for (const name of fs.readdirSync(dir).filter((n) => n.endsWith(".uf2"))) {
      const file = path.join(dir, name);
      const sidecar = file + ".json";
      try {
        const info = validateUF2(
          fs.readFileSync(file),
          fs.existsSync(sidecar) ? JSON.parse(fs.readFileSync(sidecar, "utf8")) : null,
        );
        const prev = found.get(info.targetKind);
        if (!prev || prev.info.version < info.version)
          found.set(info.targetKind, { file, info });
      } catch (e) {
        log(`skip ${rel(file)}: ${e.message}`);
      }
    }
  const manifest = [];
  for (const [kind, label] of [
    [1, "CURVA_RP2040_MAIN"],
    [2, "PRIME_RP2040_KEYS"],
  ]) {
    const hit = found.get(kind);
    if (!hit) {
      missing.push(`firmware: ${label} UF2 with embedded ArcDeckFwMeta (target_kind ${kind})`);
      continue;
    }
    const name = `${hit.info.target}-${hit.info.version}.uf2`;
    copy(hit.file, path.join(out, "firmware", name));
    manifest.push({
      file: name,
      target_kind: kind,
      target_kind_name: label,
      target_id: hit.info.target,
      version: hit.info.version,
      bytes: hit.info.bytes,
      sha256: hit.info.sha256,
    });
  }
  fs.mkdirSync(path.join(out, "firmware"), { recursive: true });
  fs.writeFileSync(
    path.join(out, "firmware", "firmware-manifest.json"),
    JSON.stringify({ schema: 1, family: "0xe48bff56", flashSize: 2097152, images: manifest }, null, 2) + "\n",
  );
}

// ---------------------------------------------------------------------------
if (args.has("--build")) build();
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
log("assembling", rel(out));

// Native shell, loader, game IO and helpers
copy(path.join(root, "host", "out", "ArcDeckStudio.exe"), path.join(out, "ArcDeckStudio.exe"));
copy(
  path.join(root, "third_party", "webview2", "build", "native", "x64", "WebView2Loader.dll"),
  path.join(out, "WebView2Loader.dll"),
);
copy(path.join(root, "io", "out", "arcdeck_io.dll"), path.join(out, "arcdeck_io.dll"));
copy(
  path.join(root, "desktop", "native", "bin", "ArcDeckDiscover.exe"),
  path.join(out, "ArcDeckDiscover.exe"),
);
copy(
  path.join(root, "desktop", "native", "bin", "ArcDeckPortHelper.exe"),
  path.join(out, "ArcDeckPortHelper.exe"),
);

// Front-end and fonts
for (const name of FRONTEND)
  copy(path.join(root, "desktop", "src", name), path.join(out, "app", name));
const fontSrc = path.join(root, "desktop", "src", "fonts"),
  fontOut = path.join(out, "app", "fonts");
for (const name of Object.keys(CUTE_FONTS)) copy(path.join(fontSrc, name), path.join(fontOut, name));
copy(path.join(fontSrc, "NotoSansSC.woff2"), path.join(fontOut, "NotoSansSC.woff2"));

// Firmware, licences, documentation
firmware();
copy(path.join(root, "LICENSE"), path.join(out, "LICENSE.txt"));
copy(path.join(root, "THIRD_PARTY.md"), path.join(out, "THIRD_PARTY.md"));
copy(path.join(root, "scripts", "release", "README.md"), path.join(out, "README.md"));
copy(
  path.join(root, "third_party", "webview2", "LICENSE.txt"),
  path.join(out, "licenses", "Microsoft.Web.WebView2-LICENSE.txt"),
);
if (fs.existsSync(path.join(root, "licenses", "fonts")))
  fs.cpSync(path.join(root, "licenses", "fonts"), path.join(out, "licenses", "fonts"), {
    recursive: true,
  });

// Optional NotoSansSC subset (only when asked or when the budget is tight)
const sizeOf = () => walk(out).reduce((n, f) => n + fs.statSync(f).size, 0);
if (args.has("--subset-noto") || sizeOf() > NOTO_SUBSET_AT) {
  const target = path.join(fontOut, "NotoSansSC.woff2");
  log("subsetting NotoSansSC.woff2 with fontTools");
  subsetNoto(path.join(fontSrc, "NotoSansSC.woff2"), target);
}

// ---- gates ----
for (const [name, bytes] of Object.entries(CUTE_FONTS)) {
  const a = path.join(fontSrc, name),
    b = path.join(fontOut, name);
  if (!fs.existsSync(b)) continue;
  if (fs.statSync(b).size !== bytes || sha256(a) !== sha256(b))
    problems.push(`font ${name} is not byte-identical to the original (${bytes} B)`);
}
const files = walk(out);
for (const f of files) {
  const r = path.relative(out, f);
  if (LEGACY_NAME.test(r)) problems.push(`legacy file name: ${r}`);
  if (/\.(html|js|css|md|json|txt)$/i.test(f) && !r.startsWith("licenses")) {
    const m = LEGACY_TEXT.exec(fs.readFileSync(f, "utf8"));
    if (m) problems.push(`legacy identifier "${m[0]}" in ${r}`);
  }
}
const manifestFiles = walk(out)
  .map((f) => ({
    path: path.relative(out, f).replaceAll("\\", "/"),
    bytes: fs.statSync(f).size,
    sha256: sha256(f),
  }))
  .sort((a, b) => a.path.localeCompare(b.path));
const version = JSON.parse(fs.readFileSync(path.join(root, "desktop", "package.json"), "utf8")).version;
fs.writeFileSync(
  path.join(out, "release-manifest.json"),
  JSON.stringify(
    {
      product: "ArcDeck Studio",
      version,
      platform: "win64",
      shell: "WebView2",
      // Sum of the listed files; release-manifest.json itself is counted
      // in the size gate below.
      contentBytes: manifestFiles.reduce((n, f) => n + f.bytes, 0),
      limitBytes: LIMIT,
      missing,
      files: manifestFiles,
    },
    null,
    2,
  ) + "\n",
);
const total = sizeOf();
if (total >= LIMIT)
  problems.push(`release is ${total} B, must be < ${LIMIT} B (15 MB)`);

console.log("");
for (const f of manifestFiles) console.log(String(f.bytes).padStart(10), f.path);
console.log(
  `\n${manifestFiles.length} files, ${total} B (${(total / 1e6).toFixed(2)} MB / limit 15 MB)`,
);
if (missing.length) console.error("\nMISSING:\n  " + missing.join("\n  "));
if (problems.length) console.error("\nFAILED GATES:\n  " + problems.join("\n  "));
if (missing.length || problems.length) {
  if (!args.has("--allow-missing") || problems.length) fs.rmSync(out, { recursive: true, force: true });
  process.exit(1);
}
log("OK", rel(out));
