"use strict";
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const fs = require("node:fs/promises");
const path = require("node:path");
const { randomUUID } = require("node:crypto");

const serialPattern = /^[0-9A-F]{16}$/;
const locationPattern = /^[A-Z0-9#()_]{1,511}$/;
const comPattern = /^COM[0-9]+$/;

function parseInventory(raw) {
  const boards = [],
    primes = [],
    status = [];
  for (const line of raw.split(/\r?\n/)) {
    const fields = line.split("\t");
    if (fields[0] === "R" && fields.length === 9) {
      const [, role, serial, marker, management, location, hub, hid, live] =
        fields;
      if (
        !/^[12]$/.test(role) ||
        !serialPattern.test(serial) ||
        (management && !comPattern.test(management))
      )
        continue;
      boards.push({
        role: Number(role),
        serial,
        declaresPrime: marker === "1",
        path: management,
        location,
        hub,
        hid: hid === "1",
        live: /^(-1|[0-3])$/.test(live) ? Number(live) : -1,
      });
    }
    if (fields[0] === "P" && fields.length === 4) {
      const [, port, location, hub] = fields;
      if (comPattern.test(port) && locationPattern.test(location))
        primes.push({ port, location, hub });
    }
    if (fields[0] === "S" && fields.length === 4) {
      const [, role, serial, live] = fields;
      if (
        /^[12]$/.test(role) &&
        serialPattern.test(serial) &&
        /^(-1|[0-3])$/.test(live)
      )
        status.push({ role: Number(role), serial, live: Number(live) });
    }
  }
  return { boards, primes, status };
}

function parseBinding(raw) {
  const match = /^serial=([0-9A-F]{16})\nprime=([A-Z0-9#()_]{0,511})\n$/.exec(
    raw,
  );
  return match && match[0] === raw
    ? { serial: match[1], prime: match[2] }
    : { invalid: true };
}

function model(inventory, bindings) {
  const known = [...inventory.boards];
  for (let index = 0; index < bindings.length; index++) {
    const binding = bindings[index];
    if (
      !binding?.serial ||
      known.some(
        (board) => board.role === index + 1 && board.serial === binding.serial,
      )
    )
      continue;
    const status = inventory.status?.find(
      (entry) => entry.role === index + 1 && entry.serial === binding.serial,
    );
    known.push({
      role: index + 1,
      serial: binding.serial,
      offline: true,
      path: "",
      live: status?.live ?? -1,
    });
  }
  const boards = known.map((board) => {
    const binding = bindings[board.role - 1];
    const roleBoards = inventory.boards.filter(
      (entry) => entry.role === board.role,
    );
    const pinned = binding?.serial === board.serial;
    const prime = pinned && binding.prime ? binding.prime : "";
    const matches = prime
      ? inventory.primes.filter((entry) => entry.location === prime)
      : [];
    const conflict = !!(prime && bindings[2 - board.role]?.prime === prime);
    return {
      ...board,
      pinned,
      backend: board.declaresPrime || prime ? "prime" : "psoc",
      selected:
        !board.offline &&
        (binding
          ? pinned &&
            roleBoards.filter((entry) => entry.serial === board.serial)
              .length === 1
          : roleBoards.length === 1),
      primePort: !conflict && matches.length === 1 ? matches[0].port : "",
      pairNeeded:
        (board.declaresPrime || prime) &&
        (!prime || matches.length > 1 || conflict),
      primeLocation: prime,
    };
  });
  return { ...inventory, boards };
}

function psocOnline(snapshot, elapsed) {
  return (
    !!snapshot &&
    snapshot.frames > 0 &&
    snapshot.age + Math.max(0, elapsed) <= 100
  );
}

class Discovery {
  // `files`: node:fs/promises-like store for p1.ini / p2.ini (tests pass an
  // in-memory one so they also run where the temp directory is read-only).
  constructor({ helper, directory, scan = promisify(execFile), files = fs }) {
    this.helper = helper;
    this.directory = directory;
    this.scan = scan;
    this.fs = files;
  }
  bindingPath(role) {
    return path.join(this.directory, `p${role}.ini`);
  }
  async bindings() {
    return Promise.all(
      [1, 2].map(async (role) => {
        try {
          return parseBinding(
            await this.fs.readFile(this.bindingPath(role), "utf8"),
          );
        } catch (error) {
          return error.code === "ENOENT" ? null : { invalid: true };
        }
      }),
    );
  }
  async inventory() {
    const [result, bindings] = await Promise.all([
      this.scan(this.helper, [], {
        windowsHide: true,
        timeout: 4000,
        maxBuffer: 256 * 1024,
      }),
      this.bindings(),
    ]);
    return model(parseInventory(result.stdout), bindings);
  }
  async verifyBinding(board, target) {
    if (
      !board ||
      ![1, 2].includes(board.role) ||
      !serialPattern.test(board.serial) ||
      !comPattern.test(board.path || "") ||
      typeof target !== "string" ||
      (target !== "auto" && target !== "psoc" && !locationPattern.test(target))
    )
      throw Error("无效的 ArcDeck 绑定");
    const inventory = await this.inventory();
    const matches = inventory.boards.filter(
      (entry) => entry.role === board.role && entry.serial === board.serial,
    );
    if (
      matches.length !== 1 ||
      matches[0].path !== board.path ||
      matches[0].location !== board.location
    )
      throw Error("RP2040 已变化或序列号重复，请刷新后重试");
    if (
      inventory.boards.some(
        (entry) => entry.role === board.role && entry.live >= 0,
      )
    )
      throw Error("该玩家的 ArcDeck IO 正在运行，请先退出游戏");
    if (target === "psoc" && (matches[0].declaresPrime || board.declaresPrime))
      throw Error("此按键板声明使用 PRIME，不能改为 PSoC");
    const candidates = inventory.primes.filter(
      (entry) => entry.location === target,
    );
    if (target !== "auto" && target !== "psoc") {
      if (candidates.length !== 1)
        throw Error("PRIME USB 位置已变化或不唯一，请刷新后重试");
      const bindings = await this.bindings();
      if (bindings[2 - board.role]?.prime === target)
        throw Error("此 PRIME 已绑定到另一位玩家");
    }
    return candidates[0];
  }
  async writeBinding(role, serial, prime) {
    const file = this.bindingPath(role);
    await this.fs.mkdir(this.directory, { recursive: true });
    const tmp = `${file}.${randomUUID()}.tmp`;
    try {
      await this.fs.writeFile(tmp, `serial=${serial}\nprime=${prime}\n`, {
        flag: "wx",
      });
      await this.fs.rename(tmp, file);
    } finally {
      await this.fs.rm(tmp, { force: true });
    }
  }
  async bind(board, target) {
    await this.verifyBinding(board, target);
    if (target === "auto") {
      await this.fs.rm(this.bindingPath(board.role), { force: true });
      return;
    }
    await this.writeBinding(
      board.role,
      board.serial,
      target === "psoc" ? "" : target,
    );
  }
  // A p<to>.ini that already exists may only be the very same pin (same
  // serial and same PRIME location); anything else belongs to another board
  // or touch panel and must never be overwritten silently.
  static migrationConflict(source, target, serial, pinned) {
    return !!(
      target &&
      (target.invalid ||
        target.serial !== serial ||
        (pinned && target.prime !== source.prime))
    );
  }
  static validMigration(serial, from, to) {
    return (
      serialPattern.test(serial || "") &&
      [1, 2].includes(from) &&
      [1, 2].includes(to) &&
      from !== to
    );
  }
  // Dual-1P wizard preflight (io/studio_backend.cpp migrate, check=true): run
  // before any role is written. Read-only — never touches p1.ini / p2.ini.
  async checkMigration(serial, from, to) {
    if (!Discovery.validMigration(serial, from, to))
      throw Error("无效的角色迁移");
    const inventory = await this.inventory();
    const online = inventory.boards.filter((board) => !board.offline);
    const same = online.filter((board) => board.serial === serial);
    if (
      same.length !== 1 ||
      same[0].role !== from ||
      !comPattern.test(same[0].path || "")
    )
      throw Error("所选手台已变化，请刷新后重试");
    const slot = `${to}P`;
    if (online.some((board) => board.role === to && board.serial !== serial))
      throw Error(`${slot} 已有其他手台在线；双打最多两台，请先拔下多余的手台`);
    if (
      online.some(
        (board) => (board.role === from || board.role === to) && board.live >= 0,
      )
    )
      throw Error("请退出游戏后迁移绑定");
    const bindings = await this.bindings();
    const source = bindings[from - 1],
      target = bindings[to - 1];
    const pinned = !!source && !source.invalid && source.serial === serial;
    if (Discovery.migrationConflict(source, target, serial, pinned))
      throw Error(
        `${slot} 已绑定其他手台或触摸板，请先在设置页恢复 ${slot} 自动识别`,
      );
    return { ok: true, migrate: pinned };
  }
  // After the dual-1P wizard moved a board to another role, carry its pinned
  // binding (if any) from p<from>.ini to p<to>.ini. Never overwrites a
  // different board or PRIME already pinned to the target role; an identical
  // pin on the target only drops the stale source file
  // (io/studio_backend.cpp:554-558).
  async migrateRole(serial, from, to) {
    if (!Discovery.validMigration(serial, from, to))
      throw Error("无效的角色迁移");
    const bindings = await this.bindings();
    const source = bindings[from - 1],
      target = bindings[to - 1];
    if (!source || source.invalid || source.serial !== serial) return false;
    if (Discovery.migrationConflict(source, target, serial, true))
      throw Error(
        `${to}P 已绑定其他手台或触摸板，请先在设置页恢复 ${to}P 自动识别`,
      );
    if (!target) await this.writeBinding(to, serial, source.prime);
    await this.fs.rm(this.bindingPath(from), { force: true });
    return true;
  }
}

module.exports = { Discovery, parseInventory, parseBinding, model, psocOnline };
