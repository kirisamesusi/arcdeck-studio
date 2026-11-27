const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const crypto = require("node:crypto");
const path = require("node:path");
const {
  Parser,
  encode,
  crc16,
  defaults,
  encodeConfig,
  decodeConfig,
  decodeSnapshot,
} = require("../desktop/src/protocol.cjs");
const { Device } = require("../desktop/src/device.cjs");
const {
  validateUF2,
  validateBootInfo,
  TARGET,
} = require("../desktop/src/uf2.cjs");
test("CRC-CCITT reference vector", () =>
  assert.equal(crc16(Buffer.from("123456789")), 0x29b1));
test("arbitrary USB fragmentation, concatenation, noise and CRC corruption", () => {
  const received = [],
    p = new Parser((x) => received.push(x));
  const a = encode(4, 1, [67, 86, 0, 255]),
    b = encode(2, 2, [1, 2]);
  const stream = Buffer.concat([Buffer.from([0, 67, 0]), a, b]);
  for (const byte of stream) p.push([byte], 1);
  assert.equal(received.length, 2);
  assert.deepEqual([...received[0].data], [67, 86, 0, 255]);
  const bad = Buffer.from(a);
  bad[bad.length - 1] ^= 1;
  p.push(Buffer.concat([bad, b]), 2);
  assert.equal(p.errors, 1);
  assert.equal(received.length, 3);
});
test("partial-frame expiry prevents stale commands", () => {
  const got = [],
    p = new Parser((x) => got.push(x)),
    b = encode(5, 1, []);
  p.push(b.subarray(0, 5), 1);
  p.push(b.subarray(5), 300);
  assert.equal(got.length, 0);
  p.push(b, 600);
  assert.equal(got.length, 1);
});
test("configuration strict validation and lossless wire encoding", () => {
  const c = defaults();
  c.threshold[33] = 65535;
  c.activeHigh = 16383;
  c.role = 2;
  assert.deepEqual(decodeConfig(encodeConfig(c)), c);
  const bad = structuredClone(c);
  bad.map[1] = 0;
  assert.throws(() => encodeConfig(bad));
  assert.throws(() => encodeConfig({ ...c, debounceMs: 1.5 }));
  assert.throws(() => encodeConfig({ ...c, key: Array(14).fill(255) }));
});
test("direct edits automatically enter and leave the old firmware write guard", async () => {
  const d = new Device();
  try {
    const state = await d.connect("SIMULATOR");
    assert.equal(state.info.serial, "SIMULATOR");
    const update = structuredClone(state.config);
    update.threshold[3] = 987;
    await assert.rejects(d.request(4, encodeConfig(update)), /设备/);
    assert.deepEqual(await d.action("apply", update), update);
    assert.equal(decodeSnapshot(await d.request(2)).maintenance, false);
    await d.action("save");
    assert.equal(decodeSnapshot(await d.request(2)).maintenance, false);
    assert.deepEqual(await d.action("read"), update);
    await assert.rejects(d.action("bootsel"), /不支持/);
  } finally {
    await d.disconnect();
  }
});

test("failed writes restore running state; rejected entry never writes config", async () => {
  const d = new Device();
  try {
    const { config } = await d.connect("SIMULATOR");
    const request = d.request.bind(d);
    d.request = (cmd, data) =>
      cmd === 4
        ? Promise.reject(Error("test write failure"))
        : request(cmd, data);
    await assert.rejects(d.action("apply", config), /test write failure/);
    assert.equal(decodeSnapshot(await request(2)).maintenance, false);
    let writes = 0;
    d.request = (cmd, data) => {
      if (cmd === 10 && data[0])
        return Promise.reject(Object.assign(Error("busy"), { status: 3 }));
      if (cmd === 4) writes++;
      return request(cmd, data);
    };
    await assert.rejects(d.action("apply", config), /busy/);
    assert.equal(writes, 0);
    assert.deepEqual(await d.action("read"), config);
    d.request = async (cmd, data) => {
      const reply = await request(cmd, data);
      if (cmd === 10 && data[0]) throw Error("entry reply lost");
      return reply;
    };
    await assert.rejects(d.action("apply", config), /entry reply lost/);
    assert.equal(decodeSnapshot(await request(2)).maintenance, false);
    d.request = async (cmd, data) => {
      const reply = await request(cmd, data);
      if (cmd === 3) {
        const altered = decodeConfig(reply);
        altered.threshold[0]++;
        return encodeConfig(altered);
      }
      return reply;
    };
    await assert.rejects(d.action("apply", config), /读回不一致/);
    assert.equal(decodeSnapshot(await request(2)).maintenance, false);
  } finally {
    await d.disconnect();
  }
});
test("UF2 validation rejects wrong family, altered image and reserved flash writes", () => {
  const b = Buffer.alloc(512);
  b.writeUInt32LE(0x0a324655, 0);
  b.writeUInt32LE(0x9e5d5157, 4);
  b.writeUInt32LE(0x2000, 8);
  b.writeUInt32LE(0x10000000, 12);
  b.writeUInt32LE(256, 16);
  b.writeUInt32LE(1, 24);
  b.writeUInt32LE(0xe48bff56, 28);
  b.writeUInt32LE(0x0ab16f30, 508);
  const manifest = (bytes) => ({
    target: TARGET,
    family: "0xe48bff56",
    flashSize: 2097152,
    schema: 1,
    version: "test",
    sha256: crypto.createHash("sha256").update(bytes).digest("hex"),
  });
  assert.equal(validateUF2(b, manifest(b)).blocks, 1);
  const bad = Buffer.from(b);
  bad[64] = 1;
  assert.throws(() => validateUF2(bad, manifest(b)), /SHA/);
  bad.writeUInt32LE(0x101fe000, 12);
  assert.throws(() => validateUF2(bad, manifest(bad)), /地址/);
  bad.writeUInt32LE(0x10000000, 12);
  bad.writeUInt32LE(0xe48bff59, 28);
  assert.throws(() => validateUF2(bad, manifest(bad)), /family/);
  assert.equal(
    validateBootInfo(
      "UF2 Bootloader v3.0\nModel: Raspberry Pi RP2\nBoard-ID: RPI-RP2",
    ),
    true,
  );
  assert.equal(validateBootInfo("Board-ID: RPI-RP2350"), false);
});
test("built UF2 matches its manifest", () => {
  const dir = path.join(__dirname, "../release/firmware");
  if (!fs.existsSync(dir)) throw Error("Build release firmware first");
  const source = fs.readFileSync(
    path.join(__dirname, "../firmware/src/main.c"),
    "utf8",
  );
  const version = source.match(/#define VERSION "([^"]+)"/)?.[1];
  assert.ok(version, "firmware version must be declared");
  for (const name of [`curva-rp2040-zero-v${version}.uf2`]) {
    const file = path.join(dir, name);
    assert.ok(
      validateUF2(
        fs.readFileSync(file),
        JSON.parse(fs.readFileSync(file + ".json")),
      ).blocks > 1,
    );
  }
});
