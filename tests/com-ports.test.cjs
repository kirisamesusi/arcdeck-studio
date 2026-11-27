"use strict";
const test = require("node:test"),
  assert = require("node:assert/strict");
const path = require("node:path"),
  os = require("node:os");
const { execFileSync } = require("node:child_process");
const {
  adaptDevice,
  prepareDevice,
  ComPorts,
} = require("../desktop/src/com-ports.cjs");
const helper = path.join(
  __dirname,
  "../desktop/native/bin/ArcDeckPortHelper.exe",
);
function mock() {
  const calls = [],
    info = { serial: "E6614C311B774631", bootRole: 1 },
    plan = {
      role: 1,
      management: "COM38",
      touch: "COM3",
      lighting: "COM21",
      needsAdmin: true,
      changes: [],
    };
  const device = {
    transport: { path: "COM35" },
    info,
    sim: false,
    action: async () => ({ role: 1 }),
    request: async () => Buffer.alloc(164),
    disconnect: async () => {
      calls.push("disconnect");
      device.transport = null;
    },
    ports: async () => [{ path: "COM35" }, { path: "COM38" }],
    connect: async (port) => {
      calls.push("connect:" + port);
      device.transport = { path: port };
      return { info };
    },
  };
  const backend = {
    inventory: async () => ({
      ports: [
        ["00", "COM20"],
        ["02", "COM35"],
        ["04", "COM36"],
      ].map(([mi, port]) => ({
        parent: "USB\\VID_AFF1&PID_52A5\\" + info.serial,
        id: "USB\\VID_AFF1&PID_52A5&MI_" + mi + "\\TEST",
        port,
        present: true,
      })),
    }),
    plan: async () => plan,
    apply: async (request) => {
      assert.equal(device.transport, null);
      calls.push("apply");
      assert.equal(request.role, 1);
      return { ok: true, plan, message: "done", rebootRecommended: true };
    },
  };
  return { device, backend, calls, plan, sleep: async () => {} };
}
test(
  "Windows native planner and rollback self tests never touch system devices",
  { skip: process.platform !== "win32" },
  () => {
    assert.match(
      execFileSync(helper, ["--self-test"], {
        encoding: "utf8",
        windowsHide: true,
      }),
      /SELF TEST PASS/,
    );
  },
);
test("COM adaptation closes its own management handle before elevation and reconnects by identity", async () => {
  const m = mock(),
    result = await adaptDevice(m);
  assert.equal(result.ok, true);
  assert.equal(result.reconnected, true);
  assert.deepEqual(m.calls, ["disconnect", "apply", "connect:COM38"]);
});
test("COM adaptation refuses unsaved boot-role changes or active games before inventory", async () => {
  let m = mock();
  m.device.action = async () => ({ role: 2 });
  await assert.rejects(() => adaptDevice(m), /启动角色/);
  assert.deepEqual(m.calls, []);
  m = mock();
  m.device.request = async () => {
    const b = Buffer.alloc(164);
    b[22] = 8;
    return b;
  };
  await assert.rejects(() => adaptDevice(m), /关闭游戏/);
  assert.deepEqual(m.calls, []);
});
test("cancelled elevation reconnects the original management port and never reports success", async () => {
  const m = mock();
  m.backend.apply = async () => {
    throw Error("已取消管理员授权");
  };
  const result = await adaptDevice(m);
  assert.equal(result.ok, false);
  assert.match(result.error, /取消/);
  assert.equal(result.reconnected, true);
  assert.deepEqual(m.calls, ["disconnect", "connect:COM35"]);
});
test("already adapted ports do not elevate or disconnect", async () => {
  const m = mock();
  m.plan.needsAdmin = false;
  const result = await adaptDevice(m);
  assert.equal(result.ok, true);
  assert.deepEqual(m.calls, []);
});
test("a different controller never replaces the selected board during reconnection", async () => {
  const m = mock();
  m.device.connect = async () => ({
    info: { serial: "DIFFERENT", bootRole: 1 },
  });
  const result = await adaptDevice(m);
  assert.equal(result.reconnected, false);
  assert.equal(m.device.transport, null);
});
test("COM preview is read-only and carries current ports separately from targets", async () => {
  const m = mock(),
    reviewed = await prepareDevice(m);
  assert.deepEqual(m.calls, []);
  assert.equal(reviewed.current.touch, "COM20");
  assert.equal(reviewed.plan.touch, "COM3");
  m.device.action = async () => ({ role: 2 });
  await assert.rejects(
    () => adaptDevice({ ...m, prepared: reviewed }),
    /角色参数已变化/,
  );
  assert.deepEqual(m.calls, []);
});
test(
  "read-only helper inventory preserves UTF-8 labels and constrained planning",
  { skip: process.platform !== "win32" },
  async () => {
    const service = new ComPorts(
      helper,
      path.join(os.tmpdir(), "unused-arcdeck-test"),
    );
    const inventory = await service.inventory();
    assert.ok(Array.isArray(inventory.ports));
    assert.ok(
      inventory.ports.every((p) => !p.label.includes("\uFFFD")),
      "native output must remain UTF-8",
    );
    const before = JSON.stringify(inventory);
    await assert.rejects(
      () =>
        service.plan({
          schema: 1,
          role: 1,
          serial: "0000000000000000",
          managementPort: "COM35",
          inventory,
        }),
      /完整识别|身份/,
    );
    assert.equal(JSON.stringify(inventory), before);
  },
);
