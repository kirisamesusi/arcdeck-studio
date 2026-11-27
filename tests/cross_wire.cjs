const { spawnSync } = require("node:child_process");
const assert = require("node:assert/strict");
const {
  defaults,
  encodeConfig,
  decodeConfig,
  encode,
  Parser,
} = require("../desktop/src/protocol.cjs");
const run = spawnSync(process.argv[2], ["--vectors"], { encoding: "utf8" });
if (run.status !== 0)
  throw Error(run.stderr || "native C test executable failed");
const lines = Object.fromEntries(
  run.stdout
    .trim()
    .split(/\r?\n/)
    .map((s) => s.split(" ")),
);
assert.equal(lines.CONFIG, encodeConfig(defaults()).toString("hex"));
assert.deepEqual(decodeConfig(Buffer.from(lines.CONFIG, "hex")), defaults());
assert.equal(lines.PACKET, encode(4, 9, [1, 2, 3]).toString("hex"));
let received;
new Parser((p) => (received = p)).push(Buffer.from(lines.PACKET, "hex"));
assert.equal(received.cmd, 4);
assert.equal(received.seq, 9);
assert.deepEqual([...received.data], [1, 2, 3]);
console.log(
  "CROSS WIRE PASS: native C firmware core and JavaScript host produce identical config and CRC-framed packets",
);
