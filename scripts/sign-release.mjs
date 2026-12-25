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
//   --min-curva-version / --min-prime-version <x.y.z>  lowest formal firmware
//                 published per board (default 0.2.5). A release may roll back
//                 by up to two entries in its retained, verified history.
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
//   --allow-prerelease  (flag, no value) permit prerelease firmware (e.g.
//                 0.2.2-test.1) and a "-test" Studio version in this manifest. Without it
//                 they are rejected so a test build can never reach the formal
//                 manifest.json. With it the output must NOT be the formal root
//                 manifest.json: pass --manifest-name (e.g. manifest-test.json) or use a
//                 test --out directory whose name contains a "test" word
//                 (update-test, out-test, ...).
//   --manifest-name  manifest file name inside <out> (default manifest.json; plain
//                 "<name>.json", no path separators). The portal index.html is only
//                 copied when writing the default manifest.json.
//   --fw-dir <dir>  directory holding the firmware UF2s (default release/firmware;
//                 test builds live in release/firmware-test).
//
// Hard gates (checked before anything is written to <out>):
//   * same version + different SHA-256 as an entry of the existing <out>/manifest.json
//     (and of <out>/<manifest-name> when different; Studio release or any firmware
//     entry) -> error, exit 1. Same version + same SHA-256 is an idempotent re-publish
//     and is allowed.
//   * an existing manifest that is unreadable, not signed with KEY_ID or fails the
//     pinned-key signature check -> error, exit 1 (never skips the hash gate).
//   * prerelease firmware / "-test" Studio version without --allow-prerelease -> error.
//   * --allow-prerelease aimed at the formal root manifest.json -> error.
//
// The private key is only read; its content is never printed or written.
//
// Signed bytes = UTF-8 of canonicalJson(payload): object keys sorted by UTF-16
// code unit, no whitespace. manifest = { keyId, payload, sig(base64) }.
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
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

const BOOLEAN_FLAGS = new Set(["allow-prerelease"]);

function parseArgs(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) throw new Error(`unexpected argument: ${a}`);
    const name = a.slice(2);
    if (BOOLEAN_FLAGS.has(name)) {
      o[name] = true;
      continue;
    }
    const val = argv[++i];
    if (val === undefined) throw new Error(`--${name} needs a value`);
    o[name] = val;
  }
  return o;
}

const desktopVersion = () =>
  JSON.parse(fs.readFileSync(path.join(root, "desktop", "package.json"), "utf8")).version;

// SemVer precedence for firmware versions: x.y.z[-prerelease]; a prerelease sorts
// below the same x.y.z release.
const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;
const compareFw = (a, b) => {
  const pa = SEMVER_RE.exec(a), pb = SEMVER_RE.exec(b);
  if (!pa || !pb) throw new Error(`invalid version: ${a} / ${b}`);
  for (let i = 1; i <= 3; i++) {
    const d = Number(pa[i]) - Number(pb[i]);
    if (d) return d;
  }
  if (!pa[4] || !pb[4]) return (pa[4] ? 0 : 1) - (pb[4] ? 0 : 1);
  const x = pa[4].split("."), y = pb[4].split(".");
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    if (x[i] === y[i]) continue;
    const nx = /^\d+$/.test(x[i]), ny = /^\d+$/.test(y[i]);
    if (nx && ny) return Number(x[i]) - Number(y[i]);
    if (nx !== ny) return nx ? -1 : 1;
    return x[i] < y[i] ? -1 : 1;
  }
  return x.length - y.length;
};

// "arcdeck-<target>-v1-<ver>.uf2" with the highest <ver> (prereleases included, so
// a stray test UF2 is noticed rather than silently skipped) in <dir>.
function findFirmware(target, dir) {
  if (!fs.existsSync(dir)) throw new Error(`firmware directory not found: ${dir}`);
  const re = new RegExp(`^arcdeck-${target}-v1-(\\d+\\.\\d+\\.\\d+(?:-[0-9A-Za-z.-]+)?)\\.uf2$`);
  const hits = fs
    .readdirSync(dir)
    .map((n) => ({ n, m: re.exec(n) }))
    .filter((x) => x.m)
    .map((x) => ({ file: path.join(dir, x.n), name: x.n, version: x.m[1] }))
    .sort((a, b) => compareFw(a.version, b.version));
  if (!hits.length) throw new Error(`no ${target} UF2 found in ${dir}`);
  return hits[hits.length - 1];
}

const FW_PATH = /^firmware\/[0-9A-Za-z._+-]+\/\d+\.\d+\.\d+\/[0-9A-Za-z._+-]+\.uf2$/;
// Loads <out>/<name> (the manifest already published there) and returns its payload.
// Its firmware entries are re-signed into the new manifest and its versions feed the
// same-version/different-hash gate, so the file is only accepted when it parses,
// carries KEY_ID and has a valid signature under the pinned public key. If the file
// exists but fails any of that this THROWS: silently skipping would also skip the hash
// gate and allow a same-version/different-hash overwrite. Absent file -> null.
function loadOldManifest(out, name) {
  const file = path.join(out, name);
  if (!fs.existsSync(file)) return null;
  let old;
  try {
    old = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (e) {
    throw new Error(`existing ${file} is unreadable (${e.message}); fix or remove it before publishing (hash gate cannot be skipped)`);
  }
  if (!old || old.keyId !== KEY_ID || !verifyManifest(old, PINNED_PUBLIC_KEY))
    throw new Error(`existing ${file} fails ${KEY_ID} signature verification; fix or remove it before publishing (hash gate cannot be skipped)`);
  return old.payload;
}
function existingFirmware(oldPayload) {
  const fw = oldPayload?.firmware;
  return fw && typeof fw === "object" && !Array.isArray(fw) ? fw : {};
}

const MANIFEST_NAME_RE = /^[0-9A-Za-z][0-9A-Za-z._-]*\.json$/;
// An --out directory that is clearly a test tree: a "test" word in its name.
const isTestDir = (dir) => /(^|[-_.])test([-_.]|$)/i.test(path.basename(dir));

// Hard gate: a version already published in the existing manifest must never be
// re-signed with different bytes (clients/mirrors may already hold the old build).
// items: [{ kind: "studio" | "firmware", target?, version, sha256 }]. Same version
// with the same SHA-256 is an idempotent re-publish and passes.
export function assertNoSameVersionOverwrite(oldPayload, items) {
  if (!oldPayload || typeof oldPayload !== "object") return;
  const clashes = [];
  for (const it of items) {
    const list = it.kind === "studio" ? oldPayload.studio?.releases : oldPayload.firmware?.[it.target];
    if (!Array.isArray(list)) continue;
    for (const r of list) {
      if (r && r.version === it.version && typeof r.sha256 === "string" && r.sha256.toLowerCase() !== it.sha256.toLowerCase())
        clashes.push(`${it.kind === "studio" ? "studio" : it.target}@${it.version}: published sha256 ${r.sha256} != new ${it.sha256}`);
    }
  }
  if (clashes.length)
    throw new Error(
      "refusing to overwrite an already published version with a different SHA-256 (bump the version instead):\n  " +
        clashes.join("\n  "),
    );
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
function previousFirmware(out, list, target, currentVersion, limit, floor) {
  if (!(limit > 0) || !Array.isArray(list)) return [];
  const kept = [];
  for (const r of list) {
    if (!validFwEntry(r)) continue;
    if (compareFw(r.version, floor) < 0 || compareFw(r.version, currentVersion) >= 0) continue;
    if (kept.some((k) => k.version === r.version)) continue;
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

// `gate(sha256)` runs on the staged artifact before anything is written to <out>,
// so a rejected build leaves the published tree untouched.
function packageStudio(out, version, options, gate) {
  const installerName = `ArcDeckStudio-Setup-${version}.exe`;
  const defaultInstaller = path.join(root, "release", installerName);
  const explicitZip = options["studio-zip"];
  const installer = options["studio-installer"] ||
    (!explicitZip && fs.existsSync(defaultInstaller) ? defaultInstaller : undefined);
  const name = installer ? installerName : `ArcDeckStudio-win64-${version}.zip`;
  let source = installer || explicitZip;
  const dest = path.join(out, "studio", version, name);

  let stage;
  try {
    if (source) {
      source = path.resolve(source);
    } else {
      stage = fs.mkdtempSync(path.join(os.tmpdir(), "arcdeck-studio-zip-"));
      source = path.join(stage, name);
      zipStudio(source);
    }
    gate(hashes(source).sha256);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(source, dest);
  } finally {
    if (stage) fs.rmSync(stage, { recursive: true, force: true });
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

  const HARD_FLOOR = "0.2.5";
  const floors = { "curva-zero": o["min-curva-version"] ?? HARD_FLOOR, "prime-keys": o["min-prime-version"] ?? HARD_FLOOR };
  for (const [target, floor] of Object.entries(floors)) {
    if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(floor) ||
        !floor.split(".").every((part) => Number.isSafeInteger(Number(part))))
      throw new Error('invalid minimum firmware version for ' + target + ': ' + floor);
    if (compareFw(floor, HARD_FLOOR) < 0)
      throw new Error('minimum firmware version for ' + target + ' cannot be below ' + HARD_FLOOR + ': ' + floor);
  }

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
  const allowPre = o["allow-prerelease"] === true;
  const manifestName = o["manifest-name"] === undefined ? "manifest.json" : o["manifest-name"];
  if (!MANIFEST_NAME_RE.test(manifestName) || manifestName.includes(".."))
    throw new Error(`--manifest-name must be a plain "<name>.json" file name, got: ${manifestName}`);
  const fwDir = o["fw-dir"] ? path.resolve(o["fw-dir"]) : path.join(root, "release", "firmware");

  // ---- hard gates: nothing below writes to <out> until all of them passed ----
  const isFormalManifest = manifestName.toLowerCase() === "manifest.json";
  if (allowPre && isFormalManifest && !isTestDir(out))
    throw new Error(
      `--allow-prerelease must not write the formal manifest.json into ${out}; ` +
        "pass --manifest-name (e.g. manifest-test.json) or use a test --out directory (name contains \"test\")",
    );
  if (/-test/i.test(version) && !allowPre)
    throw new Error(`Studio version ${version} is a -test build; refusing to write it to the formal manifest (pass --allow-prerelease with a separate test --out)`);
  // Both the root manifest.json and the named one (when different) feed the hash gate.
  const oldPayloads = (isFormalManifest ? ["manifest.json"] : ["manifest.json", manifestName]).map((n) => loadOldManifest(out, n));
  const oldPayload = oldPayloads[oldPayloads.length - 1]; // history comes from the file being rewritten
  const picks = FIRMWARE_TARGETS.map((target) => {
    const fw = findFirmware(target, fwDir);
    if (fw.version.includes("-") && !allowPre)
      throw new Error(
        `${fw.name} is a prerelease/test firmware (${fw.version}); refusing to write it to the formal manifest. ` +
          "Remove it from the firmware directory, or pass --allow-prerelease with a separate test --out / --manifest-name",
      );
    if (!fw.version.includes("-") && compareFw(fw.version, floors[target]) < 0)
      throw new Error(target + "@" + fw.version + " is below minimum firmware version " + floors[target]);
    return { target, fw, sha256: hashes(fw.file).sha256 };
  });
  const fwItems = picks.map((p) => ({ kind: "firmware", target: p.target, version: p.fw.version, sha256: p.sha256 }));
  for (const p of oldPayloads) assertNoSameVersionOverwrite(p, fwItems);

  const studioArtifact = packageStudio(out, version, o, (sha256) => {
    for (const p of oldPayloads) assertNoSameVersionOverwrite(p, [{ kind: "studio", version, sha256 }]);
  });
  const splitLog = (s) =>
    String(s || "")
      .split(/\r?\n|;/)
      .map((x) => x.trim())
      .filter(Boolean);
  const studioLog = splitLog(o.changelog);
  const changelogArr = studioLog.length ? studioLog : ["初始在线更新基线版本"];
  const fwLog = splitLog(o["fw-changelog"]);
  const perTargetLog = {
    "curva-zero": splitLog(o["curva-changelog"]),
    "prime-keys": splitLog(o["prime-changelog"]),
  };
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
  const oldFirmware = existingFirmware(oldPayload);
  const firmware = {};
  for (const { target, fw } of picks) {
    const rel = posix("firmware", target, fw.version, fw.name);
    const dest = path.join(out, ...rel.split("/"));
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const oldList = Array.isArray(oldFirmware[target]) ? oldFirmware[target] : [];
    const history = previousFirmware(out, oldList, target, fw.version, fwHistory, floors[target]);
    fs.copyFileSync(fw.file, dest);
    const h = hashes(dest);
    // Same version with the same bytes as already published (firmware not
    // rebuilt): keep its signed compatibility fields and changelog.
    const prev = oldList.find((r) => validFwEntry(r) && r.version === fw.version && r.sha256 === h.sha256);
    const targetLog = perTargetLog[target].length ? perTargetLog[target] : fwLog;
    const releases = [
      {
        version: fw.version,
        recommended: true,
        path: rel,
        ...h,
        minStudioVersion: prev ? prev.minStudioVersion : version,
        minProtocol: prev ? prev.minProtocol : 1,
        changelog: targetLog.length
          ? targetLog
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
    // Recompute even on re-signing. Older manifests pinned each entry to itself.
    firmware[target] = releases.map((release, i) => ({
      ...release,
      minDowngradeVersion: releases[Math.min(i + 2, releases.length - 1)].version,
    }));
  }

  const expires = new Date(Date.now() + days * 86400000).toISOString().replace(/\.\d{3}Z$/, "Z");
  const manifest = signManifest({ expires, firmware, schema: 1, seq, studio }, privateKey);

  // Self-check against the pinned key before anything is published.
  const text = JSON.stringify(manifest, null, 2) + "\n";
  if (!verifyManifest(JSON.parse(text), PINNED_PUBLIC_KEY)) throw new Error("self-verification of the signed manifest FAILED");
  fs.mkdirSync(out, { recursive: true });
  // Portal first: if copying it fails, the old manifest is left untouched.
  if (isFormalManifest) copyPortal(out, o.portal);
  else console.log(`[sign] portal skipped (--manifest-name ${manifestName})`);
  fs.writeFileSync(path.join(out, manifestName), text, "utf8");

  const fwSummary = FIRMWARE_TARGETS.map((t) =>
    `${t}@${firmware[t][0].version}${firmware[t].length > 1 ? `(+${firmware[t].length - 1} history)` : ""}`).join(",");
  console.log(`[sign] OK seq=${seq} studio=${version} fw=${fwSummary}`);
  console.log(`[sign] expires ${expires}; manifest + self-verify passed -> ${path.join(out, manifestName)}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (e) {
    console.error("[sign] ERROR:", e.message);
    process.exit(1);
  }
}
