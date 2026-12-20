"use strict";
const { EventEmitter } = require("node:events");
const { SerialPort } = require("serialport");
const {
  Parser,
  encode,
  encodeConfig,
  decodeConfig,
  decodeSnapshot,
} = require("./protocol.cjs");
const { Simulator } = require("./simulator.cjs");
const { psocOnline } = require("./discovery.cjs");
const { encodeLighting, decodeLighting } = require("./lighting-wire.cjs");
const {
  unsupportedNfcStatus,
  unsupportedNfcLight,
  decodeNfcStatus,
  encodeNfcControl,
  encodeNfcLight,
  decodeNfcLight,
} = require("./nfc-wire.cjs");
const { declaresPrimeKeys } = require("./capabilities.js");
// Firmware identities accepted on the management CDC. alpha.4 builds report
// the legacy product string for both variants; M1 builds report ArcDeck names.
const PRODUCTS = new Set([
  "Curva RP2040-Zero",
  "ArcDeck Curva Zero",
  "ArcDeck Prime Zero Keys",
]);
const errors = [
  "",
  "不支持的命令",
  "参数无效",
  "设备正与游戏通信或有按键按下，请结束游戏并松开按键后重试",
  "触摸板未就绪或当前模式不支持",
  "Flash 保存校验失败",
];
class Device extends EventEmitter {
  constructor(discovery) {
    super();
    this.pending = new Map();
    this.seq = 0;
    // Bumped by every disconnect (and so by every connect): an in-flight
    // connect that sees a newer epoch after an await has been superseded.
    this.connectEpoch = 0;
    this.transport = null;
    this.info = null;
    this.sim = false;
    this.editQueue = Promise.resolve();
    this.discovery = discovery;
    this.parser = new Parser((p) => this.packet(p));
  }
  async ports() {
    const detected = await this.inventory();
    return detected.boards.filter((board) => board.path);
  }
  async inventory() {
    try {
      if (this.discovery) {
        const result = await this.discovery.inventory();
        if (!this.sim && declaresPrimeKeys(this.info)) {
          for (const board of result.boards) {
            if (
              board.path !== this.transport?.path ||
              board.serial !== this.info.serial.toUpperCase()
            )
              continue;
            board.backend = "prime";
            board.declaresPrime = true;
            board.pairNeeded ||= !board.primeLocation;
          }
        }
        for (const board of result.boards)
          board.label = `${board.path} · ${board.backend === "prime" ? "Prime Zero" : "Curva Zero"} · ${board.role}P · ${board.serial.slice(-6)}`;
        return result;
      }
    } catch {}
    const boards = (await SerialPort.list())
      .filter((port) =>
        /^USB\\VID_AFF1&PID_52A[56]&MI_02\\/i.test(port.pnpId || ""),
      )
      .map((port) => ({
        path: port.path,
        label: `${port.path} · RP2040 管理接口`,
      }));
    return { boards, primes: [], unavailable: true };
  }
  packet(p) {
    if (p.cmd === 0x40) {
      try {
        this.snapshot(p.data);
      } catch (e) {
        this.emit("fault", e.message);
      }
      return;
    }
    const entry = this.pending.get(p.seq);
    if (!entry || entry.cmd !== (p.cmd & 0x7f)) return;
    clearTimeout(entry.timer);
    this.pending.delete(p.seq);
    if (!p.data.length || p.data[0]) {
      const error = Error(errors[p.data[0]] || "设备返回错误");
      error.status = p.data[0];
      entry.reject(error);
    } else entry.resolve(p.data.subarray(1));
  }
  snapshot(bytes) {
    const state = decodeSnapshot(bytes, this.info?.capMask ?? 0);
    this.emit("snapshot", { ...state, psocOnline: psocOnline(state, 0) });
  }
  async disconnect() {
    this.connectEpoch++;
    clearInterval(this.keepalive);
    this.keepalive = null;
    for (const e of this.pending.values()) {
      clearTimeout(e.timer);
      e.reject(Error("连接已断开"));
    }
    this.pending.clear();
    const old = this.transport;
    this.transport = null;
    this.info = null;
    this.backend = null;
    if (old)
      await new Promise((resolve) => {
        try {
          old.close(() => resolve());
        } catch {
          resolve();
        }
      });
    this.emit("connection", { connected: false });
  }
  async connect(path) {
    await this.disconnect();
    const epoch = ++this.connectEpoch;
    const superseded = () => Error("连接已被新的操作取代");
    const live = () => {
      if (epoch !== this.connectEpoch) throw superseded();
    };
    const sim = path === "SIMULATOR";
    // Each link feeds its own parser, and only while it is still the link.
    const parser = new Parser((p) => this.packet(p));
    let board;
    if (sim) {
      const simulator = new Simulator((b) => {
        if (this.transport === simulator) parser.push(b);
      });
      this.parser = parser;
      this.sim = true;
      this.transport = simulator;
    } else {
      board = (await this.ports()).find((p) => p.path === path);
      live();
      if (!board) throw Error("请选择 RP2040 管理接口");
      const port = new SerialPort({ path, baudRate: 115200, autoOpen: false });
      await new Promise((resolve, reject) =>
        port.open((e) => (e ? reject(e) : resolve())),
      );
      if (epoch !== this.connectEpoch) {
        // A newer connect/disconnect ran while the port was opening: this
        // handle never became the link, so nobody else will close it.
        await new Promise((resolve) => {
          try {
            port.close(() => resolve());
          } catch {
            resolve();
          }
        });
        throw superseded();
      }
      this.parser = parser;
      this.sim = false;
      this.transport = port;
      port.on("data", (b) => {
        if (this.transport === port) parser.push(b);
      });
      port.on("error", (e) => {
        if (this.transport === port) this.emit("fault", e.message);
      });
      port.on("close", () => {
        if (this.transport === port) this.disconnect().catch(() => {});
      });
    }
    try {
      const info = JSON.parse((await this.request(1)).toString());
      live();
      this.info = info;
      if (
        !PRODUCTS.has(this.info.product) ||
        this.info.protocol !== 1 ||
        this.info.schema !== 1
      )
        throw Error("设备身份或协议版本不匹配");
      if (
        board?.serial &&
        (board.serial !== this.info.serial?.toUpperCase() ||
          board.role !== this.info.bootRole)
      )
        throw Error("RP2040 管理序列号或角色与 USB 身份不一致，请刷新后重试");
      // This host cannot open PRIME HID, so a Prime-Keys board is always
      // "prime-keys-only" here; the WebView2 host reports prime-combo.
      this.backend =
        board?.backend === "prime" || declaresPrimeKeys(this.info)
          ? "prime-keys-only"
          : "curva";
      const config = decodeConfig(await this.request(3));
      live();
      await this.request(9, [1]);
      live();
      const transport = this.transport;
      this.keepalive = setInterval(
        () =>
          this.request(2)
            .then((b) => {
              if (this.transport === transport) this.snapshot(b);
            })
            .catch((e) => {
              // A normal disconnect rejects the in-flight poll: not a fault.
              if (this.transport === transport) this.emit("fault", e.message);
            }),
        1000,
      );
      const state = {
        connected: true,
        sim: this.sim,
        info: this.info,
        config,
        backend: this.backend,
        path,
      };
      this.emit("connection", state);
      return state;
    } catch (e) {
      // A superseded connect must not tear down the newer link; its own
      // port was already closed by the disconnect that superseded it.
      if (epoch === this.connectEpoch) await this.disconnect();
      throw e;
    }
  }
  request(cmd, data = []) {
    const transport = this.transport;
    if (!transport) return Promise.reject(Error("尚未连接设备"));
    if (this.pending.size > 32)
      return Promise.reject(Error("命令队列已满，请稍后重试"));
    // seq runs 1..254; never reuse one that still has a reply outstanding.
    let seq = this.seq,
      free = false;
    for (let tries = 0; tries < 254 && !free; tries++) {
      seq = (seq % 254) + 1;
      free = !this.pending.has(seq);
    }
    if (!free) return Promise.reject(Error("命令队列已满，请稍后重试"));
    this.seq = seq;
    let frame;
    try {
      frame = encode(cmd, seq, data);
    } catch (error) {
      return Promise.reject(error);
    }
    return new Promise((resolve, reject) => {
      const entry = { cmd, resolve, reject, timer: null };
      const settle = () => {
        clearTimeout(entry.timer);
        if (this.pending.get(seq) === entry) this.pending.delete(seq);
      };
      entry.timer = setTimeout(() => {
        settle();
        reject(Error("设备应答超时"));
      }, 2000);
      this.pending.set(seq, entry);
      try {
        transport.write(frame, (e) => {
          if (e) {
            settle();
            reject(e);
          }
        });
      } catch (error) {
        settle();
        reject(error);
      }
    });
  }
  edit(operation) {
    const transport = this.transport;
    const task = this.editQueue.then(async () => {
      if (!transport || this.transport !== transport)
        throw Error("连接已变化，请重新操作");
      let entered = false,
        failure;
      try {
        await this.request(10, [1]);
        entered = true;
        if (this.transport !== transport) throw Error("连接已变化，请重新操作");
        return await operation();
      } catch (error) {
        failure = error;
        throw error;
      } finally {
        // Keep the old firmware's write guard internal to a short transaction.
        // A transport close is handled by the firmware's disconnect watchdog.
        if (
          (entered || failure?.status === undefined) &&
          this.transport === transport
        ) {
          try {
            await this.request(10, [0]);
          } catch (error) {
            this.emit("fault", "参数操作后恢复运行失败，请重新连接设备");
            if (!failure) throw error;
          }
        }
      }
    });
    this.editQueue = task.catch(() => {});
    return task;
  }
  async action(name, arg) {
    if (this.backend !== "curva" && name === "calibrate")
      throw Error("Prime Keys 没有 PSoC 触摸链路，不能执行此操作");
    switch (name) {
      case "maintenance":
        await this.request(10, [arg ? 1 : 0]);
        return true;
      case "snapshot":
        return decodeSnapshot(await this.request(2), this.info?.capMask ?? 0);
      case "read":
        return decodeConfig(await this.request(3));
      case "apply": {
        const bytes = encodeConfig(arg);
        return this.edit(async () => {
          if (this.backend !== "curva") {
            const current = await this.request(3);
            if (
              !bytes.subarray(0, 102).equals(current.subarray(0, 102)) ||
              bytes[120] !== current[120]
            )
              throw Error(
                "Prime Keys 不支持在这里修改触摸阈值、映射或数据格式",
              );
          }
          await this.request(4, bytes);
          const actual = decodeConfig(await this.request(3));
          if (!encodeConfig(actual).equals(bytes))
            throw Error("参数读回不一致，请重新读取设备确认");
          return actual;
        });
      }
      case "save":
        return this.edit(async () => {
          await this.request(6);
          return true;
        });
      case "calibrate":
        return this.edit(async () => {
          await this.request(5);
          return true;
        });
      case "psoc-link-read": {
        if (this.backend !== "curva" || this.info?.psocLink !== 1) return { supported: false };
        const data = await this.request(14);
        if (
          data.length !== 4 ||
          ![230400, 222222].includes(data.readUInt32LE())
        )
          throw Error("设备返回的触摸速率无效");
        return { supported: true, baud: data.readUInt32LE() };
      }
      case "psoc-link-apply": {
        if (this.backend !== "curva" || this.info?.psocLink !== 1 || ![230400, 222222].includes(arg))
          throw Error("设备不支持此触摸速率");
        return this.edit(async () => {
          const data = Buffer.alloc(4);
          data.writeUInt32LE(arg);
          await this.request(15, data);
          const actual = await this.request(14);
          if (actual.length !== 4 || actual.readUInt32LE() !== arg)
            throw Error("触摸速率读回不一致");
          await this.request(16);
          return { supported: true, baud: arg };
        });
      }
      case "lights":
        if (
          !Array.isArray(arg) ||
          arg.length !== 27 ||
          arg.some((v) => !Number.isInteger(v) || v < 0 || v > 255)
        )
          throw Error("灯光参数无效");
        await this.request(7, arg);
        return true;
      case "lighting-read":
        if (this.info?.lightingPolicy !== 1) return { supported: false };
        return { supported: true, ...decodeLighting(await this.request(11)) };
      case "lighting-apply": {
        if (this.info?.lightingPolicy !== 1) return { supported: false };
        const payload = encodeLighting(arg);
        await this.request(12, payload);
        let actual = decodeLighting(await this.request(11));
        if (!encodeLighting({ ...arg, ...actual }).equals(payload))
          throw Error("灯光策略读回不一致");
        let saved = !actual.dirty;
        if (!saved)
          try {
            await this.edit(async () => {
              await this.request(13);
            });
            saved = true;
          } catch (error) {
            if (error.status !== 3) throw error;
          }
        actual = decodeLighting(await this.request(11));
        return { supported: true, saved: saved && !actual.dirty, ...actual };
      }
      case "delay-read": {
        try {
          const d = await this.request(18);
          if (d.length !== 7 || d[6] > 1)
            throw Error("设备输入延迟数据格式无效");
          const buttonDelayMs = d.readUInt16LE(0),
            touchDelayMs = d.readUInt16LE(2),
            maxDelayMs = d.readUInt16LE(4),
            dirty = !!d[6];
          if (
            maxDelayMs === 0 ||
            maxDelayMs > 2000 ||
            buttonDelayMs > maxDelayMs ||
            touchDelayMs > maxDelayMs
          )
            throw Error("设备输入延迟数据超出范围");
          return {
            supported: true,
            buttonDelayMs,
            touchDelayMs,
            maxDelayMs,
            dirty,
            saved: !dirty,
          };
        } catch (error) {
          if (error.status === 1) return { supported: false };
          throw error;
        }
      }
      case "delay-apply": {
        const buttonDelayMs = arg?.buttonDelayMs ?? 0;
        const touchDelayMs =
          this.backend !== "curva" ? 0 : (arg?.touchDelayMs ?? 0);
        if (
          !Number.isInteger(buttonDelayMs) ||
          buttonDelayMs < 0 ||
          buttonDelayMs > 1000 ||
          !Number.isInteger(touchDelayMs) ||
          touchDelayMs < 0 ||
          touchDelayMs > 1000
        )
          throw Error("输入延迟参数无效（范围 0～1000 ms）");
        const payload = Buffer.alloc(4);
        payload.writeUInt16LE(buttonDelayMs, 0);
        payload.writeUInt16LE(touchDelayMs, 2);
        try {
          await this.request(19, payload);
        } catch (error) {
          if (error.status === 1) return { supported: false };
          throw error;
        }
        let actual = await this.action("delay-read");
        if (
          !actual.supported ||
          actual.buttonDelayMs !== buttonDelayMs ||
          actual.touchDelayMs !== touchDelayMs
        )
          throw Error("输入延迟读回不一致");
        let saved = !actual.dirty;
        if (!saved)
          try {
            await this.edit(async () => {
              await this.request(20);
            });
            saved = true;
          } catch (error) {
            if (error.status !== 3) throw error;
          }
        actual = await this.action("delay-read");
        return { ...actual, saved: saved && !actual.dirty };
      }
      case "nfc-status":
      case "nfc-probe":
      case "nfc-mode":
      case "nfc-poll-pref":
      case "nfc-scan": {
        if (this.info?.nfc !== 1) return unsupportedNfcStatus();
        try {
          if (name !== "nfc-status") {
            let payload;
            if (name === "nfc-probe") payload = encodeNfcControl("probe", arg);
            else if (name === "nfc-mode")
              payload = encodeNfcControl("mode", arg?.mode);
            else if (name === "nfc-poll-pref")
              payload = encodeNfcControl("pollPref", arg?.pollPref);
            else payload = encodeNfcControl("studioScan", arg?.enabled);
            await this.request(22, payload);
          }
          return decodeNfcStatus(await this.request(21));
        } catch (error) {
          if (error.status === 1) return unsupportedNfcStatus();
          throw error;
        }
      }
      case "nfc-light-get":
        if (this.info?.nfc !== 1) return unsupportedNfcLight();
        try {
          return decodeNfcLight(await this.request(23));
        } catch (error) {
          if (error.status === 1) return unsupportedNfcLight();
          throw error;
        }
      case "nfc-light-apply": {
        if (this.info?.nfc !== 1) return unsupportedNfcLight();
        const payload = encodeNfcLight(arg);
        try {
          await this.request(24, payload);
          const actual = decodeNfcLight(await this.request(23));
          if (!encodeNfcLight(actual).equals(payload)) {
            throw Error("读卡器灯光配置读回不一致");
          }
          return actual;
        } catch (error) {
          if (error.status === 1) return unsupportedNfcLight();
          throw error;
        }
      }
      case "nfc-light-save": {
        if (this.info?.nfc !== 1) return unsupportedNfcLight();
        let busy = false;
        try {
          await this.edit(async () => {
            await this.request(25);
          });
        } catch (error) {
          if (error.status === 1) return unsupportedNfcLight();
          if (error.status === 3) busy = true;
          else throw error;
        }
        try {
          const actual = decodeNfcLight(await this.request(23));
          if (busy) {
            actual.saved = false;
            actual.dirty = true;
          }
          return actual;
        } catch (error) {
          if (error.status === 1) return unsupportedNfcLight();
          throw error;
        }
      }
      case "bootsel":
        if (this.sim) throw Error("此连接不支持固件更新");
        return this.edit(async () => {
          await this.request(8, Buffer.from("BOOT"));
          // The board is rebooting into the ROM bootloader: drop the link now
          // so edit() does not send cmd 10 [0] into a vanishing port and
          // report a bogus fault.
          await this.disconnect();
          return true;
        });
      default:
        throw Error("未知操作");
    }
  }
}
module.exports = { Device, PRODUCTS };
