"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { Discovery } = require("../desktop/src/discovery.cjs");
const { Device } = require("../desktop/src/device.cjs");
const { Simulator } = require("../desktop/src/simulator.cjs");
const { ComPorts } = require("../desktop/src/com-ports.cjs");
const { encode } = require("../desktop/src/protocol.cjs");
const MockHost = require("../desktop/src/mock-host.js");

// ---- F4a: discovery.migrateRole never clobbers a different PRIME pin ----
test("F4a: discovery.migrateRole refuses conflicting PRIME binding and skips rewriting identical target", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "arcdeck-f4-"));
  try {
    const disc = new Discovery({ helper: null, directory: dir });
    const serial = "AABBCCDDEEFF0011";
    await disc.writeBinding(1, serial, "PCIROOT(0)#USB(1)");
    await disc.writeBinding(2, serial, "PCIROOT(0)#USB(2)");
    await assert.rejects(() => disc.migrateRole(serial, 1, 2), /已绑定/);
    const p2 = await fs.readFile(path.join(dir, "p2.ini"), "utf8");
    assert.match(p2, /PCIROOT\(0\)#USB\(2\)/);

    await disc.writeBinding(1, serial, "PCIROOT(0)#USB(2)");
    const migrated = await disc.migrateRole(serial, 1, 2);
    assert.equal(migrated, true);
    await assert.rejects(() => fs.stat(path.join(dir, "p1.ini")));
    assert.match(
      await fs.readFile(path.join(dir, "p2.ini"), "utf8"),
      /PCIROOT\(0\)#USB\(2\)/,
    );
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

// ---- F4b: mock-host isolates delay, saved config, save-role timer, and PRIME state per board ----
test("F4b: mock-host isolates delay, saved config, and role save timer across boards", async () => {
  const host = MockHost.create({
    backend: "curva",
    scenario: "dual-1p",
    emit: () => {},
  });
  try {
    await host.handle("connect", ["MOCK1"]);
    await host.handle("action", [
      "delay-apply",
      { buttonDelayMs: 18, touchDelayMs: 9 },
    ]);
    const cfg1 = await host.handle("action", ["read"]);
    cfg1.key[8] = 0x1e;
    await host.handle("action", ["apply", { ...cfg1, role: 2 }]);
    await host.handle("action", ["save"]);
    await host.handle("disconnect", []);

    // Switching to MOCK2 must not inherit MOCK1's delay or edited key.
    await host.handle("connect", ["MOCK2"]);
    const d2 = await host.handle("action", ["delay-read"]);
    assert.equal(d2.buttonDelayMs, 0);
    assert.equal(d2.touchDelayMs, 0);
    const cfg2 = await host.handle("action", ["read"]);
    assert.notEqual(cfg2.key[8], 0x1e);

    // Reconnecting MOCK1 retains its saved key and delay.
    await host.handle("disconnect", []);
    await host.handle("connect", ["MOCK1"]);
    const d1 = await host.handle("action", ["delay-read"]);
    assert.equal(d1.buttonDelayMs, 18);
    assert.equal(d1.touchDelayMs, 9);
    const cfg1Again = await host.handle("action", ["read"]);
    assert.equal(cfg1Again.key[8], 0x1e);
  } finally {
    host.dispose();
  }
});

test("F4b: mock-host isolates PRIME state across PRIME:1 and PRIME:2 in diy-hub", async () => {
  const host = MockHost.create({
    backend: "prime-combo",
    scenario: "diy-hub",
    emit: () => {},
  });
  try {
    await host.handle("connect", ["PRIME:1"]);
    await host.handle("prime-zone-apply", [
      { zones: [{ index: 0, threshold: 77 }], save: false },
    ]);
    await host.handle("disconnect", []);

    await host.handle("connect", ["PRIME:2"]);
    const p2 = await host.handle("prime-read", []);
    assert.notEqual(p2.thresholds[0], 77);
  } finally {
    host.dispose();
  }
});

// ---- F10: device.cjs concurrent connect/disconnect epoch guard & request seq/write cleanup ----
test("F10: device.cjs aborts stale connect during ports() and cleans up pending on write throw", async () => {
  const dev = new Device();
  let releasePorts;
  dev.ports = () =>
    new Promise((resolve) => {
      releasePorts = () => resolve([{ path: "COM9" }]);
    });
  const connecting = dev.connect("COM9").catch((e) => e);
  await new Promise((r) => setTimeout(r, 10));
  await dev.disconnect();
  releasePorts();
  const err = await connecting;
  assert.ok(err instanceof Error);
  assert.match(err.message, /取代/);
  assert.equal(dev.transport, null);

  // Synchronous write throw must not leak pending slot or timer.
  dev.transport = {
    write() {
      throw new Error("write boom");
    },
    close(cb) {
      cb && cb();
    },
  };
  await assert.rejects(() => dev.request(1, []), /write boom/);
  assert.equal(dev.pending.size, 0);
  await dev.disconnect();
});

// ---- F22: simulator cmd 13 before cmd 12 + close clears reply timers ----
test("F22: simulator handles cmd 13 before cmd 12 without TypeError and clears timers on close", async () => {
  const packets = [];
  const sim = new Simulator((buf) => packets.push(buf));
  try {
    sim.write(encode(10, 1, [1]));
    sim.write(encode(13, 2, []));
    await new Promise((r) => setTimeout(r, 25));
    const reply = packets.find((b) => b[3] === (13 | 0x80));
    assert.ok(reply, "expected cmd 13 reply packet");
    // payload[0] is status byte: 0 = OK (not status 2 error)
    assert.equal(reply[7], 0);

    packets.length = 0;
    sim.write(encode(1, 2, []));
    sim.close();
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(packets.length, 0);
  } finally {
    sim.close();
  }
});

// ---- F23: ComPorts.run rejects non-zero exit even when JSON has no .error ----
test("F23: ComPorts.run rejects non-zero exit code when JSON lacks error field", async () => {
  const com = new ComPorts(process.execPath, os.tmpdir());
  await assert.rejects(
    () =>
      com.run([
        "-e",
        'process.stdout.write(JSON.stringify({ ok: false, message: "事务未完成" })); process.exit(1);',
      ]),
    /事务未完成/,
  );
});
