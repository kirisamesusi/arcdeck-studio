#!/usr/bin/env node
// One-click green (portable) release: release/ArcDeckStudio-win64/
//
//   node scripts/package-release.mjs            assemble from existing build outputs
//   node scripts/package-release.mjs --build    rebuild native parts first
//                                               (io/build.ps1)
//   node scripts/package-release.mjs --verify   check that the existing package
//                                               still matches the current sources
//                                               and build outputs (no writes)
//   --subset-noto     subset NotoSansSC.woff2 to GB2312 + UI text (fontTools)
//   --allow-missing   keep the incomplete staging folder for inspection when
//                     required artifacts are missing (exit code stays non-zero)
//   --allow-stale-firmware  only warn (instead of failing) when a picked UF2
//                     is older than the newest file under firmware/src
//
// The package is assembled in release/ArcDeckStudio-win64.staging/ and only
// replaces release/ArcDeckStudio-win64/ after every gate has passed, so a
// failed run never destroys the last good package.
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
const dest = path.join(root, "release", "ArcDeckStudio-win64");
const out = dest + ".staging";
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
// Front-end assets shipped to app/ (dev-only files such as smoke.cjs,
// simulator.cjs and the Electron main process are excluded).
// NOTE: mock-host.js is temporarily bundled solely for the DEV_PREVIEW header
// switcher — remove the DEV_PREVIEW block before final production release.
const FRONTEND = [
  "index.html",
  "icon.png",
  "style.css",
  "cabinet.css",
  "topology.js",
  "ui-model.js",
  "color-model.js",
  "prime-model.js",
  "capabilities.js",
  "deck-model.js",
  "transport.js",
  "cabinet-states.js",
  "cabinet-input.js",
  "cabinet-views.js",
  "cabinet-shell.js",
  "renderer.js",
  /* DEV_PREVIEW_START */
  "mock-host.js",
  /* DEV_PREVIEW_END */
];
const CARDS = ["suica.jpg", "aic.jpg", "aime.jpg", "tunion.jpg"];
const LEGACY_NAME = /(^|[\\/])(curva|CurvaComHelper|CurvaStudio)/i;
const LEGACY_TEXT =
  /CurvaComHelper|CurvaStudio|curva-rp2040-zero|curva-studio|window\.curva\b|Curva(Topology|UI|Color)\b|CURVA\.UF2/;
const fontSrc = path.join(root, "desktop", "src", "fonts");
const fontLicenses = path.join(root, "licenses", "fonts");
const updaterExe = path.join(root, "io", "out", "ArcDeckUpdater.exe");
const nativeBin = process.env.ARCDECK_NATIVE_OUTPUT || path.join(root, "desktop", "native", "bin");

const log = (...m) => console.log("[package]", ...m);
const missing = [];
const problems = [];
const rel = (p) => path.relative(root, p);
const sha256 = (file) =>
  crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
const sameFile = (a, b) =>
  fs.existsSync(a) &&
  fs.existsSync(b) &&
  fs.statSync(a).size === fs.statSync(b).size &&
  sha256(a) === sha256(b);

// Every file copied verbatim: [source, path inside the package]. NotoSansSC
// (optionally subset) and the generated firmware manifest are handled apart.
function assets() {
  return [
    [path.join(root, "io", "out", "ArcDeckStudio.exe"), "ArcDeckStudio.exe"],
    [
      path.join(root, "third_party", "webview2", "build", "native", "x64", "WebView2Loader.dll"),
      "WebView2Loader.dll",
    ],
    [path.join(root, "io", "out", "arcdeck_io.dll"), "arcdeck_io.dll"],
    [path.join(nativeBin, "ArcDeckDiscover.exe"), "ArcDeckDiscover.exe"],
    [path.join(nativeBin, "ArcDeckPortHelper.exe"), "ArcDeckPortHelper.exe"],
    // Self-updater: optional until io/ produces it, then shipped automatically
    // (copied, listed in release-manifest.json, checked by --verify and the
    // 15 MB size gate like every other file).
    ...(fs.existsSync(updaterExe) ? [[updaterExe, "ArcDeckUpdater.exe"]] : []),
    ...FRONTEND.map((name) => [path.join(root, "desktop", "src", name), path.join("app", name)]),
    ...CARDS.map((name) => [
      path.join(root, "desktop", "src", "cards", name),
      path.join("app", "cards", name),
    ]),
    ...Object.keys(CUTE_FONTS).map((name) => [
      path.join(fontSrc, name),
      path.join("app", "fonts", name),
    ]),
    [path.join(root, "LICENSE"), "LICENSE.txt"],
    [path.join(root, "THIRD_PARTY.md"), "THIRD_PARTY.md"],
    [path.join(root, "scripts", "release", "README.md"), "README.md"],
    [
      path.join(root, "third_party", "webview2", "LICENSE.txt"),
      path.join("licenses", "Microsoft.Web.WebView2-LICENSE.txt"),
    ],
    ...(fs.existsSync(fontLicenses)
      ? walk(fontLicenses).map((f) => [f, path.join("licenses", "fonts", path.relative(fontLicenses, f))])
      : []),
  ];
}

function run(cmd, argv, opts = {}) {
  log(">", cmd, argv.join(" "));
  execFileSync(cmd, argv, { stdio: "inherit", windowsHide: true, cwd: root, ...opts });
}
function build() {
  const ps = ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File"];
  run("powershell", [...ps, path.join(root, "io", "build.ps1")]);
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
const sizeOf = (dir) => walk(dir).reduce((n, f) => n + fs.statSync(f).size, 0);
// The single source of the release version (written into and verified
// against release-manifest.json).
const desktopVersion = () =>
  JSON.parse(fs.readFileSync(path.join(root, "desktop", "package.json"), "utf8")).version;
// Native outputs older than any of their sources would ship yesterday's host
// (e.g. without rolePreflight / bootselVerify): those need --build first.
function staleNative() {
  const newest = (files) => Math.max(0, ...files.map((f) => fs.statSync(f).mtimeMs));
  const outDir = path.join(root, "io", "out") + path.sep;
  const io = walk(path.join(root, "io")).filter((f) => !f.startsWith(outDir));
  const nativeDir = path.join(root, "desktop", "native");
  const cs = fs
    .readdirSync(nativeDir)
    .filter((n) => n.endsWith(".cs"))
    .map((n) => path.join(nativeDir, n));
  const ioTime = newest(io),
    csTime = newest(cs);
  return [
    [path.join(root, "io", "out", "ArcDeckStudio.exe"), ioTime],
    [path.join(root, "io", "out", "arcdeck_io.dll"), ioTime],
    [updaterExe, ioTime],
    [path.join(nativeBin, "ArcDeckDiscover.exe"), ioTime],
    [path.join(nativeBin, "ArcDeckPortHelper.exe"), csTime],
  ]
    .filter(([bin, source]) => fs.existsSync(bin) && fs.statSync(bin).mtimeMs < source)
    .map(([bin]) => `${rel(bin)} is older than its sources; run with --build`);
}
// P2-06: a UF2 older than any firmware build input would ship firmware that
// misses the latest change (e.g. a forgotten rebuild after a core.c fix or a
// CMakeLists.txt / linker-script edit). --allow-stale-firmware downgrades
// this gate to a warning (e.g. right after a fresh git checkout reset every
// mtime).
const firmwareDir = path.join(root, "firmware");
const firmwareSrc = path.join(firmwareDir, "src");
// Build files next to firmware/src (firmware/build/ holds outputs, not inputs).
const FIRMWARE_BUILD_FILE = /^CMakeLists\.txt$|\.(cmake|ld|py)$/i;
function firmwareInputs() {
  const files = fs.existsSync(firmwareSrc) ? walk(firmwareSrc) : [];
  if (fs.existsSync(firmwareDir))
    for (const e of fs.readdirSync(firmwareDir, { withFileTypes: true }))
      if (e.isFile() && FIRMWARE_BUILD_FILE.test(e.name)) files.push(path.join(firmwareDir, e.name));
  return files;
}
function staleFirmware(images) {
  let newest = null;
  for (const f of firmwareInputs()) {
    const t = fs.statSync(f).mtimeMs;
    if (!newest || t > newest.t) newest = { f, t };
  }
  if (!newest) return [];
  return images
    .filter(({ source }) => fs.existsSync(source) && fs.statSync(source).mtimeMs < newest.t)
    .map(
      ({ source }) =>
        `${rel(source)} is older than firmware source ${rel(newest.f)} ` +
        `(${new Date(fs.statSync(source).mtimeMs).toISOString()} < ${new Date(newest.t).toISOString()}); ` +
        "rebuild the firmware (powershell -File scripts/build-firmware.ps1) before packaging",
    );
}
function firmwareGate(images, sink) {
  const stale = staleFirmware(images);
  if (!stale.length) return;
  if (args.has("--allow-stale-firmware"))
    for (const s of stale) console.warn("[package] WARNING (--allow-stale-firmware):", s);
  else sink.push(...stale);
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

// Firmware versions ("major.minor.patch[-pre][+build]") compare by numeric
// segment, so 1.10.0 > 1.9.0; a release outranks its pre-releases, whose
// dot-separated identifiers compare numerically when both are digits
// (SemVer 2.0 §11). Build metadata is ignored.
function compareVersions(a, b) {
  const split = (v) => {
    const [core, ...pre] = String(v).split("+")[0].split("-");
    return { core: core.split("."), pre: pre.length ? pre.join("-").split(".") : [] };
  };
  const ident = (x, y) => {
    const nx = /^\d+$/.test(x), ny = /^\d+$/.test(y);
    if (nx && ny) return Math.sign(Number(x) - Number(y));
    if (nx !== ny) return nx ? -1 : 1;
    return x < y ? -1 : x > y ? 1 : 0;
  };
  const va = split(a), vb = split(b);
  for (let i = 0; i < Math.max(va.core.length, vb.core.length); i++) {
    const c = ident(va.core[i] ?? "0", vb.core[i] ?? "0");
    if (c) return c;
  }
  if (!va.pre.length || !vb.pre.length) return va.pre.length ? -1 : vb.pre.length ? 1 : 0;
  for (let i = 0; i < Math.min(va.pre.length, vb.pre.length); i++) {
    const c = ident(va.pre[i], vb.pre[i]);
    if (c) return c;
  }
  return Math.sign(va.pre.length - vb.pre.length);
}

// The .uf2.json register the native flasher reads next to each UF2
// (io/firmware_image.cpp inspect_uf2); byte-identical to the output of
// scripts/release-firmware.py (same key order, UTF-8 without BOM).
const sidecarText = (info) =>
  JSON.stringify(
    {
      target: info.target,
      target_kind: info.targetKind,
      cap_flags: info.capFlags,
      family: "0xe48bff56",
      flashSize: 2097152,
      schema: 1,
      version: info.version,
      sha256: info.sha256,
    },
    null,
    2,
  ) + "\n";

// Problems with a packaged UF2 + .uf2.json pair (missing sidecar, SHA-256 or
// identity disagreeing with the image next to it).
function checkSidecar(dir, file) {
  const uf2 = path.join(dir, file), json = uf2 + ".json";
  if (!fs.existsSync(json)) return [`firmware/${file}.json: missing .uf2.json register`];
  const raw = fs.readFileSync(json);
  if (raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf) return [`firmware/${file}.json: has a UTF-8 BOM`];
  let doc;
  try {
    doc = JSON.parse(raw.toString("utf8"));
  } catch {
    return [`firmware/${file}.json: unreadable`];
  }
  if (!fs.existsSync(uf2)) return [`firmware/${file}: missing next to its .uf2.json`];
  if (doc.sha256 !== sha256(uf2)) return [`firmware/${file}.json: SHA-256 does not match ${file}`];
  return [];
}

// Newest valid UF2 per target_kind (embedded ArcDeckFwMeta, sidecar agrees).
function pickFirmware() {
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
        const prev = found.get(info.targetKind), modified = fs.statSync(file).mtimeMs;
        const order = prev ? compareVersions(prev.info.version, info.version) : -1;
        if (order < 0 || (order === 0 && prev.modified < modified))
          found.set(info.targetKind, { file, info, modified });
      } catch (e) {
        log(`skip ${rel(file)}: ${e.message}`);
      }
    }
  const images = [];
  for (const [kind, label] of [
    [1, "CURVA_RP2040_MAIN"],
    [2, "PRIME_RP2040_KEYS"],
  ]) {
    const hit = found.get(kind);
    if (!hit) {
      missing.push(`firmware: ${label} UF2 with embedded ArcDeckFwMeta (target_kind ${kind})`);
      continue;
    }
    images.push({
      source: hit.file,
      sidecar: sidecarText(hit.info),
      entry: {
        file: `${hit.info.target}-${hit.info.version}.uf2`,
        target_kind: kind,
        target_kind_name: label,
        target_id: hit.info.target,
        version: hit.info.version,
        bytes: hit.info.bytes,
        sha256: hit.info.sha256,
      },
    });
  }
  const manifest =
    JSON.stringify(
      { schema: 1, family: "0xe48bff56", flashSize: 2097152, images: images.map((i) => i.entry) },
      null,
      2,
    ) + "\n";
  return { images, manifest };
}

// --verify: is release/ArcDeckStudio-win64 exactly what packaging the current
// tree would produce? (Catches a stale package after source/native changes.)
function verify() {
  if (!fs.existsSync(dest)) {
    console.error(`${rel(dest)} does not exist; run node scripts/package-release.mjs first`);
    return 1;
  }
  const stale = staleNative();
  for (const [from, to] of assets())
    if (!fs.existsSync(from)) stale.push(`${to}: source ${rel(from)} missing`);
    else if (!sameFile(from, path.join(dest, to))) stale.push(`${to}: differs from ${rel(from)}`);
  const noto = path.join(dest, "app", "fonts", "NotoSansSC.woff2");
  if (!fs.existsSync(noto)) stale.push("app/fonts/NotoSansSC.woff2: missing");
  const firmware = pickFirmware();
  firmwareGate(firmware.images, stale);
  for (const { source, sidecar, entry } of firmware.images) {
    if (!sameFile(source, path.join(dest, "firmware", entry.file)))
      stale.push(`firmware/${entry.file}: differs from ${rel(source)}`);
    const json = path.join(dest, "firmware", entry.file + ".json");
    if (fs.existsSync(json) && fs.readFileSync(json, "utf8") !== sidecar)
      stale.push(`firmware/${entry.file}.json: does not register the current UF2`);
  }
  // Every packaged UF2 (current or not) needs its .uf2.json with a matching SHA-256.
  const fwDir = path.join(dest, "firmware");
  if (fs.existsSync(fwDir))
    for (const name of fs.readdirSync(fwDir).filter((n) => n.endsWith(".uf2")))
      stale.push(...checkSidecar(fwDir, name));
  const fwManifest = path.join(dest, "firmware", "firmware-manifest.json");
  if (!fs.existsSync(fwManifest) || fs.readFileSync(fwManifest, "utf8") !== firmware.manifest)
    stale.push("firmware/firmware-manifest.json: does not list the current UF2 images");
  for (const m of missing) stale.push(`missing: ${m}`);
  // release-manifest.json must describe exactly the files on disk, and carry
  // the version desktop/package.json declares now (a bump re-packages).
  let listed = [];
  try {
    const releaseManifest = JSON.parse(fs.readFileSync(path.join(dest, "release-manifest.json"), "utf8"));
    listed = Array.isArray(releaseManifest.files) ? releaseManifest.files : [];
    const version = desktopVersion();
    if (releaseManifest.version !== version)
      stale.push(
        `release-manifest.json: version ${JSON.stringify(releaseManifest.version)} does not match desktop/package.json ${JSON.stringify(version)}`,
      );
  } catch {
    stale.push("release-manifest.json: missing or unreadable");
  }
  const onDisk = new Set(
    walk(dest)
      .map((f) => path.relative(dest, f).replaceAll("\\", "/"))
      .filter((p) => p !== "release-manifest.json"),
  );
  for (const f of listed) {
    const file = path.join(dest, f.path);
    if (!onDisk.delete(f.path)) stale.push(`${f.path}: listed in release-manifest.json but absent`);
    else if (fs.statSync(file).size !== f.bytes || sha256(file) !== f.sha256)
      stale.push(`${f.path}: does not match release-manifest.json`);
  }
  for (const p of onDisk) stale.push(`${p}: not listed in release-manifest.json`);
  const total = sizeOf(dest);
  if (total >= LIMIT) stale.push(`release is ${total} B, must be < ${LIMIT} B (15 MB)`);
  if (stale.length) {
    console.error(`STALE ${rel(dest)} — re-run node scripts/package-release.mjs --build:\n  ` + stale.join("\n  "));
    return 1;
  }
  log(`up to date: ${rel(dest)}, ${walk(dest).length} files, ${total} B (${(total / 1e6).toFixed(2)} MB)`);
  return 0;
}

// A run killed between the two renames in publish() leaves only <dest>.old:
// put it back before anything else so the last good package is never deleted.
const backup = dest + ".old";
function recoverInterruptedPublish() {
  if (fs.existsSync(dest) || !fs.existsSync(backup)) return;
  log(`restoring ${rel(dest)} from ${rel(backup)} (previous publish was interrupted)`);
  fs.renameSync(backup, dest);
}

// Swap the verified staging folder in; the old package survives any failure.
function publish() {
  const old = backup;
  recoverInterruptedPublish();
  // dest exists here (or never existed), so .old is only a stale leftover.
  fs.rmSync(old, { recursive: true, force: true });
  if (fs.existsSync(dest))
    try {
      fs.renameSync(dest, old);
    } catch (e) {
      console.error(
        `\ncannot replace ${rel(dest)} (is ArcDeckStudio.exe still running?): ${e.message}` +
          `\nnew package left in ${rel(out)}; previous package untouched`,
      );
      process.exit(1);
    }
  try {
    fs.renameSync(out, dest);
  } catch (e) {
    if (!fs.existsSync(dest) && fs.existsSync(old)) fs.renameSync(old, dest);
    throw e;
  }
  // Only drop the backup once the new package is confirmed in place.
  if (!fs.existsSync(path.join(dest, "release-manifest.json")) || fs.existsSync(out))
    throw Error(`${rel(out)} was not moved to ${rel(dest)}; previous package kept in ${rel(old)}`);
  fs.rmSync(old, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
if (args.has("--verify")) {
  if (!fs.existsSync(dest) && fs.existsSync(backup))
    console.error(`${rel(backup)} holds the last package from an interrupted publish; re-run packaging to restore it`);
  process.exit(verify());
}
recoverInterruptedPublish();
if (args.has("--build")) build();
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
log("assembling", rel(out));

// Native shell, loader, game IO, helpers, front-end, cute fonts, licences, docs
for (const [from, to] of assets()) copy(from, path.join(out, to));
const fontOut = path.join(out, "app", "fonts");
copy(path.join(fontSrc, "NotoSansSC.woff2"), path.join(fontOut, "NotoSansSC.woff2"));

// Firmware (both RP2040 targets) and its manifest
const firmware = pickFirmware();
fs.mkdirSync(path.join(out, "firmware"), { recursive: true });
for (const { source, sidecar, entry } of firmware.images)
  if (copy(source, path.join(out, "firmware", entry.file)))
    fs.writeFileSync(path.join(out, "firmware", entry.file + ".json"), sidecar, "utf8");
fs.writeFileSync(path.join(out, "firmware", "firmware-manifest.json"), firmware.manifest);

// Optional NotoSansSC subset (only when asked or when the budget is tight)
if (args.has("--subset-noto") || sizeOf(out) > NOTO_SUBSET_AT) {
  const target = path.join(fontOut, "NotoSansSC.woff2");
  log("subsetting NotoSansSC.woff2 with fontTools");
  subsetNoto(path.join(fontSrc, "NotoSansSC.woff2"), target);
}

// ---- gates ----
problems.push(...staleNative());
firmwareGate(firmware.images, problems);
for (const { entry } of firmware.images) problems.push(...checkSidecar(path.join(out, "firmware"), entry.file));
for (const [name, bytes] of Object.entries(CUTE_FONTS)) {
  const a = path.join(fontSrc, name),
    b = path.join(fontOut, name);
  if (!fs.existsSync(b)) continue;
  if (fs.statSync(b).size !== bytes || sha256(a) !== sha256(b))
    problems.push(`font ${name} is not byte-identical to the original (${bytes} B)`);
}
for (const f of walk(out)) {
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
const version = desktopVersion();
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
const total = sizeOf(out);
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
  if (args.has("--allow-missing") && !problems.length)
    console.error(`\nincomplete package kept in ${rel(out)} for inspection`);
  else fs.rmSync(out, { recursive: true, force: true });
  console.error(
    fs.existsSync(dest)
      ? `previous package left untouched: ${rel(dest)}`
      : `no package published to ${rel(dest)}`,
  );
  process.exit(1);
}
publish();
log("OK", rel(dest));
