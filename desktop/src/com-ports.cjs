"use strict";
const { execFile } = require("node:child_process");
const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");

class ComPorts {
  constructor(helper, backups) {
    this.helper = helper;
    this.backups = backups;
  }
  async run(args, input, timeout = 30000) {
    return new Promise((resolve, reject) => {
      const child = execFile(
        this.helper,
        args,
        {
          encoding: "utf8",
          windowsHide: true,
          maxBuffer: 8 * 1024 * 1024,
          timeout,
        },
        (error, stdout, stderr) => {
          if (error && !stdout.trim())
            return reject(
              Error(
                "Windows COM 工具未完成：" + (stderr.trim() || error.message),
              ),
            );
          if (!error && !stdout.trim() && args[0] === "--elevate")
            return resolve({});
          let result;
          try {
            result = JSON.parse(stdout.replace(/^\uFEFF/, ""));
          } catch (e) {
            return reject(error || e);
          }
          // A non-zero exit is a failure even when the JSON lacks `error`.
          if (error)
            reject(
              Error(
                (typeof result?.error === "string" && result.error) ||
                  (typeof result?.message === "string" && result.message) ||
                  error.message,
              ),
            );
          else resolve(result);
        },
      );
      child.stdin.on("error", () => {});
      if (input !== undefined) child.stdin.end(JSON.stringify(input));
      else child.stdin.end();
    });
  }
  inventory() {
    return this.run(["--inventory"]);
  }
  plan(request) {
    return this.run(["--plan"], request);
  }
  async apply(request) {
    await fs.mkdir(this.backups, { recursive: true });
    const dir = await fs.mkdtemp(path.join(this.backups, "job-"));
    const input = path.join(dir, "request.json"),
      output = path.join(dir, "result.json");
    const bytes = Buffer.from(JSON.stringify(request), "utf8");
    await fs.writeFile(input, bytes, { flag: "wx" });
    const sha = crypto.createHash("sha256").update(bytes).digest("hex");
    let launchError;
    // Do not time out or terminate a privileged transaction halfway through.
    await this.run(["--elevate", input, output, sha], undefined, 0).catch(
      (e) => {
        launchError = e;
      },
    );
    try {
      return JSON.parse(await fs.readFile(output, "utf8"));
    } catch (e) {
      if (launchError) throw launchError;
      throw Error("未收到 Windows 改号结果，请检查端口并手动重启电脑。");
    }
  }
}

async function prepareDevice({ device, backend, emit = () => {} }) {
  if (!device.transport || !device.info || device.sim)
    throw Error("请先连接真实 Curva 管理接口");
  const identity = { ...device.info };
  // Snapshot the link: every await below may race a disconnect/reconnect.
  const managementPort = device.transport.path;
  const sameLink = () =>
    device.transport?.path === managementPort &&
    device.info?.serial === identity.serial;
  const config = await device.action("read");
  if (config.role !== identity.bootRole)
    throw Error(
      "1P／2P 参数与启动角色不同，请先保存参数并复位设备，再适配 COM 口",
    );
  const status = await device.request(2);
  const { decodeSnapshot } = require("./protocol.cjs");
  if (decodeSnapshot(status).game) throw Error("请先关闭游戏，再适配 COM 口");
  emit({ stage: "checking", message: "正在检查 Windows 端口与占用记录…" });
  const inventory = await backend.inventory();
  const nfcStatus = await device
    .action("nfc-status")
    .catch(() => ({ supported: false }));
  const fwNfcReady = Boolean(
    nfcStatus?.supported && nfcStatus.module === "ready",
  );
  if (!sameLink()) throw Error("检查期间连接的设备已变化，请重新连接后再适配");
  const current = currentPorts(inventory, identity, managementPort, {
    fwNfcReady,
  });
  const includeNfc = Boolean(fwNfcReady && current.nfc);
  const request = {
    schema: 1,
    role: config.role,
    serial: identity.serial,
    managementPort,
    includeNfc,
    inventory,
  };
  const plan = await backend.plan(request);
  if (!sameLink()) throw Error("检查期间连接的设备已变化，请重新连接后再适配");
  return { request, plan, identity, current, nfcReady: includeNfc };
}
function currentPorts(inventory, identity, managementPort, options = {}) {
  const parent =
    `USB\\VID_AFF1&PID_${identity.bootRole === 1 ? "52A5" : "52A6"}\\${identity.serial}`.toUpperCase();
  const siblings = inventory.ports.filter(
    (p) => p.present && p.parent.toUpperCase() === parent,
  );
  const result = {};
  for (const [kind, mi] of [
    ["touch", "00"],
    ["management", "02"],
    ["lighting", "04"],
  ]) {
    const found = siblings.filter((p) =>
      p.id.toUpperCase().includes("&MI_" + mi + "\\"),
    );
    if (found.length !== 1) throw Error("未完整识别当前设备的接口");
    if (found[0].disabled) throw Error("COM 设备接口已禁用");
    result[kind] = found[0].port;
  }
  if (result.management !== managementPort)
    throw Error("当前管理接口身份不一致");
  const mi09 = siblings.filter((p) => p.id.toUpperCase().includes("&MI_09\\"));
  const nfcPort =
    mi09.length === 1 && !mi09[0].disabled ? mi09[0].port : null;
  const fwNfcReady = Boolean(options.fwNfcReady ?? options.nfcReady);
  result.nfc = fwNfcReady && nfcPort ? nfcPort : null;
  return result;
}
async function adaptDevice({
  device,
  backend,
  emit = () => {},
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  prepared,
}) {
  const reviewed = prepared || (await prepareDevice({ device, backend, emit }));
  const { request, plan, identity } = reviewed;
  if (prepared) {
    if (
      !device.transport ||
      device.info?.serial !== identity.serial ||
      device.transport.path !== request.managementPort ||
      device.info.bootRole !== identity.bootRole
    )
      throw Error("确认期间连接的设备已变化，请重新应用");
    if ((await device.action("read")).role !== request.role)
      throw Error("确认期间角色参数已变化，请重新应用");
    if (request.includeNfc) {
      const nfcStatus = await device
        .action("nfc-status")
        .catch(() => ({ supported: false }));
      if (!nfcStatus?.supported || nfcStatus.module !== "ready")
        throw Error("确认期间读卡器状态已变化，请重新应用");
    }
    if (require("./protocol.cjs").decodeSnapshot(await device.request(2)).game)
      throw Error("游戏已经启动，请关闭游戏后重新应用");
  }
  if (prepared && !plan.needsAdmin && typeof backend?.plan === "function") {
    const liveInventory =
      typeof backend.inventory === "function"
        ? await backend.inventory()
        : request.inventory;
    const livePlan = await backend.plan({
      ...request,
      inventory: liveInventory,
    });
    if (
      livePlan.needsAdmin ||
      livePlan.touch !== plan.touch ||
      livePlan.lighting !== plan.lighting ||
      livePlan.management !== plan.management ||
      (livePlan.nfc || null) !== (plan.nfc || null)
    )
      throw Error("确认期间端口状态已变化，请重新应用");
    if (Array.isArray(liveInventory?.ports)) {
      const livePorts = new Set(
        liveInventory.ports
          .filter((p) => p.present && !p.disabled)
          .map((p) => p.port),
      );
      // Same rule as studio_backend.cpp: a registered port is only usable by
      // the game if QueryDosDevice also reports its active DOS name.
      if (!Array.isArray(liveInventory.live))
        throw Error("确认期间端口状态已变化，请重新应用");
      const liveNames = new Set(liveInventory.live.map(Number));
      for (const p of [
        livePlan.touch,
        livePlan.lighting,
        livePlan.management,
        livePlan.nfc,
      ]) {
        if (!p) continue;
        const m = /^COM([1-9][0-9]{0,3})$/.exec(p);
        if (!livePorts.has(p) || !m || !liveNames.has(Number(m[1])))
          throw Error("确认期间目标端口已离线，请重新应用");
      }
    }
  }
  emit({
    stage: "planned",
    message: plan.needsAdmin
      ? "已生成适配方案，等待 Windows 管理员授权…"
      : "端口已适配。",
    plan,
  });
  if (!plan.needsAdmin)
    return {
      ok: true,
      plan,
      rebootRecommended: true,
      reconnected: true,
      message: "端口已经适配；如游戏仍无法连接，建议手动重启电脑。",
    };
  await device.disconnect();
  let result;
  try {
    result = await backend.apply(request);
  } catch (e) {
    result = { ok: false, error: e.message, message: "端口未完成适配", plan };
  }
  emit({
    stage: "reconnecting",
    message: "正在重新识别管理接口…",
    plan: result.plan || plan,
  });
  // An incomplete rollback may leave the management interface on either the
  // original or the planned number: look for both.
  const targets = result.ok
    ? [plan.management]
    : result.rollbackComplete
      ? [request.managementPort]
      : [request.managementPort, plan.management];
  let reconnected = false;
  for (let attempt = 0; attempt < 8; attempt++) {
    await sleep(attempt === 0 ? 400 : 700);
    try {
      const ports = await device.ports();
      const target = targets.find(
        (port) => port && ports.some((p) => p.path === port),
      );
      if (!target) continue;
      const state = await device.connect(target);
      if (
        state.info.serial !== identity.serial ||
        state.info.bootRole !== identity.bootRole
      ) {
        await device.disconnect();
        throw Error("重连的设备身份不一致");
      }
      reconnected = true;
      break;
    } catch (e) {
      await device.disconnect();
    }
  }
  return {
    ...result,
    plan: result.plan || plan,
    reconnected,
    message:
      result.message +
      (reconnected ? "" : " 管理接口尚未恢复，请手动重启电脑后连接。"),
  };
}
module.exports = { ComPorts, adaptDevice, prepareDevice, currentPorts };
