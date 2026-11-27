"use strict";
// RP2040 UF2 validation with embedded ArcDeckFwMeta identity
// (ARCDECK_ROUNDTABLE_HANDOFF.md §4.5, decision D2). The 64-byte meta block in
// .rodata is authoritative; a sibling .uf2.json is only a SHA-256 register.
const crypto = require("node:crypto");
const FAMILY = 0xe48bff56,
  FLASH_BASE = 0x10000000,
  CONFIG_BASE = 0x101fe000,
  META_SIZE = 64,
  MAGIC = Buffer.from("ARCDECKFWv1\0", "latin1");
const TARGET_KIND = Object.freeze({ CURVA_RP2040_MAIN: 1, PRIME_RP2040_KEYS: 2 });
const KIND_NAMES = Object.freeze({
  1: "CURVA_RP2040_MAIN",
  2: "PRIME_RP2040_KEYS",
});
const CAP = Object.freeze({ TOUCH_PSOC: 1, KEYS_14: 2, LED_WS2812: 4, IO_HID: 8 });
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(bytes) {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
const cString = (b) => {
  const end = b.indexOf(0);
  return b.subarray(0, end < 0 ? b.length : end).toString("latin1");
};
function encodeMeta({ targetKind, capFlags, targetId, version }) {
  const b = Buffer.alloc(META_SIZE);
  MAGIC.copy(b, 0);
  b.writeUInt16LE(META_SIZE, 12);
  b.writeUInt16LE(targetKind, 14);
  b.writeUInt32LE(capFlags >>> 0, 16);
  b.write(targetId, 20, 23, "latin1");
  b.write(version, 44, 15, "latin1");
  b.writeUInt32LE(crc32(b.subarray(0, 60)), 60);
  return b;
}
function decodeMeta(b) {
  if (
    b.length < META_SIZE ||
    !b.subarray(0, MAGIC.length).equals(MAGIC) ||
    b.readUInt16LE(12) !== META_SIZE
  )
    return null;
  const meta = {
    targetKind: b.readUInt16LE(14),
    capFlags: b.readUInt32LE(16),
    targetId: cString(b.subarray(20, 44)),
    version: cString(b.subarray(44, 60)),
    crcOk: b.readUInt32LE(60) === crc32(b.subarray(0, 60)),
  };
  return meta;
}
function checkMeta(meta) {
  if (!meta.crcOk) throw Error("固件自识别信息 CRC32 校验失败，拒绝刷写");
  if (!KIND_NAMES[meta.targetKind])
    throw Error("固件 target_kind 未知，拒绝刷写");
  if (!/^arcdeck-[a-z0-9-]{1,15}$/.test(meta.targetId))
    throw Error("固件 target_id 无效，拒绝刷写");
  if (!/^[0-9A-Za-z.+-]{1,15}$/.test(meta.version))
    throw Error("固件版本字段无效，拒绝刷写");
  const psoc = !!(meta.capFlags & CAP.TOUCH_PSOC);
  const consistent =
    meta.targetKind === TARGET_KIND.CURVA_RP2040_MAIN
      ? psoc && meta.targetId.startsWith("arcdeck-curva-")
      : !psoc && meta.targetId.startsWith("arcdeck-prime-keys-");
  if (!consistent) throw Error("固件 target_kind 与能力位或 target_id 不一致，拒绝刷写");
  return meta;
}
// Concatenates payloads into address-contiguous runs and scans 4-byte aligned
// offsets for the magic, so a meta block may straddle two UF2 blocks.
function findMeta(blocks) {
  const sorted = [...blocks].sort((a, b) => a.address - b.address),
    runs = [];
  for (const block of sorted) {
    const last = runs.at(-1);
    if (last && last.end === block.address) {
      last.parts.push(block.data);
      last.end += block.data.length;
    } else
      runs.push({
        start: block.address,
        end: block.address + block.data.length,
        parts: [block.data],
      });
  }
  const found = [];
  for (const run of runs) {
    const data = Buffer.concat(run.parts);
    for (
      let at = data.indexOf(MAGIC);
      at >= 0;
      at = data.indexOf(MAGIC, at + 1)
    ) {
      if (at % 4) continue;
      found.push({ data: data.subarray(at, at + META_SIZE), address: run.start + at });
    }
  }
  if (!found.length)
    throw Error("UF2 不含 ArcDeck 固件自识别信息（旧版或第三方固件），拒绝刷写");
  if (found.length > 1)
    throw Error("UF2 含多个固件自识别信息，无法确认目标硬件，拒绝刷写");
  const { data, address } = found[0];
  const meta = decodeMeta(data);
  if (!meta) throw Error("UF2 固件自识别信息的结构长度无效，拒绝刷写");
  return checkMeta({ ...meta, address });
}
function parseBlocks(b) {
  if (!b.length || b.length % 512 || b.length > 4 * 1024 * 1024)
    throw Error("UF2 文件长度无效");
  const count = b.length / 512,
    addresses = new Set(),
    indices = new Set(),
    blocks = [];
  for (let i = 0; i < count; i++) {
    const p = b.subarray(i * 512, (i + 1) * 512),
      address = p.readUInt32LE(12),
      size = p.readUInt32LE(16),
      block = p.readUInt32LE(20);
    if (
      p.readUInt32LE(0) !== 0x0a324655 ||
      p.readUInt32LE(4) !== 0x9e5d5157 ||
      p.readUInt32LE(508) !== 0x0ab16f30 ||
      p.readUInt32LE(8) !== 0x2000 ||
      p.readUInt32LE(28) !== FAMILY
    )
      throw Error("UF2 格式或 RP2040 family 无效");
    if (
      size !== 256 ||
      address < FLASH_BASE ||
      address + size > CONFIG_BASE ||
      address % 256 ||
      indices.has(block) ||
      addresses.has(address) ||
      block >= count ||
      p.readUInt32LE(24) !== count
    )
      throw Error("UF2 地址、配置保留区或分块校验失败");
    indices.add(block);
    addresses.add(address);
    blocks.push({ address, data: Buffer.from(p.subarray(32, 32 + size)) });
  }
  if (!addresses.has(FLASH_BASE)) throw Error("UF2 缺少启动块");
  return blocks;
}
// manifest: optional .uf2.json register; expectKind: target_kind required by
// the connected (or user-confirmed) hardware. Mismatch is a hard block with no
// override (decision D1 "不兼容更好").
function validateUF2(bytes, manifest = null, options = {}) {
  const b = Buffer.from(bytes);
  const blocks = parseBlocks(b);
  const meta = findMeta(blocks);
  const sha256 = crypto.createHash("sha256").update(b).digest("hex");
  if (manifest) {
    if (manifest.family !== "0xe48bff56" || manifest.flashSize !== 2097152 || manifest.schema !== 1)
      throw Error("固件清单规格不匹配");
    if (manifest.sha256 !== sha256) throw Error("UF2 SHA-256 校验失败");
    if (
      manifest.target !== meta.targetId ||
      manifest.version !== meta.version ||
      (Object.hasOwn(manifest, "target_kind") && manifest.target_kind !== meta.targetKind) ||
      (Object.hasOwn(manifest, "cap_flags") && manifest.cap_flags !== meta.capFlags)
    )
      throw Error("固件清单与 UF2 内嵌自识别信息不一致");
  }
  if (options.expectKind !== undefined && options.expectKind !== meta.targetKind)
    throw Error(
      `固件目标为 ${KIND_NAMES[meta.targetKind]}，当前硬件需要 ${KIND_NAMES[options.expectKind] || "未知"}；禁止跨硬件刷写`,
    );
  return {
    version: meta.version,
    sha256,
    bytes: b.length,
    blocks: blocks.length,
    target: meta.targetId,
    targetKind: meta.targetKind,
    targetKindName: KIND_NAMES[meta.targetKind],
    capFlags: meta.capFlags,
  };
}
function validateBootInfo(s) {
  return /Board-ID:\s*RPI-RP2\b/.test(s) && /UF2 Bootloader/.test(s);
}
module.exports = {
  validateUF2,
  validateBootInfo,
  encodeMeta,
  decodeMeta,
  findMeta,
  crc32,
  MAGIC,
  TARGET_KIND,
  KIND_NAMES,
  CAP,
};
