"use strict";
// Dual-1P conflict banner + one-click 2P wizard and the DIY loose-part
// pairing guide (handoff §6.4), driven through a fake Transport.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const Deck = require("../desktop/src/deck-model.js");
const { Discovery } = require("../desktop/src/discovery.cjs");

const fast = { setTimeout: (fn) => setImmediate(fn) };
const board = (n, extra = {}) => ({
  path: "COM" + (10 + n),
  serial: String(n).repeat(16).slice(0, 16).replace(/[^0-9A-F]/g, "A"),
  role: 1,
  declaresPrime: false,
  hub: "HUB" + n,
  pinned: false,
  primePort: "",
  ...extra,
});

test("banner: any two online controllers on the same role conflict", () => {
  const curva = board(1),
    prime = board(2, { declaresPrime: true });
  // Curva + Prime, double Curva, double Prime — all default to 1P
  for (const pair of [
    [curva, prime],
    [curva, board(3)],
    [prime, board(4, { declaresPrime: true })],
  ]) {
    const groups = Deck.roleConflicts({ boards: pair });
    assert.equal(groups.length, 1);
    assert.equal(groups[0].role, 1);
    assert.equal(groups[0].boards.length, 2);
  }
  assert.deepEqual(
    Deck.roleConflicts({ boards: [board(1, { role: 2 }), board(2, { role: 2 })] }).map((g) => g.role),
    [2],
  );
  assert.deepEqual(Deck.roleConflicts({ boards: [curva, board(2, { role: 2 })] }), []);
  // offline (pinned in p1.ini but unplugged) boards do not count
  assert.deepEqual(
    Deck.roleConflicts({ boards: [curva, board(2, { offline: true })] }),
    [],
  );
  assert.deepEqual(Deck.roleConflicts(null), []);
});

test("pairing guide: kits with their own hub pair automatically, DIY parts do not", () => {
  const keys1 = board(1, { declaresPrime: true, hub: "H1" }),
    keys2 = board(2, { declaresPrime: true, hub: "H2" });
  // Scenario 3: two complete Prime kits, each with an on-board hub
  assert.equal(
    Deck.pairingGuide({
      boards: [keys1, keys2],
      primes: [{ port: "COM5", hub: "H1" }, { port: "COM6", hub: "H2" }],
    }).needed,
    false,
  );
  // Scenario 4: loose PRIME boards and Keys on one external hub
  const diy = Deck.pairingGuide({
    boards: [{ ...keys1, hub: "X" }, { ...keys2, hub: "X" }],
    primes: [{ port: "COM5", hub: "X" }, { port: "COM6", hub: "X" }],
  });
  assert.equal(diy.needed, true);
  assert.equal(diy.keys.length, 2);
  assert.match(diy.reason, /同一个 USB Hub/);
  // A pinned p1.ini binding with a PRIME port needs no guide
  assert.equal(
    Deck.pairingGuide({
      boards: [{ ...keys1, hub: "X", pinned: true, primePort: "COM5" }],
      primes: [{ port: "COM5", hub: "X" }, { port: "COM6", hub: "X" }],
    }).needed,
    false,
  );
  // A full Curva on the same hub blocks auto-pairing (never mis-matched)
  const mixed = Deck.pairingGuide({
    boards: [board(3, { hub: "X" }), { ...keys1, hub: "X" }],
    primes: [{ port: "COM5", hub: "X" }],
  });
  assert.equal(mixed.needed, true);
  assert.equal(mixed.keys.length, 1);
  assert.equal(Deck.hubPairable({ boards: [{ ...keys1, hub: "X" }], primes: [{ hub: "X" }] }, "X"), true);
  // Curva only: nothing to pair
  assert.equal(Deck.pairingGuide({ boards: [board(1)], primes: [] }).needed, false);
});

// Fake Transport around a set of boards. `pressOn` = path whose keys are hit.
function fakeApi(list, options = {}) {
  // Device-side state is a copy: the caller's board objects stay untouched.
  const boards = list.map((b) => ({ ...b })),
    listeners = new Set(),
    calls = [];
  let current = null,
    config = null;
  const api = {
    calls,
    capabilities: { roleRestart: !!options.roleRestart },
    on(name, fn) {
      assert.equal(name, "snapshot");
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    async call(op, ...args) {
      calls.push([op, ...args]);
      switch (op) {
        case "connect": {
          current = boards.find((b) => b.path === args[0]);
          config = { role: current.role, debounceMs: 2 };
          if (args[0] === options.pressOn)
            setImmediate(() => listeners.forEach((fn) => fn({ buttons: 1 << 3 })));
          return { info: { serial: options.serialOverride || current.serial } };
        }
        case "disconnect":
          current = null;
          return true;
        case "action":
          if (args[0] === "read") return { ...config };
          if (args[0] === "apply") {
            config = { ...args[1], role: options.stuckRole ?? args[1].role };
            return { ...config };
          }
          if (args[0] === "save") {
            if (!options.roleRestart && !options.neverReappears) current.role = config.role;
            return true;
          }
          if (args[0] === "restart" && options.roleRestart) {
            if (!options.neverReappears) current.role = config.role;
            return true;
          }
          throw Error("unexpected action " + args[0]);
        case "inventory":
          return { boards: boards.map((b) => ({ ...b })), primes: [] };
        case "migrate-binding":
          return options.migrated ?? true;
        default:
          throw Error("unexpected op " + op);
      }
    },
  };
  return api;
}

test("tap-to-identify listens to each candidate and picks the pressed one", async () => {
  const a = board(1),
    b = board(2, { declaresPrime: true });
  const api = fakeApi([a, b], { pressOn: b.path });
  const probed = [];
  const found = await Deck.identifyBoard(api, [a, b], {
    timers: fast,
    onProbe: (x) => probed.push(x.path),
  });
  assert.equal(found, b);
  assert.deepEqual(probed, [a.path, b.path]);
  assert.deepEqual(
    api.calls.map((c) => c.slice(0, 2).join(":")),
    [`connect:${a.path}`, "disconnect", `connect:${b.path}`, "disconnect"],
  );
  const silent = fakeApi([a, b]);
  assert.equal(await Deck.identifyBoard(silent, [a, b], { timers: fast, rounds: 1 }), null);
  let cancel = false;
  assert.equal(
    await Deck.identifyBoard(silent, [a, b], {
      timers: fast,
      onProbe: () => (cancel = true),
      cancelled: () => cancel,
    }),
    null,
  );
});

test("one-click 2P: write role, save, wait for re-enumeration, migrate binding", async () => {
  const a = board(1),
    b = board(2, { declaresPrime: true });
  const api = fakeApi([a, b], { roleRestart: true });
  const steps = [];
  const result = await Deck.switchRole(api, b, 2, {
    timers: fast,
    onState: (s) => steps.push(s.step),
  });
  assert.equal(result.board.serial, b.serial);
  assert.equal(result.board.role, 2);
  assert.equal(result.migrated, true);
  assert.deepEqual(steps, ["write", "replug", "migrate", "done"]);
  const ops = api.calls.map((c) => c[0] + (c[0] === "action" ? ":" + c[1] : ""));
  assert.deepEqual(ops.slice(0, 6), ["connect", "action:read", "action:apply", "action:save", "action:restart", "disconnect"]);
  assert.deepEqual(api.calls.find((c) => c[0] === "action" && c[1] === "apply")[2], {
    role: 2,
    debounceMs: 2,
  });
  assert.deepEqual(api.calls.at(-1), ["migrate-binding", { serial: b.serial, from: 1, to: 2 }]);
  // Afterwards the conflict is gone.
  assert.deepEqual(Deck.roleConflicts(await api.call("inventory")), []);
});

test("one-click 2P refuses mismatched boards and reports failures clearly", async () => {
  const b = board(2, { declaresPrime: true });
  await assert.rejects(Deck.switchRole(fakeApi([b]), b, 1, { timers: fast }), /目标角色无效/);
  const wrong = fakeApi([b], { serialOverride: "FFFFFFFFFFFFFFFF" });
  await assert.rejects(Deck.switchRole(wrong, b, 2, { timers: fast }), /序列号不一致/);
  assert.equal(wrong.calls.at(-1)[0], "disconnect");
  assert.ok(!wrong.calls.some((c) => c[1] === "save"));
  await assert.rejects(
    Deck.switchRole(fakeApi([b], { stuckRole: 1 }), b, 2, { timers: fast }),
    /读回不一致/,
  );
  await assert.rejects(
    Deck.switchRole(fakeApi([b], { neverReappears: true }), b, 2, { timers: fast, waitMs: 3000 }),
    /未检测到它以 2P 重新出现/,
  );
});

test("p1.ini → p2.ini binding migration after the role switch", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "arcdeck-deck-"));
  try {
    const d = new Discovery({ helper: "unused", directory: dir });
    const serial = "0123456789ABCDEF",
      other = "1111111111111111",
      prime = "PCIROOT(0)#USBROOT(0)#USB(1)#USB(2)";
    assert.equal(await d.migrateRole(serial, 1, 2), false); // nothing pinned
    await d.writeBinding(1, serial, prime);
    assert.equal(await d.migrateRole(serial, 1, 2), true);
    await assert.rejects(fs.access(path.join(dir, "p1.ini")));
    assert.equal(
      await fs.readFile(path.join(dir, "p2.ini"), "utf8"),
      `serial=${serial}\nprime=${prime}\n`,
    );
    // never overwrite a different board pinned to the target role
    await d.writeBinding(1, other, "");
    await assert.rejects(d.migrateRole(other, 1, 2), /2P 已绑定其他手台/);
    await assert.rejects(d.migrateRole("bad", 1, 2), /无效的角色迁移/);
    await assert.rejects(d.migrateRole(serial, 1, 1), /无效的角色迁移/);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
