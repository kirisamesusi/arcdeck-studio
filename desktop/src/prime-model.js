// PRIME Touch 2.47 parameter model, shaping mirror and ZoneOptimiser.
// Every constant and formula follows ARCDECK_ROUNDTABLE_HANDOFF.md §5.3 / §5.5;
// Python semantics (int(), //, round() half-to-even) are reproduced exactly.
(function (root) {
  "use strict";
  const ZONES = 34,
    GAIN_SCALE = 10,
    GAIN_MIN = 10,
    GAIN_MAX = 255,
    GATE_MAX = 60,
    GATE_MAX_LEGACY = 32,
    LEVEL_MAX = 255,
    OPT_IDLE_SECONDS = 8.0,
    OPT_PRESS_WINDOW_MS = 900,
    OPT_PRESS_SETTLE_MS = 150,
    OPT_PRESS_MARGIN = 4,
    OPT_DOMINANCE_GAP = 8,
    OPT_MAX_SAMPLE_GAP_MS = 250,
    OPT_MIN_PRESS_SAMPLES = 5,
    OPT_MIN_PRESS_OUT = 25,
    UNIFORM_TARGET_OUT = 100,
    UNIFORM_IDLE_MARGIN = 1,
    A_DELAY_MAX = 1000,
    BASE_TUNE_DIV_MAX = 9999;
  const FACTORY = Object.freeze({
    thresholds: Object.freeze([
      54, 42, 54, 54, 46, 47, 54, 54, 68, 40, 40, 70, 58, 42, 50, 50, 49, 49, 42,
      61, 61, 56, 64, 48, 53, 60, 32, 32, 32, 32, 32, 32, 32, 32,
    ]),
    gates: Object.freeze([
      12, 15, 16, 20, 12, 19, 15, 15, 16, 10, 25, 18, 20, 32, 10, 33, 15, 15, 20,
      17, 12, 21, 12, 12, 15, 21, 22, 10, 20, 14, 14, 15, 33, 14,
    ]),
    gains: Object.freeze([
      17, 15, 12, 13, 11, 10, 15, 20, 23, 50, 35, 21, 21, 15, 60, 40, 20, 30, 21,
      18, 25, 17, 30, 17, 16, 20, 19, 20, 35, 18, 18, 18, 26, 20,
    ]),
    accLut: Object.freeze(
      [
        [4, 8], [4, 8], [4, 8], [3, 7], [3, 7], [2, 7], [3, 7], [2, 7], [2, 5],
        [2, 5], [2, 5], [2, 5], [2, 5], [1, 5], [1, 4], [2, 5], [1, 4], [1, 4],
        [0, 4], [2, 5], [2, 5], [2, 5], [0, 5], [2, 5], [2, 5], [0, 5], [0, 5],
        [2, 5], [2, 5], [2, 5], [2, 5], [2, 5], [4, 8], [4, 8],
      ].map((pair) => Object.freeze(pair)),
    ),
  });
  // PRIME Touch V9 / firmware 2.55 factory set: same 34-zone threshold / gate /
  // gain defaults, ACC avoidance table measured from the V9 control centre
  // (docs/PRIME_TOUCH_V9_FW255_ANALYSIS.md §2.6). `FACTORY` stays the 2.47 set.
  const FACTORY_V9 = Object.freeze({
    thresholds: FACTORY.thresholds,
    gates: FACTORY.gates,
    gains: FACTORY.gains,
    accLut: Object.freeze(
      [
        // A1-A8
        [4, 8], [4, 8], [2, 7], [3, 8], [3, 7], [2, 7], [3, 7], [3, 7],
        // B1-B8
        [5, 8], [6, 8], [3, 6], [2, 6], [2, 6], [3, 6], [7, 8], [5, 8],
        // C1-C2
        [4, 7], [5, 7],
        // D1-D8
        [3, 7], [2, 6], [2, 6], [2, 6], [2, 6], [2, 6], [2, 6], [2, 7],
        // E1-E8
        [4, 7], [5, 7], [3, 5], [3, 5], [3, 5], [3, 5], [3, 7], [5, 7],
      ].map((pair) => Object.freeze(pair)),
    ),
  });
  // A..E zone groups (inclusive index ranges) used by V9 per-group settings.
  const GROUP_RANGES = Object.freeze({
    A: Object.freeze([0, 7]),
    B: Object.freeze([8, 15]),
    C: Object.freeze([16, 17]),
    D: Object.freeze([18, 25]),
    E: Object.freeze([26, 33]),
  });
  const GROUPS = Object.freeze(Object.keys(GROUP_RANGES));
  // A/B edge recheck covers A1-B8 (16 zones).
  const EDGE_RECHECK_ZONES = Object.freeze(Array.from({ length: 16 }, (_, i) => i));
  // V9 group offset bounds (GROUP_GATE/GAIN/FILTER_OFFSET).
  const GROUP_OFFSET_LIMITS = Object.freeze({
    gate: Object.freeze([-31, 59]),
    gain: Object.freeze([-24, 24]),
    filter: Object.freeze([-8, 8]),
    threshold: Object.freeze([-255, 255]),
  });
  const CAL_MARGIN_PERCENT_DEFAULT = 15,
    CROSSTALK_PERCENTILE = 0.95,
    CROSSTALK_SAFETY_PERCENT = 15,
    CROSSTALK_MIN_HEADROOM = 2,
    CROSSTALK_SUSTAIN_FRAMES = 5,
    PRESS_SENSITIVITY_PERCENT = 50,
    EDGE_MARGIN_PCT_DEFAULT = 10,
    AUTO_TUNE_PRESET_FORMAT = "PRIME一键校准预设";
  const perGroup = (fn) =>
    Object.freeze(Object.fromEntries(GROUPS.map((g) => [g, fn(g)])));
  // V9 DEFAULT_AUTO_TUNE_PRESET (2026-12-04), item-for-item.
  const DEFAULT_AUTO_TUNE_PRESET = Object.freeze({
    calibrationSeconds: 5,
    marginPctByGroup: Object.freeze({ A: 55, B: 35, C: 15, D: 50, E: 40 }),
    edgeRecheck: true,
    edgeMarginPct: 10,
    baselineTarget: Object.freeze({ step: 1, idleDiv: 200, touchDiv: 5000 }),
    rcpLevel: 19,
    uniform: false,
    uniformThreshold: 60,
    uniformReadback: true,
    autoApply: true,
    saveToFlash: true,
    fixedGains: perGroup(() => Object.freeze({ enabled: true, gain: 10 })),
    accRanges: perGroup(() => Object.freeze([0, 8])),
    filterShifts: Object.freeze({ A: 3, B: 4, C: 3, D: 3, E: 4 }),
  });
  // THRESHOLD_PRESETS: -5 is hardest (+50 %), +5 easiest (-50 %).
  const PRESET_FACTORS = Object.freeze({
    "-5": 0.5,
    "-4": 0.4,
    "-3": 0.3,
    "-2": 0.2,
    "-1": 0.1,
    0: 0.0,
    1: -0.1,
    2: -0.2,
    3: -0.3,
    4: -0.4,
    5: -0.5,
  });
  const FILTER_LEVELS = Object.freeze([
    [0, "关闭"],
    [2, "4 帧"],
    [3, "8 帧（推荐）"],
    [4, "16 帧"],
    [5, "32 帧"],
    [6, "64 帧"],
    [7, "128 帧"],
    [8, "256 帧"],
  ]);
  const RECIPE_LEVELS = Object.freeze([
    [19, "低 1x"],
    [35, "中 1.5x"],
    [21, "高 2x"],
  ]);
  const ADVANCED_DEFAULTS = Object.freeze({
    adaptive: true,
    agc: false,
    baselineEnabled: false,
    baselineStep: 1,
    baseIdleDiv: 4,
    baseTouchDiv: 64,
    baseQuietPct: 0,
    filterShift: 3,
    reportRateHz: 0,
  });
  // Offline whitelist compiled into the app (roundtable item 4): size, MD5 and
  // SHA-256 must all match. An online manifest is validated with the same schema.
  const BUILTIN_MANIFEST = Object.freeze({
    schema: 1,
    device: "prime-touch-stm32",
    releases: Object.freeze([
      Object.freeze({
        version: "2.47",
        internalVer: "4.28",
        filename: "PrimeTouch2.47正式版.bin",
        size: 83428,
        md5: "3084bb07bf22fcbc62a058b6d6561aae",
        sha256:
          "a3fe9b7509e49e576c406ae3a2030b5df1da84edf6c5e7b95fa82d1d3a4f8995",
      }),
      // V9 firmware: internalVer is filled in after the first on-device
      // CMD_GET_FWVER readback (empty = native check skips the strict compare).
      Object.freeze({
        version: "2.55",
        internalVer: "",
        filename: "PrimeTouch2.55.bin",
        size: 83428,
        md5: "bcef69603ab6313e8b3ba6265f5cb828",
        sha256:
          "14d7bb0bd25ca314493dbdb61ff436ca17c71da8a2818c1bd6c0a49a9394054e",
      }),
    ]),
  });
  const FIRMWARE_BLOCKED = "固件 MD5 校验未通过，为防止变砖已禁止写入";

  // Python 3 round(): ties go to the even neighbour.
  function pyRound(x) {
    const f = Math.floor(x),
      d = x - f;
    if (d > 0.5) return f + 1;
    if (d < 0.5) return f;
    return f % 2 === 0 ? f : f + 1;
  }
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const isInt = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
  // Firmware versions are "major.minor" with minor as an integer (4.28 > 4.3).
  function versionAtLeast(version, major, minor) {
    const m = /^(\d+)\.(\d+)$/.exec(String(version ?? ""));
    if (!m) return false;
    const a = Number(m[1]),
      b = Number(m[2]);
    return a > major || (a === major && b >= minor);
  }
  function gateMax(fwVersion) {
    return versionAtLeast(fwVersion, 4, 22) ? GATE_MAX : GATE_MAX_LEGACY;
  }
  function features(fwVersion) {
    return {
      gateMax: gateMax(fwVersion),
      zoneFilter: versionAtLeast(fwVersion, 4, 20),
      accLut: versionAtLeast(fwVersion, 4, 28),
      aDelay: versionAtLeast(fwVersion, 4, 28),
    };
  }
  // ZoneOptimiser._shaped, verbatim:
  //   level = 0 if raw <= gate else ((raw - gate) * gain + GAIN_SCALE // 2) // GAIN_SCALE
  // No saturation here, so the optimiser's error term matches the original;
  // `displayLevel` applies the firmware's uint8 report range for the UI.
  function shaped(raw, gate, gain) {
    if (raw <= gate) return 0;
    return Math.floor(
      ((raw - gate) * gain + Math.floor(GAIN_SCALE / 2)) / GAIN_SCALE,
    );
  }
  const displayLevel = (raw, gate, gain) =>
    Math.min(LEVEL_MAX, shaped(raw, gate, gain));
  // Sorted-sample percentile: index min(int(len * q), len - 1).
  function pct(sorted, q) {
    return sorted[Math.min(Math.trunc(sorted.length * q), sorted.length - 1)];
  }
  function solve(idleSamples, pressSamples, options = {}) {
    if (!idleSamples?.length || !pressSamples?.length) return null;
    const idle = [...idleSamples].sort((a, b) => a - b),
      press = [...pressSamples].sort((a, b) => a - b);
    const limit = options.gateMax ?? GATE_MAX,
      margin = options.idleMargin ?? UNIFORM_IDLE_MARGIN,
      targetOut = options.targetOut ?? null;
    const idleMax = idle[idle.length - 1],
      idleP95 = pct(idle, 0.95),
      idleMed = pct(idle, 0.5),
      pressMed = pct(press, 0.5),
      pressP90 = pct(press, 0.9),
      pressMax = press[press.length - 1];
    let { gate, usable } = noiseGate(idle, pressMed, pressP90, limit, margin);
    if (usable <= 0) return null;
    const target =
      targetOut !== null
        ? targetOut
        : Math.trunc((options.threshold ?? 0) * 1.5);
    const idealGain = pyRound((target / usable) * GAIN_SCALE);
    let gain = clamp(idealGain, GAIN_MIN, GAIN_MAX);
    if (targetOut !== null && pressMed > gate) {
      // gate_try ∈ [gate, min(gate_max, gate + 4)],
      // gain_try ∈ [ideal_gain - 3, ideal_gain + 3] ∩ [10, 255]
      let best = null;
      search: for (let g = gate; g <= Math.min(limit, gate + 4); g++)
        for (
          let k = Math.max(GAIN_MIN, idealGain - 3);
          k <= Math.min(GAIN_MAX, idealGain + 3);
          k++
        ) {
          const err = Math.abs(shaped(pressMed, g, k) - targetOut);
          if (!best || err < best.err) best = { gate: g, gain: k, err };
          if (err === 0) break search;
        }
      // The gain window is empty when ideal_gain lies far outside 10..255;
      // the clamped initial estimate is then kept.
      if (best) {
        gate = best.gate;
        gain = best.gain;
      }
    }
    const pressOut = shaped(pressMed, gate, gain),
      idleOut = shaped(idleMax, gate, gain);
    return {
      gate,
      gain,
      info: {
        idleMax,
        idleP95,
        idleMed,
        pressMed,
        pressP90,
        pressMax,
        usable,
        target,
        pressOut,
        idleOut,
        // idleOut is 0 whenever the gate clears the idle noise floor.
        snr: idleOut > 0 ? pressOut / idleOut : Infinity,
      },
    };
  }
  // Extract the steady part of one held press: the first `windowMs` of samples
  // after the signal stayed above `onLevel` for `settleMs`, dropping spikes
  // shorter than the settle time.
  // A sampling gap larger than `maxGapMs` (dropped frames) restarts the run,
  // matching pressHoldProgress() and ui-model curvaPressWindow().
  function pressWindow(samples, onLevel, options = {}) {
    const windowMs = options.windowMs ?? OPT_PRESS_WINDOW_MS,
      settleMs = options.settleMs ?? OPT_PRESS_SETTLE_MS,
      maxGapMs = options.maxGapMs ?? OPT_MAX_SAMPLE_GAP_MS;
    let start = null,
      prevT = null;
    for (const { t, v } of samples) {
      if (v <= onLevel || (prevT !== null && t - prevT > maxGapMs)) {
        start = v > onLevel ? t : null;
        prevT = v > onLevel ? t : null;
        continue;
      }
      if (start === null) start = t;
      prevT = t;
      if (t - start >= settleMs + windowMs) {
        const from = start + settleMs;
        return samples
          .filter((s) => s.t >= from && s.t <= from + windowMs)
          .map((s) => s.v);
      }
    }
    return null;
  }
  // Classify one 34-zone raw frame during ZoneOptimiser per-zone capture:
  // distinguishes waiting ("idle"), valid target hold ("target"), and pressing
  // a wrong / stronger non-target zone ("wrong", never counted for calibration).
  function classifyOptimiserFrame(raw, idleMaxes, target, options = {}) {
    if (
      !Array.isArray(raw) ||
      raw.length !== ZONES ||
      !Array.isArray(idleMaxes) ||
      idleMaxes.length !== ZONES ||
      !isInt(target, 0, ZONES - 1)
    )
      throw Error("PRIME 优化采样帧无效");
    const margin = options.margin ?? OPT_PRESS_MARGIN,
      dominanceGap = options.dominanceGap ?? OPT_DOMINANCE_GAP;
    const targetDelta = raw[target] - idleMaxes[target],
      targetActive = targetDelta > margin;
    let wrongZone = null,
      wrongDelta = -Infinity;
    for (let i = 0; i < ZONES; i++) {
      if (i === target) continue;
      const d = raw[i] - idleMaxes[i];
      if (d > margin && d > wrongDelta) {
        wrongZone = i;
        wrongDelta = d;
      }
    }
    if (!targetActive && wrongZone !== null)
      return {
        kind: "wrong",
        reason: "other-zone",
        wrongZone,
        wrongDelta,
        targetDelta,
      };
    if (
      targetActive &&
      wrongZone !== null &&
      wrongDelta > targetDelta + dominanceGap
    )
      return {
        kind: "wrong",
        reason: "stronger-other",
        wrongZone,
        wrongDelta,
        targetDelta,
      };
    if (targetActive)
      return {
        kind: "target",
        reason: null,
        wrongZone: null,
        wrongDelta: 0,
        targetDelta,
      };
    return {
      kind: "idle",
      reason: null,
      wrongZone: null,
      wrongDelta: 0,
      targetDelta,
    };
  }
  // Live hold progress for the trailing contiguous run above `onLevel` without
  // sampling gaps larger than `maxGapMs`.
  function pressHoldProgress(samples, onLevel, options = {}) {
    const windowMs = options.windowMs ?? OPT_PRESS_WINDOW_MS,
      settleMs = options.settleMs ?? OPT_PRESS_SETTLE_MS,
      maxGapMs = options.maxGapMs ?? OPT_MAX_SAMPLE_GAP_MS,
      totalMs = settleMs + windowMs;
    if (!Array.isArray(samples) || !samples.length)
      return { elapsedMs: 0, totalMs, ratio: 0 };
    const last = samples[samples.length - 1];
    if (last.v <= onLevel) return { elapsedMs: 0, totalMs, ratio: 0 };
    let start = last.t;
    for (let i = samples.length - 2; i >= 0; i--) {
      if (samples[i].v <= onLevel) break;
      if (samples[i + 1].t - samples[i].t > maxGapMs) break;
      start = samples[i].t;
    }
    const elapsedMs = Math.max(0, last.t - start);
    return {
      elapsedMs,
      totalMs,
      ratio: totalMs > 0 ? clamp(elapsedMs / totalMs, 0, 1) : 1,
    };
  }
  // Checks whether a solved zone meets calibration requirements (sufficient
  // steady samples, press median cleanly above gate, and clear shaped output).
  function calibrationSatisfied(result, pressSamples = null, options = {}) {
    const minSamples = options.minSamples ?? OPT_MIN_PRESS_SAMPLES,
      minPressOut = options.minPressOut ?? OPT_MIN_PRESS_OUT;
    if (
      pressSamples !== null &&
      (!Array.isArray(pressSamples) || pressSamples.length < minSamples)
    )
      return false;
    return Boolean(
      result &&
        result.info &&
        result.info.pressMed > result.gate &&
        result.info.pressOut > result.info.idleOut &&
        result.info.pressOut >= minPressOut,
    );
  }
  function presetThresholds(level, base = FACTORY.thresholds) {
    // Own keys only: "toString" / "constructor" are not sensitivity levels.
    const factor = Object.hasOwn(PRESET_FACTORS, level)
      ? PRESET_FACTORS[level]
      : undefined;
    if (factor === undefined) throw Error("灵敏度档位应为 -5～+5");
    if (!Array.isArray(base) || base.length !== ZONES)
      throw Error("预设基准应为 34 路阈值");
    return base.map((v) => clamp(pyRound(v * (1.0 + factor)), 1, LEVEL_MAX));
  }
  function validateZones(zones, fwVersion) {
    const limit = gateMax(fwVersion);
    if (!Array.isArray(zones) || !zones.length || zones.length > ZONES)
      throw Error("PRIME 分区参数无效");
    const seen = new Set();
    for (const z of zones) {
      if (!isInt(z?.index, 0, ZONES - 1) || seen.has(z.index))
        throw Error("PRIME 分区序号无效或重复");
      seen.add(z.index);
      // A zone that writes nothing is refused (io/studio_prime.cpp).
      if (z.threshold == null && z.gate == null && z.gain == null)
        throw Error("PRIME 分区未包含阈值、死区或增益");
      if (z.threshold != null && !isInt(z.threshold, 0, LEVEL_MAX))
        throw Error("阈值应为 0～255 的整数");
      if (z.gate != null && !isInt(z.gate, 0, limit))
        throw Error(`死区应为 0～${limit} 的整数`);
      if (z.gain != null && !isInt(z.gain, GAIN_MIN, GAIN_MAX))
        throw Error("增益应为 10～255 的整数（10 = 1.0x）");
      if ((z.gate == null) !== (z.gain == null))
        throw Error("死区与增益需同时写入");
    }
    return zones;
  }
  // Without a firmware version (preset files) the current 4.22+ gate limit
  // applies; the device-specific limit is enforced again when writing.
  function validateParams(p, fwVersion) {
    const limit = fwVersion === undefined ? GATE_MAX : gateMax(fwVersion),
      ok = (a, lo, hi) =>
        Array.isArray(a) && a.length === ZONES && a.every((v) => isInt(v, lo, hi));
    if (
      !p ||
      !ok(p.thresholds, 0, LEVEL_MAX) ||
      !ok(p.gates, 0, limit) ||
      !ok(p.gains, GAIN_MIN, GAIN_MAX)
    )
      throw Error("PRIME 参数无效：检查 34 路阈值、死区与增益");
    return p;
  }
  function validateAdvanced(key, value, fwVersion) {
    const f = features(fwVersion);
    switch (key) {
      case "accLut":
        if (!f.accLut) throw Error("当前 PRIME 固件不支持 ACC LUT（需 4.28+）");
        if (
          !Array.isArray(value) ||
          value.length !== ZONES ||
          value.some(
            (pair) =>
              !Array.isArray(pair) ||
              pair.length !== 2 ||
              !isInt(pair[0], 0, 255) ||
              !isInt(pair[1], 0, 255) ||
              pair[0] > pair[1],
          )
        )
          throw Error("ACC LUT 应为 34 对 lo ≤ hi 的 0～255 整数");
        return value;
      case "aDelay":
        if (!f.aDelay) throw Error("当前 PRIME 固件不支持 A 区延迟（需 4.28+）");
        if (
          !Array.isArray(value) ||
          value.length !== 8 ||
          value.some((v) => v !== null && !isInt(v, 0, A_DELAY_MAX))
        )
          throw Error("A 区延迟应为 8 个 0～1000 ms 的整数");
        return value;
      case "reportRateHz":
        if (!(value === 0 || isInt(value, 60, 1000)))
          throw Error("报点率应为 0（不限）或 60～1000 Hz");
        return value;
      case "zoneFilter":
        if (!f.zoneFilter) throw Error("当前 PRIME 固件不支持单区滤波（需 4.20+）");
      // falls through
      case "filterShift": {
        const levels = FILTER_LEVELS.map(([v]) => v);
        const list = key === "zoneFilter" ? value : [value];
        if (
          !Array.isArray(list) ||
          (key === "zoneFilter" && list.length !== ZONES) ||
          list.some((v) => !levels.includes(v))
        )
          throw Error("滤波档位无效");
        return value;
      }
      case "recipe":
        if (!RECIPE_LEVELS.some(([v]) => v === value))
          throw Error("灵敏度档位无效");
        return value;
      case "adaptive":
      case "agc":
        if (typeof value !== "boolean") throw Error("开关参数无效");
        return value;
      case "baseline":
        if (
          typeof value?.enabled !== "boolean" ||
          !isInt(value.step, 1, 255)
        )
          throw Error("基线追踪参数无效");
        return value;
      case "baseTune":
        // Same bounds the native host enforces for 0x59 (io/studio_prime.cpp).
        if (
          !isInt(value?.idleDiv, 1, BASE_TUNE_DIV_MAX) ||
          !isInt(value.touchDiv, 1, BASE_TUNE_DIV_MAX) ||
          !isInt(value.quietPct, 0, 100)
        )
          throw Error(`BaseTune 参数无效（除数 1～${BASE_TUNE_DIV_MAX}，静默比例 0～100%）`);
        return value;
      default:
        throw Error("未知的 PRIME 高级参数");
    }
  }
  // CMD_TP_A_DELAY_ALL (0x5B): the control centre expects 17 bytes
  // (retcode + 8 × u16) while the 2.47 dispatch table declares 16. Accept both;
  // entries that are not fully present are reported as null ("未知").
  function parseADelayAll(reply) {
    const bytes = Array.from(reply ?? []);
    if (bytes.length !== 16 && bytes.length !== 17)
      throw Error("A 区延迟回包长度无效");
    const data = bytes.slice(1);
    return Array.from({ length: 8 }, (_, i) =>
      2 * i + 1 < data.length
        ? clamp(data[2 * i] | (data[2 * i + 1] << 8), 0, 65535)
        : null,
    );
  }
  const hex = (s, n) => typeof s === "string" && new RegExp(`^[0-9a-f]{${n}}$`).test(s);
  function validateManifest(doc) {
    if (
      !doc ||
      doc.schema !== 1 ||
      doc.device !== "prime-touch-stm32" ||
      !Array.isArray(doc.releases) ||
      !doc.releases.length
    )
      throw Error("PRIME 固件清单格式无效");
    for (const r of doc.releases)
      if (
        typeof r?.version !== "string" ||
        typeof r.filename !== "string" ||
        !isInt(r.size, 4, 131072) ||
        !hex(r.md5, 32) ||
        !hex(r.sha256, 64)
      )
        throw Error("PRIME 固件清单条目无效");
    return doc;
  }
  // Gate 2 + 3 of §5.5: extension/size sanity and the exact hash whitelist.
  function verifyFirmware(file, manifests = [BUILTIN_MANIFEST]) {
    const fail = (reason) => ({ ok: false, reason, message: FIRMWARE_BLOCKED });
    if (!file || typeof file.name !== "string" || !/\.bin$/i.test(file.name))
      return fail("请选择 PRIME .bin 固件文件");
    if (!isInt(file.size, 4, 131072) || file.size % 4)
      return fail("固件大小不在 PRIME Flash 合理范围内");
    if (!hex(file.md5, 32) || !hex(file.sha256, 64))
      return fail("缺少固件哈希");
    for (const doc of manifests) {
      let valid;
      try {
        valid = validateManifest(doc);
      } catch {
        continue;
      }
      const release = valid.releases.find(
        (r) => r.size === file.size && r.md5 === file.md5 && r.sha256 === file.sha256,
      );
      if (release) return { ok: true, release };
    }
    return fail("MD5 / SHA-256 与白名单不一致");
  }

  // ---- V9 one-click auto-tune (Python 3 round / // semantics) ----
  function zoneGroup(index) {
    if (!isInt(index, 0, ZONES - 1)) throw Error("PRIME 分区序号无效");
    return GROUPS.find((g) => index <= GROUP_RANGES[g][1]);
  }
  function groupIndices(group) {
    const r = Object.hasOwn(GROUP_RANGES, group) ? GROUP_RANGES[group] : null;
    if (!r) throw Error("PRIME 分组应为 A～E");
    return Array.from({ length: r[1] - r[0] + 1 }, (_, i) => r[0] + i);
  }
  // Threshold = press mean with `marginPct` % headroom removed.
  function thresholdFromMargin(pressMean, marginPct) {
    const m = clamp(Math.trunc(Number(marginPct) || 0), 0, 99),
      mean = Math.max(0, Math.trunc(Number(pressMean) || 0));
    return clamp(pyRound((mean * (100 - m)) / 100), 1, LEVEL_MAX);
  }
  // Noise gate used by both the auto-gain and fixed-gain paths: idle p95 +
  // margin, falling back to idle max + margin when the press median sits below.
  function noiseGate(idle, pressMed, pressP90, limit, margin) {
    const usableFor = (g) => (pressMed - g > 0 ? pressMed - g : pressP90 - g);
    let gate = clamp(Math.max(2, Math.trunc(pct(idle, 0.95)) + margin), 0, limit);
    if (usableFor(gate) <= 0)
      gate = clamp(Math.max(1, Math.trunc(idle[idle.length - 1]) + Math.max(1, margin)), 0, limit);
    return { gate, usable: usableFor(gate) };
  }
  // V9 per-zone solve. With `fixedGain` the gate is still solved from idle
  // noise and the gain is locked to clamp(fixedGain, 10, 255); otherwise the
  // 2.47 auto-gain `solve` runs. The threshold is derived from the mean shaped
  // press output and `marginPct`.
  function solveZoneV9(idleSamples, pressSamples, options = {}) {
    if (!idleSamples?.length || !pressSamples?.length) return null;
    const fixed =
      typeof options.fixedGain === "number" && Number.isFinite(options.fixedGain);
    const marginPct = options.marginPct ?? CAL_MARGIN_PERCENT_DEFAULT;
    let base;
    if (fixed) {
      const idle = [...idleSamples].sort((a, b) => a - b),
        press = [...pressSamples].sort((a, b) => a - b);
      const limit = options.gateMax ?? GATE_MAX,
        margin = options.idleMargin ?? UNIFORM_IDLE_MARGIN;
      const pressMed = pct(press, 0.5),
        pressP90 = pct(press, 0.9);
      const { gate, usable } = noiseGate(idle, pressMed, pressP90, limit, margin);
      const gain = clamp(Math.trunc(Number(options.fixedGain)), GAIN_MIN, GAIN_MAX);
      const idleMax = idle[idle.length - 1],
        pressOut = shaped(pressMed, gate, gain),
        idleOut = shaped(idleMax, gate, gain);
      base = {
        gate,
        gain,
        info: {
          idleMax,
          idleP95: pct(idle, 0.95),
          idleMed: pct(idle, 0.5),
          pressMed,
          pressP90,
          pressMax: press[press.length - 1],
          usable,
          target: null,
          pressOut,
          idleOut,
          snr: idleOut > 0 ? pressOut / idleOut : Infinity,
        },
      };
    } else {
      base = solve(idleSamples, pressSamples, options);
      if (!base) return null;
    }
    const outs = Array.from(pressSamples, (v) => displayLevel(v, base.gate, base.gain)),
      pressMean = outs.reduce((s, v) => s + v, 0) / outs.length;
    const reachable =
      Math.min(LEVEL_MAX, base.info.pressOut) > Math.min(LEVEL_MAX, base.info.idleOut);
    return {
      gate: base.gate,
      gain: base.gain,
      threshold: thresholdFromMargin(pressMean, marginPct),
      fixedGain: fixed,
      reachable,
      info: { ...base.info, pressMean, marginPct },
    };
  }
  // Sustained crosstalk: p95 of the rolling `sustainFrames` median series
  // (a series shorter than one window uses its own p95).
  function crosstalkSustainedLevel(
    samples,
    sustainFrames = CROSSTALK_SUSTAIN_FRAMES,
    percentile = CROSSTALK_PERCENTILE,
  ) {
    const vals = Array.from(samples ?? [], Number).filter(Number.isFinite);
    if (!vals.length) return 0;
    const w = Math.max(1, Math.trunc(sustainFrames) || 1),
      medians = [];
    const q = clamp(Number(percentile) || 0, 0, 1);
    if (vals.length < w) return Math.max(0, Math.trunc(pct(vals.sort((a, b) => a - b), q)));
    for (let i = 0; i + w <= vals.length; i++)
      medians.push(pct(vals.slice(i, i + w).sort((a, b) => a - b), 0.5));
    return Math.max(0, Math.trunc(pct(medians.sort((a, b) => a - b), q)));
  }
  // Cap a crosstalk-driven increase at PRESS_SENSITIVITY_PERCENT of a known press output.
  function constrainThresholdToCrosstalk(
    threshold,
    crosstalkLevel,
    pressOutput,
    options = {},
  ) {
    const safetyPct = options.safetyPct ?? CROSSTALK_SAFETY_PERCENT,
      minHeadroom = options.minHeadroom ?? CROSSTALK_MIN_HEADROOM,
      sensPct = options.pressSensitivityPct ?? PRESS_SENSITIVITY_PERCENT;
    const current = clamp(Math.trunc(Number(threshold) || 0), 1, LEVEL_MAX),
      level = Math.max(0, Math.trunc(Number(crosstalkLevel) || 0)),
      press = Math.trunc(Number(pressOutput) || 0);
    if (!level) return current;
    const required = level + Math.max(minHeadroom, pyRound((level * safetyPct) / 100)),
      safeLimit = press > 0 ? clamp(Math.floor((press * sensPct) / 100), 1, LEVEL_MAX) : LEVEL_MAX;
    return Math.max(current, Math.min(required, safeLimit));
  }
  // A/B edge recheck: the edge press (weaker than centre) yields its own
  // threshold with `edgeMarginPct` headroom; the lower (always-triggering)
  // of the two is kept.
  function applyEdgeRecheck(
    currentThreshold,
    edgePressMean,
    edgeMarginPct = EDGE_MARGIN_PCT_DEFAULT,
  ) {
    const cur = clamp(Math.trunc(Number(currentThreshold) || 0), 1, LEVEL_MAX);
    if (!Number.isFinite(Number(edgePressMean)) || Number(edgePressMean) <= 0)
      return cur;
    return Math.min(cur, thresholdFromMargin(edgePressMean, edgeMarginPct));
  }
  // V9 「恢复当前值」 uses the upper middle gain in each sorted group.
  function medianFixedGainsFromParams(gains) {
    const list = Array.isArray(gains) ? gains : gains?.gains;
    if (!Array.isArray(list) || list.length !== ZONES || !Array.from(list).every(Number.isFinite))
      throw Error("PRIME 增益应为 34 路数值");
    return Object.fromEntries(
      GROUPS.map((g) => {
        const v = groupIndices(g)
            .map((i) => list[i])
            .sort((a, b) => a - b);
        return [g, clamp(pyRound(v[Math.floor(v.length / 2)]), GAIN_MIN, GAIN_MAX)];
      }),
    );
  }
  // Batch group offset; returns a new params object, only the group's zones
  // change. Deltas outside the V9 bounds are refused; results are clamped.
  function applyGroupOffset(params, group, offsets = {}, fwVersion) {
    const idx = groupIndices(group),
      limit = fwVersion === undefined ? GATE_MAX : gateMax(fwVersion);
    const delta = (key, name) => {
      const v = offsets[key] ?? 0,
        [lo, hi] = GROUP_OFFSET_LIMITS[name];
      if (!isInt(v, lo, hi)) throw Error(`${name} 偏移应为 ${lo}～${hi} 的整数`);
      return v;
    };
    const dThr = delta("thresholdDelta", "threshold"),
      dGate = delta("gateDelta", "gate"),
      dGain = delta("gainDelta", "gain"),
      dFilter = delta("filterDelta", "filter");
    const out = { ...params };
    const shift = (key, d, lo, hi, fix = (v) => v) => {
      if (!d || !Array.isArray(params?.[key])) return;
      if (params[key].length !== ZONES) throw Error(`PRIME ${key} 应为 34 路`);
      out[key] = [...params[key]];
      for (const i of idx) out[key][i] = fix(clamp(out[key][i] + d, lo, hi));
    };
    shift("thresholds", dThr, 1, LEVEL_MAX);
    shift("gates", dGate, 0, limit);
    shift("gains", dGain, GAIN_MIN, GAIN_MAX);
    // Filter level 1 does not exist (FILTER_LEVELS): snap in the move direction.
    const filterKey = Array.isArray(params?.zoneFilter) ? "zoneFilter" : "zoneFilters";
    shift(filterKey, dFilter, 0, 8, (v) => (v === 1 ? (dFilter > 0 ? 2 : 0) : v));
    return out;
  }
  // Import a V9 `PRIME一键校准预设` (snake_case, optionally wrapped) or an
  // ArcDeck camelCase preset. Older presets without fixed gains use auto gain.
  function validateAutoTunePreset(raw) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw))
      throw Error("PRIME 一键校准预设格式无效");
    if (raw.format !== undefined && raw.format !== AUTO_TUNE_PRESET_FORMAT)
      throw Error("不是 PRIME 一键校准预设文件");
    if (raw.version !== undefined && raw.version !== 1)
      throw Error("不支持的 PRIME 一键校准预设版本");
    const src = raw.preset === undefined ? raw : raw.preset;
    if (!src || typeof src !== "object" || Array.isArray(src))
      throw Error("PRIME 一键校准预设格式无效");
    const D = DEFAULT_AUTO_TUNE_PRESET;
    // V9's legacy import falls back to GAIN_DEFAULT (20) with fixed gain off.
    const usesV9Fields = Object.keys(D).some((key) => {
      const snake = key.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
      return snake !== key && Object.hasOwn(src, snake);
    });
    const pick = (o, camel, snake) => (o?.[camel] !== undefined ? o[camel] : o?.[snake]);
    const bool = (v, d, name) => {
      if (v === undefined) return d;
      if (typeof v !== "boolean") throw Error(`预设字段 ${name} 应为布尔值`);
      return v;
    };
    const int = (v, d, lo, hi, name) => {
      if (v === undefined) return d;
      if (!isInt(v, lo, hi)) throw Error(`预设字段 ${name} 应为 ${lo}～${hi} 的整数`);
      return v;
    };
    const groups = (o, name, fn) => {
      if (o !== undefined && (o === null || typeof o !== "object" || Array.isArray(o)))
        throw Error(`预设字段 ${name} 无效`);
      return Object.fromEntries(GROUPS.map((g) => [g, fn(o?.[g], D[name][g], `${name}.${g}`)]));
    };
    const seconds = pick(src, "calibrationSeconds", "calibration_seconds");
    if (seconds !== undefined && !(Number.isFinite(seconds) && seconds > 0 && seconds <= 60))
      throw Error("预设字段 calibrationSeconds 应为 0～60 秒");
    const bt = pick(src, "baselineTarget", "baseline_target");
    if (bt !== undefined && (bt === null || typeof bt !== "object" || Array.isArray(bt)))
      throw Error("预设字段 baselineTarget 无效");
    let rcp = pick(src, "rcpLevel", "rcp_level");
    if (rcp !== undefined) {
      if (isInt(rcp, 0, RECIPE_LEVELS.length - 1)) rcp = RECIPE_LEVELS[rcp][0];
      else if (!RECIPE_LEVELS.some(([v]) => v === rcp))
        throw Error("预设字段 rcpLevel 无效");
    }
    const filterLevels = FILTER_LEVELS.map(([v]) => v);
    return {
      calibrationSeconds: seconds ?? D.calibrationSeconds,
      marginPctByGroup: groups(
        pick(src, "marginPctByGroup", "margin_pct_by_group"),
        "marginPctByGroup",
        (v, d, n) => int(v, d, 0, 99, n),
      ),
      edgeRecheck: bool(pick(src, "edgeRecheck", "edge_recheck"), D.edgeRecheck, "edgeRecheck"),
      edgeMarginPct: int(
        pick(src, "edgeMarginPct", "edge_margin_pct"),
        D.edgeMarginPct,
        0,
        99,
        "edgeMarginPct",
      ),
      baselineTarget: {
        step: int(bt?.step, D.baselineTarget.step, 1, 255, "baselineTarget.step"),
        idleDiv: int(
          pick(bt, "idleDiv", "idle_div") ?? bt?.idle,
          D.baselineTarget.idleDiv,
          1,
          BASE_TUNE_DIV_MAX,
          "baselineTarget.idleDiv",
        ),
        touchDiv: int(
          pick(bt, "touchDiv", "touch_div") ?? bt?.touch,
          D.baselineTarget.touchDiv,
          1,
          BASE_TUNE_DIV_MAX,
          "baselineTarget.touchDiv",
        ),
      },
      rcpLevel: rcp ?? D.rcpLevel,
      uniform: bool(src.uniform, D.uniform, "uniform"),
      uniformThreshold: int(
        pick(src, "uniformThreshold", "uniform_threshold"),
        D.uniformThreshold,
        1,
        LEVEL_MAX,
        "uniformThreshold",
      ),
      uniformReadback: bool(
        pick(src, "uniformReadback", "uniform_readback"),
        D.uniformReadback,
        "uniformReadback",
      ),
      autoApply: bool(pick(src, "autoApply", "auto_apply"), D.autoApply, "autoApply"),
      saveToFlash: bool(pick(src, "saveToFlash", "save_to_flash"), D.saveToFlash, "saveToFlash"),
      fixedGains: groups(pick(src, "fixedGains", "fixed_gains"), "fixedGains", (v, d, n) => {
        const defaultGain = usesV9Fields && src.fixedGains === undefined ? 20 : d.gain;
        if (v === undefined) return { enabled: false, gain: defaultGain };
        if (!v || typeof v !== "object" || Array.isArray(v)) throw Error(`预设字段 ${n} 无效`);
        return {
          enabled: bool(v.enabled, false, `${n}.enabled`),
          gain: int(v.gain, defaultGain, GAIN_MIN, GAIN_MAX, `${n}.gain`),
        };
      }),
      accRanges: groups(pick(src, "accRanges", "acc_ranges"), "accRanges", (v, d, n) => {
        if (v === undefined) return [...d];
        if (!Array.isArray(v) || v.length !== 2 || !isInt(v[0], 0, 8) || !isInt(v[1], 0, 8) || v[0] > v[1])
          throw Error(`预设字段 ${n} 应为 0～8 的 [lo, hi]`);
        return [v[0], v[1]];
      }),
      filterShifts: groups(pick(src, "filterShifts", "filter_shifts"), "filterShifts", (v, d, n) => {
        if (v === undefined) return d;
        if (!filterLevels.includes(v)) throw Error(`预设字段 ${n} 滤波档位无效`);
        return v;
      }),
    };
  }
  const api = {
    ZONES,
    GAIN_SCALE,
    GAIN_MIN,
    GAIN_MAX,
    GATE_MAX,
    GATE_MAX_LEGACY,
    OPT_IDLE_SECONDS,
    OPT_PRESS_WINDOW_MS,
    OPT_PRESS_SETTLE_MS,
    OPT_PRESS_MARGIN,
    OPT_DOMINANCE_GAP,
    OPT_MAX_SAMPLE_GAP_MS,
    OPT_MIN_PRESS_SAMPLES,
    OPT_MIN_PRESS_OUT,
    UNIFORM_TARGET_OUT,
    UNIFORM_IDLE_MARGIN,
    A_DELAY_MAX,
    BASE_TUNE_DIV_MAX,
    FACTORY,
    PRESET_FACTORS,
    FILTER_LEVELS,
    RECIPE_LEVELS,
    ADVANCED_DEFAULTS,
    BUILTIN_MANIFEST,
    FIRMWARE_BLOCKED,
    pyRound,
    versionAtLeast,
    gateMax,
    features,
    shaped,
    displayLevel,
    pct,
    solve,
    pressWindow,
    classifyOptimiserFrame,
    pressHoldProgress,
    calibrationSatisfied,
    presetThresholds,
    validateZones,
    validateParams,
    validateAdvanced,
    parseADelayAll,
    validateManifest,
    verifyFirmware,
    FACTORY_V9,
    FACTORY_255: FACTORY_V9,
    GROUP_RANGES,
    GROUPS,
    EDGE_RECHECK_ZONES,
    GROUP_OFFSET_LIMITS,
    CAL_MARGIN_PERCENT_DEFAULT,
    CROSSTALK_PERCENTILE,
    CROSSTALK_SAFETY_PERCENT,
    CROSSTALK_MIN_HEADROOM,
    CROSSTALK_SUSTAIN_FRAMES,
    PRESS_SENSITIVITY_PERCENT,
    EDGE_MARGIN_PCT_DEFAULT,
    AUTO_TUNE_PRESET_FORMAT,
    DEFAULT_AUTO_TUNE_PRESET,
    zoneGroup,
    groupIndices,
    thresholdFromMargin,
    solveZoneV9,
    crosstalkSustainedLevel,
    constrainThresholdToCrosstalk,
    applyEdgeRecheck,
    medianFixedGainsFromParams,
    applyGroupOffset,
    validateAutoTunePreset,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.ArcDeckPrime = api;
})(typeof window === "undefined" ? globalThis : window);
