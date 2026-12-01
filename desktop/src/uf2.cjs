"use strict";
// RP2040 UF2 validation with embedded ArcDeckFwMeta identity
// (ARCDECK_ROUNDTABLE_HANDOFF.md §4.5, decision D2). The 64-byte meta block in
// .rodata is authoritative; a sibling .uf2.json is only a SHA-256 register.
const crypto = require("node:crypto");
const path = require("node:path");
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
// CURRENT.UF2 is the RP2040 ROM's live flash dump. Its first MiB of flash (far
// past any ArcDeck image) is scanned for the installed firmware's meta.
const INSTALLED_SCAN = 1024 * 1024,
  INSTALLED_READ = (INSTALLED_SCAN / 256) * 512;
const UNREADABLE = "无法读取启动盘的 CURRENT.UF2，不能确认板卡现有固件";
// `bytes`: the start of CURRENT.UF2 (at most INSTALLED_READ bytes, shorter
// only when the file itself ended there; see readInstalled). Returns the
// installed target_kind, or 0 for a blank board (boot2 erased) or a complete
// scan without a valid ArcDeck header. An empty, truncated or malformed dump
// throws: a read failure must never pass for an unknown board.
// Mirrors io/firmware_image.cpp installed_target_kind().
function installedTargetKind(bytes) {
  const b = Buffer.from(bytes).subarray(0, INSTALLED_READ);
  if (!b.length) throw Error("CURRENT.UF2 为空，不能确认板卡现有固件");
  if (b.length % 512) throw Error("CURRENT.UF2 读取不完整，不能确认板卡现有固件");
  const count = b.length / 512,
    totalBlocks = b.readUInt32LE(24);
  const flash = Buffer.alloc(b.length / 2);
  let next = 0;
  let boot2Erased = false;
  let foundKind = 0;
  for (let i = 0; i < count; i++) {
    const p = b.subarray(i * 512, (i + 1) * 512);
    if (
      p.readUInt32LE(0) !== 0x0a324655 ||
      p.readUInt32LE(4) !== 0x9e5d5157 ||
      p.readUInt32LE(508) !== 0x0ab16f30 ||
      p.readUInt32LE(16) !== 256 ||
      p.readUInt32LE(12) !== FLASH_BASE + i * 256 ||
      !totalBlocks ||
      p.readUInt32LE(20) !== i ||
      p.readUInt32LE(24) !== totalBlocks
    )
      throw Error("CURRENT.UF2 格式无效，不能确认板卡现有固件");
    p.copy(flash, i * 256, 32, 32 + 256);
    const covered = (i + 1) * 256;
    // RP2040 always boots through the 256-byte boot2 stage; keep validating all
    // remaining blocks before returning so malformed tails never slip through.
    if (i === 0 && flash.subarray(0, 256).every((v) => v === 0xff)) boot2Erased = true;
    for (; next + META_SIZE <= covered; next += 4) {
      if (!flash.subarray(next, next + MAGIC.length).equals(MAGIC)) continue;
      // A damaged header proves nothing about the hardware; keep looking.
      const meta = decodeMeta(flash.subarray(next, next + META_SIZE));
      if (!meta) continue;
      let checked;
      try {
        checked = checkMeta(meta);
      } catch {
        continue;
      }
      if (foundKind && foundKind !== checked.targetKind)
        throw Error("CURRENT.UF2 含冲突的固件自识别信息，不能确认板卡现有固件");
      foundKind = checked.targetKind;
    }
  }
  // A dump cut on a 512-byte boundary looks well-formed block by block, yet
  // the meta may lie past the cut: "no header found" proves nothing then.
  if (count < Math.min(totalBlocks, INSTALLED_READ / 512))
    throw Error("CURRENT.UF2 读取不完整，不能确认板卡现有固件");
  return boot2Erased ? 0 : foundKind;
}
// Reads the start of CURRENT.UF2 with exact end-of-file detection, so an I/O
// error is reported as such instead of looking like a short file.
async function readInstalled(fsp, file) {
  const handle = await fsp.open(file, "r");
  try {
    const buffer = Buffer.alloc(INSTALLED_READ);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
      if (!bytesRead) break;
      length += bytesRead;
    }
    return buffer.subarray(0, length);
  } finally {
    await handle.close();
  }
}
// Cross-flash gate. `recorded`: target_kind of the board Studio itself sent
// to BOOTSEL (0 = none); `installed`: installedTargetKind() of the drive.
// "ask" only when neither identifies the hardware (blank / non-ArcDeck board).
function bootselGate(target, recorded, installed) {
  if ((installed && installed !== target) || (recorded && recorded !== target))
    return "block";
  return installed || recorded ? "write" : "ask";
}
const BOARD_NAMES = Object.freeze({ 1: "Curva 主控", 2: "Prime Zero Keys" });
// BOOTSEL write for hosts without the native gate (Electron compatibility
// host); same order as io/studio_backend.cpp. Standard RP2040 ROM RPI-RP2
// drives only expose INFO_UF2.TXT and INDEX.HTM (no CURRENT.UF2); if
// CURRENT.UF2 is present it must read cleanly and match, and neither the
// installed firmware nor the Studio BOOTSEL record may name other hardware.
//   fs: node:fs/promises-like {readFile, open, writeFile}
//   askModel(): Promise<0 | 1 | 2> board model chosen by the user (0 = cancel)
//   confirm({gate, installed}): Promise<boolean> final confirmation
//   verifyDrive?(): Promise<boolean> optional post-confirm drive identity check
// Resolves true once ARCDECK.UF2 was written, false when the user cancelled.
async function readHandleText(handle, maxBytes = 2048) {
  const buffer = Buffer.alloc(maxBytes + 1);
  let length = 0;
  while (length < buffer.length) {
    const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
    if (!bytesRead) break;
    length += bytesRead;
  }
  if (length > maxBytes) throw Error("INFO_UF2.TXT 长度异常");
  return buffer.subarray(0, length).toString("utf8");
}
async function installToBootsel({
  fs: fsp,
  root,
  bytes,
  targetKind,
  recorded = 0,
  askModel,
  confirm,
  verifyDrive,
}) {
  if (!KIND_NAMES[targetKind]) throw Error("请先选择并校验 UF2 固件");
  const infoPath = path.join(root, "INFO_UF2.TXT");
  const currentPath = path.join(root, "CURRENT.UF2");
  // Keep an open read handle to INFO_UF2.TXT across confirmation: hot-swapping
  // another board onto the same drive letter / USB port dismounts the volume
  // and invalidates this handle even when INFO_UF2.TXT contents are identical.
  let infoHandle = null;
  try {
    infoHandle = await fsp.open(infoPath, "r");
  } catch {
    throw Error("该目录不是 RP2040 ROM BOOTSEL 启动盘");
  }
  try {
    const info = await readHandleText(infoHandle).catch(() => "");
    if (!validateBootInfo(info)) throw Error("该目录不是 RP2040 ROM BOOTSEL 启动盘");
    const beforeStat = infoHandle.stat ? await infoHandle.stat().catch(() => null) : null;
    const probeInstalled = async () => {
      try {
        const current = await readInstalled(fsp, currentPath);
        return installedTargetKind(current);
      } catch (error) {
        if (error?.code === "ENOENT") return 0;
        throw error?.code ? Error(UNREADABLE) : error;
      }
    };
    const installed = await probeInstalled();
    const gate = bootselGate(targetKind, recorded, installed);
    if (gate === "block") {
      const owner = installed && installed !== targetKind ? installed : recorded;
      throw Error(`这块板属于${BOARD_NAMES[owner]}，与所选 UF2 不符，已阻止跨硬件刷写`);
    }
    if (gate === "ask") {
      const model = await askModel();
      if (!model) return false;
      if (model !== targetKind) throw Error("UF2 与所选板卡不符，已阻止刷写");
    }
    if (!(await confirm({ gate, installed }))) return false;
    // Re-verify the pinned handle + volume identity right before writing so
    // swapping drives (even to the same drive letter/port) writes zero bytes.
    const infoFromHandle = await readHandleText(infoHandle).catch(() => "");
    const infoByPath = await fsp.readFile(infoPath, "utf8").catch(() => "");
    const afterStat = beforeStat && fsp.stat ? await fsp.stat(infoPath).catch(() => null) : null;
    const statChanged =
      beforeStat &&
      (!afterStat || afterStat.dev !== beforeStat.dev || afterStat.ino !== beforeStat.ino);
    if (
      !validateBootInfo(infoFromHandle) ||
      infoFromHandle !== info ||
      !validateBootInfo(infoByPath) ||
      infoByPath !== info ||
      statChanged ||
      (verifyDrive && !(await verifyDrive()))
    )
      throw Error("BOOTSEL 启动盘已变化");
    const installedAfter = await probeInstalled();
    if (bootselGate(targetKind, recorded, installedAfter) === "block") {
      const owner = installedAfter && installedAfter !== targetKind ? installedAfter : recorded;
      throw Error(`这块板属于${BOARD_NAMES[owner]}，与所选 UF2 不符，已阻止跨硬件刷写`);
    }
    await infoHandle.close();
    infoHandle = null;
    await fsp.writeFile(path.join(root, "ARCDECK.UF2"), bytes);
    return true;
  } finally {
    if (infoHandle) await infoHandle.close().catch(() => {});
  }
}
module.exports = {
  validateUF2,
  validateBootInfo,
  installedTargetKind,
  readInstalled,
  bootselGate,
  installToBootsel,
  BOARD_NAMES,
  INSTALLED_READ,
  encodeMeta,
  decodeMeta,
  findMeta,
  crc32,
  MAGIC,
  TARGET_KIND,
  KIND_NAMES,
  CAP,
};
