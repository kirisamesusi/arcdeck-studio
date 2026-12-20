"use strict";
const SIZE = 121,
  MAX = 256;
function crc16(p) {
  let c = 0xffff;
  for (const b of p) {
    c ^= b << 8;
    for (let i = 0; i < 8; i++)
      c = (c & 0x8000 ? (c << 1) ^ 0x1021 : c << 1) & 0xffff;
  }
  return c;
}
function encode(cmd, seq, data = Buffer.alloc(0)) {
  data = Buffer.from(data);
  if (data.length > MAX) throw Error("数据包过长");
  const b = Buffer.alloc(data.length + 9);
  b.write("CV");
  b[2] = 1;
  b[3] = cmd;
  b[4] = seq;
  b.writeUInt16LE(data.length, 5);
  data.copy(b, 7);
  b.writeUInt16LE(crc16(b.subarray(2, -2)), b.length - 2);
  return b;
}
class Parser {
  constructor(onPacket) {
    this.buf = Buffer.alloc(0);
    this.onPacket = onPacket;
    this.errors = 0;
    this.at = 0;
    // Bytes still ahead that belong to a frame already counted as corrupt:
    // false headers inside it are resync noise, not additional errors.
    this.quiet = 0;
  }
  skip(count) {
    this.buf = this.buf.subarray(count);
    this.quiet = Math.max(0, this.quiet - count);
  }
  fault() {
    if (!this.quiet) this.errors++;
  }
  push(data, now = Date.now()) {
    if (now - this.at > 200) {
      this.buf = Buffer.alloc(0);
      this.quiet = 0;
    }
    this.at = now;
    this.buf = Buffer.concat([this.buf, Buffer.from(data)]);
    while (this.buf.length >= 2) {
      const start = this.buf.indexOf("CV");
      if (start < 0) {
        this.skip(this.buf.length - (this.buf.at(-1) === 67 ? 1 : 0));
        return;
      }
      this.skip(start);
      if (this.buf.length < 7) return;
      const n = this.buf.readUInt16LE(5);
      if (this.buf[2] !== 1 || n > MAX) {
        this.fault();
        this.skip(1);
        continue;
      }
      if (this.buf.length < n + 9) return;
      const b = this.buf.subarray(0, n + 9);
      // Verify before consuming: a noise "CV\x01" header with a plausible
      // length must not swallow the real frames that follow it.
      if (crc16(b.subarray(2, -2)) !== b.readUInt16LE(n + 7)) {
        this.fault();
        this.quiet = Math.max(this.quiet, n + 9);
        this.skip(1);
        continue;
      }
      this.skip(n + 9);
      this.quiet = 0;
      this.onPacket({
        cmd: b[3],
        seq: b[4],
        data: Buffer.from(b.subarray(7, -2)),
      });
    }
  }
}
function defaults(target) {
  return {
    threshold: Array(34).fill(2000),
    map: target === "arcdeck-curva-zero-v1"
      ? [...require("./ui-model.js").CURVA_ZERO_MAP]
      : Array.from({ length: 34 }, (_, i) => i),
    key: [26, 8, 7, 6, 27, 29, 4, 20, 58, 59, 60, 61, 62, 63],
    role: 1,
    activeHigh: 0,
    debounceMs: 2,
    psocFormat: 0,
  };
}
function validateConfig(c) {
  const ints = (a, n, max) =>
    Array.isArray(a) &&
    a.length === n &&
    a.every((x) => Number.isInteger(x) && x >= 0 && x <= max);
  if (
    !c ||
    !ints(c.threshold, 34, 65535) ||
    !ints(c.map, 34, 33) ||
    new Set(c.map).size !== 34 ||
    !ints(c.key, 14, 221) ||
    ![1, 2].includes(c.role) ||
    !Number.isInteger(c.activeHigh) ||
    c.activeHigh < 0 ||
    c.activeHigh > 16383 ||
    !Number.isInteger(c.debounceMs) ||
    c.debounceMs < 0 ||
    c.debounceMs > 20 ||
    ![0, 1].includes(c.psocFormat)
  )
    throw Error("配置无效：检查 34 路阈值、映射排列、按键及接口参数");
  return c;
}
function encodeConfig(c) {
  validateConfig(c);
  const b = Buffer.alloc(SIZE);
  c.threshold.forEach((v, i) => b.writeUInt16LE(v, 2 * i));
  Buffer.from(c.map).copy(b, 68);
  Buffer.from(c.key).copy(b, 102);
  b[116] = c.role;
  b.writeUInt16LE(c.activeHigh, 117);
  b[119] = c.debounceMs;
  b[120] = c.psocFormat;
  return b;
}
function decodeConfig(b) {
  if (b.length !== SIZE) throw Error("配置长度不匹配");
  return validateConfig({
    threshold: Array.from({ length: 34 }, (_, i) => b.readUInt16LE(2 * i)),
    map: [...b.subarray(68, 102)],
    key: [...b.subarray(102, 116)],
    role: b[116],
    activeHigh: b.readUInt16LE(117),
    debounceMs: b[119],
    psocFormat: b[120],
  });
}
// cmd1 capability bit 6: firmware reports live main-key (optical) presence
// in otherwise reserved snapshot bits (same decode as io/studio_config.cpp).
const CAP_CURVA_BUTTON_PRESENCE = 1 << 6;
function decodeSnapshot(b, capabilities = 0) {
  if (b.length !== 164) throw Error("状态长度不匹配");
  const snapshot = {
    uptime: b.readUInt32LE(0),
    frames: b.readUInt32LE(4),
    errors: b.readUInt32LE(8),
    overflow: b.readUInt32LE(12),
    age: b.readUInt32LE(16),
    buttons: b.readUInt16LE(20),
    calibrated: !!(b[22] & 1),
    maintenance: !!(b[22] & 2),
    dirty: !!(b[22] & 4),
    linkDirty: b[22] & 32 ? !!(b[22] & 16) : null,
    game: !!(b[22] & 8),
    raw: Array.from({ length: 34 }, (_, i) => b.readUInt16LE(23 + 2 * i)),
    baseline: Array.from({ length: 34 }, (_, i) => b.readUInt16LE(91 + 2 * i)),
    active: Array.from(
      { length: 34 },
      (_, i) => !!(b[159 + (i >> 3)] & (1 << (i % 8))),
    ),
  };
  // Bit 0..5 ← byte 163 bits 2..7 (above zones 32/33), bit 6..7 ← flags
  // bits 6..7; the six function keys (bit 8..13) are always present.
  // Omitted for legacy firmware so Studio keeps its inputPresenceMask path.
  if (capabilities & CAP_CURVA_BUTTON_PRESENCE)
    snapshot.buttonPresenceMask = 0x3f00 | (b[22] & 0xc0) | (b[163] >> 2);
  return snapshot;
}
const nfcWire = require("./nfc-wire.cjs");
module.exports = {
  Parser,
  encode,
  crc16,
  defaults,
  validateConfig,
  encodeConfig,
  decodeConfig,
  decodeSnapshot,
  CAP_CURVA_BUTTON_PRESENCE,
  ...nfcWire,
};
