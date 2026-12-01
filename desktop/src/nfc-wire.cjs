"use strict";

const NFC_MODULES = Object.freeze(["absent", "probing", "ready", "error"]);
const NFC_MODES = Object.freeze(["aime", "passthrough"]);
const NFC_POLL_PREFS = Object.freeze(["auto", "felica", "typea"]);
const NFC_CARD_TYPES = Object.freeze([
  "none",
  "aic",
  "aime_mifare",
  "tunion",
  "suica",
  "unknown",
]);
const NFC_ID_FORMATS = Object.freeze(["hex", "ascii", "bcd"]);
const NFC_CURRENCIES = Object.freeze([null, "CNY", "JPY"]);
const NFC_IDLE_MODES = Object.freeze(["sleep", "solid", "breathe", "gradient"]);
const NFC_LIGHT_STATES = Object.freeze(["sleep", "active", "idle", "tap_flash"]);
const NFC_SLEEP_MINUTES = Object.freeze([1, 3, 5, 10, 30]);

function defaultNfcStatus(supported = false) {
  return {
    supported: Boolean(supported),
    module: "absent",
    mode: "aime",
    pollPref: "auto",
    studioScan: false,
    eventSeq: 0,
    cardPresent: false,
    gameActive: false,
    card: null,
  };
}

function unsupportedNfcStatus() {
  return defaultNfcStatus(false);
}

function unsupportedNfcLight() {
  return { supported: false };
}

function defaultNfcLightConfig() {
  return {
    color: "#7ce3c6",
    brightness: 65,
    flashOnTap: true,
    idleMode: "breathe",
    sleepMinutes: 5,
  };
}

function decodeCardId(rawBytes, idFormat) {
  if (idFormat === 0) {
    return Buffer.from(rawBytes).toString("hex").toUpperCase();
  }
  if (idFormat === 1) {
    for (const byte of rawBytes) {
      if (byte < 0x20 || byte > 0x7e) {
        throw Error("读卡器 ASCII 卡号包含不可打印字符");
      }
    }
    return Buffer.from(rawBytes).toString("ascii");
  }
  if (idFormat === 2) {
    let out = "";
    for (const byte of rawBytes) {
      const hi = (byte >> 4) & 0x0f;
      const lo = byte & 0x0f;
      if (hi > 9 || lo > 9) {
        throw Error("读卡器 BCD 卡号格式无效");
      }
      out += String(hi) + String(lo);
    }
    return out;
  }
  throw Error("读卡器卡号编码格式无效");
}

// Contract §2.3: each cardType constrains idFormat / idLen / balance / currency.
function cardFieldsValid(cardType, idFormat, idLen, hasBalance, currencyIdx) {
  switch (cardType) {
    case 1: // aic
      return idFormat === 0 && idLen === 8 && hasBalance === 0;
    case 2: // aime_mifare
      return (
        ((idFormat === 0 && (idLen === 4 || idLen === 7 || idLen === 10)) ||
          (idFormat === 2 && idLen === 10)) &&
        hasBalance === 0
      );
    case 3: // tunion
      return idFormat === 1 && idLen === 19 && (hasBalance === 0 || currencyIdx === 1);
    case 4: // suica
      return idFormat === 0 && idLen === 8 && (hasBalance === 0 || currencyIdx === 2);
    case 5: // unknown
      return idFormat === 0 && idLen >= 1 && idLen <= 10 && hasBalance === 0;
    default:
      return false;
  }
}

function decodeNfcStatus(bytes) {
  const b = Buffer.from(bytes);
  if (b.length !== 36) throw Error("读卡器状态长度无效");
  const moduleIdx = b[0];
  const modeIdx = b[1];
  const pollIdx = b[2];
  const studioScan = b[3];
  const eventSeq = b.readUInt16LE(4);
  const cardType = b[6];
  const idFormat = b[7];
  const idLen = b[8];
  const hasBalance = b[29];
  const balanceRaw = b.readInt32LE(30);
  const currencyIdx = b[34];
  const flags = b[35];

  if (
    moduleIdx > 3 ||
    modeIdx > 1 ||
    pollIdx > 2 ||
    studioScan > 1 ||
    cardType > 5 ||
    idFormat > 2 ||
    idLen > 20 ||
    hasBalance > 1 ||
    currencyIdx > 2
  ) {
    throw Error("读卡器状态数据格式无效");
  }

  let card = null;
  if (cardType === 0) {
    if (idLen !== 0 || hasBalance !== 0 || currencyIdx !== 0) {
      throw Error("空卡片状态字段不一致");
    }
  } else {
    if (idLen === 0) throw Error("卡片编号长度无效");
    if (hasBalance === 0 && currencyIdx !== 0) {
      throw Error("无余额卡片不应包含货币类型");
    }
    if (hasBalance === 1 && currencyIdx === 0) {
      throw Error("有效余额缺少货币类型");
    }
    if (!cardFieldsValid(cardType, idFormat, idLen, hasBalance, currencyIdx)) {
      throw Error("读卡器卡片类型与卡号编码、长度或货币不一致");
    }
    const id = decodeCardId(b.subarray(9, 9 + idLen), idFormat);
    card = {
      type: NFC_CARD_TYPES[cardType],
      id,
      hasBalance: hasBalance === 1,
      balance: hasBalance === 1 ? balanceRaw : null,
      currency: hasBalance === 1 ? NFC_CURRENCIES[currencyIdx] : null,
    };
  }

  return {
    supported: true,
    module: NFC_MODULES[moduleIdx],
    mode: NFC_MODES[modeIdx],
    pollPref: NFC_POLL_PREFS[pollIdx],
    studioScan: studioScan === 1,
    eventSeq,
    cardPresent: (flags & 1) !== 0,
    gameActive: (flags & 2) !== 0,
    card,
  };
}

function encodeCardId(id, cardTypeName, explicitFormat) {
  if (typeof id !== "string" || !id.length) {
    throw Error("卡片编号无效");
  }
  let format = explicitFormat;
  if (format === undefined || format === null) {
    if (cardTypeName === "tunion") format = 1;
    else if (cardTypeName === "aime_mifare" && /^[0-9]{20}$/.test(id)) format = 2;
    else if (/^[0-9a-fA-F]+$/.test(id) && id.length % 2 === 0 && id.length / 2 <= 20) format = 0;
    else format = 1;
  } else if (typeof format === "string") {
    format = NFC_ID_FORMATS.indexOf(format);
  }
  if (!Number.isInteger(format) || format < 0 || format > 2) {
    throw Error("读卡器卡号编码格式无效");
  }
  let bytes;
  if (format === 0) {
    if (!/^[0-9a-fA-F]+$/.test(id) || id.length % 2 !== 0) {
      throw Error("HEX 卡号格式无效");
    }
    bytes = Buffer.from(id, "hex");
  } else if (format === 1) {
    // Check the JS string itself: Buffer "ascii" keeps only the low byte of
    // each UTF-16 unit, so "é" / "中" would silently become other characters.
    for (let i = 0; i < id.length; i++) {
      const code = id.charCodeAt(i);
      if (code < 0x20 || code > 0x7e) {
        throw Error("ASCII 卡号包含不可打印字符");
      }
    }
    bytes = Buffer.from(id, "ascii");
  } else {
    if (!/^[0-9]+$/.test(id) || id.length % 2 !== 0) {
      throw Error("BCD 卡号必须为偶数位十进制数字");
    }
    bytes = Buffer.alloc(id.length / 2);
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = (Number(id[2 * i]) << 4) | Number(id[2 * i + 1]);
    }
  }
  if (bytes.length === 0 || bytes.length > 20) {
    throw Error("读卡器卡号字节长度超出范围 (1..20)");
  }
  return { idFormat: format, bytes };
}

function encodeNfcStatus(dto, options = {}) {
  if (!dto || typeof dto !== "object") throw Error("读卡器状态对象无效");
  const moduleIdx = NFC_MODULES.indexOf(dto.module);
  const modeIdx = NFC_MODES.indexOf(dto.mode);
  const pollIdx = NFC_POLL_PREFS.indexOf(dto.pollPref);
  if (moduleIdx < 0 || modeIdx < 0 || pollIdx < 0) {
    throw Error("读卡器状态枚举无效");
  }
  if (
    !Number.isInteger(dto.eventSeq) ||
    dto.eventSeq < 0 ||
    dto.eventSeq > 65535
  ) {
    throw Error("读卡器事件序号无效");
  }
  const b = Buffer.alloc(36);
  b[0] = moduleIdx;
  b[1] = modeIdx;
  b[2] = pollIdx;
  b[3] = dto.studioScan ? 1 : 0;
  b.writeUInt16LE(dto.eventSeq, 4);

  if (dto.card && dto.card.type && dto.card.type !== "none") {
    const cardType = NFC_CARD_TYPES.indexOf(dto.card.type);
    if (cardType <= 0) throw Error("卡片类型无效");
    const { idFormat, bytes } = encodeCardId(
      dto.card.id,
      dto.card.type,
      options.idFormat ?? dto.card.idFormat,
    );
    b[6] = cardType;
    b[7] = idFormat;
    b[8] = bytes.length;
    bytes.copy(b, 9);
    if (dto.card.hasBalance) {
      const currencyIdx = NFC_CURRENCIES.indexOf(dto.card.currency);
      if (currencyIdx <= 0) throw Error("余额货币类型无效");
      if (
        !Number.isInteger(dto.card.balance) ||
        dto.card.balance < -2147483648 ||
        dto.card.balance > 2147483647
      ) {
        throw Error("卡片余额必须为 32 位有符号整数");
      }
      b[29] = 1;
      b.writeInt32LE(dto.card.balance, 30);
      b[34] = currencyIdx;
    }
    // Symmetric with decodeNfcStatus(): never emit a frame it would refuse.
    if (!cardFieldsValid(cardType, idFormat, bytes.length, b[29], b[34])) {
      throw Error("读卡器卡片类型与卡号编码、长度或货币不一致");
    }
  }

  b[35] = (dto.cardPresent ? 1 : 0) | (dto.gameActive ? 2 : 0);
  return b;
}

function encodeNfcControl(op, arg) {
  let opCode;
  if (typeof op === "string") {
    opCode = ["probe", "mode", "pollPref", "studioScan"].indexOf(op);
  } else if (Number.isInteger(op) && op >= 0 && op <= 3) {
    opCode = op;
  } else {
    opCode = -1;
  }
  if (opCode < 0) throw Error("读卡器控制操作无效");

  let argCode;
  if (opCode === 0) {
    const emptyObj =
      arg !== null &&
      typeof arg === "object" &&
      !Array.isArray(arg) &&
      Object.keys(arg).length === 0;
    if (arg !== undefined && arg !== null && arg !== 0 && !emptyObj) {
      throw Error("probe 参数无效");
    }
    argCode = 0;
  } else if (opCode === 1) {
    argCode = typeof arg === "string" ? NFC_MODES.indexOf(arg) : arg;
    if (!Number.isInteger(argCode) || argCode < 0 || argCode > 1) {
      throw Error("读卡器工作模式无效");
    }
  } else if (opCode === 2) {
    argCode = typeof arg === "string" ? NFC_POLL_PREFS.indexOf(arg) : arg;
    if (!Number.isInteger(argCode) || argCode < 0 || argCode > 2) {
      throw Error("读卡器轮询偏好无效");
    }
  } else {
    if (typeof arg !== "boolean") throw Error("读卡器主动检测开关参数无效");
    argCode = arg ? 1 : 0;
  }
  return Buffer.from([opCode, argCode]);
}

function validateNfcLightRequest(req) {
  if (!req || typeof req !== "object" || Array.isArray(req)) {
    throw Error("读卡器灯光配置无效");
  }
  if (typeof req.color !== "string" || !/^#[0-9a-fA-F]{6}$/.test(req.color)) {
    throw Error("读卡器灯光颜色格式无效");
  }
  if (
    !Number.isInteger(req.brightness) ||
    req.brightness < 0 ||
    req.brightness > 100
  ) {
    throw Error("读卡器灯光亮度无效（范围 0～100）");
  }
  if (typeof req.flashOnTap !== "boolean") {
    throw Error("读卡器刷卡闪烁开关无效");
  }
  if (!NFC_IDLE_MODES.includes(req.idleMode)) {
    throw Error("读卡器待机灯效模式无效");
  }
  if (!NFC_SLEEP_MINUTES.includes(req.sleepMinutes)) {
    throw Error("读卡器休眠时间无效（仅支持 1/3/5/10/30 分钟）");
  }
  return {
    color: req.color.toLowerCase(),
    brightness: req.brightness,
    flashOnTap: req.flashOnTap,
    idleMode: req.idleMode,
    sleepMinutes: req.sleepMinutes,
  };
}

function encodeNfcLight(req) {
  const v = validateNfcLightRequest(req);
  return Buffer.from([
    1,
    v.flashOnTap ? 1 : 0,
    NFC_IDLE_MODES.indexOf(v.idleMode),
    v.brightness,
    v.sleepMinutes,
    parseInt(v.color.slice(1, 3), 16),
    parseInt(v.color.slice(3, 5), 16),
    parseInt(v.color.slice(5, 7), 16),
  ]);
}

function decodeNfcLight(bytes) {
  const b = Buffer.from(bytes);
  if (
    b.length !== 10 ||
    b[0] !== 1 ||
    b[1] > 1 ||
    b[2] > 3 ||
    b[3] > 100 ||
    !NFC_SLEEP_MINUTES.includes(b[4]) ||
    b[8] > 3 ||
    b[9] > 1
  ) {
    throw Error("读卡器灯光配置数据格式无效");
  }
  const dirty = b[9] === 1;
  return {
    supported: true,
    color: "#" + b.subarray(5, 8).toString("hex").toLowerCase(),
    brightness: b[3],
    flashOnTap: b[1] === 1,
    idleMode: NFC_IDLE_MODES[b[2]],
    sleepMinutes: b[4],
    state: NFC_LIGHT_STATES[b[8]],
    dirty,
    saved: !dirty,
  };
}

module.exports = {
  NFC_MODULES,
  NFC_MODES,
  NFC_POLL_PREFS,
  NFC_CARD_TYPES,
  NFC_ID_FORMATS,
  NFC_CURRENCIES,
  NFC_IDLE_MODES,
  NFC_LIGHT_STATES,
  NFC_SLEEP_MINUTES,
  defaultNfcStatus,
  unsupportedNfcStatus,
  unsupportedNfcLight,
  defaultNfcLightConfig,
  decodeNfcStatus,
  encodeNfcStatus,
  encodeNfcControl,
  validateNfcLightRequest,
  encodeNfcLight,
  decodeNfcLight,
};
