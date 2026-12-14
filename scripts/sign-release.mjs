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
//   --fw-history <n>  keep up to n older firmware releases per target from the
//                 existing <out>/manifest.json (deduplicated by version, newest
//                 first after the current one, recommended:false, only when the
//                 file is still present in <out> with the same SHA-256;
//                 default 20, 0 disables)
//   --fw-changelog  free text for the current firmware entries ("\n" or ";"
//                 separated). Without it an unchanged UF2 (same version + SHA-256
//                 as in the existing manifest) keeps its previous changelog and
//                 compatibility fields; otherwise a built-in default is used.
//   --portal <path>  download landing page copied to <out>/index.html
//                 (default web/update-portal/index.html; skipped if absent)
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
// Raw Ed25519 public key of KEY_ID, pinned (same as Studio / the portal). The
// signing key must derive exactly this key, and every manifest this script
// reads or writes is verified against it, never against a key derived on the fly.
export const PINNED_PUBLIC_KEY_HEX = "3b4c0797cb914632c59a9a153dc9f06e41bf3eeee9ac7f639db59e0021776260";
export const PINNED_PUBLIC_KEY = crypto.createPublicKey({
  key: { kty: "OKP", crv: "Ed25519", x: Buffer.from(PINNED_PUBLIC_KEY_HEX, "hex").toString("base64url") },
  format: "jwk",
});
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

// Numeric x.y.z comparison (firmware versions only).
const compareFw = (a, b) => {
  const pa = a.split(".").map(Number), pb = b.split(".").map(Number);
  return pa[0] - pb[0] || pa[1] - pb[1] || pa[2] - pb[2];
};

// "arcdeck-<target>-v1-<ver>.uf2" with the highest <ver> in release/firmware.
function findFirmware(target) {
  const dir = path.join(root, "release", "firmware");
  const re = new RegExp(`^arcdeck-${target}-v1-(\\d+\\.\\d+\\.\\d+)\\.uf2$`);
  const hits = fs
    .readdirSync(dir)
    .map((n) => ({ n, m: re.exec(n) }))
    .filter((x) => x.m)
    .map((x) => ({ file: path.join(dir, x.n), name: x.n, version: x.m[1] }))
    .sort((a, b) => compareFw(a.version, b.version));
  if (!hits.length) throw new Error(`no ${target} UF2 found in release/firmware`);
  return hits[hits.length - 1];
}

const FW_PATH = /^firmware\/[0-9A-Za-z._+-]+\/\d+\.\d+\.\d+\/[0-9A-Za-z._+-]+\.uf2$/;
// Firmware entries per target of the manifest already in <out>. Its entries are
// re-signed into the new manifest, so they are only trusted when the old file
// carries KEY_ID and a valid signature under the pinned public key; otherwise
// nothing is merged ({}). Absent file (very first release) -> {}.
function existingFirmware(out) {
  const file = path.join(out, "manifest.json");
  if (!fs.existsSync(file)) return {};
  let old;
  try {
    old = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (e) {
    console.warn(`[sign] existing manifest.json unreadable (${e.message}); firmware history NOT merged`);
    return {};
  }
  if (!old || old.keyId !== KEY_ID || !verifyManifest(old, PINNED_PUBLIC_KEY)) {
    console.warn(`[sign] existing manifest.json fails ${KEY_ID} signature verification; firmware history NOT merged`);
    return {};
  }
  const fw = old.payload?.firmware;
  return fw && typeof fw === "object" && !Array.isArray(fw) ? fw : {};
}
const validFwEntry = (r) =>
  !!r && typeof r === "object" &&
  typeof r.version === "string" && /^\d+\.\d+\.\d+$/.test(r.version) &&
  typeof r.path === "string" && FW_PATH.test(r.path) && !r.path.includes("..") &&
  typeof r.sha256 === "string" &&
  typeof r.minStudioVersion === "string" && typeof r.minDowngradeVersion === "string" &&
  Number.isSafeInteger(r.minProtocol) && Array.isArray(r.changelog);
// Older firmware entries of <target> from the manifest already in <out>, so the
// download portal and Studio's downgrade list keep showing them. An entry is
// only carried over (as recommended:false) when its UF2 is still in <out> with
// the signed SHA-256 and it has every field the client validates.
function previousFirmware(out, list, target, currentVersion, limit) {
  if (!(limit > 0) || !Array.isArray(list)) return [];
  const kept = [];
  for (const r of list) {
    if (!validFwEntry(r)) continue;
    if (r.version === currentVersion || kept.some((k) => k.version === r.version)) continue;
    const local = path.join(out, ...r.path.split("/"));
    if (!fs.existsSync(local)) {
      console.warn(`[sign] history ${target}@${r.version} dropped: ${r.path} missing in --out`);
      continue;
    }
    const h = hashes(local);
    if (h.sha256 !== r.sha256) {
      console.warn(`[sign] history ${target}@${r.version} dropped: SHA-256 mismatch`);
      continue;
    }
    kept.push({ ...r, ...h, recommended: false });
  }
  return kept.sort((a, b) => compareFw(b.version, a.version)).slice(0, limit);
}

// Copies the static download portal next to manifest.json. An explicit
// --portal that does not exist is an error; the default is optional.
function copyPortal(out, explicit) {
  const src = explicit ? path.resolve(explicit) : path.join(root, "web", "update-portal", "index.html");
  if (!fs.existsSync(src)) {
    if (explicit) throw new Error(`--portal file not found: ${src}`);
    console.log("[sign] portal: web/update-portal/index.html not found, skipped");
    return;
  }
  fs.mkdirSync(out, { recursive: true });
  fs.copyFileSync(src, path.join(out, "index.html"));
  console.log(`[sign] portal -> ${path.join(out, "index.html")}`);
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
  const fwHistory = o["fw-history"] === undefined ? 20 : Number(o["fw-history"]);
  if (!Number.isSafeInteger(fwHistory) || fwHistory < 0) throw new Error("--fw-history must be a non-negative integer");

  const keyPath = o.key || DEFAULT_KEY;
  let privateKey;
  try {
    privateKey = crypto.createPrivateKey(fs.readFileSync(keyPath));
  } catch (e) {
    throw new Error(`cannot load Ed25519 private key from ${keyPath} (${e.code || "invalid key"})`);
  }
  if (privateKey.asymmetricKeyType !== "ed25519") throw new Error("signing key must be Ed25519");
  const derivedX = crypto.createPublicKey(privateKey).export({ format: "jwk" }).x;
  if (Buffer.from(derivedX, "base64url").toString("hex") !== PINNED_PUBLIC_KEY_HEX)
    throw new Error(`signing key does not match the pinned ${KEY_ID} public key ${PINNED_PUBLIC_KEY_HEX}`);

  const out = path.resolve(o.out);
  const version = desktopVersion();

  const studioArtifact = packageStudio(out, version, o);
  const splitLog = (s) =>
    String(s || "")
      .split(/\r?\n|;/)
      .map((x) => x.trim())
      .filter(Boolean);
  const studioLog = splitLog(o.changelog);
  const changelogArr = studioLog.length ? studioLog : ["初始在线更新基线版本"];
  const fwLog = splitLog(o["fw-changelog"]);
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
  // Firmware: current UF2 first (the only recommended entry), then the older
  // releases carried over from the existing manifest for the downgrade list.
  const oldFirmware = existingFirmware(out);
  const firmware = {};
  for (const target of FIRMWARE_TARGETS) {
    const fw = findFirmware(target);
    const rel = posix("firmware", target, fw.version, fw.name);
    const dest = path.join(out, ...rel.split("/"));
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const oldList = Array.isArray(oldFirmware[target]) ? oldFirmware[target] : [];
    const history = previousFirmware(out, oldList, target, fw.version, fwHistory);
    fs.copyFileSync(fw.file, dest);
    const h = hashes(dest);
    // Same version with the same bytes as already published (firmware not
    // rebuilt): keep its signed compatibility fields and changelog.
    const prev = oldList.find((r) => validFwEntry(r) && r.version === fw.version && r.sha256 === h.sha256);
    firmware[target] = [
      {
        version: fw.version,
        recommended: true,
        path: rel,
        ...h,
        minStudioVersion: prev ? prev.minStudioVersion : version,
        minProtocol: prev ? prev.minProtocol : 1,
        minDowngradeVersion: prev ? prev.minDowngradeVersion : fw.version,
        changelog: fwLog.length
          ? fwLog
          : prev
            ? prev.changelog
            : [
                target === "curva-zero"
                  ? "ITO 稳星算法与 300Hz 实时推流、65535 独立禁用区及 A 区触摸延迟"
                  : "Prime 按键板低延迟固件基线",
              ],
      },
      ...history,
    ];
  }

  const expires = new Date(Date.now() + days * 86400000).toISOString().replace(/\.\d{3}Z$/, "Z");
  const manifest = signManifest({ expires, firmware, schema: 1, seq, studio }, privateKey);

  // Self-check against the pinned key before anything is published.
  const text = JSON.stringify(manifest, null, 2) + "\n";
  if (!verifyManifest(JSON.parse(text), PINNED_PUBLIC_KEY)) throw new Error("self-verification of the signed manifest FAILED");
  fs.mkdirSync(out, { recursive: true });
  // Portal first: if copying it fails, the old manifest.json is left untouched.
  copyPortal(out, o.portal);
  fs.writeFileSync(path.join(out, "manifest.json"), text, "utf8");

  const fwSummary = FIRMWARE_TARGETS.map((t) =>
    `${t}@${firmware[t][0].version}${firmware[t].length > 1 ? `(+${firmware[t].length - 1} history)` : ""}`).join(",");
  console.log(`[sign] OK seq=${seq} studio=${version} fw=${fwSummary}`);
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
