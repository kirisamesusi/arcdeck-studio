#!/usr/bin/env node
// Offline release signer: builds the update repository tree and a signed
// manifest.json (Ed25519, key id "primary-2026").
//
//   node scripts/sign-release.mjs --out <dir> --seq <n>
//        [--studio-installer <path> | --studio-zip <path>] [--changelog "..."] [--key <pem>]
//        [--expires-days <n>]
//
//   --out       update-repo working tree to fill (studio/, firmware/, manifest.json)
//   --seq       strictly increasing manifest sequence number (anti-rollback)
//   --studio-installer  prebuilt Studio installer (.exe), takes priority over --studio-zip
//   --studio-zip        prebuilt Studio ZIP
//   With neither flag, prefer release/ArcDeckStudio-Setup-<version>.exe; otherwise
//   ZIP release/ArcDeckStudio-win64 with Python.
//   --changelog   free text stored in payload.studio.changelog
//   --key         Ed25519 private key PEM
//                 (default C:\Users\admin\.arcdeck-signing\ed25519-private.pem)
//   --expires-days  manifest lifetime (default 365)
//
// The private key is only read; its content is never printed or written.
//
// Signed bytes = UTF-8 of canonicalJson(payload): object keys sorted by UTF-16
// code unit, no whitespace. manifest = { keyId, payload, sig(base64) }.
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const KEY_ID = "primary-2026";
export const DEFAULT_KEY = "C:\\Users\\admin\\.arcdeck-signing\\ed25519-private.pem";
const FIRMWARE_TARGETS = ["curva-zero", "prime-keys"];

// Deterministic compact JSON: recursive, keys in default (UTF-16 code unit)
// order, no extra whitespace. undefined members are dropped like JSON.stringify.
export function canonicalJson(value) {
  if (value === null || typeof value !== "object") {
    const s = JSON.stringify(value);
    if (s === undefined) throw new TypeError("canonicalJson: unsupported value " + typeof value);
    return s;
  }
  if (Array.isArray(value))
    return "[" + value.map((v) => (v === undefined ? "null" : canonicalJson(v))).join(",") + "]";
  return (
    "{" +
    Object.keys(value)
      .filter((k) => value[k] !== undefined)
      .sort()
      .map((k) => JSON.stringify(k) + ":" + canonicalJson(value[k]))
      .join(",") +
    "}"
  );
}

const asPrivateKey = (k) => (typeof k === "string" || Buffer.isBuffer(k) ? crypto.createPrivateKey(k) : k);
const asPublicKey = (k) =>
  typeof k === "string" || Buffer.isBuffer(k)
    ? crypto.createPublicKey(k)
    : k.type === "private"
      ? crypto.createPublicKey(k)
      : k;

export function signManifest(payload, privateKey, keyId = KEY_ID) {
  const key = asPrivateKey(privateKey);
  const sig = crypto.sign(null, Buffer.from(canonicalJson(payload), "utf8"), key).toString("base64");
  return { keyId, payload, sig };
}

// true only when sig is a valid Ed25519 signature of the canonical payload.
export function verifyManifest(manifest, publicKey) {
  try {
    if (!manifest || typeof manifest.sig !== "string" || typeof manifest.payload !== "object") return false;
    return crypto.verify(
      null,
      Buffer.from(canonicalJson(manifest.payload), "utf8"),
      asPublicKey(publicKey),
      Buffer.from(manifest.sig, "base64"),
    );
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
const hashes = (file) => {
  const data = fs.readFileSync(file);
  return {
    bytes: data.length,
    sha256: crypto.createHash("sha256").update(data).digest("hex"),
    md5: crypto.createHash("md5").update(data).digest("hex"),
  };
};
const posix = (...parts) => parts.join("/");

function parseArgs(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) throw new Error(`unexpected argument: ${a}`);
    const name = a.slice(2);
    const val = argv[++i];
    if (val === undefined) throw new Error(`--${name} needs a value`);
    o[name] = val;
  }
  return o;
}

const desktopVersion = () =>
  JSON.parse(fs.readFileSync(path.join(root, "desktop", "package.json"), "utf8")).version;

// "arcdeck-<target>-v1-<ver>.uf2" with the highest <ver> in release/firmware.
function findFirmware(target) {
  const dir = path.join(root, "release", "firmware");
  const re = new RegExp(`^arcdeck-${target}-v1-(\\d+\\.\\d+\\.\\d+)\\.uf2$`);
  const hits = fs
    .readdirSync(dir)
    .map((n) => ({ n, m: re.exec(n) }))
    .filter((x) => x.m)
    .map((x) => ({ file: path.join(dir, x.n), name: x.n, version: x.m[1] }))
    .sort((a, b) => {
      const pa = a.version.split(".").map(Number), pb = b.version.split(".").map(Number);
      return pa[0] - pb[0] || pa[1] - pb[1] || pa[2] - pb[2];
    });
  if (!hits.length) throw new Error(`no ${target} UF2 found in release/firmware`);
  return hits[hits.length - 1];
}

function zipStudio(dest) {
  const src = path.join(root, "release", "ArcDeckStudio-win64");
  if (!fs.existsSync(src)) throw new Error("release/ArcDeckStudio-win64 missing; run scripts/package-release.mjs first");
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.rmSync(dest, { force: true });
  // Use Python zipfile to guarantee POSIX forward-slash ('/') entry names,
  // avoiding PS 5.1 Compress-Archive backslash paths rejected by update_zip.cpp.
  execFileSync(
    "python",
    [
      "-c",
      [
        "import os, sys, zipfile",
        "src, dest = sys.argv[1], sys.argv[2]",
        "base = os.path.basename(os.path.normpath(src))",
        "with zipfile.ZipFile(dest, 'w', zipfile.ZIP_DEFLATED, compresslevel=9) as zf:",
        "  for dp, dirs, files in os.walk(src):",
        "    dirs.sort(); files.sort()",
        "    for fn in files:",
        "      full = os.path.join(dp, fn)",
        "      rel = os.path.relpath(full, src).replace(os.sep, '/')",
        "      zf.write(full, base + '/' + rel)",
      ].join("\n"),
      src,
      dest,
    ],
    { stdio: "inherit", windowsHide: true },
  );
}

function packageStudio(out, version, options) {
  const installerName = `ArcDeckStudio-Setup-${version}.exe`;
  const defaultInstaller = path.join(root, "release", installerName);
  const explicitZip = options["studio-zip"];
  const installer = options["studio-installer"] ||
    (!explicitZip && fs.existsSync(defaultInstaller) ? defaultInstaller : undefined);
  const name = installer ? installerName : `ArcDeckStudio-win64-${version}.zip`;
  const source = installer || explicitZip;
  const dest = path.join(out, "studio", version, name);

  if (source) {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(path.resolve(source), dest);
  } else {
    zipStudio(dest);
  }
  return { path: posix("studio", version, name), ...hashes(dest) };
}

function main() {
  const o = parseArgs(process.argv.slice(2));
  if (!o.out) throw new Error("--out <dir> is required");
  const seq = Number(o.seq);
  if (!Number.isSafeInteger(seq) || seq < 1) throw new Error("--seq must be a positive integer");
  const days = o["expires-days"] === undefined ? 365 : Number(o["expires-days"]);
  if (!Number.isFinite(days) || days <= 0) throw new Error("--expires-days must be > 0");

  const keyPath = o.key || DEFAULT_KEY;
  let privateKey;
  try {
    privateKey = crypto.createPrivateKey(fs.readFileSync(keyPath));
  } catch (e) {
    throw new Error(`cannot load Ed25519 private key from ${keyPath} (${e.code || "invalid key"})`);
  }
  if (privateKey.asymmetricKeyType !== "ed25519") throw new Error("signing key must be Ed25519");
  const publicKey = crypto.createPublicKey(privateKey);

  const out = path.resolve(o.out);
  const version = desktopVersion();

  const studioArtifact = packageStudio(out, version, o);
  const changelogArr = o.changelog
    ? o.changelog
        .split(/\r?\n|;/)
        .map((s) => s.trim())
        .filter(Boolean)
    : ["初始在线更新基线版本"];
  const studio = {
    latest: version,
    releases: [
      {
        version,
        ...studioArtifact,
        forced: false,
        changelog: changelogArr,
      },
    ],
  };

  // Firmware
  const firmware = {};
  for (const target of FIRMWARE_TARGETS) {
    const fw = findFirmware(target);
    const rel = posix("firmware", target, fw.version, fw.name);
    const dest = path.join(out, ...rel.split("/"));
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(fw.file, dest);
    firmware[target] = [
      {
        version: fw.version,
        recommended: true,
        path: rel,
        ...hashes(dest),
        minStudioVersion: version,
        minProtocol: 1,
        minDowngradeVersion: fw.version,
        changelog: [
          target === "curva-zero"
            ? "ITO 稳星算法与 300Hz 实时推流、65535 独立禁用区及 A 区触摸延迟"
            : "Prime 按键板低延迟固件基线",
        ],
      },
    ];
  }

  const expires = new Date(Date.now() + days * 86400000).toISOString().replace(/\.\d{3}Z$/, "Z");
  const manifest = signManifest({ expires, firmware, schema: 1, seq, studio }, privateKey);

  // Self-check before anything is published: the written file must verify.
  const text = JSON.stringify(manifest, null, 2) + "\n";
  if (!verifyManifest(JSON.parse(text), publicKey)) throw new Error("self-verification of the signed manifest FAILED");
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, "manifest.json"), text, "utf8");

  console.log(`[sign] OK seq=${seq} studio=${version} fw=${FIRMWARE_TARGETS.map((t) => `${t}@${firmware[t][0].version}`).join(",")}`);
  console.log(`[sign] expires ${expires}; manifest + self-verify passed -> ${path.join(out, "manifest.json")}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (e) {
    console.error("[sign] ERROR:", e.message);
    process.exit(1);
  }
}
