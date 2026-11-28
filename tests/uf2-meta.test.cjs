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
  installedTargetKind,
  bootselGate,
  installToBootsel,
  INSTALLED_READ,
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

test("pre-ArcDeck firmware (legacy fixture, original bytes) is refused", () => {
  const file = path.join(__dirname, "fixtures/arcdeck-legacy-no-meta-0.1.0-alpha.4.uf2");
  const bytes = fs.readFileSync(file);
  const register = JSON.parse(fs.readFileSync(file + ".json", "utf8"));
  assert.equal(crypto.createHash("sha256").update(bytes).digest("hex"), register.sha256);
  assert.throws(() => validateUF2(bytes), /自识别/);
  assert.throws(() => validateUF2(bytes, register), /自识别/);
  // Flashed on a board, it does not identify the hardware: first-flash rules.
  assert.equal(installedTargetKind(bytes.subarray(0, INSTALLED_READ)), 0);
});

test("released UF2 files carry a valid meta matching their manifest", () => {
  const dir = path.join(__dirname, "../release/firmware");
  const kinds = new Set();
  for (const name of fs.readdirSync(dir).filter((f) => f.endsWith(".uf2"))) {
    const bytes = fs.readFileSync(path.join(dir, name));
    // Only self-identifying ArcDeck images are published.
    assert.match(name, /^arcdeck-/);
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

// ---- BOOTSEL drive gate of the compatibility (Electron) host ----
const INFO = "UF2 Bootloader v3.0\nModel: Raspberry Pi RP2\nBoard-ID: RPI-RP2\n";
// CURRENT.UF2 of a board running firmware with `meta` (null = non-ArcDeck).
const dump = (meta, at = 512, size = 4096) => uf2(firmware(meta, at, size));
const blank = () => uf2(Buffer.alloc(4096, 0xff));
// In-memory BOOTSEL drive (no temp directory): files by base name; reads of
// CURRENT.UF2 return at most 4 KiB and fail with EIO from byte `failAt` on.
// Calling `swap(nextFiles)` simulates unplugging one board and plugging another
// into the same drive letter / USB port (dismounting prior open handles).
function bootselDrive(initialFiles, failAt = Infinity) {
  let files = initialFiles,
    mountId = 1;
  const writes = [];
  const get = (p) => {
    const value = files[path.basename(p)];
    if (value === undefined) throw Object.assign(Error("ENOENT " + p), { code: "ENOENT" });
    return value;
  };
  return {
    writes,
    swap(nextFiles) {
      files = nextFiles;
      mountId += 1;
    },
    readFile: async (p) => String(get(p)),
    stat: async (p) => {
      get(p);
      return { dev: mountId, ino: 1 };
    },
    async open(p) {
      const name = path.basename(p);
      const data = Buffer.from(get(p));
      const openedMount = mountId;
      return {
        async stat() {
          if (openedMount !== mountId) throw Object.assign(Error("EIO"), { code: "EIO" });
          return { dev: openedMount, ino: 1 };
        },
        async read(buffer, offset, length, position) {
          if (openedMount !== mountId) throw Object.assign(Error("EIO"), { code: "EIO" });
          if (name === "CURRENT.UF2" && position >= failAt)
            throw Object.assign(Error("EIO"), { code: "EIO" });
          const n = Math.max(0, Math.min(length, 4096, data.length - position));
          data.copy(buffer, offset, position, position + n);
          return { bytesRead: n, buffer };
        },
        close: async () => {},
      };
    },
    writeFile: async (p, bytes) => void writes.push([path.basename(p), Buffer.from(bytes)]),
  };
}
const CURVA_UF2 = uf2(firmware(CURVA)),
  KEYS_UF2 = uf2(firmware(KEYS));
const INDEX_HTM = "<html><body>RPI-RP2</body></html>";
function install(
  files,
  { targetKind = 1, recorded = 0, model = 0, confirm = true, failAt, verifyDrive, onConfirm } = {},
) {
  const drive = bootselDrive(files, failAt),
    asked = [],
    confirmed = [];
  const run = installToBootsel({
    fs: drive,
    root: "E:\\",
    bytes: targetKind === 1 ? CURVA_UF2 : KEYS_UF2,
    targetKind,
    recorded,
    askModel: async () => (asked.push(true), model),
    confirm: async (x) => {
      confirmed.push(x);
      if (onConfirm) await onConfirm(files, drive);
      return confirm;
    },
    verifyDrive,
  });
  return { drive, asked, confirmed, run };
}

test("CURRENT.UF2 names the installed hardware; unreadable dumps never pass as unknown", () => {
  assert.equal(installedTargetKind(dump(CURVA)), 1);
  assert.equal(installedTargetKind(dump(KEYS)), 2);
  assert.equal(installedTargetKind(dump(KEYS, 224)), 2); // straddles two blocks
  assert.equal(installedTargetKind(dump(null)), 0); // non-ArcDeck firmware
  assert.equal(installedTargetKind(blank()), 0); // boot2 erased
  const damaged = firmware(CURVA);
  damaged[512 + 30] ^= 0xff; // header CRC broken: proves nothing
  assert.equal(installedTargetKind(uf2(damaged)), 0);
  assert.throws(() => installedTargetKind(Buffer.alloc(0)), /为空/);
  assert.throws(() => installedTargetKind(dump(CURVA).subarray(0, 700)), /不完整/);
  assert.throws(
    () => installedTargetKind(uf2(firmware(CURVA), (p, i) => i === 1 && p.writeUInt32LE(0x10000000, 12))),
    /格式无效/,
  );
  // Same truth table as io/firmware_image.cpp bootsel_gate().
  for (const [target, recorded, installed, gate] of [
    [1, 0, 2, "block"],
    [2, 0, 1, "block"],
    [1, 2, 0, "block"],
    [2, 2, 1, "block"],
    [1, 0, 1, "write"],
    [2, 2, 0, "write"],
    [2, 2, 2, "write"],
    [1, 0, 0, "ask"],
  ])
    assert.equal(bootselGate(target, recorded, installed), gate);
});

test("compatibility host: other hardware's board, bad drive or failed read → zero writes", async () => {
  // CURRENT.UF2 runs the other target's firmware: blocked before any question.
  for (const [targetKind, installed] of [[1, KEYS], [2, CURVA]]) {
    const t = install({ "INFO_UF2.TXT": INFO, "CURRENT.UF2": dump(installed) }, { targetKind, model: targetKind });
    await assert.rejects(t.run, /已阻止跨硬件刷写/);
    assert.deepEqual([t.drive.writes, t.asked, t.confirmed], [[], [], []]);
  }
  // Studio sent a Prime Keys board to BOOTSEL: a Curva UF2 is refused even
  // when the board looks blank.
  const recorded = install({ "INFO_UF2.TXT": INFO, "CURRENT.UF2": blank() }, { targetKind: 1, recorded: 2, model: 1 });
  await assert.rejects(recorded.run, /Prime Zero Keys.*已阻止跨硬件刷写/);
  assert.deepEqual([recorded.drive.writes, recorded.asked], [[], []]);
  // The other board's meta lies beyond an I/O error: never "unknown board".
  const far = dump(KEYS, 65536, 131072);
  for (const [files, failAt, pattern] of [
    [{ "CURRENT.UF2": dump(CURVA) }, undefined, /不是 RP2040 ROM BOOTSEL/],
    [{ "INFO_UF2.TXT": "UF2 Bootloader\nBoard-ID: RPI-RP2350", "CURRENT.UF2": dump(CURVA) }, undefined, /不是 RP2040/],
    [{ "INFO_UF2.TXT": INFO, "CURRENT.UF2": far }, 8192, /无法读取启动盘的 CURRENT\.UF2/],
    [{ "INFO_UF2.TXT": INFO, "CURRENT.UF2": far.subarray(0, 4096 + 100) }, undefined, /不完整/],
    [{ "INFO_UF2.TXT": INFO, "CURRENT.UF2": Buffer.alloc(0) }, undefined, /为空/],
  ]) {
    const t = install(files, { targetKind: 1, model: 1, failAt });
    await assert.rejects(t.run, pattern);
    assert.deepEqual([t.drive.writes, t.asked, t.confirmed], [[], [], []]);
  }
  // Standard RP2040 ROM volume (INFO_UF2.TXT + INDEX.HTM only, no CURRENT.UF2):
  // recorded cross-model and cold-BOOTSEL wrong model / drive swap → zero writes.
  const romCross = install(
    { "INFO_UF2.TXT": INFO, "INDEX.HTM": INDEX_HTM },
    { targetKind: 1, recorded: 2, model: 1 },
  );
  await assert.rejects(romCross.run, /Prime Zero Keys.*已阻止跨硬件刷写/);
  assert.deepEqual([romCross.drive.writes, romCross.asked, romCross.confirmed], [[], [], []]);
  const romWrongModel = install(
    { "INFO_UF2.TXT": INFO, "INDEX.HTM": INDEX_HTM },
    { targetKind: 2, recorded: 0, model: 1 },
  );
  await assert.rejects(romWrongModel.run, /UF2 与所选板卡不符/);
  assert.deepEqual([romWrongModel.drive.writes, romWrongModel.confirmed], [[], []]);
  // Swapping the drive during the confirmation dialog produces zero writes,
  // even when another board mounts on the exact same drive letter with identical INFO_UF2.TXT.
  const sameLetterSwap = install(
    { "INFO_UF2.TXT": INFO, "INDEX.HTM": INDEX_HTM },
    {
      targetKind: 1,
      recorded: 1,
      onConfirm: (_f, drive) => {
        drive.swap({ "INFO_UF2.TXT": INFO, "INDEX.HTM": INDEX_HTM });
      },
    },
  );
  await assert.rejects(sameLetterSwap.run, /BOOTSEL 启动盘已变化/);
  assert.deepEqual(sameLetterSwap.drive.writes, []);
  const swapped = install(
    { "INFO_UF2.TXT": INFO, "INDEX.HTM": INDEX_HTM },
    {
      targetKind: 1,
      recorded: 1,
      onConfirm: (f) => {
        delete f["INFO_UF2.TXT"];
      },
    },
  );
  await assert.rejects(swapped.run, /BOOTSEL 启动盘已变化/);
  assert.deepEqual(swapped.drive.writes, []);
  const locationChanged = install(
    { "INFO_UF2.TXT": INFO, "INDEX.HTM": INDEX_HTM },
    { targetKind: 1, recorded: 1, verifyDrive: async () => false },
  );
  await assert.rejects(locationChanged.run, /BOOTSEL 启动盘已变化/);
  assert.deepEqual(locationChanged.drive.writes, []);
  // Malformed tail after a valid meta or erased boot2 must still reject (no early return).
  const badTail = Buffer.concat([dump(CURVA), Buffer.alloc(512, 0xaa)]);
  assert.throws(() => installedTargetKind(badTail), /格式无效/);
  const badTailInstall = install(
    { "INFO_UF2.TXT": INFO, "CURRENT.UF2": badTail },
    { targetKind: 1, recorded: 1 },
  );
  await assert.rejects(badTailInstall.run, /格式无效/);
  assert.deepEqual(badTailInstall.drive.writes, []);
  const badBlankTail = Buffer.concat([blank(), Buffer.alloc(512, 0xaa)]);
  assert.throws(() => installedTargetKind(badBlankTail), /格式无效/);
  // Without the I/O error the same dump is identified and blocked.
  const whole = install({ "INFO_UF2.TXT": INFO, "CURRENT.UF2": far }, { targetKind: 1, model: 1 });
  await assert.rejects(whole.run, /已阻止跨硬件刷写/);
  assert.deepEqual(whole.drive.writes, []);
});

test("compatibility host: matching or user-identified boards are written exactly once", async () => {
  // Standard RP2040 ROM RPI-RP2 volume (INFO_UF2.TXT + INDEX.HTM, no CURRENT.UF2):
  // recorded same-model board writes once without re-asking; cold BOOTSEL asks first.
  const romRecorded = install(
    { "INFO_UF2.TXT": INFO, "INDEX.HTM": INDEX_HTM },
    { targetKind: 1, recorded: 1 },
  );
  assert.equal(await romRecorded.run, true);
  assert.equal(romRecorded.asked.length, 0);
  assert.deepEqual(romRecorded.confirmed, [{ gate: "write", installed: 0 }]);
  assert.deepEqual(romRecorded.drive.writes, [["ARCDECK.UF2", CURVA_UF2]]);
  const romCold = install(
    { "INFO_UF2.TXT": INFO, "INDEX.HTM": INDEX_HTM },
    { targetKind: 2, recorded: 0, model: 2 },
  );
  assert.equal(await romCold.run, true);
  assert.equal(romCold.asked.length, 1);
  assert.deepEqual(romCold.confirmed, [{ gate: "ask", installed: 0 }]);
  assert.deepEqual(romCold.drive.writes, [["ARCDECK.UF2", KEYS_UF2]]);
  const same = install({ "INFO_UF2.TXT": INFO, "CURRENT.UF2": dump(CURVA) }, { targetKind: 1 });
  assert.equal(await same.run, true);
  assert.equal(same.asked.length, 0);
  assert.deepEqual(same.confirmed, [{ gate: "write", installed: 1 }]);
  assert.deepEqual(same.drive.writes, [["ARCDECK.UF2", CURVA_UF2]]);
  // Blank or non-ArcDeck board: the user names the model before anything else.
  for (const current of [blank(), dump(null)]) {
    const files = { "INFO_UF2.TXT": INFO, "CURRENT.UF2": current };
    const ok = install(files, { targetKind: 2, model: 2 });
    assert.equal(await ok.run, true);
    assert.equal(ok.asked.length, 1);
    assert.deepEqual(ok.drive.writes, [["ARCDECK.UF2", KEYS_UF2]]);
    const wrong = install(files, { targetKind: 2, model: 1 });
    await assert.rejects(wrong.run, /UF2 与所选板卡不符/);
    assert.deepEqual([wrong.drive.writes, wrong.confirmed], [[], []]);
    const cancelled = install(files, { targetKind: 2, model: 0 });
    assert.equal(await cancelled.run, false);
    assert.deepEqual([cancelled.drive.writes, cancelled.confirmed], [[], []]);
  }
  const declined = install({ "INFO_UF2.TXT": INFO, "CURRENT.UF2": dump(KEYS) }, { targetKind: 2, confirm: false });
  assert.equal(await declined.run, false);
  assert.deepEqual(declined.drive.writes, []);
});
