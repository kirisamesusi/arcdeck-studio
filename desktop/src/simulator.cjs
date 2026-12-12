"use strict";
const {
  Parser,
  encode,
  defaults,
  encodeConfig,
  decodeConfig,
} = require("./protocol.cjs");
const {
  NFC_POLL_PREFS,
  NFC_LIGHT_STATES,
  NFC_SLEEP_MINUTES,
  defaultNfcLightConfig,
  encodeNfcStatus,
  encodeNfcLight,
  decodeNfcLight,
} = require("./nfc-wire.cjs");
class Simulator {
  constructor(receive) {
    this.receive = receive;
    this.closed = false;
    // Pending 4 ms replies, cleared on close() so none fires after the link.
    this.replies = new Set();
    // Same policy cmd 11 reports before any cmd 12: cmd 13 may run first.
    this.lightPolicy = Buffer.from([1, 1, 0, 50, 3, 0x57, 0x9b, 0xff]);
    this.lightDirty = false;
    this.config = defaults("arcdeck-curva-zero-v1");
    this.start = Date.now();
    this.maintenance = false;
    this.live = false;
    this.dirty = false;
    this.saved = structuredClone(this.config);
    this.nfc = {
      module: "ready",
      mode: "aime",
      pollPref: "auto",
      studioScan: false,
      eventSeq: 0,
      cardPresent: false,
      gameActive: false,
      card: null,
    };
    this.nfcLight = defaultNfcLightConfig();
    this.nfcLightDirty = false;
    this.nfcLightState = "idle";
    this.savedNfcLight = structuredClone(this.nfcLight);
    this.parser = new Parser((p) => this.command(p));
    this.timer = setInterval(() => {
      if (this.live && !this.closed) receive(encode(0x40, 0, this.snapshot()));
    }, 20);
  }
  write(b, cb) {
    if (this.closed) {
      cb?.(Error("Port is not open"));
      return;
    }
    this.parser.push(b);
    cb?.();
  }
  close(cb) {
    this.closed = true;
    clearInterval(this.timer);
    for (const id of this.replies) clearTimeout(id);
    this.replies.clear();
    cb?.();
  }
  snapshot() {
    const t = Date.now() - this.start,
      b = Buffer.alloc(164);
    b.writeUInt32LE(t, 0);
    b.writeUInt32LE(Math.floor(t / 5), 4);
    b.writeUInt32LE(3, 16);
    b.writeUInt16LE(1 << (Math.floor(t / 600) % 14), 20);
    b[22] = 1 | (this.maintenance ? 2 : 0) | (this.dirty ? 4 : 0) |
      32 | (this.linkDirty ? 16 : 0);
    for (let i = 0; i < 34; i++) {
      const base = 14000 + i * 57,
        pressed = this.config.map[Math.floor(t / 600) % 34] === i;
      const raw = Math.round(
        base + Math.max(0, Math.sin(t / 150 + i) * 36) + (pressed ? 3400 : 0),
      );
      b.writeUInt16LE(raw, 23 + 2 * i);
      b.writeUInt16LE(base, 91 + 2 * i);
    }
    for (let i = 0; i < 34; i++) {
      const s = this.config.map[i];
      if (
        b.readUInt16LE(23 + 2 * s) - b.readUInt16LE(91 + 2 * s) >
        this.config.threshold[i]
      )
        b[159 + (i >> 3)] |= 1 << (i % 8);
    }
    return b;
  }
  command({ cmd, seq, data }) {
    let result = Buffer.alloc(0),
      status = 0;
    try {
      switch (cmd) {
        case 1:
          result = Buffer.from(
            JSON.stringify({
              product: "Curva RP2040-Zero",
              version: "0.1.0-alpha.4",
              serial: "SIMULATOR",
              protocol: 1,
              schema: 1,
              flash: 2097152,
              bootRole: 1,
              inputPresenceMask: 0x3fff,
              lightingPolicy: 1,
              touchModel: 161,
              ioHid: 1,
              psocLink: 1,
              ...(this.legacyNfc ? {} : { nfc: 1 }),
            }),
          );
          break;
        case 2:
          result = this.snapshot();
          break;
        case 3:
          result = encodeConfig(this.config);
          break;
        case 4:
          if (!this.maintenance) status = 3;
          else {
            this.config = decodeConfig(data);
            this.dirty = true;
          }
          break;
        case 5:
          if (!this.maintenance) status = 3;
          break;
        case 6:
          if (!this.maintenance) status = 3;
          else {
            this.saved = structuredClone(this.config);
            this.dirty = false;
          }
          break;
        case 7:
          if (!this.maintenance) status = 3;
          else if (data.length !== 27) status = 2;
          break;
        case 8:
          status = 4;
          break;
        case 9:
          this.live = data[0] === 1;
          break;
        case 10:
          if (data[0] && this.refuseMaintenance) status = 3;
          else this.maintenance = data[0] === 1;
          break;
        case 11:
          result = Buffer.concat([
            this.lightPolicy,
            Buffer.from([0, +!!this.lightDirty]),
          ]);
          break;
        case 12:
          if (data.length !== 8) status = 2;
          else {
            if (!this.lightPolicy.equals(data)) this.lightDirty = true;
            this.lightPolicy = Buffer.from(data);
          }
          break;
        case 13:
          if (!this.maintenance) status = 3;
          else {
            this.lightDirty = false;
            this.savedLightPolicy = Buffer.from(this.lightPolicy);
          }
          break;
        case 14:
          result = Buffer.alloc(4);
          result.writeUInt32LE(this.psocBaud || 230400);
          break;
        case 15:
          if (!this.maintenance) status = 3;
          else if (
            data.length !== 4 ||
            ![230400, 222222].includes(data.readUInt32LE())
          )
            status = 2;
          else {
            const baud = data.readUInt32LE();
            if (baud !== (this.psocBaud || 230400)) this.linkDirty = true;
            this.psocBaud = baud;
          }
          break;
        case 16:
          if (!this.maintenance) status = 3;
          else {
            this.savedPsocBaud = this.psocBaud;
            this.linkDirty = false;
          }
          break;
        case 18:
          if (data.length) status = 2;
          else {
            result = Buffer.alloc(7);
            result.writeUInt16LE(this.delayButtonMs || 0, 0);
            result.writeUInt16LE(this.delayTouchMs || 0, 2);
            result.writeUInt16LE(1000, 4);
            result[6] = +!!this.delayDirty;
          }
          break;
        case 19:
          if (data.length !== 4) status = 2;
          else {
            const bd = data.readUInt16LE(0),
              td = data.readUInt16LE(2);
            if (bd > 1000 || td > 1000) status = 2;
            else if (
              bd !== (this.delayButtonMs || 0) ||
              td !== (this.delayTouchMs || 0)
            ) {
              this.delayButtonMs = bd;
              this.delayTouchMs = td;
              this.delayDirty = true;
            }
          }
          break;
        case 20:
          if (!this.maintenance) status = 3;
          else if (data.length) status = 2;
          else {
            this.delayDirty = false;
            this.savedDelay = {
              buttonDelayMs: this.delayButtonMs || 0,
              touchDelayMs: this.delayTouchMs || 0,
            };
          }
          break;
        case 21:
          if (this.legacyNfc) status = 1;
          else if (data.length) status = 2;
          else result = encodeNfcStatus(this.nfc);
          break;
        case 22:
          if (this.legacyNfc) status = 1;
          else if (data.length !== 2) status = 2;
          else {
            const op = data[0],
              arg = data[1];
            if (op === 0) {
              if (arg !== 0) status = 2;
              else this.nfc.mode = "aime";
            } else if (op === 1) {
              if (arg > 1) status = 2;
              else if (arg === 1 && this.nfc.module === "absent") status = 4;
              else {
                this.nfc.mode = arg === 1 ? "passthrough" : "aime";
                if (arg === 1) this.nfc.studioScan = false;
              }
            } else if (op === 2) {
              if (arg > 2) status = 2;
              else this.nfc.pollPref = NFC_POLL_PREFS[arg];
            } else if (op === 3) {
              if (arg > 1) status = 2;
              else if (
                arg === 1 &&
                (this.nfc.module !== "ready" || this.nfc.mode === "passthrough")
              )
                status = 4;
              else if (arg === 1 && this.nfc.gameActive) status = 3;
              else this.nfc.studioScan = arg === 1;
            } else status = 2;
          }
          break;
        case 23:
          if (this.legacyNfc) status = 1;
          else if (data.length) status = 2;
          else
            result = Buffer.concat([
              encodeNfcLight(this.nfcLight),
              Buffer.from([
                NFC_LIGHT_STATES.indexOf(this.nfcLightState),
                +!!this.nfcLightDirty,
              ]),
            ]);
          break;
        case 24:
          if (this.legacyNfc) status = 1;
          else if (
            data.length !== 8 ||
            data[0] !== 1 ||
            data[1] > 1 ||
            data[2] > 3 ||
            data[3] > 100 ||
            !NFC_SLEEP_MINUTES.includes(data[4])
          )
            status = 2;
          else {
            const prev = encodeNfcLight(this.nfcLight);
            if (!prev.equals(data)) {
              const decoded = decodeNfcLight(
                Buffer.concat([data, Buffer.from([0, 1])]),
              );
              this.nfcLight = {
                color: decoded.color,
                brightness: decoded.brightness,
                flashOnTap: decoded.flashOnTap,
                idleMode: decoded.idleMode,
                sleepMinutes: decoded.sleepMinutes,
              };
              this.nfcLightDirty = true;
            }
          }
          break;
        case 25:
          if (this.legacyNfc) status = 1;
          else if (!this.maintenance) status = 3;
          else if (data.length) status = 2;
          else {
            this.nfcLightDirty = false;
            this.savedNfcLight = structuredClone(this.nfcLight);
          }
          break;
        default:
          status = 1;
      }
    } catch {
      status = 2;
    }
    if (this.closed) return;
    const reply = encode(
      cmd | 0x80,
      seq,
      Buffer.concat([Buffer.from([status]), result]),
    );
    const id = setTimeout(() => {
      this.replies.delete(id);
      if (!this.closed) this.receive(reply);
    }, 4);
    this.replies.add(id);
  }
}
module.exports = { Simulator };
