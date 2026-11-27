// Multi-controller guidance (ARCDECK_ROUNDTABLE_HANDOFF.md §6.4):
//  - duplicate-role detection (two boards both 1P / both 2P) and the
//    "tap a key to pick, switch it to 2P" wizard;
//  - DIY loose-part pairing when PRIME Touch boards cannot be matched to a
//    Prime-Keys RP2040 through a private on-board USB hub.
// Pure logic: all device access goes through the Transport `api` argument.
(function (root) {
  "use strict";
  const online = (board) => !board.offline && !!board.path;
  function roleConflicts(inventory) {
    const groups = [];
    for (const role of [1, 2]) {
      const boards = (inventory?.boards || []).filter(
        (b) => online(b) && b.role === role,
      );
      if (boards.length >= 2) groups.push({ role, boards });
    }
    return groups;
  }
  // Auto-pairing only happens when a hub holds exactly one PRIME Touch and
  // exactly one Prime-Keys board and no full Curva (mirrors io/core.cpp rule).
  function hubPairable(inventory, hub) {
    if (!hub) return false;
    const primes = (inventory.primes || []).filter((p) => p.hub === hub && p.mode !== "bootloader"),
      boards = (inventory.boards || []).filter((b) => online(b) && b.hub === hub);
    return (
      primes.length === 1 &&
      boards.filter((b) => b.declaresPrime && (b.psocLink === 0 || b.psocLink === undefined)).length === 1 &&
      !boards.some((b) => !b.declaresPrime)
    );
  }
  function pairingGuide(inventory) {
    const keys = (inventory?.boards || []).filter(
      (b) => online(b) && b.declaresPrime,
    );
    const unpaired = keys.filter(
      (b) => b.pairNeeded ?? (!(b.pinned && b.primePort) && !hubPairable(inventory, b.hub)),
    );
    const primes = (inventory?.primes || []).filter((p) => p.mode !== "bootloader");
    if (!unpaired.length || !primes.length)
      return { needed: false, keys: unpaired, primes };
    const sharedHub = primes.some(
      (p) => p.hub && primes.filter((q) => q.hub === p.hub).length > 1,
    );
    return {
      needed: true,
      keys: unpaired,
      primes,
      reason: sharedHub
        ? "多块 PRIME 触摸板插在同一个 USB Hub 下，无法凭位置自动区分 1P / 2P"
        : "PRIME 触摸板与 Prime Keys 不在同一块内置 Hub 下，需要手动确认归属",
    };
  }
  const sleep = (timers, ms) =>
    new Promise((resolve) => timers.setTimeout(resolve, ms));
  // Connects to each candidate in turn and returns the first whose buttons are
  // pressed within `listenMs` ("拍一下目标手台按键").
  async function identifyBoard(api, candidates, options = {}) {
    const timers = options.timers || root,
      listenMs = options.listenMs ?? 4000,
      rounds = options.rounds ?? 2;
    for (let round = 0; round < rounds; round++)
      for (const board of candidates) {
        if (options.cancelled?.()) return null;
        options.onProbe?.(board);
        let hit = false;
        const off = api.on("snapshot", (s) => {
          if (s?.buttons) hit = true;
        });
        try {
          await api.call("connect", board.path);
          for (let t = 0; t < listenMs && !hit; t += 100) {
            if (options.cancelled?.()) break;
            await sleep(timers, 100);
          }
        } finally {
          off();
          await api.call("disconnect").catch(() => {});
        }
        if (hit) return board;
      }
    return null;
  }
  // Writes role → saves → waits for re-enumeration with the new role → moves
  // a pinned p<from>.ini binding to p<to>.ini.
  async function switchRole(api, board, role, options = {}) {
    const timers = options.timers || root,
      state = options.onState || (() => {});
    if (![1, 2].includes(role) || role === board.role)
      throw Error("目标角色无效");
    state({ step: "write", board });
    const connection = await api.call("connect", board.path);
    let restarted = false;
    try {
      const info = connection?.info;
      if (
        board.serial &&
        info?.serial &&
        info.serial.toUpperCase() !== board.serial.toUpperCase()
      )
        throw Error("连接的手台与所选序列号不一致，请刷新后重试");
      const config = await api.call("action", "read");
      const actual = await api.call("action", "apply", { ...config, role });
      if (actual?.role !== role) throw Error("角色写入读回不一致");
      await api.call("action", "save");
      if (api.capabilities?.roleRestart)
        restarted = (await api.call("action", "restart")) === true;
    } finally {
      await api.call("disconnect").catch(() => {});
    }
    state({ step: "replug", board });
    const waitMs = options.waitMs ?? (restarted ? 10000 : 60000);
    let found = null;
    for (let t = 0; t < waitMs && !found; t += 1000) {
      if (options.cancelled?.()) throw Error("已取消；设备已保存为 " + role + "P，重新插拔后生效");
      await sleep(timers, 1000);
      const inventory = await api.call("inventory").catch(() => null);
      found =
        inventory?.boards?.find(
          (b) => online(b) && b.serial === board.serial && b.role === role,
        ) || null;
    }
    if (!found)
      throw Error(
        `已保存为 ${role}P，但 ${Math.round(waitMs / 1000)} 秒内未检测到它以 ${role}P 重新出现；请重新插拔该手台`,
      );
    state({ step: "migrate", board: found });
    const migrated = await api.call("migrate-binding", {
      serial: board.serial,
      from: board.role,
      to: role,
    });
    state({ step: "done", board: found, migrated });
    return { board: found, migrated };
  }
  const api = {
    roleConflicts,
    hubPairable,
    pairingGuide,
    identifyBoard,
    switchRole,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.ArcDeckDeck = api;
})(typeof window === "undefined" ? globalThis : window);
