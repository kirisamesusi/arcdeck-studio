"use strict";
// Configuration files, strictly isolated per hardware backend (§6.2):
//   curva            → arcdeck-curva-v1 JSON / full INI / legacy v0.8b INI
//   prime-combo,
//   prime-touch-only → arcdeck-prime-v1 JSON only (never Curva INI)
//   prime-keys-only  → arcdeck-prime-keys-v1 JSON only
const { validateConfig } = require("./protocol.cjs");
const { thresholdDisplay, thresholdRaw } = require("./ui-model.js");
const { validateParams } = require("./prime-model.js");
const names = require("./topology.js").regions.map((r) => r.name);
const PRODUCT = "arcdeck-curva-v1",
  PRIME_PRODUCT = "arcdeck-prime-v1",
  KEYS_PRODUCT = "arcdeck-prime-keys-v1";
const FORMATS = Object.freeze({
  curva: ["ini", "legacy-ini", "json"],
  "prime-combo": ["prime-json"],
  "prime-touch-only": ["prime-json"],
  "prime-keys-only": ["keys-json"],
});
const version = require("../package.json").version;
function localDate() {
  const date = new Date();
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0"),
  ].join("-");
}

function metadata(value) {
  const latency = value?.latency ?? { touch: 0, button: 0 };
  if (
    ![latency.touch, latency.button].every(
      (n) => Number.isInteger(n) && n >= 0 && n <= 9,
    )
  )
    throw Error("旧版延迟字段应为 0～9 的整数");
  return { latency: { touch: latency.touch, button: latency.button } };
}
function parseIni(text) {
  const sections = new Map();
  let current;
  for (const [index, source] of text
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .entries()) {
    const line = source.trim();
    if (!line || /^[;#]/.test(line)) continue;
    const section = /^\[([^\]]+)\]$/.exec(line);
    if (section) {
      const key = section[1].trim().toLowerCase();
      if (sections.has(key)) throw Error(`INI 第 ${index + 1} 行：重复分组`);
      current = new Map();
      sections.set(key, current);
      continue;
    }
    const entry = /^([^=]+)=(.*)$/.exec(line);
    if (!current || !entry) throw Error(`INI 第 ${index + 1} 行格式无效`);
    const key = entry[1].trim().toLowerCase();
    if (current.has(key)) throw Error(`INI 第 ${index + 1} 行：重复字段`);
    current.set(key, entry[2].trim());
  }
  return sections;
}
function integer(section, key, min, max) {
  const value = section?.get(key.toLowerCase());
  if (
    !/^\d+$/.test(value ?? "") ||
    !Number.isSafeInteger(Number(value)) ||
    Number(value) < min ||
    Number(value) > max
  )
    throw Error(`配置 ${key} 应为 ${min}～${max} 的整数`);
  return Number(value);
}
const KEY_FIELDS = ["key", "role", "activeHigh", "debounceMs"];
// Imported documents are untrusted: only validated, known fields are copied
// into fresh plain objects (no extra keys, no own "__proto__").
const CONFIG_FIELDS = ["threshold", "map", "key", "role", "activeHigh", "debounceMs", "psocFormat"];
const PRIME_FIELDS = ["thresholds", "gates", "gains"];
const project = (value, fields) =>
  Object.fromEntries(
    fields.map((k) => [k, Array.isArray(value[k]) ? [...value[k]] : value[k]]),
  );
const hasFormat = (backend) =>
  typeof backend === "string" && Object.hasOwn(FORMATS, backend);
function keysConfig(doc, base) {
  const config = structuredClone(validateConfig(base));
  if (!doc || typeof doc !== "object") throw Error("按键配置内容无效");
  for (const k of KEY_FIELDS) config[k] = doc[k];
  return validateConfig(config);
}
function parseJson(doc, base, backend) {
  if (doc?.schema !== 1) throw Error("配置版本不匹配");
  const expected =
    backend === "prime-keys-only"
      ? KEYS_PRODUCT
      : backend === "prime-combo" || backend === "prime-touch-only"
        ? PRIME_PRODUCT
        : PRODUCT;
  if (doc.product !== expected)
    throw Error(
      [PRODUCT, PRIME_PRODUCT, KEYS_PRODUCT].includes(doc.product)
        ? `该文件属于 ${doc.product}，与当前硬件不符，禁止跨硬件导入`
        : "配置型号不匹配（旧版 Curva Studio 文件请改用 v0.8b INI）",
    );
  if (expected === PRIME_PRODUCT)
    return {
      prime: project(validateParams(doc.prime), PRIME_FIELDS),
      format: "prime-json",
      note: "PRIME 预设已载入，应用后写入触摸板。",
    };
  if (expected === KEYS_PRODUCT)
    return {
      config: keysConfig(doc.keys, base),
      format: "keys-json",
      note: "按键配置已载入，应用参数后生效。",
    };
  return {
    config: project(validateConfig(doc.config), CONFIG_FIELDS),
    metadata: metadata(doc.legacy),
    format: "json",
    note: "完整配置已载入，应用参数后生效。",
  };
}
function parseConfigFile(text, base, backend = "curva") {
  if (typeof text !== "string" || Buffer.byteLength(text, "utf8") > 32768)
    throw Error("配置文件过大或内容无效");
  if (!hasFormat(backend)) throw Error("未连接可导入配置的硬件");
  text = text.replace(/^\uFEFF/, "").trim();
  if (text.startsWith("{")) return parseJson(JSON.parse(text), base, backend);
  if (backend !== "curva")
    throw Error("当前硬件只支持 ArcDeck JSON 配置，禁止导入 Curva INI");
  const sections = parseIni(text);
  const thresholds = sections.get("thresholds"),
    sheet = sections.get("touchsheet");
  if (thresholds?.size !== 34 || sheet?.size !== 34)
    throw Error("INI 必须包含完整的 34 路 Thresholds 和 TouchSheet");
  const config = structuredClone(validateConfig(base));
  const extension = sections.get("arcdeck studio");
  config.threshold = names.map((name) => {
    const value = integer(thresholds, name, extension ? 0 : 1, 999);
    return value === 0 ? 65535 : thresholdRaw(value);
  });
  const assigned = new Set();
  for (let channel = 0; channel < 34; channel++) {
    const name = sheet.get("channel" + channel)?.toUpperCase(),
      index = names.indexOf(name);
    if (index < 0 || assigned.has(index))
      throw Error("TouchSheet 分区无效或重复，不能组成 34 路唯一映射");
    assigned.add(index);
    config.map[index] = channel;
  }
  const legacy = sections.get("latency");
  const meta = metadata(
    legacy
      ? {
          latency: {
            touch: integer(legacy, "TouchLatency", 0, 9),
            button: integer(legacy, "ButtonLatency", 0, 9),
          },
        }
      : undefined,
  );
  if (extension) {
    if (
      extension.get("product") !== PRODUCT ||
      integer(extension, "Schema", 1, 1) !== 1
    )
      throw Error("配置型号或版本不匹配");
    const raw = sections.get("rawthresholds"),
      device = sections.get("device"),
      keys = sections.get("keys");
    if (raw?.size !== 34 || keys?.size !== 14)
      throw Error("新版 INI 缺少完整原始阈值或按键参数");
    config.threshold = names.map((name) => {
      const value = integer(raw, name, 0, 65535);
      if (thresholdDisplay(value) !== integer(thresholds, name, 0, 999))
        throw Error(`${name} 的显示灵敏度与原始值不一致`);
      return value;
    });
    config.role = integer(device, "Role", 1, 2);
    config.activeHigh = integer(device, "ActiveHigh", 0, 16383);
    config.debounceMs = integer(device, "DebounceMs", 0, 20);
    config.psocFormat = integer(device, "PsocFormat", 0, 1);
    config.key = Array.from({ length: 14 }, (_, i) =>
      integer(keys, i < 8 ? "Main" + (i + 1) : "Function" + (i - 7), 0, 221),
    );
  } else if (
    sections.has("rawthresholds") ||
    sections.has("device") ||
    sections.has("keys")
  ) {
    throw Error(
      sections.has("curva studio")
        ? "旧版 Curva Studio 完整 INI 已不再支持，请重新导出 ArcDeck 配置"
        : "扩展参数缺少 ArcDeck Studio 型号和版本标记",
    );
  }
  return {
    config: validateConfig(config),
    metadata: meta,
    format: extension ? "ini" : "legacy-ini",
    note: extension
      ? "完整配置已载入，应用参数后生效。"
      : "旧版灵敏度和映射已载入；延迟仅保留在文件，其他设备参数保持当前值。应用参数后生效。",
  };
}
function serializeConfigFile(config, meta, format = "ini", backend = "curva") {
  if (!hasFormat(backend) || !FORMATS[backend].includes(format))
    throw Error("当前硬件不支持此配置文件格式");
  if (format === "prime-json")
    return (
      JSON.stringify(
        { product: PRIME_PRODUCT, schema: 1, prime: validateParams(config) },
        null,
        2,
      ) + "\n"
    );
  validateConfig(config);
  if (format === "keys-json")
    return (
      JSON.stringify(
        {
          product: KEYS_PRODUCT,
          schema: 1,
          keys: Object.fromEntries(KEY_FIELDS.map((k) => [k, config[k]])),
        },
        null,
        2,
      ) + "\n"
    );
  meta = metadata(meta);
  if (format === "json")
    return (
      JSON.stringify(
        { product: PRODUCT, schema: 1, config, legacy: meta },
        null,
        2,
      ) + "\n"
    );
  if (!["ini", "legacy-ini"].includes(format)) throw Error("未知配置文件格式");
  if (format === "legacy-ini" && config.threshold.includes(65535))
    throw Error("旧版 INI 不能可靠保存停用分区，请选择新版 INI 完整配置");
  const lines = [
    "[Curva Settings]",
    `Version=${format === "legacy-ini" ? "v0.8b" : version}`,
    `Date=${localDate()}`,
    "",
    "[Thresholds]",
    ...names.map(
      (name, i) => `${name}=${thresholdDisplay(config.threshold[i])}`,
    ),
    "",
    "[TouchSheet]",
    ...Array.from(
      { length: 34 },
      (_, channel) => `Channel${channel}=${names[config.map.indexOf(channel)]}`,
    ),
    "",
    "[Latency]",
    `TouchLatency=${meta.latency.touch}`,
    `ButtonLatency=${meta.latency.button}`,
  ];
  if (format === "ini")
    lines.push(
      "",
      "[ArcDeck Studio]",
      `Product=${PRODUCT}`,
      "Schema=1",
      `AppVersion=${version}`,
      "",
      "[RawThresholds]",
      ...names.map((name, i) => `${name}=${config.threshold[i]}`),
      "",
      "[Device]",
      `Role=${config.role}`,
      `ActiveHigh=${config.activeHigh}`,
      `DebounceMs=${config.debounceMs}`,
      `PsocFormat=${config.psocFormat}`,
      "",
      "[Keys]",
      ...config.key.map(
        (value, i) =>
          `${i < 8 ? "Main" + (i + 1) : "Function" + (i - 7)}=${value}`,
      ),
    );
  return lines.join("\r\n") + "\r\n";
}
module.exports = {
  parseConfigFile,
  serializeConfigFile,
  metadata,
  FORMATS,
  PRODUCT,
  PRIME_PRODUCT,
  KEYS_PRODUCT,
};
