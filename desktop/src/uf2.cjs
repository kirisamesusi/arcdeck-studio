"use strict";
const crypto = require("node:crypto");
const TARGET = "curva-rp2040-zero-v1";
function validateUF2(bytes, manifest) {
  const b = Buffer.from(bytes);
  if (
    !manifest ||
    manifest.target !== TARGET ||
    manifest.family !== "0xe48bff56" ||
    manifest.flashSize !== 2097152 ||
    manifest.schema !== 1 ||
    typeof manifest.version !== "string"
  )
    throw Error("固件清单目标或规格不匹配");
  if (!b.length || b.length % 512 || b.length > 4 * 1024 * 1024)
    throw Error("UF2 文件长度无效");
  if (crypto.createHash("sha256").update(b).digest("hex") !== manifest.sha256)
    throw Error("UF2 SHA-256 校验失败");
  const count = b.length / 512,
    addresses = new Set(),
    blocks = new Set();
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
      p.readUInt32LE(28) !== 0xe48bff56
    )
      throw Error("UF2 格式或 RP2040 family 无效");
    if (
      size !== 256 ||
      address < 0x10000000 ||
      address + size > 0x101fe000 ||
      address % 256 ||
      blocks.has(block) ||
      addresses.has(address) ||
      block >= count ||
      p.readUInt32LE(24) !== count
    )
      throw Error("UF2 地址、配置保留区或分块校验失败");
    blocks.add(block);
    addresses.add(address);
  }
  if (!addresses.has(0x10000000)) throw Error("UF2 缺少启动块");
  return {
    version: manifest.version,
    sha256: manifest.sha256,
    bytes: b.length,
    blocks: count,
    target: TARGET,
  };
}
function validateBootInfo(s) {
  return /Board-ID:\s*RPI-RP2\b/.test(s) && /UF2 Bootloader/.test(s);
}
module.exports = { validateUF2, validateBootInfo, TARGET };
