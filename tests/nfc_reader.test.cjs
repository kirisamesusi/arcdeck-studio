"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const {
  decodeNfcStatus,
  encodeNfcStatus,
  encodeNfcControl,
  validateNfcLightRequest,
  encodeNfcLight,
  decodeNfcLight,
  unsupportedNfcStatus,
  unsupportedNfcLight,
  defaultNfcLightConfig,
} = require("../desktop/src/nfc-wire.cjs");
const protocol = require("../desktop/src/protocol.cjs");
const { Device } = require("../desktop/src/device.cjs");
const {
  prepareDevice,
  adaptDevice,
  currentPorts,
} = require("../desktop/src/com-ports.cjs");
const MockHost = require("../desktop/src/mock-host.js");

const quietTimers = {
  setTimeout: () => 0,
  clearTimeout: () => {},
  setInterval: () => 0,
  clearInterval: () => {},
};

test("protocol.cjs re-exports NFC wire codecs", () => {
  assert.equal(protocol.decodeNfcStatus, decodeNfcStatus);
  assert.equal(protocol.encodeNfcLight, encodeNfcLight);
  assert.equal(protocol.decodeNfcLight, decodeNfcLight);
});

test("nfc-wire cmd 21 status codec handles idFormat 0/1/2, negative and large balances, and boundaries", () => {
  // Empty card
  const empty = {
    module: "absent",
    mode: "aime",
    pollPref: "auto",
    studioScan: false,
    eventSeq: 0,
    cardPresent: false,
    gameActive: false,
    card: null,
  };
  const emptyBuf = encodeNfcStatus(empty);
  assert.equal(emptyBuf.length, 36);
  assert.deepEqual(decodeNfcStatus(emptyBuf), { supported: true, ...empty });

  // idFormat = 0 (HEX) + Suica JPY balance including 0 and max i32
  const suica = {
    module: "ready",
    mode: "aime",
    pollPref: "felica",
    studioScan: true,
    eventSeq: 65535,
    cardPresent: true,
    gameActive: false,
    card: {
      type: "suica",
      id: "011400001234abcd",
      hasBalance: true,
      balance: 2147483647,
      currency: "JPY",
    },
  };
  const suicaDecoded = decodeNfcStatus(encodeNfcStatus(suica));
  assert.equal(suicaDecoded.card.id, "011400001234ABCD");
  assert.equal(suicaDecoded.card.balance, 2147483647);
  assert.equal(suicaDecoded.card.currency, "JPY");
  assert.equal(suicaDecoded.eventSeq, 65535);
  assert.equal(suicaDecoded.cardPresent, true);
  assert.equal(suicaDecoded.gameActive, false);

  // idFormat = 1 (ASCII) + T-Union negative balance (i32 LE)
  const tunion = {
    module: "ready",
    mode: "aime",
    pollPref: "typea",
    studioScan: true,
    eventSeq: 7,
    cardPresent: true,
    gameActive: true,
    card: {
      type: "tunion",
      id: "3105000012345678901",
      hasBalance: true,
      balance: -1250,
      currency: "CNY",
    },
  };
  const tunionBuf = encodeNfcStatus(tunion);
  assert.equal(tunionBuf[7], 1); // idFormat = ascii
  assert.equal(tunionBuf[8], 19); // idLen = 19
  const tunionDecoded = decodeNfcStatus(tunionBuf);
  assert.deepEqual(tunionDecoded, { supported: true, ...tunion });

  // Minimum signed 32-bit balance
  const minBal = structuredClone(tunion);
  minBal.card.balance = -2147483648;
  assert.equal(decodeNfcStatus(encodeNfcStatus(minBal)).card.balance, -2147483648);

  // idFormat = 2 (BCD) 10 bytes -> 20 decimal digits
  const bcd = {
    module: "ready",
    mode: "aime",
    pollPref: "auto",
    studioScan: false,
    eventSeq: 12,
    cardPresent: false,
    gameActive: false,
    card: {
      type: "aime_mifare",
      id: "01234567890123456789",
      hasBalance: false,
      balance: null,
      currency: null,
    },
  };
  const bcdBuf = encodeNfcStatus(bcd);
  assert.equal(bcdBuf[7], 2);
  assert.equal(bcdBuf[8], 10);
  assert.deepEqual(decodeNfcStatus(bcdBuf), { supported: true, ...bcd });

  // Boundary & corruption rejections
  assert.throws(() => decodeNfcStatus(Buffer.alloc(35)));
  const badLen = Buffer.from(emptyBuf);
  badLen[6] = 1;
  badLen[8] = 21;
  assert.throws(() => decodeNfcStatus(badLen), /无效/);

  const badZeroCard = Buffer.from(emptyBuf);
  badZeroCard[8] = 4; // cardType == 0 must have idLen == 0
  assert.throws(() => decodeNfcStatus(badZeroCard), /空卡片/);

  const badAscii = Buffer.from(tunionBuf);
  badAscii[10] = 0x01; // non-printable
  assert.throws(() => decodeNfcStatus(badAscii), /ASCII/);

  const badBcd = Buffer.from(bcdBuf);
  badBcd[9] = 0x1a;
  assert.throws(() => decodeNfcStatus(badBcd), /BCD/);
});

test("nfc-wire enforces contract §2.3 cardType × idFormat/idLen/balance/currency", () => {
  const raw = (type, fmt, idBytes, hasBalance = 0, currency = 0) => {
    const b = Buffer.alloc(36);
    b[0] = 2;
    b[6] = type;
    b[7] = fmt;
    b[8] = idBytes.length;
    Buffer.from(idBytes).copy(b, 9);
    b[29] = hasBalance;
    b[34] = currency;
    return b;
  };
  const hex = (n) => Array.from({ length: n }, (_, i) => 0x10 + i);
  const ascii = (s) => [...Buffer.from(s, "ascii")];
  const bcd10 = [0x01, 0x23, 0x45, 0x67, 0x89, 0x01, 0x23, 0x45, 0x67, 0x89];

  // Accepted shapes
  for (const ok of [
    raw(1, 0, hex(8)), // aic
    raw(2, 0, hex(4)), // aime_mifare 4B UID
    raw(2, 0, hex(7)),
    raw(2, 0, hex(10)),
    raw(2, 2, bcd10), // 10B BCD access code
    raw(3, 1, ascii("3105000012345678901")), // tunion no balance
    raw(3, 1, ascii("3105000012345678901"), 1, 1), // tunion CNY
    raw(4, 0, hex(8)), // suica no balance
    raw(4, 0, hex(8), 1, 2), // suica JPY
    raw(5, 0, hex(1)), // unknown 1..10
    raw(5, 0, hex(10)),
  ])
    assert.doesNotThrow(() => decodeNfcStatus(ok));
  assert.equal(decodeNfcStatus(raw(2, 2, bcd10)).card.id, "01234567890123456789");

  // Rejected shapes
  for (const bad of [
    raw(4, 1, ascii("X"), 1, 1), // suica 1B ASCII + CNY
    raw(4, 0, hex(8), 1, 1), // suica CNY
    raw(3, 1, ascii("3105000012345678901"), 1, 2), // tunion JPY
    raw(3, 0, hex(10)), // tunion hex
    raw(1, 0, hex(7)), // aic wrong length
    raw(1, 0, hex(8), 1, 2), // aic with balance
    raw(2, 2, [0x12, 0x34]), // 2B BCD
    raw(2, 0, hex(8)), // aime_mifare 8B hex
    raw(2, 0, hex(4), 1, 2), // aime_mifare with balance
    raw(5, 1, ascii("AB")), // unknown ascii
    raw(5, 0, hex(11)), // unknown too long
  ])
    assert.throws(() => decodeNfcStatus(bad), /不一致/);
});

test("maskCardId always hides at least one original character", () => {
  const M = require("../desktop/src/ui-model.js");
  assert.equal(M.maskCardId(""), "");
  assert.equal(M.maskCardId("A"), "••••");
  assert.equal(M.maskCardId("AB"), "••••");
  assert.equal(M.maskCardId("ABC"), "A••C");
  assert.equal(M.maskCardId("ABCD"), "A••D");
  assert.equal(M.maskCardId("ABCDE"), "AB••••DE");
  assert.equal(M.maskCardId("5A3C91E7"), "5A••••E7");
  assert.equal(M.maskCardId("012E4CD8B1A3F097"), "012E••••F097");
  for (const id of ["A", "AB", "ABC", "ABCD", "ABCDE", "ABCDEFGH", "ABCDEFGHI"]) {
    const visible = M.maskCardId(id).replace(/•/g, "");
    assert.ok(visible.length < id.length, `mask of ${id} must hide something`);
  }
});

test("adaptDevice fast path requires every target port in inventory.live (QueryDosDevice)", async () => {
  const info = { serial: "E6614C311B774631", bootRole: 1, nfc: 1 };
  const inv = {
    ports: [
      ["00", "COM3"],
      ["02", "COM35"],
      ["04", "COM21"],
      ["09", "COM1"],
    ].map(([mi, port]) => ({
      parent: `USB\\VID_AFF1&PID_52A5\\${info.serial}`,
      id: `USB\\VID_AFF1&PID_52A5&MI_${mi}\\TEST`,
      port,
      present: true,
      disabled: false,
    })),
    reserved: [1, 3, 21, 35],
    live: [3, 21, 35],
  };
  const device = {
    transport: { path: "COM35" },
    info,
    sim: false,
    action: async (name) => {
      if (name === "read") return { role: 1 };
      if (name === "nfc-status") return { supported: true, module: "ready" };
      throw Error("unexpected action " + name);
    },
    request: async () => Buffer.alloc(164),
    disconnect: async () => {},
    ports: async () => [{ path: "COM35" }],
    connect: async () => ({ info }),
  };
  const backend = {
    inventory: async () => structuredClone(inv),
    plan: async (req) => ({
      role: 1,
      touch: "COM3",
      lighting: "COM21",
      management: "COM35",
      nfc: req.includeNfc ? "COM1" : null,
      needsAdmin: false,
      changes: [],
    }),
    apply: async () => {
      throw Error("should not elevate");
    },
  };
  const prepared = await prepareDevice({ device, backend });
  assert.equal(prepared.plan.nfc, "COM1");
  await assert.rejects(
    adaptDevice({ device, backend, prepared, sleep: async () => {} }),
    /离线/,
  );
  inv.live = [1, 3, 21, 35];
  const ok = await adaptDevice({ device, backend, prepared, sleep: async () => {} });
  assert.equal(ok.ok, true);
});

test("nfc-wire cmd 22/23/24 control and lighting validation", () => {
  assert.deepEqual([...encodeNfcControl("probe")], [0, 0]);
  assert.deepEqual([...encodeNfcControl("probe", {})], [0, 0]);
  assert.deepEqual([...encodeNfcControl("mode", "passthrough")], [1, 1]);
  assert.deepEqual([...encodeNfcControl("pollPref", "typea")], [2, 2]);
  assert.deepEqual([...encodeNfcControl("studioScan", true)], [3, 1]);
  assert.throws(() => encodeNfcControl("probe", 1));
  assert.throws(() => encodeNfcControl("mode", "invalid"));
  assert.throws(() => encodeNfcControl("pollPref", "nfc-b"));
  assert.throws(() => encodeNfcControl("studioScan", 1));

  const req = {
    color: "#7CE3C6",
    brightness: 0,
    flashOnTap: false,
    idleMode: "solid",
    sleepMinutes: 30,
  };
  assert.equal(validateNfcLightRequest(req).color, "#7ce3c6");
  const encoded = encodeNfcLight(req);
  assert.deepEqual([...encoded], [1, 0, 1, 0, 30, 0x7c, 0xe3, 0xc6]);
  const decoded = decodeNfcLight(Buffer.concat([encoded, Buffer.from([3, 1])]));
  assert.deepEqual(decoded, {
    supported: true,
    color: "#7ce3c6",
    brightness: 0,
    flashOnTap: false,
    idleMode: "solid",
    sleepMinutes: 30,
    state: "tap_flash",
    dirty: true,
    saved: false,
  });

  // Invalid lighting inputs
  assert.throws(() => encodeNfcLight({ ...req, brightness: -1 }));
  assert.throws(() => encodeNfcLight({ ...req, brightness: 101 }));
  assert.throws(() => encodeNfcLight({ ...req, brightness: 50.5 }));
  assert.throws(() => encodeNfcLight({ ...req, sleepMinutes: 7 }));
  assert.throws(() => encodeNfcLight({ ...req, sleepMinutes: 0 }));
  assert.throws(() => encodeNfcLight({ ...req, idleMode: "rainbow" }));
  assert.throws(() => encodeNfcLight({ ...req, color: "7ce3c6" }));
  assert.throws(() => encodeNfcLight({ ...req, flashOnTap: 1 }));

  // Invalid cmd 23 payload
  const badLight = Buffer.concat([encoded, Buffer.from([0, 0])]);
  badLight[4] = 2; // sleepMinutes must be in {1,3,5,10,30}
  assert.throws(() => decodeNfcLight(badLight));
});

test("Device + Simulator supports all 8 nfc-* actions, readback check, busy save, and legacy downgrade", async () => {
  const d = new Device();
  try {
    const conn = await d.connect("SIMULATOR");
    assert.equal(conn.info.nfc, 1);

    const init = await d.action("nfc-status");
    assert.equal(init.supported, true);
    assert.equal(init.module, "ready");
    assert.equal(init.mode, "aime");
    assert.equal(init.pollPref, "auto");
    assert.equal(init.studioScan, false);

    assert.equal((await d.action("nfc-poll-pref", { pollPref: "felica" })).pollPref, "felica");
    assert.equal((await d.action("nfc-scan", { enabled: true })).studioScan, true);
    assert.equal((await d.action("nfc-mode", { mode: "passthrough" })).mode, "passthrough");
    // Entering passthrough clears studioScan
    assert.equal((await d.action("nfc-status")).studioScan, false);
    // studioScan rejected while in passthrough
    await assert.rejects(d.action("nfc-scan", { enabled: true }), /模式不支持|未就绪/);
    // Probe exits passthrough back to aime (both omitted and {} args)
    assert.equal((await d.action("nfc-probe")).mode, "aime");
    assert.equal((await d.action("nfc-mode", { mode: "passthrough" })).mode, "passthrough");
    assert.equal((await d.action("nfc-probe", {})).mode, "aime");

    // Lighting get / apply / save
    const light0 = await d.action("nfc-light-get");
    assert.deepEqual(light0, {
      supported: true,
      ...defaultNfcLightConfig(),
      state: "idle",
      dirty: false,
      saved: true,
    });
    const applied = await d.action("nfc-light-apply", {
      color: "#FF8FB8",
      brightness: 80,
      flashOnTap: false,
      idleMode: "gradient",
      sleepMinutes: 10,
    });
    assert.equal(applied.color, "#ff8fb8");
    assert.equal(applied.dirty, true);
    assert.equal(applied.saved, false);

    // Busy maintenance during nfc-light-save does not throw
    d.transport.refuseMaintenance = true;
    const deferred = await d.action("nfc-light-save");
    assert.equal(deferred.saved, false);
    assert.equal(deferred.dirty, true);
    d.transport.refuseMaintenance = false;

    const saved = await d.action("nfc-light-save");
    assert.equal(saved.saved, true);
    assert.equal(saved.dirty, false);

    // Readback mismatch on nfc-light-apply throws
    const origReq = d.request.bind(d);
    d.request = async (cmd, data) => {
      const res = await origReq(cmd, data);
      if (cmd === 23) {
        const tampered = Buffer.from(res);
        tampered[3] = 1;
        return tampered;
      }
      return res;
    };
    await assert.rejects(
      d.action("nfc-light-apply", {
        color: "#123456",
        brightness: 50,
        flashOnTap: true,
        idleMode: "solid",
        sleepMinutes: 5,
      }),
      /读回不一致/,
    );
    d.request = origReq;

    // Legacy firmware fallback when status === 1 even if info.nfc was set
    d.transport.legacyNfc = true;
    for (const [act, arg] of [
      ["nfc-status"],
      ["nfc-probe"],
      ["nfc-mode", { mode: "aime" }],
      ["nfc-poll-pref", { pollPref: "auto" }],
      ["nfc-scan", { enabled: false }],
    ]) {
      assert.deepEqual(await d.action(act, arg), unsupportedNfcStatus());
    }
    for (const [act, arg] of [
      ["nfc-light-get"],
      ["nfc-light-apply", defaultNfcLightConfig()],
      ["nfc-light-save"],
    ]) {
      assert.deepEqual(await d.action(act, arg), unsupportedNfcLight());
    }
  } finally {
    await d.disconnect();
  }

  // Legacy firmware fallback when info.nfc is absent
  const legacy = new Device();
  legacy.info = { product: "Curva RP2040-Zero", protocol: 1, schema: 1 };
  assert.deepEqual(await legacy.action("nfc-status"), unsupportedNfcStatus());
  assert.deepEqual(await legacy.action("nfc-probe"), unsupportedNfcStatus());
  assert.deepEqual(await legacy.action("nfc-light-get"), unsupportedNfcLight());
});

test("MockHost supports all 8 nfc-* actions, hint('nfc-tap'/'nfc-module'), and com-* nfcReady/nfc", async () => {
  const host = MockHost.create({
    backend: "curva",
    emit: () => {},
    timers: quietTimers,
  });
  const conn = await host.handle("connect", ["MOCK1"]);
  assert.equal(conn.info.nfc, 1);

  assert.equal((await host.handle("action", ["nfc-status"])).module, "ready");
  assert.equal((await host.handle("action", ["nfc-scan", { enabled: true }])).studioScan, true);

  // Simulate tapping cards via hint("nfc-tap", ...)
  host.hint("nfc-tap", {
    type: "tunion",
    id: "3105000012345678901",
    hasBalance: true,
    balance: 1250,
    currency: "CNY",
  });
  let st = await host.handle("action", ["nfc-status"]);
  assert.equal(st.eventSeq, 1);
  assert.equal(st.cardPresent, true);
  assert.deepEqual(st.card, {
    type: "tunion",
    id: "3105000012345678901",
    hasBalance: true,
    balance: 1250,
    currency: "CNY",
  });

  // Remove card keeps last snapshot
  host.hint("nfc-tap", null);
  st = await host.handle("action", ["nfc-status"]);
  assert.equal(st.cardPresent, false);
  assert.equal(st.card.id, "3105000012345678901");

  // COM current / preview / apply when nfc module is ready
  const comCur = await host.handle("com-current", []);
  assert.equal(comCur.nfcReady, true);
  assert.equal(comCur.current.nfc, "COM37");
  const preview = await host.handle("com-preview", []);
  assert.equal(preview.plan.nfc, "COM1");
  assert.ok(preview.plan.changes.some((c) => c.kind === "nfc" && c.to === "COM1"));
  const appliedCom = await host.handle("com-apply", [preview.token]);
  assert.equal(appliedCom.ok, true);
  assert.equal((await host.handle("com-current", [])).current.nfc, "COM1");

  // Simulate module absent via hint("nfc-module", "absent")
  host.hint("nfc-module", "absent");
  st = await host.handle("action", ["nfc-status"]);
  assert.equal(st.module, "absent");
  assert.equal(st.studioScan, false);
  await assert.rejects(host.handle("action", ["nfc-scan", { enabled: true }]));

  const comAbsent = await host.handle("com-current", []);
  assert.equal(comAbsent.nfcReady, false);
  assert.equal(comAbsent.current.nfc, null);
  const previewAbsent = await host.handle("com-preview", []);
  assert.equal(previewAbsent.plan.nfc, null);

  // NFC light defaults, apply & save
  const l0 = await host.handle("action", ["nfc-light-get"]);
  assert.equal(l0.color, "#7ce3c6");
  assert.equal(l0.brightness, 65);
  assert.equal(l0.idleMode, "breathe");
  assert.equal(l0.sleepMinutes, 5);
  const l1 = await host.handle("action", [
    "nfc-light-apply",
    {
      color: "#ABCDEF",
      brightness: 100,
      flashOnTap: true,
      idleMode: "sleep",
      sleepMinutes: 1,
    },
  ]);
  assert.equal(l1.color, "#abcdef");
  assert.equal(l1.dirty, true);
  assert.equal(l1.saved, false);
  const l2 = await host.handle("action", ["nfc-light-save"]);
  assert.equal(l2.saved, true);
  assert.equal(l2.dirty, false);
});

test("MockHost isolates NFC state per board serial and voids COM tickets across devices", async () => {
  const host = MockHost.create({
    backend: "curva",
    scenario: "dual-1p-2p",
    emit: () => {},
    timers: quietTimers,
  });
  await host.handle("connect", ["MOCK1"]);
  host.hint("nfc-tap", { type: "aic", id: "012E4CD8B1A3F097" });
  assert.equal((await host.handle("action", ["nfc-status"])).cardPresent, true);
  const stale = await host.handle("com-preview", []);

  // Switching to the 2P board: no leaked card, and the 1P ticket is void.
  await host.handle("connect", ["MOCK3"]);
  const other = await host.handle("action", ["nfc-status"]);
  assert.equal(other.card, null);
  assert.equal(other.cardPresent, false);
  assert.equal(other.eventSeq, 0);
  await assert.rejects(host.handle("com-apply", [stale.token]), /过期|变化/);

  // A reader plan is refused once the module goes absent after preview.
  const preview = await host.handle("com-preview", []);
  assert.equal(preview.plan.nfc, "COM2");
  host.hint("nfc-module", "absent");
  await assert.rejects(host.handle("com-apply", [preview.token]), /变化/);

  // Back on 1P the original card snapshot is still there.
  await host.handle("connect", ["MOCK1"]);
  assert.equal((await host.handle("action", ["nfc-status"])).card.id, "012E4CD8B1A3F097");
  await host.handle("disconnect", []);
  host.dispose();
});

test("com-ports.cjs handles 4-CDC boards (MI_09) conditionally without 3-port hard limit", async () => {
  for (const role of [1, 2]) {
    const pid = role === 1 ? "52A5" : "52A6";
    const info = { serial: "E6614C311B774631", bootRole: role, nfc: 1 };
    const inv = {
      ports: [
        ["00", "COM20", false],
        ["02", "COM35", false],
        ["04", "COM36", false],
        ["09", "COM37", false],
      ].map(([mi, port, disabled]) => ({
        parent: `USB\\VID_AFF1&PID_${pid}\\${info.serial}`,
        id: `USB\\VID_AFF1&PID_${pid}&MI_${mi}\\TEST`,
        port,
        present: true,
        disabled,
      })),
    };

    // Ready + MI_09 present & enabled => nfcReady: true, includeNfc: true
    assert.deepEqual(
      currentPorts(inv, info, "COM35", { fwNfcReady: true }),
      { touch: "COM20", management: "COM35", lighting: "COM36", nfc: "COM37" },
    );
    // Firmware module absent => nfc: null even though 4 CDC ports exist
    assert.deepEqual(
      currentPorts(inv, info, "COM35", { fwNfcReady: false }),
      { touch: "COM20", management: "COM35", lighting: "COM36", nfc: null },
    );
    // MI_09 disabled => nfc: null (does not throw!)
    const invDisabledNfc = structuredClone(inv);
    invDisabledNfc.ports[3].disabled = true;
    assert.deepEqual(
      currentPorts(invDisabledNfc, info, "COM35", { fwNfcReady: true }),
      { touch: "COM20", management: "COM35", lighting: "COM36", nfc: null },
    );

    // prepareDevice + adaptDevice
    let fwNfcModule = "ready";
    const capturedRequests = [];
    const device = {
      transport: { path: "COM35" },
      info,
      sim: false,
      action: async (name) => {
        if (name === "read") return { role };
        if (name === "nfc-status") return { supported: true, module: fwNfcModule };
        throw Error("unexpected action " + name);
      },
      request: async () => Buffer.alloc(164),
      disconnect: async () => {},
      ports: async () => [{ path: "COM35" }],
      connect: async () => ({ info }),
    };
    const backend = {
      inventory: async () => inv,
      plan: async (req) => {
        capturedRequests.push(req);
        return {
          role,
          touch: role === 1 ? "COM3" : "COM4",
          lighting: role === 1 ? "COM21" : "COM22",
          management: "COM35",
          nfc: req.includeNfc ? (role === 1 ? "COM1" : "COM2") : null,
          needsAdmin: false,
          changes: [],
        };
      },
      apply: async () => {
        throw Error("should not elevate");
      },
    };

    const prepared = await prepareDevice({ device, backend });
    assert.equal(prepared.nfcReady, true);
    assert.equal(prepared.request.includeNfc, true);
    assert.equal(prepared.plan.nfc, role === 1 ? "COM1" : "COM2");

    // If NFC module disappears between preview and apply, adaptDevice refuses
    fwNfcModule = "absent";
    await assert.rejects(
      adaptDevice({ device, backend, prepared, sleep: async () => {} }),
      /读卡器状态已变化/,
    );
  }
});

test("package-release.mjs bundles all card images into app/cards/", () => {
  const pkgScript = fs.readFileSync(
    path.join(__dirname, "../scripts/package-release.mjs"),
    "utf8",
  );
  for (const card of ["suica.jpg", "aic.jpg", "aime.jpg", "tunion.jpg"]) {
    assert.ok(
      fs.existsSync(path.join(__dirname, "../desktop/src/cards", card)),
      `missing card asset ${card}`,
    );
    assert.ok(
      pkgScript.includes(card),
      `package-release.mjs must bundle ${card}`,
    );
  }
});
