const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { defaults } = require("../desktop/src/protocol.cjs");
const { thresholdDisplay } = require("../desktop/src/ui-model.js");
const {
  parseConfigFile,
  serializeConfigFile,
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

test("existing schema-1 JSON remains supported and wrong products are rejected", () => {
  const config = defaults();
  assert.deepEqual(
    parseConfigFile(
      JSON.stringify({ product: "curva-rp2040-zero-v1", schema: 1, config }),
    ).config,
    config,
  );
  assert.throws(() =>
    parseConfigFile(JSON.stringify({ product: "other", schema: 1, config })),
  );
});
