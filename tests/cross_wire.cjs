const { spawnSync } = require("node:child_process");
const assert = require("node:assert/strict");
const {
  defaults,
  encodeConfig,
  decodeConfig,
  decodeSnapshot,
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
// The legacy host codec accepts both polarities. Supply the board-specific
// default explicitly, and verify it still ignores the new snapshot bits.
assert.ok(["curva-zero", "prime-keys"].includes(lines.BOARD));
const expected = { ...defaults(), activeHigh: lines.BOARD === "curva-zero" ? 0xff : 0 };
assert.equal(lines.CONFIG, encodeConfig(expected).toString("hex"));
assert.deepEqual(decodeConfig(Buffer.from(lines.CONFIG, "hex")), expected);
if (lines.BOARD === "curva-zero") {
  const snapshot = decodeSnapshot(Buffer.from(lines.SNAPSHOT, "hex"));
  assert.equal(snapshot.buttons, 0x20);
  assert.equal(snapshot.calibrated, true);
  assert.equal(snapshot.game, false);
  assert.equal(snapshot.linkDirty, false);
  assert.deepEqual(snapshot.active, [...Array(33).fill(false), true]);
}
assert.equal(lines.PACKET, encode(4, 9, [1, 2, 3]).toString("hex"));
let received;
new Parser((p) => (received = p)).push(Buffer.from(lines.PACKET, "hex"));
assert.equal(received.cmd, 4);
assert.equal(received.seq, 9);
assert.deepEqual([...received.data], [1, 2, 3]);
console.log(
  "CROSS WIRE PASS: native C firmware core and JavaScript host produce identical config and CRC-framed packets",
);
