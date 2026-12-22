"use strict";
// Release signing: canonical JSON + Ed25519 manifest sign/verify round trip.
const test = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync, spawnSync } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const load = () => import(pathToFileURL(path.join(__dirname, "..", "scripts", "sign-release.mjs")).href);
const payload = () => ({
  seq: 7,
  schema: 1,
  expires: "2027-12-09T00:00:00Z",
  studio: { version: "0.1.0", path: "studio/0.1.0/a.zip", bytes: 3, sha256: "ab", md5: "cd" },
  firmware: { "prime-keys": { version: "0.2.0" }, "curva-zero": { version: "0.2.0" } },
});

test("canonicalJson sorts keys recursively and is compact", async () => {
  const { canonicalJson } = await load();
  assert.equal(canonicalJson({ b: 1, a: { d: [3, { z: 1, y: 2 }], c: "x" } }), '{"a":{"c":"x","d":[3,{"y":2,"z":1}]},"b":1}');
  assert.equal(canonicalJson({ b: 2, a: 1 }), canonicalJson({ a: 1, b: 2 }));
  // UTF-16 code unit order: "Z" (0x5a) < "a" (0x61) < "é" (0xe9)
  assert.equal(canonicalJson({ "é": 1, a: 2, Z: 3 }), '{"Z":3,"a":2,"é":1}');
  assert.equal(canonicalJson({ a: undefined, b: null }), '{"b":null}');
  assert.equal(canonicalJson("a\"\n"), '"a\\"\\n"');
});

test("signManifest + verifyManifest round trip", async () => {
  const { signManifest, verifyManifest, KEY_ID } = await load();
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519");
  const m = signManifest(payload(), privateKey);
  assert.deepEqual(Object.keys(m).sort(), ["keyId", "payload", "sig"]);
  assert.equal(m.keyId, KEY_ID);
  assert.equal(m.keyId, "primary-2026");
  assert.equal(Buffer.from(m.sig, "base64").length, 64);
  assert.ok(verifyManifest(m, publicKey));
  // survives a JSON file round trip with different key order / whitespace
  const reverseKeys = (v) =>
    v && typeof v === "object"
      ? Object.fromEntries(Object.keys(v).sort().reverse().map((k) => [k, reverseKeys(v[k])]))
      : v;
  const reordered = JSON.parse(JSON.stringify({ sig: m.sig, payload: reverseKeys(m.payload), keyId: m.keyId }, null, 4));
  assert.ok(verifyManifest(reordered, publicKey));
  // PEM inputs work too
  const pem = signManifest(payload(), privateKey.export({ type: "pkcs8", format: "pem" }));
  assert.ok(verifyManifest(pem, publicKey.export({ type: "spki", format: "pem" })));
});

test("tampered payload, seq or wrong key fails verification", async () => {
  const { signManifest, verifyManifest } = await load();
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519");
  const m = signManifest(payload(), privateKey);

  const seq = structuredClone(m);
  seq.payload.seq += 1;
  assert.equal(verifyManifest(seq, publicKey), false);

  const sha = structuredClone(m);
  sha.payload.studio.sha256 = "ff";
  assert.equal(verifyManifest(sha, publicKey), false);

  const extra = structuredClone(m);
  extra.payload.evil = true;
  assert.equal(verifyManifest(extra, publicKey), false);

  const sig = structuredClone(m);
  sig.sig = Buffer.alloc(64).toString("base64");
  assert.equal(verifyManifest(sig, publicKey), false);

  const other = crypto.generateKeyPairSync("ed25519").publicKey;
  assert.equal(verifyManifest(m, other), false);
  assert.equal(verifyManifest({ payload: m.payload }, publicKey), false);
  assert.equal(verifyManifest(null, publicKey), false);
});

test("signer publishes the selected Studio EXE or ZIP with signed hashes", async (t) => {
  const { verifyManifest } = await load();
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "arcdeck-sign-release-"));
  t.after(() => fs.rmSync(fixture, { recursive: true, force: true }));

  const version = "0.1.0-alpha.14";
  const installerName = `ArcDeckStudio-Setup-${version}.exe`;
  const zipName = `ArcDeckStudio-win64-${version}.zip`;
  const defaultInstaller = Buffer.from("MZ default Studio installer");
  const explicitInstaller = Buffer.from("MZ explicit Studio installer");
  const explicitZip = Buffer.from("PK explicit Studio ZIP");
  const signer = path.join(fixture, "scripts", "sign-release.mjs");
  const pathToKey = path.join(fixture, "signing-key.pem");
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519");

  for (const dir of ["scripts", "desktop", "release/firmware"]) {
    fs.mkdirSync(path.join(fixture, dir), { recursive: true });
  }
  const testPubHex = publicKey.export({ type: "spki", format: "der" }).subarray(-32).toString("hex");
  const signerSrc = fs.readFileSync(path.join(__dirname, "..", "scripts", "sign-release.mjs"), "utf8");
  fs.writeFileSync(signer, signerSrc.replace("3b4c0797cb914632c59a9a153dc9f06e41bf3eeee9ac7f639db59e0021776260", testPubHex));
  fs.writeFileSync(pathToKey, privateKey.export({ type: "pkcs8", format: "pem" }));
  fs.writeFileSync(path.join(fixture, "desktop", "package.json"), JSON.stringify({ version }));
  fs.writeFileSync(path.join(fixture, "release", installerName), defaultInstaller);
  fs.writeFileSync(path.join(fixture, "custom setup.exe"), explicitInstaller);
  fs.writeFileSync(path.join(fixture, "custom portable.zip"), explicitZip);
  for (const target of ["curva-zero", "prime-keys"]) {
    fs.writeFileSync(path.join(fixture, "release", "firmware", `arcdeck-${target}-v1-0.2.5.uf2`), target);
  }

  const cases = [
    { name: "default-installer", args: [], file: installerName, content: defaultInstaller },
    { name: "explicit-installer", args: ["--studio-installer", "custom setup.exe"], file: installerName, content: explicitInstaller },
    { name: "explicit-zip", args: ["--studio-zip", "custom portable.zip"], file: zipName, content: explicitZip },
    { name: "both-flags", args: ["--studio-zip", "custom portable.zip", "--studio-installer", "custom setup.exe"], file: installerName, content: explicitInstaller },
  ];
  for (const { name, args, file, content } of cases) {
    await t.test(name, () => {
      const out = path.join(fixture, name);
      execFileSync(process.execPath, [signer, "--out", out, "--seq", "7", "--key", pathToKey, ...args], { cwd: fixture });
      const manifest = JSON.parse(fs.readFileSync(path.join(out, "manifest.json"), "utf8"));
      assert.ok(verifyManifest(manifest, publicKey));
      assert.equal(manifest.payload.studio.latest, version);
      const [release] = manifest.payload.studio.releases;
      assert.equal(release.path, `studio/${version}/${file}`);
      assert.deepEqual(fs.readFileSync(path.join(out, release.path)), content);
      assert.equal(release.bytes, content.length);
      assert.equal(release.sha256, crypto.createHash("sha256").update(content).digest("hex"));
      assert.equal(release.md5, crypto.createHash("md5").update(content).digest("hex"));
    });
  }
});

// ---------------------------------------------------------------------------
// Hard gates: same-version/different-hash rejection and -test channel isolation.
const PINNED_HEX = "3b4c0797cb914632c59a9a153dc9f06e41bf3eeee9ac7f639db59e0021776260";

// Builds a throw-away repo layout around a copy of the signer that trusts a test key.
function makeGateFixture(t, { fwVersion = "0.2.5" } = {}) {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "arcdeck-sign-gate-"));
  t.after(() => fs.rmSync(fixture, { recursive: true, force: true }));
  const version = "0.1.0-alpha.14";
  const signer = path.join(fixture, "scripts", "sign-release.mjs");
  const keyFile = path.join(fixture, "signing-key.pem");
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519");
  for (const dir of ["scripts", "desktop", "release/firmware"]) fs.mkdirSync(path.join(fixture, dir), { recursive: true });
  const pubHex = publicKey.export({ type: "spki", format: "der" }).subarray(-32).toString("hex");
  const src = fs.readFileSync(path.join(__dirname, "..", "scripts", "sign-release.mjs"), "utf8");
  fs.writeFileSync(signer, src.replace(PINNED_HEX, pubHex));
  fs.writeFileSync(keyFile, privateKey.export({ type: "pkcs8", format: "pem" }));
  fs.writeFileSync(path.join(fixture, "desktop", "package.json"), JSON.stringify({ version }));
  const installer = path.join(fixture, "release", `ArcDeckStudio-Setup-${version}.exe`);
  const fwFile = (target) => path.join(fixture, "release", "firmware", `arcdeck-${target}-v1-${fwVersion}.uf2`);
  const setStudio = (text) => fs.writeFileSync(installer, text);
  const setFirmware = (text) => {
    for (const target of ["curva-zero", "prime-keys"]) fs.writeFileSync(fwFile(target), `${text}:${target}`);
  };
  setStudio("MZ studio build A");
  setFirmware("fw build A");
  const run = (out, seq, ...extra) =>
    spawnSync(process.execPath, [signer, "--out", out, "--seq", String(seq), "--key", keyFile, ...extra], {
      cwd: fixture,
      encoding: "utf8",
    });
  return { fixture, version, fwVersion, publicKey, setStudio, setFirmware, run };
}
const sha = (buf) => crypto.createHash("sha256").update(buf).digest("hex");
const snapshot = (dir) => {
  const files = {};
  (function walk(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else files[path.relative(dir, p)] = sha(fs.readFileSync(p));
    }
  })(dir);
  return files;
};

test("same version with a different SHA-256 is hard-rejected and leaves the published tree untouched", async (t) => {
  const g = makeGateFixture(t);
  const out = path.join(g.fixture, "out");
  const first = g.run(out, 1);
  assert.equal(first.status, 0, first.stderr);
  const before = snapshot(out);

  // firmware rebuilt under the same version number
  g.setFirmware("fw build B");
  const fw = g.run(out, 2);
  assert.notEqual(fw.status, 0);
  assert.match(fw.stderr, /different SHA-256/);
  assert.match(fw.stderr, /curva-zero@0\.2\.5/);
  assert.deepEqual(snapshot(out), before);

  // Studio installer rebuilt under the same version (firmware restored to build A)
  g.setFirmware("fw build A");
  g.setStudio("MZ studio build B");
  const studio = g.run(out, 2);
  assert.notEqual(studio.status, 0);
  assert.match(studio.stderr, /different SHA-256/);
  assert.match(studio.stderr, new RegExp(`studio@${g.version.replace(/\./g, "\\.")}`));
  assert.deepEqual(snapshot(out), before);
});

test("same version with the same SHA-256 is an idempotent re-publish", async (t) => {
  const { verifyManifest } = await load();
  const g = makeGateFixture(t);
  const out = path.join(g.fixture, "out");
  assert.equal(g.run(out, 1).status, 0);
  const again = g.run(out, 2);
  assert.equal(again.status, 0, again.stderr);
  const manifest = JSON.parse(fs.readFileSync(path.join(out, "manifest.json"), "utf8"));
  assert.ok(verifyManifest(manifest, g.publicKey));
  assert.equal(manifest.payload.seq, 2);
  assert.equal(manifest.payload.studio.releases.length, 1);
  assert.equal(manifest.payload.firmware["curva-zero"][0].version, g.fwVersion);
});

test("re-signing rebuilds two-step floors from retained releases and delists older firmware", async (t) => {
  const { signManifest, verifyManifest } = await load();
  const g = makeGateFixture(t, { fwVersion: "0.2.10" });
  const out = path.join(g.fixture, "out");
  const file = path.join(out, "manifest.json");
  const publish = (seq, ...args) => {
    const result = g.run(out, seq, ...args);
    assert.equal(result.status, 0, result.stderr);
    const manifest = JSON.parse(fs.readFileSync(file, "utf8"));
    assert.ok(verifyManifest(manifest, g.publicKey));
    return manifest.payload;
  };
  const old = publish(1);
  for (const [target, list] of Object.entries(old.firmware)) {
    // Simulate an unordered, self-pinned legacy manifest, with gaps in the version numbers.
    for (const patch of [1, 5, 3, 7, 4, 6, 2]) {
      const version = "0.2." + patch;
      const rel = "firmware/" + target + "/" + version + "/image.uf2";
      fs.mkdirSync(path.dirname(path.join(out, rel)), { recursive: true });
      fs.copyFileSync(path.join(out, list[0].path), path.join(out, rel));
      list.push({ ...list[0], version, path: rel, minDowngradeVersion: version });
    }
  }
  const key = fs.readFileSync(path.join(g.fixture, "signing-key.pem"));
  fs.writeFileSync(file, JSON.stringify(signManifest(old, key)));
  const pairs = (list) => list.map((r) => [r.version, r.minDowngradeVersion]);
  for (const list of Object.values(publish(2).firmware)) {
    assert.deepEqual(pairs(list), [
      ["0.2.10", "0.2.6"], ["0.2.7", "0.2.5"], ["0.2.6", "0.2.5"], ["0.2.5", "0.2.5"],
    ]);
    assert.deepEqual(list.map((r) => r.recommended), [true, false, false, false]);
  }
  const fw = publish(3, "--min-curva-version", "0.2.7", "--min-prime-version", "0.2.6").firmware;
  assert.deepEqual(pairs(fw["curva-zero"]), [["0.2.10", "0.2.7"], ["0.2.7", "0.2.7"]]);
  assert.deepEqual(pairs(fw["prime-keys"]), [["0.2.10", "0.2.6"], ["0.2.7", "0.2.6"], ["0.2.6", "0.2.6"]]);
  for (const list of Object.values(publish(4, "--fw-history", "0").firmware))
    assert.deepEqual(pairs(list), [["0.2.10", "0.2.10"]]);
});

test("invalid floors and formal firmware below either floor fail before publication", (t) => {
  const g = makeGateFixture(t, { fwVersion: "0.2.4" });
  const out = path.join(g.fixture, "out");
  for (const args of [[], ["--min-curva-version", "0.2.4"], ["--min-prime-version", "0.2.5-test"]]) {
    const result = g.run(out, 1, ...args);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /minimum firmware version/);
    assert.equal(fs.existsSync(out), false);
  }
});

test("-test firmware is rejected by the formal manifest unless --allow-prerelease is given", async (t) => {
  const { verifyManifest } = await load();
  const g = makeGateFixture(t, { fwVersion: "0.2.2-test.1" });
  const out = path.join(g.fixture, "out");

  const denied = g.run(out, 1);
  assert.notEqual(denied.status, 0);
  assert.match(denied.stderr, /prerelease|test/i);
  assert.match(denied.stderr, /--allow-prerelease/);
  assert.equal(fs.existsSync(path.join(out, "manifest.json")), false);
  assert.equal(fs.existsSync(path.join(out, "firmware")), false);

  const testOut = path.join(g.fixture, "out-test");
  const allowed = g.run(testOut, 1, "--allow-prerelease");
  assert.equal(allowed.status, 0, allowed.stderr);
  const manifest = JSON.parse(fs.readFileSync(path.join(testOut, "manifest.json"), "utf8"));
  assert.ok(verifyManifest(manifest, g.publicKey));
  assert.equal(manifest.payload.firmware["curva-zero"][0].version, "0.2.2-test.1");
  assert.equal(manifest.payload.firmware["prime-keys"][0].version, "0.2.2-test.1");
});

test("--allow-prerelease must not write the formal root manifest.json", async (t) => {
  const { verifyManifest } = await load();
  const g = makeGateFixture(t, { fwVersion: "0.2.2-test.1" });

  // non-test --out + default manifest name -> refused, nothing written
  const formal = path.join(g.fixture, "update-repo");
  const denied = g.run(formal, 1, "--allow-prerelease");
  assert.notEqual(denied.status, 0);
  assert.match(denied.stderr, /--allow-prerelease must not write the formal manifest\.json/);
  assert.equal(fs.existsSync(formal), false);

  // an explicit test manifest name is fine, and the root manifest.json stays absent
  const named = g.run(formal, 1, "--allow-prerelease", "--manifest-name", "manifest-test.json");
  assert.equal(named.status, 0, named.stderr);
  assert.equal(fs.existsSync(path.join(formal, "manifest.json")), false);
  const manifest = JSON.parse(fs.readFileSync(path.join(formal, "manifest-test.json"), "utf8"));
  assert.ok(verifyManifest(manifest, g.publicKey));
  assert.equal(manifest.payload.firmware["curva-zero"][0].version, "0.2.2-test.1");

  // a dedicated test sub-directory may use the default name
  const testDir = path.join(g.fixture, "release", "update-test");
  const sub = g.run(testDir, 1, "--allow-prerelease");
  assert.equal(sub.status, 0, sub.stderr);
  assert.ok(fs.existsSync(path.join(testDir, "manifest.json")));

  // "contest"/"latest" style names are not test directories
  const fake = g.run(path.join(g.fixture, "latest"), 1, "--allow-prerelease");
  assert.notEqual(fake.status, 0);

  // manifest names must be plain file names
  for (const bad of ["../manifest-test.json", "sub/manifest-test.json", "manifest-test.txt"]) {
    const r = g.run(formal, 2, "--allow-prerelease", "--manifest-name", bad);
    assert.notEqual(r.status, 0, bad);
    assert.match(r.stderr, /--manifest-name/);
  }
});

test("--fw-dir selects a separate firmware directory (release/firmware-test)", async (t) => {
  const { verifyManifest } = await load();
  const g = makeGateFixture(t); // release/firmware holds formal 0.2.5 UF2s
  const testFw = path.join(g.fixture, "release", "firmware-test");
  fs.mkdirSync(testFw, { recursive: true });
  for (const target of ["curva-zero", "prime-keys"])
    fs.writeFileSync(path.join(testFw, `arcdeck-${target}-v1-0.2.3-test.2.uf2`), `t:${target}`);

  const out = path.join(g.fixture, "update-test");
  const ok = g.run(out, 1, "--allow-prerelease", "--fw-dir", testFw);
  assert.equal(ok.status, 0, ok.stderr);
  const manifest = JSON.parse(fs.readFileSync(path.join(out, "manifest.json"), "utf8"));
  assert.ok(verifyManifest(manifest, g.publicKey));
  assert.equal(manifest.payload.firmware["curva-zero"][0].version, "0.2.3-test.2");
  assert.equal(manifest.payload.firmware["prime-keys"][0].version, "0.2.3-test.2");

  const missing = g.run(path.join(g.fixture, "o2-test"), 1, "--allow-prerelease", "--fw-dir", path.join(g.fixture, "nope"));
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /firmware directory not found/);
});

test("an existing manifest that is corrupt or fails verification aborts instead of skipping the hash gate", async (t) => {
  const g = makeGateFixture(t);
  const out = path.join(g.fixture, "out");
  assert.equal(g.run(out, 1).status, 0);
  const file = path.join(out, "manifest.json");
  const good = fs.readFileSync(file, "utf8");

  // firmware rebuilt under the same version: must stay blocked even when the old manifest is broken
  g.setFirmware("fw build B");
  const cases = {
    unparsable: "{ not json",
    "bad signature": JSON.stringify({ ...JSON.parse(good), sig: Buffer.alloc(64).toString("base64") }),
    "tampered payload": JSON.stringify({ ...JSON.parse(good), payload: { ...JSON.parse(good).payload, seq: 99 } }),
    "wrong keyId": JSON.stringify({ ...JSON.parse(good), keyId: "other" }),
    "not an object": "null",
  };
  for (const [name, text] of Object.entries(cases)) {
    fs.writeFileSync(file, text);
    const before = snapshot(out);
    const r = g.run(out, 2);
    assert.notEqual(r.status, 0, name);
    assert.match(r.stderr, /hash gate cannot be skipped/, name);
    assert.deepEqual(snapshot(out), before, name);
  }

  // a valid old manifest + same-version/different-hash is still the regular hash error
  fs.writeFileSync(file, good);
  const r = g.run(out, 2);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /different SHA-256/);
});

test("a -test publish next to the formal manifest.json is still hash-gated against it", async (t) => {
  const g = makeGateFixture(t);
  const out = path.join(g.fixture, "out");
  assert.equal(g.run(out, 1).status, 0);

  // same Studio version, different installer bytes, written under a test manifest name
  g.setStudio("MZ studio build B");
  const r = g.run(out, 2, "--allow-prerelease", "--manifest-name", "manifest-test.json");
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /different SHA-256/);
  assert.equal(fs.existsSync(path.join(out, "manifest-test.json")), false);
});
