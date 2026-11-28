"use strict";
// Dual-1P conflict banner + one-click 2P wizard and the DIY loose-part
// pairing guide (handoff §6.4), driven through a fake Transport.
const test = require("node:test");
const assert = require("node:assert/strict");
const os = require("node:os");
const path = require("node:path");
const Deck = require("../desktop/src/deck-model.js");
const { Discovery } = require("../desktop/src/discovery.cjs");
const { memoryFs } = require("./memory-fs.cjs");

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
  const keys1 = board(1, { declaresPrime: true, psocLink: 0, hub: "H1" }),
    keys2 = board(2, { declaresPrime: true, psocLink: 0, hub: "H2" });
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
  // Mirrors io/core.cpp: psocLink must be exactly 0 (unknown is not enough),
  // and any other Prime-declaring or unidentified board on the hub blocks it.
  const one = [{ hub: "X" }];
  assert.equal(Deck.hubPairable({ boards: [{ ...keys1, hub: "X", psocLink: undefined }], primes: one }, "X"), false);
  assert.equal(
    Deck.hubPairable({ boards: [{ ...keys1, hub: "X" }, { ...keys2, hub: "X", psocLink: -1 }], primes: one }, "X"),
    false,
  );
  assert.equal(
    Deck.hubPairable({ boards: [{ ...keys1, hub: "X" }], primes: [{ hub: "X" }, { hub: "X", mode: "bootloader" }] }, "X"),
    true,
  );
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
    capabilities: {
      roleRestart: !!options.roleRestart,
      rolePreflight: !!options.preflight,
    },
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
            if ((!options.roleRestart || options.restartThrows) && !options.neverReappears)
              current.role = config.role;
            return true;
          }
          if (args[0] === "restart" && options.roleRestart) {
            if (options.restartThrows) throw Error("USB CDC disconnected during reboot");
            if (!options.neverReappears) current.role = config.role;
            return true;
          }
          throw Error("unexpected action " + args[0]);
        case "inventory":
          return { boards: boards.map((b) => ({ ...b })), primes: [] };
        case "migrate-binding":
          if (args[0]?.check) return options.preflight(args[0]);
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

test("one-click 2P on double Curva and double Prime re-enumerates and migrates too", async () => {
  for (const [a, b] of [
    [board(1), board(2)],
    [board(1, { declaresPrime: true }), board(2, { declaresPrime: true })],
  ]) {
    for (const roleRestart of [true, false]) {
      const api = fakeApi([a, b], { roleRestart });
      const result = await Deck.switchRole(api, b, 2, { timers: fast });
      assert.equal(result.board.serial, b.serial);
      assert.equal(result.board.role, 2);
      assert.deepEqual(api.calls.at(-1), ["migrate-binding", { serial: b.serial, from: 1, to: 2 }]);
      assert.deepEqual(Deck.roleConflicts(await api.call("inventory")), []);
      // The untouched board keeps 1P.
      assert.equal((await api.call("inventory")).boards.find((x) => x.serial === a.serial).role, 1);
    }
  }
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
  assert.deepEqual(steps, ["check", "write", "replug", "migrate", "done"]);
  const ops = api.calls.map((c) => c[0] + (c[0] === "action" ? ":" + c[1] : ""));
  assert.deepEqual(ops.slice(0, 7), [
    "inventory",
    "connect",
    "action:read",
    "action:apply",
    "action:save",
    "action:restart",
    "disconnect",
  ]);
  assert.deepEqual(api.calls.find((c) => c[0] === "action" && c[1] === "apply")[2], {
    role: 2,
    debounceMs: 2,
  });
  assert.deepEqual(api.calls.at(-1), ["migrate-binding", { serial: b.serial, from: 1, to: 2 }]);
  // Afterwards the conflict is gone.
  assert.deepEqual(Deck.roleConflicts(await api.call("inventory")), []);
});

test("one-click 2P: closing the wizard during re-enumeration still migrates p1.ini → p2.ini", async () => {
  const a = board(1),
    b = board(2, { declaresPrime: true });
  const api = fakeApi([a, b], { roleRestart: true });
  let committed = false,
    dialogClosed = false;
  const result = await Deck.switchRole(api, b, 2, {
    timers: fast,
    cancelled: () => !committed && dialogClosed,
    onState: (s) => {
      if (s.step === "replug" || s.step === "migrate") {
        committed = true;
        dialogClosed = true; // simulate user closing the modal right after save
      }
    },
  });
  assert.equal(result.board.role, 2);
  assert.equal(result.migrated, true);
  assert.deepEqual(api.calls.at(-1), ["migrate-binding", { serial: b.serial, from: 1, to: 2 }]);
});

test("one-click 2P: restart throwing after save still waits and migrates p1.ini → p2.ini", async () => {
  const a = board(1),
    b = board(2, { declaresPrime: true });
  const api = fakeApi([a, b], { roleRestart: true, restartThrows: true });
  const result = await Deck.switchRole(api, b, 2, { timers: fast });
  assert.equal(result.board.role, 2);
  assert.equal(result.migrated, true);
  assert.deepEqual(api.calls.at(-1), ["migrate-binding", { serial: b.serial, from: 1, to: 2 }]);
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

const wrote = (api) =>
  api.calls.some((c) => c[0] === "connect" || (c[0] === "action" && ["apply", "save"].includes(c[1])));

test("one-click 2P never moves the conflict: a taken or pinned target role blocks before writing", async () => {
  // Curva + Prime / double Curva / double Prime, each with a third board on 2P
  for (const [x, y] of [
    [board(1), board(2, { declaresPrime: true })],
    [board(1), board(2)],
    [board(1, { declaresPrime: true }), board(2, { declaresPrime: true })],
  ]) {
    const taken = board(3, { role: 2 });
    const inventory = { boards: [x, y, taken] };
    assert.match(Deck.roleSwitchBlocker(inventory, y, 2), /2P 已有手台在线/);
    assert.equal(Deck.roleSwitchBlocker({ boards: [x, y] }, y, 2), "");
    const api = fakeApi([x, y, taken], { roleRestart: true });
    await assert.rejects(Deck.switchRole(api, y, 2, { timers: fast }), /2P 已有手台在线/);
    assert.ok(!wrote(api), "nothing may be written when 2P is taken");
    // Still two 1P and exactly one 2P afterwards
    const after = await api.call("inventory");
    assert.deepEqual(Deck.roleConflicts(after).map((g) => g.role), [1]);
  }
  // p2.ini pins another (unplugged) controller: switching would not be used
  const a = board(1),
    b = board(2, { declaresPrime: true }),
    ghost = { role: 2, serial: "FFFFFFFFFFFFFFFF", offline: true, pinned: true, path: "" };
  assert.match(Deck.roleSwitchBlocker({ boards: [a, b, ghost] }, b, 2), /2P 已绑定到另一台手台/);
  // …but a p2.ini that already pins this very board is fine.
  assert.equal(Deck.roleSwitchBlocker({ boards: [a, b, { ...ghost, serial: b.serial }] }, b, 2), "");
  const pinned = fakeApi([a, b, ghost]);
  await assert.rejects(Deck.switchRole(pinned, b, 2, { timers: fast }), /已绑定到另一台手台/);
  assert.ok(!wrote(pinned));
  // The board changed since the wizard listed it (re-plugged elsewhere)
  const moved = fakeApi([a, { ...b, path: "COM99" }]);
  await assert.rejects(Deck.switchRole(moved, b, 2, { timers: fast }), /所选手台已变化/);
  assert.ok(!wrote(moved));
});

test("one-click 2P asks hosts with rolePreflight before writing and stops on their refusal", async () => {
  const a = board(1),
    b = board(2, { declaresPrime: true });
  const seen = [];
  const ok = fakeApi([a, b], {
    roleRestart: true,
    preflight: (request) => (seen.push(request), { ok: true, migrate: false }),
  });
  await Deck.switchRole(ok, b, 2, { timers: fast });
  assert.deepEqual(seen, [{ serial: b.serial, from: 1, to: 2, check: true }]);
  const order = ok.calls.map((c) => c[0] + (c[1]?.check ? ":check" : ""));
  assert.ok(order.indexOf("migrate-binding:check") < order.indexOf("connect"));
  // e.g. p2.ini corrupt / bound to another PRIME, or the game holds 2P
  const refused = fakeApi([a, b], {
    preflight: () => {
      throw Error("2P 已绑定其他手台或触摸板，请先在设置页恢复 2P 自动识别");
    },
  });
  await assert.rejects(Deck.switchRole(refused, b, 2, { timers: fast }), /恢复 2P 自动识别/);
  assert.ok(!wrote(refused));
});

// Fake Transport for PRIME Touch boards: `touched` = path that reports a zone;
// `unavailable` = paths whose connect fails (unplugged / held by the game).
function fakeTouchApi(touched, unavailable = []) {
  const listeners = new Set(),
    calls = [];
  let current = null,
    streaming = false;
  return {
    calls,
    set touched(path) {
      touched = path;
    },
    on(name, fn) {
      assert.equal(name, "prime-levels");
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    async call(op, ...args) {
      calls.push([op, ...args]);
      if (op === "connect" && unavailable.includes(args[0]))
        throw Error("PRIME 游戏串口正在使用，请先退出游戏");
      if (op === "connect") current = args[0];
      if (op === "disconnect") current = null;
      if (op === "prime-stream") {
        streaming = args[0];
        if (streaming && current === touched) {
          const active = Array(34).fill(false);
          active[9] = true;
          setImmediate(() => listeners.forEach((fn) => fn({ levels: Array(34).fill(0), active })));
        } else if (streaming)
          setImmediate(() =>
            listeners.forEach((fn) => fn({ levels: Array(34).fill(0), active: Array(34).fill(false) })),
          );
      }
      return true;
    },
  };
}

test("DIY pairing: touch-to-identify tells two serial-less PRIME boards on one hub apart", async () => {
  const p1 = { port: "COM9", location: "PCIROOT(0)#USB(1)#USB(4)", hub: "X", path: "PRIME:PCIROOT(0)#USB(1)#USB(4)" },
    p2 = { port: "COM10", location: "PCIROOT(0)#USB(1)#USB(5)", hub: "X", path: "PRIME:PCIROOT(0)#USB(1)#USB(5)" },
    boot = { port: "", location: "PCIROOT(0)#USB(1)#USB(6)", hub: "X", path: "PRIME:boot", mode: "bootloader" };
  const guide = Deck.pairingGuide({
    boards: [board(1, { declaresPrime: true, psocLink: 0, hub: "X", pairNeeded: true }),
      board(2, { declaresPrime: true, psocLink: 0, hub: "X", role: 2, pairNeeded: true })],
    primes: [p1, p2],
  });
  assert.equal(guide.needed, true);
  assert.match(guide.reason, /同一个 USB Hub/);
  const api = fakeTouchApi(p2.path);
  const probed = [];
  const found = await Deck.identifyTouch(api, [boot, p1, p2], {
    timers: fast,
    onProbe: (p) => probed.push(p.path),
  });
  assert.equal(found, p2);
  // Bootloader boards are never opened; each probe streams then releases.
  assert.deepEqual(probed, [p1.path, p2.path]);
  assert.deepEqual(
    api.calls.map((c) => c.slice(0, 2).join(":")),
    [
      `connect:${p1.path}`, "prime-stream:true", "prime-stream:false", "disconnect",
      `connect:${p2.path}`, "prime-stream:true", "prime-stream:false", "disconnect",
    ],
  );
  assert.equal(await Deck.identifyTouch(fakeTouchApi(null), [p1, p2], { timers: fast, rounds: 1 }), null);
  assert.equal(await Deck.identifyTouch(fakeTouchApi(p1.path), [{ ...p1, path: undefined }], { timers: fast }), null);
});

const loose = (n) => ({
  port: "COM" + (8 + n),
  location: `PCIROOT(0)#USB(1)#USB(${3 + n})`,
  hub: "X",
  path: `PRIME:PCIROOT(0)#USB(1)#USB(${3 + n})`,
});

test("DIY pairing: a board that cannot be opened is skipped, the rest are still probed", async () => {
  const p1 = loose(1),
    p2 = loose(2);
  // The first PRIME is unplugged / held by the game; the player touches p2.
  const api = fakeTouchApi(p2.path, [p1.path]);
  const errors = [];
  const found = await Deck.identifyTouch(api, [p1, p2], {
    timers: fast,
    rounds: 1,
    onError: (p, e) => errors.push([p.path, e.message]),
  });
  assert.equal(found, p2);
  assert.deepEqual(errors, [[p1.path, "PRIME 游戏串口正在使用，请先退出游戏"]]);
  // The failed board is still released before p2 is opened.
  assert.deepEqual(
    api.calls.map((c) => c.slice(0, 2).join(":")),
    [
      `connect:${p1.path}`, "prime-stream:false", "disconnect",
      `connect:${p2.path}`, "prime-stream:true", "prime-stream:false", "disconnect",
    ],
  );
  // Every board failing is "not found", not an exception.
  assert.equal(
    await Deck.identifyTouch(fakeTouchApi(p2.path, [p1.path, p2.path]), [p1, p2], { timers: fast }),
    null,
  );
  // Same for "拍键": an unplugged Keys board does not stop the search.
  const a = board(1, { declaresPrime: true }),
    b = board(2, { declaresPrime: true });
  const keys = fakeApi([b], { pressOn: b.path });
  const missed = [];
  assert.equal(
    await Deck.identifyBoard(keys, [a, b], { timers: fast, onError: (x) => missed.push(x.path) }),
    b,
  );
  assert.deepEqual(missed, [a.path]);
});

test("DIY pairing: touch picks stay with their own Keys board (two kits in a row)", async () => {
  const keysA = board(1, { declaresPrime: true, psocLink: 0, hub: "X", pairNeeded: true }),
    keysB = board(2, { declaresPrime: true, psocLink: 0, hub: "X", role: 2, pairNeeded: true });
  const touchA = loose(1),
    touchB = loose(2);
  // Minimal model of renderer.js renderBindingChoices() over the real helpers:
  // PRIME locations are only listed for a selected Prime Keys board.
  const ui = { picks: new Map(), owner: null, value: "" };
  const render = (selected) => {
    const options = selected?.declaresPrime
      ? ["auto", touchA.location, touchB.location]
      : ["auto", "psoc"];
    const { owner, pick, touched } = Deck.touchPickFor(ui.picks, selected);
    ui.picks = touched;
    ui.value = Deck.bindingValue({ options, previous: ui.value, previousOwner: ui.owner, owner, pick });
    ui.owner = owner;
    return ui.value;
  };
  const api = fakeTouchApi(touchA.path);
  // Kit 1: Keys A selected, its touch board identified.
  render(keysA);
  ui.picks.set(Deck.keysId(keysA), (await Deck.identifyTouch(api, [touchA, touchB], { timers: fast })).location);
  assert.equal(render(keysA), touchA.location);
  // Kit 2: switching to Keys B never offers A's touch board (A is unsaved).
  assert.equal(render(keysB), "auto");
  api.touched = touchB.path;
  ui.picks.set(Deck.keysId(keysB), (await Deck.identifyTouch(api, [touchA, touchB], { timers: fast })).location);
  assert.equal(render(keysB), touchB.location);
  // Back to A: its own pick, not B's; a manual choice does not leak either.
  assert.equal(render(keysA), touchA.location);
  ui.value = "auto";
  assert.equal(render(keysA), touchA.location);
  ui.value = touchB.location; // manual pick for A …
  assert.equal(render(keysA), touchB.location); // … kept while A stays selected
  assert.equal(render(keysB), touchB.location); // B: its own pick
  ui.picks.delete(Deck.keysId(keysB)); // B's binding saved
  assert.equal(render(keysB), touchB.location); // still shown while B stays selected
  assert.equal(render(keysA), touchA.location);
  assert.equal(render(keysB), "auto"); // nothing pending for B any more
  // A touch found before any Keys board was chosen goes to the next one only.
  ui.picks = new Map([["", touchB.location]]);
  assert.equal(render(null), "auto");
  assert.equal(render(keysB), touchB.location);
  assert.equal(render(keysA), "auto");
  // Identity is the serial, so a re-enumerated path keeps the pick.
  assert.equal(render({ ...keysB, path: "COM99" }), touchB.location);
});

test("p1.ini → p2.ini binding migration after the role switch", async () => {
  // In-memory p1.ini / p2.ini: runs where the temp directory is read-only.
  const fs = memoryFs(),
    dir = path.join(os.tmpdir(), "arcdeck-deck");
  const d = new Discovery({ helper: "unused", directory: dir, files: fs });
  const serial = "0123456789ABCDEF",
    other = "1111111111111111",
    prime = "PCIROOT(0)#USBROOT(0)#USB(1)#USB(2)";
  assert.equal(await d.migrateRole(serial, 1, 2), false); // nothing pinned
  await d.writeBinding(1, serial, prime);
  assert.equal(await d.migrateRole(serial, 1, 2), true);
  await assert.rejects(fs.readFile(path.join(dir, "p1.ini")), { code: "ENOENT" });
  assert.equal(
    await fs.readFile(path.join(dir, "p2.ini"), "utf8"),
    `serial=${serial}\nprime=${prime}\n`,
  );
  assert.deepEqual(await fs.readdir(dir), ["p2.ini"]); // no temp file left behind
  // never overwrite a different board pinned to the target role
  await d.writeBinding(1, other, "");
  await assert.rejects(d.migrateRole(other, 1, 2), /2P 已绑定其他手台/);
  await assert.rejects(d.migrateRole("bad", 1, 2), /无效的角色迁移/);
  await assert.rejects(d.migrateRole(serial, 1, 1), /无效的角色迁移/);
});
