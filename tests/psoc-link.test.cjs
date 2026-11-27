const test = require("node:test");
const assert = require("node:assert/strict");
const { Device } = require("../desktop/src/device.cjs");
test("link speed persists independently, validates values and preserves pending touch edits", async () => {
  const d = new Device();
  try {
    await d.connect("SIMULATOR");
    const before = await d.action("read");
    const edited = structuredClone(before);
    edited.threshold[0] = 1234;
    await d.action("apply", edited);
    assert.deepEqual(await d.action("psoc-link-read"), {
      supported: true,
      baud: 230400,
    });
    assert.deepEqual(await d.action("psoc-link-apply", 222222), {
      supported: true,
      baud: 222222,
    });
    assert.equal(d.transport.savedPsocBaud, 222222);
    assert.equal(d.transport.saved.threshold[0], before.threshold[0]);
    assert.equal(d.transport.config.threshold[0], 1234);
    assert.equal(d.transport.dirty, true);
    await assert.rejects(() => d.action("psoc-link-apply", 115200), /不支持/);
    d.transport.refuseMaintenance = true;
    await assert.rejects(() => d.action("psoc-link-apply", 230400));
    assert.equal(d.transport.psocBaud, 222222);
  } finally {
    await d.disconnect();
  }
});
test("old firmware exposes no link selector capability", async () => {
  const d = new Device();
  d.info = {};
  assert.deepEqual(await d.action("psoc-link-read"), { supported: false });
  await assert.rejects(() => d.action("psoc-link-apply", 230400), /不支持/);
});
