// Multi-controller guidance (ARCDECK_ROUNDTABLE_HANDOFF.md §6.4):
//  - duplicate-role detection (two boards both 1P / both 2P) and the
//    "tap a key to pick, switch it to 2P" wizard (refuses a target role that
//    is already taken before writing anything);
//  - DIY loose-part pairing when PRIME Touch boards cannot be matched to a
//    Prime-Keys RP2040 through a private on-board USB hub ("拍键" picks the
//    Keys board, "摸一下触摸板" picks its PRIME Touch).
// Pure logic: all device access goes through the Transport `api` argument.
(function (root) {
  "use strict";
  const online = (board) => !board.offline && !!board.path;
  // RP2040 serials are hex strings whose case differs between hosts; an empty
  // or missing serial never identifies a board.
  const sameSerial = (a, b) =>
    typeof a === "string" &&
    typeof b === "string" &&
    !!a &&
    !!b &&
    a.toUpperCase() === b.toUpperCase();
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
  // Why moving `board` to `role` would only shift the conflict (or land on a
  // role pinned to another controller). "" when the switch is safe. Uses the
  // inventory alone, so every host gets the check before anything is written.
  function roleSwitchBlocker(inventory, board, role) {
    const boards = inventory?.boards || [];
    const other = (b) => b !== board && !sameSerial(b.serial, board.serial);
    const occupant = boards.find(
      (b) => online(b) && b.role === role && other(b),
    );
    if (occupant)
      return `${role}P 已有手台在线（${occupant.label || occupant.path}）；双打最多两台，改过去只会变成两台 ${role}P。请先拔下多余的手台。`;
    const pinned = boards.find((b) => b.role === role && b.pinned && other(b));
    if (pinned)
      return `${role}P 已绑定到另一台手台（序列号 ${pinned.serial}）；请先在设置页把 ${role}P 恢复自动识别，再切换。`;
    return "";
  }
  // Auto-pairing only happens when a hub holds exactly one PRIME Touch and
  // exactly one Prime-Keys board (psocLink strictly 0) and no other ArcDeck
  // board that could compete for it (mirrors io/core.cpp paired_prime()).
  // Hosts normally report `pairNeeded` directly; this is the fallback.
  function hubPairable(inventory, hub) {
    if (!hub) return false;
    const primes = (inventory.primes || []).filter((p) => p.hub === hub && p.mode !== "bootloader"),
      boards = (inventory.boards || []).filter((b) => online(b) && b.hub === hub);
    const keys = boards.filter((b) => b.declaresPrime && b.psocLink === 0);
    // Any peer that is not a confirmed non-Prime psocLink:0 board blocks it.
    const blocked = boards.some(
      (b) => b !== keys[0] && (b.declaresPrime || b.psocLink !== 0),
    );
    return primes.length === 1 && keys.length === 1 && !blocked;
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
  // Identity of a Keys board in the DIY pairing picker: the RP2040 serial
  // survives role switches and re-enumeration; the path is only a fallback.
  const keysId = (board) => (board ? board.serial || board.path || "" : "");
  // PRIME location "摸板识别" found for the selected Keys board. `touched`
  // maps Keys identity → PRIME location; a touch found before any Keys board
  // was chosen (key "") goes to the next board chosen. Returns a new map.
  function touchPickFor(touched, board) {
    const owner = keysId(board),
      next = new Map(touched);
    if (owner && next.has("")) {
      if (!next.has(owner)) next.set(owner, next.get(""));
      next.delete("");
    }
    return { owner, pick: next.get(owner) || "", touched: next };
  }
  // "游戏触摸来源" value after the picker was rebuilt: the previous choice only
  // while the same Keys board stays selected, then this board's own touch
  // pick, else "auto" — one board's PRIME is never preselected for another.
  function bindingValue({ options, previous, previousOwner, owner, pick }) {
    const has = (value) => options.includes(value);
    const keep = previousOwner === owner && has(previous) ? previous : "auto";
    return pick && keep === "auto" && has(pick) ? pick : keep;
  }
  const sleep = (timers, ms) =>
    new Promise((resolve) => timers.setTimeout(resolve, ms));
  // Listens on each candidate in turn. A candidate that cannot be opened
  // (unplugged, held by the game) is reported through `onError` and skipped,
  // so the remaining candidates are still probed.
  async function probe(api, list, event, hitOf, open, close, options) {
    const timers = options.timers || root,
      listenMs = options.listenMs ?? 4000,
      rounds = options.rounds ?? 2;
    for (let round = 0; round < rounds; round++)
      for (const candidate of list) {
        if (options.cancelled?.()) return null;
        options.onProbe?.(candidate);
        let hit = false;
        const off = api.on(event, (data) => {
          if (hitOf(data)) hit = true;
        });
        try {
          await open(candidate);
          // Frames delivered while opening may be the previous candidate's
          // tail; only what arrives from the opened candidate counts.
          hit = false;
          for (let t = 0; t < listenMs && !hit; t += 100) {
            if (options.cancelled?.()) break;
            await sleep(timers, 100);
          }
        } catch (error) {
          hit = false;
          options.onError?.(candidate, error);
        } finally {
          off();
          await close();
        }
        if (options.cancelled?.()) return null;
        if (hit) return candidate;
      }
    return null;
  }
  // Connects to each candidate in turn and returns the first whose buttons are
  // pressed within `listenMs` ("拍一下目标手台按键").
  function identifyBoard(api, candidates, options = {}) {
    return probe(
      api,
      candidates || [],
      "snapshot",
      (s) => !!s?.buttons,
      (board) => api.call("connect", board.path),
      () => api.call("disconnect").catch(() => {}),
      options,
    );
  }
  // "摸一下触摸板": PRIME Touch boards have no serial number, so loose boards
  // on one hub are told apart by opening each on its own, streaming its
  // levels and returning the first that reports a touched zone.
  function identifyTouch(api, candidates, options = {}) {
    return probe(
      api,
      (candidates || []).filter((p) => p.path && p.mode !== "bootloader"),
      "prime-levels",
      (frame) => Array.isArray(frame?.active) && frame.active.some(Boolean),
      async (prime) => {
        await api.call("connect", prime.path);
        await api.call("prime-stream", true);
      },
      async () => {
        await api.call("prime-stream", false).catch(() => {});
        await api.call("disconnect").catch(() => {});
      },
      options,
    );
  }
  // Checks the target role first (nothing is written when it is taken), then
  // writes role → saves → waits for re-enumeration with the new role → moves
  // a pinned p<from>.ini binding to p<to>.ini.
  async function switchRole(api, board, role, options = {}) {
    const timers = options.timers || root,
      state = options.onState || (() => {});
    if (![1, 2].includes(role) || role === board.role)
      throw Error("目标角色无效");
    // The serial is the only identity that survives re-enumeration.
    if (typeof board.serial !== "string" || !board.serial)
      throw Error("所选手台没有序列号，无法确认切换后的身份");
    // Closing the wizard before apply/save must never reach the flash.
    const checkCancelled = () => {
      if (options.cancelled?.()) throw Error("已取消角色切换");
    };
    checkCancelled();
    state({ step: "check", board });
    const fresh = await api.call("inventory");
    checkCancelled();
    const now = (fresh?.boards || []).find(
      (b) => online(b) && sameSerial(b.serial, board.serial),
    );
    if (!now || now.role !== board.role || now.path !== board.path)
      throw Error("所选手台已变化，请刷新后重试");
    const blocker = roleSwitchBlocker(fresh, board, role);
    if (blocker) throw Error(blocker);
    // Hosts that can see p1.ini / p2.ini and game sessions re-check natively.
    if (api.capabilities?.rolePreflight) {
      await api.call("migrate-binding", {
        serial: board.serial,
        from: board.role,
        to: role,
        check: true,
      });
      checkCancelled();
    }
    state({ step: "write", board });
    const connection = await api.call("connect", board.path);
    let restarted = false;
    try {
      checkCancelled();
      const info = connection?.info;
      if (!sameSerial(info?.serial, board.serial))
        throw Error("连接的手台与所选序列号不一致，请刷新后重试");
      const config = await api.call("action", "read");
      checkCancelled();
      const actual = await api.call("action", "apply", { ...config, role });
      if (actual?.role !== role) throw Error("角色写入读回不一致");
      await api.call("action", "save");
      if (api.capabilities?.roleRestart) {
        try {
          restarted = (await api.call("action", "restart")) === true;
        } catch {
          // RP2040 may reboot and drop CDC before sending the restart ack;
          // save already succeeded, so still wait for re-enumeration & migrate.
          restarted = false;
        }
      }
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
          (b) => online(b) && sameSerial(b.serial, board.serial) && b.role === role,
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
    roleSwitchBlocker,
    hubPairable,
    pairingGuide,
    keysId,
    touchPickFor,
    bindingValue,
    identifyBoard,
    identifyTouch,
    switchRole,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.ArcDeckDeck = api;
})(typeof window === "undefined" ? globalThis : window);
