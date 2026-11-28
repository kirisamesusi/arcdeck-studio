const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { defaults } = require("../desktop/src/protocol.cjs");
const { thresholdDisplay } = require("../desktop/src/ui-model.js");
const {
  parseConfigFile,
  serializeConfigFile,
  FORMATS,
  PRODUCT,
  PRIME_PRODUCT,
  KEYS_PRODUCT,
} = require("../desktop/src/config-file.cjs");
const ini = fs.readFileSync(
  path.join(__dirname, "fixtures/curva-v08b.ini"),
  "utf8",
);

test("v0.8b INI converts display thresholds and reverses channel-to-zone mapping", () => {
  const base = defaults();
  base.debounceMs = 7;
  base.key[8] = 24;
  const { config, metadata } = parseConfigFile(ini, base);
  assert.equal(thresholdDisplay(config.threshold[0]), 78);
  assert.equal(thresholdDisplay(config.threshold[16]), 41);
  assert.equal(config.map[0], 32); // Channel32=A1
  assert.equal(config.map[18], 0); // Channel0=D1
  assert.equal(config.map[17], 9); // Channel9=C2
  assert.equal(new Set(config.map).size, 34);
  assert.equal(config.debounceMs, 7); // ButtonLatency is not debounce.
  assert.equal(config.key[8], 24);
  assert.deepEqual(metadata.latency, { touch: 0, button: 0 });
});

test("complete INI and JSON preserve exact raw values, disabled zones and all device fields", () => {
  const config = defaults();
  config.threshold.splice(0, 4, 0, 2000, 65534, 65535);
  config.map.reverse();
  config.role = 2;
  config.psocFormat = 1;
  config.activeHigh = 1023;
  config.debounceMs = 9;
  config.key[13] = 24;
  const metadata = { latency: { touch: 2, button: 3 } };
  for (const format of ["ini", "json"]) {
    const parsed = parseConfigFile(
      serializeConfigFile(config, metadata, format),
      defaults(),
    );
    assert.deepEqual(parsed.config, config);
    assert.deepEqual(parsed.metadata, metadata);
  }
});

test("legacy export retains all displayed thresholds, mapping and latency without extension fields", () => {
  const { config, metadata } = parseConfigFile(ini, defaults());
  const text = serializeConfigFile(config, metadata, "legacy-ini");
  assert.ok(!text.includes("[RawThresholds]") && !text.includes("[Device]"));
  const reread = parseConfigFile("\uFEFF" + text, defaults());
  assert.deepEqual(reread.config.map, config.map);
  assert.deepEqual(
    reread.config.threshold.map(thresholdDisplay),
    config.threshold.map(thresholdDisplay),
  );
  config.threshold[33] = 65535;
  assert.throws(
    () => serializeConfigFile(config, metadata, "legacy-ini"),
    /停用/,
  );
});

test("INI import rejects duplicate/missing mappings and malformed or conflicting thresholds", () => {
  for (const text of [
    ini.replace("Channel1=E1", "Channel1=D1"),
    ini.replace("Channel33=B1", "Channel33=INVALID"),
    ini.replace("A1=78", "A1=-1"),
    ini.replace("A1=78", "A1=0"),
    ini.replace("A1=78", "A1=1000"),
    ini.replace("A1=78", "A1=78\nA1=79"),
    ini.replace("Channel33=B1", ""),
    serializeConfigFile(defaults()).replace("A1=2000", "A1=3000"),
  ])
    assert.throws(() => parseConfigFile(text, defaults()));
});

test("schema-1 ArcDeck Curva JSON is supported; legacy and foreign products are rejected", () => {
  const config = defaults();
  assert.equal(PRODUCT, "arcdeck-curva-v1");
  assert.deepEqual(
    parseConfigFile(JSON.stringify({ product: PRODUCT, schema: 1, config }))
      .config,
    config,
  );
  for (const product of ["curva-rp2040-zero-v1", "other"])
    assert.throws(() =>
      parseConfigFile(JSON.stringify({ product, schema: 1, config })),
    );
  assert.match(serializeConfigFile(config, null, "ini"), /\[ArcDeck Studio\]/);
  assert.doesNotMatch(serializeConfigFile(config, null, "ini"), /Curva Studio/);
});

test("configuration files are isolated per backend (§6.2)", () => {
  const P = require("../desktop/src/prime-model.js");
  const prime = {
    thresholds: [...P.FACTORY.thresholds],
    gates: [...P.FACTORY.gates],
    gains: [...P.FACTORY.gains],
  };
  assert.deepEqual(FORMATS.curva, ["ini", "legacy-ini", "json"]);
  for (const backend of ["prime-combo", "prime-touch-only"]) {
    assert.deepEqual(FORMATS[backend], ["prime-json"]);
    const text = serializeConfigFile(prime, null, "prime-json", backend);
    assert.equal(JSON.parse(text).product, PRIME_PRODUCT);
    assert.deepEqual(parseConfigFile(text, defaults(), backend).prime, prime);
    // Curva INI (v0.8b or full) and Curva JSON are refused on PRIME touch.
    assert.throws(() => parseConfigFile(ini, defaults(), backend), /禁止导入 Curva INI/);
    assert.throws(
      () =>
        parseConfigFile(
          serializeConfigFile(defaults(), null, "json"),
          defaults(),
          backend,
        ),
      /禁止跨硬件导入/,
    );
    assert.throws(() => serializeConfigFile(defaults(), null, "ini", backend));
  }
  // PRIME files never load into a Curva or a Prime-Keys board.
  const primeText = serializeConfigFile(prime, null, "prime-json", "prime-combo");
  assert.throws(() => parseConfigFile(primeText, defaults()), /禁止跨硬件导入/);
  assert.throws(
    () => parseConfigFile(primeText, defaults(), "prime-keys-only"),
    /禁止跨硬件导入/,
  );
  // Prime-Keys JSON carries only key fields; touch config stays untouched.
  const keys = defaults();
  keys.role = 2;
  keys.debounceMs = 6;
  keys.threshold[0] = 1234;
  const keysText = serializeConfigFile(keys, null, "keys-json", "prime-keys-only");
  const doc = JSON.parse(keysText);
  assert.equal(doc.product, KEYS_PRODUCT);
  assert.deepEqual(Object.keys(doc.keys), ["key", "role", "activeHigh", "debounceMs"]);
  const parsed = parseConfigFile(keysText, defaults(), "prime-keys-only");
  assert.equal(parsed.config.role, 2);
  assert.equal(parsed.config.debounceMs, 6);
  assert.deepEqual(parsed.config.threshold, defaults().threshold);
  assert.throws(() => parseConfigFile(ini, defaults(), "prime-keys-only"));
  assert.throws(() => parseConfigFile(keysText, defaults(), "curva"), /禁止跨硬件导入/);
  // Invalid PRIME values are rejected on import.
  const bad = structuredClone(prime);
  bad.gains[0] = 5;
  assert.throws(() =>
    parseConfigFile(
      JSON.stringify({ product: PRIME_PRODUCT, schema: 1, prime: bad }),
      defaults(),
      "prime-touch-only",
    ),
  );
  assert.throws(() => parseConfigFile("{}", defaults(), "none"), /未连接/);
});

test("the shipped docs/examples/arcdeck-studio.ini imports on Curva and nowhere else", () => {
  const example = fs.readFileSync(
    path.join(__dirname, "../docs/examples/arcdeck-studio.ini"),
    "utf8",
  );
  assert.match(example, /^\[ArcDeck Studio\]\r?\nProduct=arcdeck-curva-v1\r?$/m);
  assert.ok(!/curva-studio|curva-rp2040-zero|\[Curva Studio\]/.test(example));
  const parsed = parseConfigFile(example, defaults(), "curva");
  assert.equal(parsed.format, "ini");
  assert.equal(parsed.config.threshold[0], 1263); // [RawThresholds] A1, exact
  assert.equal(parsed.config.role, 1);
  assert.equal(new Set(parsed.config.map).size, 34);
  for (const backend of ["prime-combo", "prime-keys-only", "prime-touch-only"])
    assert.throws(() => parseConfigFile(example, defaults(), backend));
  // The pre-rename example (old section and product id) is refused.
  const legacy = example
    .replace("[ArcDeck Studio]", "[Curva Studio]")
    .replace("Product=arcdeck-curva-v1", "Product=curva-rp2040-zero-v1");
  assert.throws(() => parseConfigFile(legacy, defaults(), "curva"), /旧版 Curva Studio/);
  assert.throws(
    () =>
      parseConfigFile(
        example.replace("Product=arcdeck-curva-v1", "Product=curva-rp2040-zero-v1"),
        defaults(),
        "curva",
      ),
    /型号或版本不匹配/,
  );
});
