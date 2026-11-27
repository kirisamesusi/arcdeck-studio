"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const {
  Discovery,
  model,
  parseBinding,
  parseInventory,
  psocOnline,
} = require("../desktop/src/discovery.cjs");

const first = "0123456789ABCDEF",
  second = "1111111111111111";
const hub = "PCIROOT(0)#USBROOT(0)#USB(1)",
  location = `${hub}#USB(2)`;
const legacy = `R\t1\t${first}\t0\tCOM15\t${hub}#USB(1)\t${hub}\t1\t-1\n`;
const prime = `P\tCOM18\t${location}\t${hub}\n`;
const marked = legacy.replace("\t0\t", "\t1\t");

test("旧 Curva 不会因同一 Hub 或恰好一个 PRIME 而切换", () => {
  const result = model(parseInventory(legacy + prime), [null, null]);
  assert.equal(result.boards[0].backend, "psoc");
  assert.equal(result.boards[0].selected, true);
  assert.equal(result.boards[0].primePort, "");
});

test("型号与连接分开：声明 Prime 的板只在明确绑定后接受指定 USB 位置", () => {
  let result = model(parseInventory(marked + prime), [null, null]);
  assert.equal(result.boards[0].backend, "prime");
  assert.equal(result.boards[0].pairNeeded, true);
  const binding = parseBinding(`serial=${first}\nprime=${location}\n`);
  result = model(parseInventory(marked + prime.replace("COM18", "COM36")), [
    binding,
    null,
  ]);
  assert.equal(result.boards[0].primePort, "COM36");
  result = model(parseInventory(marked + prime.replace("#USB(2)", "#USB(3)")), [
    binding,
    null,
  ]);
  assert.equal(result.boards[0].backend, "prime");
  assert.equal(result.boards[0].primePort, "");
  result = model(parseInventory(prime + `S\t1\t${first}\t2\n`), [
    binding,
    null,
  ]);
  assert.equal(result.boards[0].offline, true);
  assert.equal(result.boards[0].live, 2);
  assert.equal(result.boards[0].primePort, "COM18");
});

test("同角色有歧义时不自动选择，手动序列号可以锁定；重复 CDC 位置不猜测", () => {
  const other = legacy.replace(first, second).replace("COM15", "COM22");
  const inventory = parseInventory(
    legacy + other + prime + prime.replace("COM18", "COM99"),
  );
  assert.ok(
    model(inventory, [null, null]).boards.every((board) => !board.selected),
  );
  assert.ok(
    model(inventory, [{ invalid: true }, null]).boards.every(
      (board) => !board.selected,
    ),
  );
  const [board, unselected] = model(inventory, [
    { serial: first, prime: location },
    null,
  ]).boards;
  assert.equal(board.selected, true);
  assert.equal(board.pairNeeded, true);
  assert.equal(board.primePort, "");
  assert.equal(unselected.selected, false);
});

test("PSoC 有效帧和年龄决定状态，能力字段不等于在线", () => {
  assert.equal(psocOnline({ psocLink: 1 }, 0), false);
  assert.equal(psocOnline({ frames: 0, age: 0 }, 0), false);
  assert.equal(psocOnline({ frames: 1, age: 95 }, 5), true);
  assert.equal(psocOnline({ frames: 1, age: 95 }, 6), false);
});

test("两角色的 PRIME 位置冲突时，只封锁触摸端点", () => {
  const other = marked.replace(first, second).replace("COM15", "COM22");
  const inventory = parseInventory(
    marked + other.replace("R\t1\t", "R\t2\t") + prime,
  );
  const { boards } = model(inventory, [
    { serial: first, prime: location },
    { serial: second, prime: location },
  ]);
  assert.equal(boards.length, 2);
  assert.ok(
    boards.every(
      (board) => board.selected && board.pairNeeded && !board.primePort,
    ),
  );
});

test("普通发现只有只读扫描与配置读取；手动绑定对过期候选与跨角色抢占失败关闭", async (t) => {
  const directory = await fs.mkdtemp(
    path.join(os.tmpdir(), "arcdeck-binding-test-"),
  );
  t.after(async () => {
    for (const role of [1, 2])
      await fs.rm(path.join(directory, `p${role}.ini`), { force: true });
    await fs.rmdir(directory);
  });
  let stdout = legacy + prime;
  const service = new Discovery({
    helper: "readonly-scan",
    directory,
    scan: async (helper, args) => {
      assert.equal(helper, "readonly-scan");
      assert.deepEqual(args, []);
      return { stdout };
    },
  });
  const board = (await service.inventory()).boards[0];
  assert.deepEqual(await fs.readdir(directory), []);
  await service.bind(board, location);
  assert.equal((await service.inventory()).boards[0].primePort, "COM18");
  assert.equal(
    await fs.readFile(path.join(directory, "p1.ini"), "utf8"),
    `serial=${first}\nprime=${location}\n`,
  );
  await service.bind(board, "auto");
  assert.deepEqual(await fs.readdir(directory), []);
  await fs.writeFile(
    path.join(directory, "p2.ini"),
    `serial=${second}\nprime=${location}\n`,
  );
  await assert.rejects(service.bind(board, location), /另一位玩家/);
  stdout = legacy + prime.replace("#USB(2)", "#USB(9)");
  await assert.rejects(service.bind(board, location), /位置已变化/);
  stdout = legacy.replace("-1", "0") + prime;
  await assert.rejects(service.bind(board, location), /正在运行/);
});
