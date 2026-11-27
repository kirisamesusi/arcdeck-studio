"use strict";
// UF2 self-identification (ArcDeckFwMeta, handoff §4.5): cross-flash block
// between CURVA_RP2040_MAIN (1) and PRIME_RP2040_KEYS (2), legacy refusal.
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const {
  validateUF2,
  validateBootInfo,
  encodeMeta,
  decodeMeta,
  crc32,
  MAGIC,
  TARGET_KIND,
  CAP,
} = require("../desktop/src/uf2.cjs");
const { UF2_KIND } = require("../desktop/src/capabilities.js");

const CURVA = {
  targetKind: TARGET_KIND.CURVA_RP2040_MAIN,
  capFlags: CAP.TOUCH_PSOC | CAP.KEYS_14 | CAP.LED_WS2812 | CAP.IO_HID,
  targetId: "arcdeck-curva-zero-v1",
  version: "0.2.0",
};
const KEYS = {
  targetKind: TARGET_KIND.PRIME_RP2040_KEYS,
  capFlags: CAP.KEYS_14 | CAP.LED_WS2812 | CAP.IO_HID,
  targetId: "arcdeck-prime-keys-v1",
  version: "0.2.0",
};
// Builds a UF2 image whose flash payload is `image` (padded to 256 B blocks).
function uf2(image, edit = () => {}) {
  const blocks = Math.ceil(image.length / 256),
    out = Buffer.alloc(blocks * 512);
  for (let i = 0; i < blocks; i++) {
    const p = out.subarray(i * 512, (i + 1) * 512);
    p.writeUInt32LE(0x0a324655, 0);
    p.writeUInt32LE(0x9e5d5157, 4);
    p.writeUInt32LE(0x2000, 8);
    p.writeUInt32LE(0x10000000 + i * 256, 12);
    p.writeUInt32LE(256, 16);
    p.writeUInt32LE(i, 20);
    p.writeUInt32LE(blocks, 24);
    p.writeUInt32LE(0xe48bff56, 28);
    image.copy(p, 32, i * 256, Math.min(image.length, (i + 1) * 256));
    p.writeUInt32LE(0x0ab16f30, 508);
    edit(p, i);
  }
  return out;
}
function firmware(meta, at = 512, size = 1024) {
  const image = Buffer.alloc(size, 0x5a);
  if (meta) encodeMeta(meta).copy(image, at);
  return image;
}
const manifest = (bytes, meta) => ({
  schema: 1,
  family: "0xe48bff56",
  flashSize: 2097152,
  target: meta.targetId,
  version: meta.version,
  sha256: crypto.createHash("sha256").update(bytes).digest("hex"),
});

test("CRC32 reference vector and 64-byte meta layout", () => {
  assert.equal(crc32(Buffer.from("123456789")), 0xcbf43926);
  const b = encodeMeta(CURVA);
  assert.equal(b.length, 64);
  assert.ok(b.subarray(0, 12).equals(MAGIC));
  assert.equal(b.readUInt16LE(12), 64);
  assert.equal(b.readUInt16LE(14), 1);
  assert.equal(b.readUInt32LE(16), 15);
  assert.equal(b.readUInt32LE(60), crc32(b.subarray(0, 60)));
  assert.deepEqual(decodeMeta(b), { ...CURVA, crcOk: true });
  b[0] = 0;
  assert.equal(decodeMeta(b), null);
});

test("embedded meta identifies each target and blocks cross-flashing", () => {
  const curva = uf2(firmware(CURVA)),
    keys = uf2(firmware(KEYS));
  const c = validateUF2(curva, manifest(curva, CURVA), {
    expectKind: UF2_KIND.curva,
  });
  assert.equal(c.targetKind, 1);
  assert.equal(c.targetKindName, "CURVA_RP2040_MAIN");
  assert.equal(c.target, "arcdeck-curva-zero-v1");
  assert.equal(c.blocks, 4);
  for (const backend of ["prime-combo", "prime-keys-only"]) {
    assert.equal(UF2_KIND[backend], 2);
    assert.equal(
      validateUF2(keys, null, { expectKind: UF2_KIND[backend] }).targetKindName,
      "PRIME_RP2040_KEYS",
    );
    assert.throws(
      () => validateUF2(curva, null, { expectKind: UF2_KIND[backend] }),
      /CURVA_RP2040_MAIN.*PRIME_RP2040_KEYS.*禁止跨硬件刷写/,
    );
  }
  assert.throws(
    () => validateUF2(keys, null, { expectKind: UF2_KIND.curva }),
    /禁止跨硬件刷写/,
  );
  // PRIME Touch alone has no RP2040: no UF2 target at all.
  assert.equal(UF2_KIND["prime-touch-only"], undefined);
});

test("legacy, corrupted, ambiguous or inconsistent images are refused", () => {
  // alpha.4-style image without ArcDeckFwMeta
  assert.throws(() => validateUF2(uf2(firmware(null))), /不含 ArcDeck 固件自识别信息/);
  // CRC mismatch
  const corrupt = firmware(CURVA);
  corrupt[512 + 30] ^= 0xff;
  assert.throws(() => validateUF2(uf2(corrupt)), /CRC32/);
  // two meta blocks
  const twice = firmware(CURVA);
  encodeMeta(KEYS).copy(twice, 768);
  assert.throws(() => validateUF2(uf2(twice)), /多个/);
  twice.writeUInt16LE(0, 768 + 12);
  assert.throws(() => validateUF2(uf2(twice)), /多个/);
  const invalidSize = firmware(CURVA);
  invalidSize.writeUInt16LE(63, 512 + 12);
  assert.throws(() => validateUF2(uf2(invalidSize)), /结构长度/);
  // kind 1 must declare the PSoC touch path; kind 2 must not
  assert.throws(
    () => validateUF2(uf2(firmware({ ...CURVA, capFlags: CAP.KEYS_14 }))),
    /不一致/,
  );
  assert.throws(
    () =>
      validateUF2(uf2(firmware({ ...KEYS, targetId: "arcdeck-curva-zero-v1" }))),
    /不一致/,
  );
  assert.throws(
    () => validateUF2(uf2(firmware({ ...CURVA, targetKind: 7 }))),
    /target_kind 未知/,
  );
  assert.throws(
    () => validateUF2(uf2(firmware({ ...CURVA, targetId: "curva-rp2040-zero" }))),
    /target_id/,
  );
});

test("meta straddling two UF2 blocks is still found", () => {
  const image = firmware(KEYS, 224);
  assert.equal(validateUF2(uf2(image)).targetKind, 2);
});

test("manifest is only an integrity register and must agree with the meta", () => {
  const image = uf2(firmware(CURVA));
  assert.throws(
    () => validateUF2(image, { ...manifest(image, CURVA), sha256: "0".repeat(64) }),
    /SHA-256/,
  );
  assert.throws(
    () =>
      validateUF2(image, {
        ...manifest(image, CURVA),
        target: "arcdeck-prime-keys-v1",
      }),
    /不一致/,
  );
  for (const inconsistent of [{ target_kind: 2 }, { cap_flags: KEYS.capFlags }])
    assert.throws(
      () => validateUF2(image, { ...manifest(image, CURVA), ...inconsistent }),
      /不一致/,
    );
  assert.throws(
    () => validateUF2(image, { ...manifest(image, CURVA), family: "0x0" }),
    /规格/,
  );
});

test("block format, family and reserved configuration sectors", () => {
  const image = firmware(CURVA);
  assert.throws(
    () => validateUF2(uf2(image, (p) => p.writeUInt32LE(0xe48bff59, 28))),
    /family/,
  );
  assert.throws(
    () =>
      validateUF2(
        uf2(image, (p, i) => i === 3 && p.writeUInt32LE(0x101fe000, 12)),
      ),
    /地址/,
  );
  assert.throws(() => validateUF2(Buffer.alloc(100)), /长度/);
  assert.equal(
    validateBootInfo(
      "UF2 Bootloader v3.0\nModel: Raspberry Pi RP2\nBoard-ID: RPI-RP2",
    ),
    true,
  );
  assert.equal(validateBootInfo("Board-ID: RPI-RP2350"), false);
});

test("released UF2 files carry a valid meta matching their manifest", () => {
  const dir = path.join(__dirname, "../release/firmware");
  const kinds = new Set();
  for (const name of fs.readdirSync(dir).filter((f) => f.endsWith(".uf2"))) {
    const bytes = fs.readFileSync(path.join(dir, name));
    if (!name.startsWith("arcdeck-")) {
      // Pre-ArcDeck builds (e.g. curva alpha.4) must be refused.
      assert.throws(() => validateUF2(bytes), /自识别/);
      continue;
    }
    const expected = name.startsWith(KEYS.targetId + "-") ? KEYS : CURVA;
    const otherKind = expected === KEYS ? CURVA.targetKind : KEYS.targetKind;
    const options = { expectKind: expected.targetKind };
    const info = validateUF2(bytes, null, options);
    const register = JSON.parse(fs.readFileSync(path.join(dir, name + ".json"), "utf8"));
    assert.deepEqual(validateUF2(bytes, register, options), info);
    assert.equal(info.target, expected.targetId);
    assert.equal(info.capFlags, expected.capFlags);
    assert.equal(name, `${info.target}-${info.version}.uf2`);
    assert.equal(register.target_kind, info.targetKind);
    assert.equal(register.cap_flags, info.capFlags);
    assert.throws(
      () => validateUF2(bytes, register, { expectKind: otherKind }),
      /禁止跨硬件刷写/,
    );
    kinds.add(info.targetKind);
  }
  assert.deepEqual(kinds, new Set([CURVA.targetKind, KEYS.targetKind]));
});
