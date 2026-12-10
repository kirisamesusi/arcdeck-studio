"use strict";
// Release signing: canonical JSON + Ed25519 manifest sign/verify round trip.
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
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
