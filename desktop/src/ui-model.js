(function (root) {
  "use strict";
  const SCALE = 16384,
    STEPS = 999,
    CURVA_ZONES = 34,
    CURVA_CAL_IDLE_SECONDS = 4.0,
    CURVA_CAL_PRESS_WINDOW_MS = 900,
    CURVA_CAL_PRESS_SETTLE_MS = 150,
    CURVA_CAL_MAX_SAMPLE_GAP_MS = 300,
    CURVA_CAL_MIN_PRESS_SAMPLES = 5,
    CURVA_CAL_DOMINANCE_GAP = 350,
    CURVA_CAL_MAX_IDLE_NOISE = 350;
  const CURVA_CAL_PROFILES = Object.freeze({
    sensitive: Object.freeze({
      id: "sensitive",
      label: "偏灵敏 (25%)",
      ratio: 0.25,
    }),
    standard: Object.freeze({
      id: "standard",
      label: "标准 (35% · 推荐)",
      ratio: 0.35,
    }),
    firm: Object.freeze({
      id: "firm",
      label: "防误触 (45%)",
      ratio: 0.45,
    }),
  });
  // Dictionary lookup restricted to own keys, so "toString" / "constructor"
  // never resolve to Object.prototype members.
  const own = (dict, key) =>
    (typeof key === "string" || typeof key === "number") && Object.hasOwn(dict, key)
      ? dict[key]
      : undefined;
  function curvaPct(sorted, q) {
    return sorted[Math.min(Math.trunc(sorted.length * q), sorted.length - 1)];
  }
  // Firmware baseline absorption window (firmware/src/core.c):
  // A/D (0..7, 18..25) track upward only <= 128; C1/C2 (16..17) <= 500; B/E <= 600.
  function curvaBaselineWindow(zone) {
    if (zone < 8 || (zone >= 18 && zone < 26)) return 128;
    if (zone >= 16 && zone < 18) return 500;
    return 600;
  }
  // Idle baseline, full peak-to-peak / firmware-baseline noise span and trigger-detection margin per logical zone.
  function curvaIdleStats(idleRows, idleFwDeltas = null) {
    if (
      !Array.isArray(idleRows) ||
      idleRows.length !== CURVA_ZONES ||
      idleRows.some((arr) => !Array.isArray(arr) || !arr.length)
    )
      throw Error("Curva 静置采样数据无效");
    const base = Array(CURVA_ZONES),
      noiseMax = Array(CURVA_ZONES),
      onMargin = Array(CURVA_ZONES);
    for (let i = 0; i < CURVA_ZONES; i++) {
      const sorted = [...idleRows[i]].sort((a, b) => a - b);
      const med = curvaPct(sorted, 0.5),
        min = sorted[0],
        max = sorted[sorted.length - 1],
        fwMax =
          Array.isArray(idleFwDeltas?.[i]) && idleFwDeltas[i].length
            ? Math.max(...idleFwDeltas[i])
            : 0,
        // Bound both peak-to-peak raw swings and any live firmware (raw - baseline) offset.
        noise = Math.max(0, max - min, fwMax);
      base[i] = med;
      noiseMax[i] = noise;
      onMargin[i] = Math.max(200, Math.ceil(noise * 2.5 + 120));
    }
    return { base, noiseMax, onMargin };
  }
  // P2-06 enable mask: true for every zone that takes part in calibration,
  // false for a zone disabled on the device (threshold 65535). Without a
  // threshold array every zone is enabled.
  function curvaEnabledMask(thresholds34) {
    return Array.from(
      { length: CURVA_ZONES },
      (_, i) => !(Array.isArray(thresholds34) && thresholds34[i] === 65535),
    );
  }
  // `zones` (default all 34) minus disabled zones, in order, deduplicated.
  function curvaEnabledZones(zones, thresholds34) {
    const mask = curvaEnabledMask(thresholds34),
      list = Array.isArray(zones) ? zones : Array.from({ length: CURVA_ZONES }, (_, i) => i);
    return [...new Set(list)].filter((z) => Number.isInteger(z) && z >= 0 && z < CURVA_ZONES && mask[z]);
  }
  // Returns the worst unstable zone index among `zones` if idle noise/baseline offset exceeds maxNoise, else null.
  function curvaIdleUnstableZone(
    idleStats,
    maxNoise = CURVA_CAL_MAX_IDLE_NOISE,
    zones = null,
  ) {
    if (!idleStats || !Array.isArray(idleStats.noiseMax)) return null;
    const indices = Array.isArray(zones)
      ? zones
      : Array.from({ length: CURVA_ZONES }, (_, i) => i);
    let worst = null,
      worstNoise = maxNoise;
    for (const i of indices) {
      if (idleStats.noiseMax[i] > worstNoise) {
        worst = i;
        worstNoise = idleStats.noiseMax[i];
      }
    }
    return worst;
  }
  // Classify one mapped 34-zone raw frame during Curva per-zone capture.
  // When `options.fwBaseMapped` is provided, target delta is bounded by live
  // firmware `(raw - baseline)` so gradual presses absorbed by firmware baseline
  // are never mistaken for sustained triggerable presses.
  function classifyCurvaFrame(rawMapped, idleStats, target, options = {}) {
    if (
      !Array.isArray(rawMapped) ||
      rawMapped.length !== CURVA_ZONES ||
      !idleStats ||
      !Array.isArray(idleStats.base) ||
      idleStats.base.length !== CURVA_ZONES ||
      !Array.isArray(idleStats.onMargin) ||
      idleStats.onMargin.length !== CURVA_ZONES ||
      !Number.isInteger(target) ||
      target < 0 ||
      target >= CURVA_ZONES
    )
      throw Error("Curva 校准采样帧无效");
    const dominanceGap = options.dominanceGap ?? CURVA_CAL_DOMINANCE_GAP,
      fwBase =
        Array.isArray(options.fwBaseMapped) &&
        options.fwBaseMapped.length === CURVA_ZONES
          ? options.fwBaseMapped
          : null;
    const deltaOf = (i) => {
      const fromIdle = rawMapped[i] - idleStats.base[i];
      const fromFw = fwBase ? rawMapped[i] - fwBase[i] : fromIdle;
      return Math.max(0, Math.min(fromIdle, fromFw));
    };
    const targetDelta = deltaOf(target),
      targetActive = targetDelta > idleStats.onMargin[target];
    // P2-06: `options.enabled` (34 booleans, see curvaEnabledMask) keeps
    // disabled (65535) zones — typically a known-bad channel — from ever
    // being reported as the "wrong" / stronger zone.
    const enabled =
      Array.isArray(options.enabled) && options.enabled.length === CURVA_ZONES
        ? options.enabled
        : null;
    let wrongZone = null,
      wrongDelta = -Infinity;
    for (let i = 0; i < CURVA_ZONES; i++) {
      if (i === target || (enabled && !enabled[i])) continue;
      const d = deltaOf(i);
      if (d > idleStats.onMargin[i] && d > wrongDelta) {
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
  function curvaPressHoldProgress(samples, onMargin, options = {}) {
    const windowMs = options.windowMs ?? CURVA_CAL_PRESS_WINDOW_MS,
      settleMs = options.settleMs ?? CURVA_CAL_PRESS_SETTLE_MS,
      maxGapMs = options.maxGapMs ?? CURVA_CAL_MAX_SAMPLE_GAP_MS,
      totalMs = settleMs + windowMs;
    if (!Array.isArray(samples) || !samples.length)
      return { elapsedMs: 0, totalMs, ratio: 0 };
    const last = samples[samples.length - 1];
    if (last.v <= onMargin) return { elapsedMs: 0, totalMs, ratio: 0 };
    let start = last.t;
    for (let i = samples.length - 2; i >= 0; i--) {
      if (samples[i].v <= onMargin) break;
      if (samples[i + 1].t - samples[i].t > maxGapMs) break;
      start = samples[i].t;
    }
    const elapsedMs = Math.max(0, last.t - start);
    return {
      elapsedMs,
      totalMs,
      ratio: totalMs > 0 ? Math.max(0, Math.min(1, elapsedMs / totalMs)) : 1,
    };
  }
  function curvaPressWindow(samples, onMargin, options = {}) {
    const windowMs = options.windowMs ?? CURVA_CAL_PRESS_WINDOW_MS,
      settleMs = options.settleMs ?? CURVA_CAL_PRESS_SETTLE_MS,
      maxGapMs = options.maxGapMs ?? CURVA_CAL_MAX_SAMPLE_GAP_MS;
    let start = null,
      prevT = null;
    for (const { t, v } of samples) {
      if (v <= onMargin || (prevT !== null && t - prevT > maxGapMs)) {
        start = v > onMargin ? t : null;
        prevT = v > onMargin ? t : null;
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
  // Validate a 1 s steady press on one Curva zone and summarize signal/noise.
  // Returns null if samples are too few, noise floor exceeds representable range,
  // or signal headroom above noise / firmware baseline-absorption window is insufficient.
  function curvaMeasureZone(idleBase, noiseMax, pressDeltas, options = {}) {
    const minSamples = options.minSamples ?? CURVA_CAL_MIN_PRESS_SAMPLES;
    if (!Array.isArray(pressDeltas) || pressDeltas.length < minSamples)
      return null;
    const sorted = [...pressDeltas].sort((a, b) => a - b);
    const pressP10 = curvaPct(sorted, 0.1),
      pressMed = curvaPct(sorted, 0.5),
      pressP90 = curvaPct(sorted, 0.9);
    // Keep threshold >= 4*noiseMax + 160 so even A/D dynamic release (threshold/2)
    // stays safely above peak-to-peak idle noise without sticking.
    const minSafeRaw = Math.max(250, Math.ceil(noiseMax * 4 + 160)),
      maxThresholdRaw = thresholdRaw(STEPS);
    if (minSafeRaw > maxThresholdRaw) return null;
    const fwWindow = Number.isInteger(options.zone)
      ? curvaBaselineWindow(options.zone)
      : 600;
    if (fwWindow >= 500 && pressP10 < fwWindow + 50) return null;
    const minPress = Math.max(
      minSafeRaw + 200,
      Math.ceil(minSafeRaw * 1.4),
      fwWindow >= 500 ? fwWindow + 150 : 0,
    );
    if (pressMed < minPress) return null;
    return { idleBase, noiseMax, pressMed, pressP90, minSafeRaw };
  }
  // Convert a measured Curva zone into a concrete threshold for a feel profile.
  function curvaSolveThreshold(measurement, profile = "standard") {
    const p = own(CURVA_CAL_PROFILES, profile) ?? CURVA_CAL_PROFILES.standard;
    const maxThresholdRaw = thresholdRaw(STEPS),
      lo = Math.min(maxThresholdRaw, measurement.minSafeRaw),
      hi = Math.min(
        maxThresholdRaw,
        Math.max(lo, Math.round(measurement.pressMed * 0.75)),
      );
    const targetRaw = Math.max(
      lo,
      Math.min(hi, Math.round(measurement.pressMed * p.ratio)),
    );
    let display = Math.max(1, Math.min(STEPS, thresholdDisplay(targetRaw)));
    while (display < STEPS && thresholdRaw(display) < lo) display++;
    return {
      display,
      raw: thresholdRaw(display),
      pressDisplay: intensity(
        measurement.idleBase + measurement.pressMed,
        measurement.idleBase,
      ),
      noiseDisplay: intensity(
        measurement.idleBase + measurement.noiseMax,
        measurement.idleBase,
      ),
    };
  }
  function thresholdDisplay(raw) {
    return raw === 65535
      ? 0
      : Math.min(998, Math.floor((raw * STEPS) / SCALE)) + 1;
  }
  function thresholdRaw(display) {
    if (!Number.isInteger(display) || display < 1 || display > 999)
      throw Error("灵敏度应为 1～999 的整数");
    // Keep the legacy display scale; choose the first integer which reads back
    // as the requested value instead of reproducing the old EXE's floor bias.
    return display === 1 ? 16 : Math.ceil(((display - 1) * SCALE) / STEPS);
  }
  // Curva live delta d (raw - baseline) on the same 1..999 scale as the
  // threshold, so d >= T_on reads as display(d) >= thresholdDisplay(T_on).
  // No signal (d <= 0) reads 0; non-numbers read null.
  function curvaDeltaDisplay(d) {
    if (!Number.isFinite(d)) return null;
    if (d <= 0) return 0;
    return Math.min(998, Math.floor((d * STEPS) / SCALE)) + 1;
  }
  function intensity(raw, baseline) {
    return Math.max(
      0,
      Math.min(999, Math.round(((raw - baseline) * STEPS) / SCALE)),
    );
  }
  // Logical zone → physical input, inverse of docs/reference/curva-legacy.ini.
  // Keep this historical wiring unchanged for original INI imports.
  const CURVA_LEGACY_MAP = Object.freeze([
    32, 28, 23, 19, 15, 11, 6, 2, 33, 29, 24, 20, 16, 12, 7, 3, 27, 9,
    0, 30, 25, 21, 17, 13, 8, 4, 1, 31, 26, 22, 18, 14, 10, 5,
  ]);
  // Curva Zero v1 current wiring exchanges just C2 (17) and E7 (32).
  const CURVA_ZERO_MAP = Object.freeze(swapMapping(CURVA_LEGACY_MAP, 17, 10));
  // The snapshot's global flag can mean that only some channels have a base.
  function curvaSnapshotDelta(s, ch) {
    const base = s?.baseline?.[ch], raw = s?.raw?.[ch];
    return s?.calibrated && Number.isInteger(ch) && Number.isFinite(raw) &&
      Number.isFinite(base) && base > 0 && base < 65535 ? raw - base : null;
  }
  async function readCurvaReceive(action) {
    const config = await action("read");
    const link = await action("psoc-link-read");
    const state = await action("snapshot");
    if (![0, 1].includes(config?.psocFormat) || !link?.supported ||
        ![230400, 222222].includes(link.baud) || typeof state?.dirty !== "boolean")
      throw Error("无法核对设备的格式、速率或主配置状态");
    return { config, baud: link.baud, state };
  }
  // cmd6 saves ALL 121 bytes; never construct this write from UI drafts.
  // cmd16 is a separate commit. Do not imply an atomic or automatic rollback.
  async function saveCurvaReceive(action, psocFormat, baud) {
    if (![0, 1].includes(psocFormat) || ![230400, 222222].includes(baud))
      throw Error("触摸格式或速率无效");
    const { config, state } = await readCurvaReceive(action);
    if (state.game) throw Error("游戏会话中，未写入触摸设置");
    if (state.dirty) {
      const restore = config.psocFormat !== psocFormat
        ? "先将格式选回" + (config.psocFormat ? "新格式" : "旧格式") + "，" : "";
      throw Error("主配置有未保存的参数。" + restore + "到「参数与映射」核对并保存主配置后再重试。");
    }
    const next = { ...config, psocFormat };
    const matches = (actual) => actual && Object.keys(next).every(
      (k) => JSON.stringify(actual[k]) === JSON.stringify(next[k]));
    let stage = "格式未更改，速率保存未确认";
    try {
      if (config.psocFormat !== psocFormat) {
        stage = "格式应用未确认，速率未写入";
        const applied = await action("apply", next);
        if (!matches(applied)) throw Error("主配置读回不一致，未保存");
        stage = "格式已应用但保存未确认，速率未写入";
        if (await action("save") !== true) throw Error("未收到保存确认");
        stage = "格式已保存，速率保存未确认";
      }
      const result = await action("psoc-link-apply", baud);
      if (!result?.supported || result.baud !== baud) throw Error("速率读回不一致");
      stage = "已收到保存确认，最终核对失败";
      const actual = await readCurvaReceive(action);
      if (actual.baud !== baud || !matches(actual.config))
        throw Error("主配置或速率读回不一致");
      if (actual.state.dirty || actual.state.linkDirty === true)
        throw Error("设备仍有未保存参数");
      return actual;
    } catch (error) {
      throw Error(stage + "：" + error.message);
    }
  }
  function swapMapping(mapping, index, value) {
    if (!Number.isInteger(value) || value < 0 || value > 33)
      throw Error("物理通道应为 0～33 的整数");
    const next = [...mapping],
      other = next.indexOf(value),
      old = next[index];
    next[index] = value;
    if (other !== index && other >= 0) next[other] = old;
    return next;
  }
  function keyUsage(code) {
    if (/^Key[A-Z]$/.test(code)) return code.charCodeAt(3) - 65 + 4;
    if (/^Digit[1-9]$/.test(code)) return Number(code.at(-1)) + 29;
    if (code === "Digit0") return 39;
    if (/^F([1-9]|1[0-2])$/.test(code)) return Number(code.slice(1)) + 57;
    return (
      own({
        Enter: 40,
        Escape: 41,
        Backspace: 42,
        Tab: 43,
        Space: 44,
        Minus: 45,
        Equal: 46,
        BracketLeft: 47,
        BracketRight: 48,
        Backslash: 49,
        Semicolon: 51,
        Quote: 52,
        Backquote: 53,
        Comma: 54,
        Period: 55,
        Slash: 56,
        Insert: 73,
        Home: 74,
        PageUp: 75,
        Delete: 76,
        End: 77,
        PageDown: 78,
        ArrowRight: 79,
        ArrowLeft: 80,
        ArrowDown: 81,
        ArrowUp: 82,
      }, code) ?? null
    );
  }
  function keyName(usage) {
    if (usage >= 4 && usage <= 29) return String.fromCharCode(usage - 4 + 65);
    if (usage >= 30 && usage <= 38) return String(usage - 29);
    if (usage >= 58 && usage <= 69) return "F" + (usage - 57);
    return (
      own({
        0: "未绑定",
        39: "0",
        40: "Enter",
        41: "Esc",
        42: "退格",
        43: "Tab",
        44: "空格",
        73: "Insert",
        74: "Home",
        75: "PageUp",
        76: "Delete",
        77: "End",
        78: "PageDown",
        79: "→",
        80: "←",
        81: "↓",
        82: "↑",
      }, usage) ?? "键码 " + usage
    );
  }
  // The original Curva Zero firmware scanned all 14 inputs but returned
  // a hardcoded 8+2 mask. Do not extrapolate to unknown boards or PRIME.
  function inputSupportMask(backend, info) {
    const mask = info?.inputPresenceMask;
    if (!Number.isInteger(mask)) return null;
    if (backend === "curva" && info.product === "Curva RP2040-Zero" &&
        info.psocLink === 1 && mask === 1023)
      return 0x3fff;
    return mask & 0x3fff;
  }
  // Curva cmd1 capability 6 (curva_button_presence): the host attaches
  // `buttonPresenceMask` to every snapshot. Bit 0..7 = live physical
  // presence of the A1..A8 optical keys (hot-plug aware); the six function
  // keys (bit 8..13) are always present. null = legacy firmware / non-Curva
  // (field absent) → keep the inputPresenceMask / optical-lab fallback.
  function curvaButtonPresence(snapshot) {
    const mask = snapshot?.buttonPresenceMask;
    return Number.isInteger(mask) ? 0x3f00 | (mask & 0xff) : null;
  }
  function curvaInputSummary(reported, observed, prefs, live = null) {
    const describe = (bits) =>
      `${countBits(bits & 255)} 主键 / ${countBits((bits >>> 8) & 63)} 功能键`;
    const manual = prefs.presenceMode === "manual";
    return {
      count: "本次按过 " + describe(observed),
      hint: Number.isInteger(live) ? "实时检测在位 " + countBits(live & 255) + " 主键 / 6 功能键"
        : manual ? "手动显示 " + countBits(prefs.manualMask & 255) + " 主键 / 6 功能键"
        : reported === null ? "未报告支持数量，未按过的键待验证"
        : "支持 " + describe(reported) + "，未按过的键待验证",
    };
  }
  // Firmware live presence (`live`, see curvaButtonPresence) is hardware
  // truth: it drives the eight main keys directly and supersedes both the
  // manual display and the optical lab. Without it, a manually chosen
  // display stays authoritative and an unqualified contact or stale probe is
  // not proof of removal. Six ordinary switches are always assignable; the
  // separate snapshot button bits alone light them up.
  function curvaVisibleKeys(mask, prefs, optics, buttons, live = null) {
    if (Number.isInteger(live)) return 0x3f00 | (live & 0xff);
    const removed = prefs.presenceMode === "manual" || !optics || optics.paused
      ? 0 : optics.selected & optics.verified & optics.floating & ~optics.present & ~buttons;
    return 0x3f00 | (mask & 0xff & ~removed);
  }
  // The wire's "verified" bit only qualifies a rest/press/rest gesture.
  // A capacitive or biased open input may mimic that sequence. Require the
  // live session to also witness a floating state and recovery before showing
  // it as present. Never manufacture evidence from a timeout or game pause.
  function curvaOpticalEvidence(previous, next) {
    if (!next?.selected) return null;
    const prior = previous?.selected === next.selected ? previous : null;
    const eligible = next.selected & next.verified;
    const opened = next.paused ? 0
      : eligible & ((prior?.opened ?? 0) | (next.floating & ~next.present));
    const restored = eligible & ((prior?.restored ?? 0) | (opened & next.present));
    return { ...next, opened, restored };
  }
  function curvaOpticalText(s) {
    if (!s?.selected) return "仅本次连接有效。只测有源光眼，先试一个主键；不改键位和极性。";
    if (s.paused) return "检测已暂停。游戏、维护或校准期间不探测光眼。";
    const list = (bits) => Array.from({ length: 8 }, (_, i) => bits & (1 << i) ? i + 1 : 0)
      .filter(Boolean).join("、");
    const parts = [];
    const present = s.present & s.restored;
    const provisional = s.present & ~present;
    if (present) parts.push("已观测到断开和恢复，在位 " + list(present));
    if (provisional) parts.push("候选 " + list(provisional) + "（只见按放，待验证信号断开和恢复）");
    const off = s.verified & s.floating & ~s.present;
    if (off) parts.push("信号已断开 " + list(off));
    const open = s.floating & ~s.verified;
    if (open) parts.push("未验证 " + list(open) + "（浮空或开漏，无法判断接线）");
    const press = s.ready & ~s.down;
    if (press) parts.push("请按住 " + list(press) + " 约半秒");
    const release = s.down & ~s.verified;
    if (release) parts.push("请松开 " + list(release));
    const wait = s.selected & ~(s.present | s.floating | press | release);
    if (wait) parts.push("待确认 " + list(wait) + "，请保持松开");
    return parts.join("；");
  }
  function presence(reported, observed, prefs) {
    if (prefs.presenceMode === "manual") return prefs.manualMask & 0x3fff;
    return Number.isInteger(reported) ? reported & 0x3fff : observed & 0x3fff;
  }
  function countBits(mask) {
    let n = 0;
    for (; mask; mask >>>= 1) n += mask & 1;
    return n;
  }
  // 34-zone trigger bitmask (bit i = zone i) as 0x + 9 hex digits.
  function triggerMask(active) {
    let lo = 0,
      hi = 0;
    for (let i = 0; i < 34; i++)
      if (active?.[i]) {
        if (i < 32) lo |= 1 << i;
        else hi |= 1 << (i - 32);
      }
    return (
      "0x" +
      hi.toString(16).toUpperCase() +
      (lo >>> 0).toString(16).toUpperCase().padStart(8, "0")
    );
  }
  // Zone shown by the overview statistics: the selected zone, else the
  // strongest one right now (null when nothing is selected or touched).
  function focusZone(selected, levels) {
    if (Number.isInteger(selected)) return selected;
    let best = null;
    (levels || []).forEach((v, i) => {
      if (v > 0 && (best === null || v > levels[best])) best = i;
    });
    return best;
  }
  const CURVA_DEFAULT_DISPLAY_THRESHOLD = 122,
    CURVA_PRESET_STEP = 10,
    METRONOME_PERIOD_MS = 600,
    METRONOME_TAPS = 10,
    METRONOME_MAX_UI_DELAY_MS = 500;
  function curvaPresetDisplay(baseDisplay34, level) {
    if (!Number.isInteger(level) || level < -5 || level > 5)
      throw Error("全局灵敏度档位应为 -5～+5 的整数");
    return Array.from({ length: CURVA_ZONES }, (_, i) => {
      const base =
        Number.isInteger(baseDisplay34?.[i]) &&
        baseDisplay34[i] >= 0 &&
        baseDisplay34[i] <= STEPS
          ? baseDisplay34[i]
          : CURVA_DEFAULT_DISPLAY_THRESHOLD;
      if (base === 0) return 0;
      return Math.max(1, Math.min(STEPS, base - level * CURVA_PRESET_STEP));
    });
  }
  function curvaPresetThresholds(baseDisplay34, level) {
    return curvaPresetDisplay(baseDisplay34, level).map((d) =>
      d === 0 ? 65535 : thresholdRaw(d),
    );
  }
  // ---- Curva per-zone disable + 1..999 display (ASTRA P2-02) ----
  // 65535 is the firmware's explicit "zone disabled" sentinel; the UI never
  // shows it (nor any other raw count) and only ever speaks 1..999.
  const CURVA_ZONE_DISABLED_RAW = 65535;
  const curvaZoneDisabled = (raw) => raw === CURVA_ZONE_DISABLED_RAW;
  // Stored per-device base (display 1..999); 0 / invalid → default 122.
  function curvaNormalizeBase(base34) {
    return Array.from({ length: CURVA_ZONES }, (_, i) => {
      const d = Array.isArray(base34) ? base34[i] : undefined;
      return Number.isInteger(d) && d >= 1 && d <= STEPS
        ? d
        : CURVA_DEFAULT_DISPLAY_THRESHOLD;
    });
  }
  // Partial base patch after a calibration: only `zones` that were measured
  // and are enabled on the device take the new value; disabled and failed
  // zones keep their previous non-zero base (so "取消禁用" can restore it).
  function curvaPatchBase(oldBase34, rawThresholds34, zones) {
    const next = curvaNormalizeBase(oldBase34);
    if (!Array.isArray(rawThresholds34) || rawThresholds34.length !== CURVA_ZONES)
      return next;
    for (const z of Array.isArray(zones) ? zones : []) {
      if (!Number.isInteger(z) || z < 0 || z >= CURVA_ZONES) continue;
      const raw = rawThresholds34[z];
      if (!Number.isInteger(raw) || raw < 1 || raw >= CURVA_ZONE_DISABLED_RAW)
        continue;
      next[z] = thresholdDisplay(raw);
    }
    return next;
  }
  // Raw threshold the disable switch writes: 65535 to disable, else the
  // zone's stored base sensitivity (default 122) shifted to the global level
  // currently in effect (base - level × 10, clamped 1..999), so a zone that
  // sat out a preset change comes back in step with the other zones.
  function curvaZoneToggleRaw(base34, zone, disabled, level = 0) {
    if (!Number.isInteger(zone) || zone < 0 || zone >= CURVA_ZONES)
      throw Error("分区编号无效");
    if (disabled) return CURVA_ZONE_DISABLED_RAW;
    const lv = Number.isInteger(level) && level >= -5 && level <= 5 ? level : 0;
    return thresholdRaw(curvaPresetDisplay(curvaNormalizeBase(base34), lv)[zone]);
  }
  // True when a manual edit changed the sensitivity of at least one zone that
  // is enabled both before and after (disable / enable toggles do not count).
  function curvaSensitivityEdited(beforeRaw34, afterRaw34) {
    if (
      !Array.isArray(beforeRaw34) ||
      !Array.isArray(afterRaw34) ||
      beforeRaw34.length !== CURVA_ZONES ||
      afterRaw34.length !== CURVA_ZONES
    )
      return false;
    return afterRaw34.some((raw, i) => {
      const old = beforeRaw34[i];
      if (curvaZoneDisabled(raw) || curvaZoneDisabled(old)) return false;
      if (!Number.isInteger(raw) || !Number.isInteger(old)) return false;
      return thresholdDisplay(raw) !== thresholdDisplay(old);
    });
  }
  // After a manual per-zone edit the user's current values become the new
  // level-0 base: every enabled zone takes its current sensitivity, disabled
  // zones keep their previous non-zero base. Later -5..+5 presets then shift
  // the hand-tuned values by ±10 per level instead of overwriting them.
  function curvaRebaseFromThresholds(oldBase34, rawThresholds34) {
    return curvaPatchBase(
      oldBase34,
      rawThresholds34,
      Array.from({ length: CURVA_ZONES }, (_, i) => i),
    );
  }
  // Batch threshold writes ("应用到所选 / 应用到全部") never touch a zone that
  // is disabled on the device: 65535 stays 65535 — only the per-zone switch
  // re-enables it. Returns the zones to write and the disabled ones skipped.
  function curvaBatchThresholdTargets(indices, rawThresholds34) {
    const seen = new Set(),
      targets = [],
      skipped = [];
    for (const z of Array.isArray(indices) ? indices : []) {
      if (!Number.isInteger(z) || z < 0 || z >= CURVA_ZONES || seen.has(z)) continue;
      seen.add(z);
      if (Array.isArray(rawThresholds34) && curvaZoneDisabled(rawThresholds34[z])) skipped.push(z);
      else targets.push(z);
    }
    return { targets, skipped };
  }
  // One zone's trigger / release line on the 1..999 scale. The release line
  // is firmware fixed at 13/20 T and is shown on the same scale.
  function curvaThresholdView(raw) {
    if (curvaZoneDisabled(raw))
      return { disabled: true, display: null, release: null, text: "已禁用" };
    if (!Number.isInteger(raw) || raw < 1 || raw > CURVA_ZONE_DISABLED_RAW - 1)
      return { disabled: false, display: null, release: null, text: "—" };
    const display = thresholdDisplay(raw),
      release = thresholdDisplay(Math.round((raw * 13) / 20));
    return { disabled: false, display, release, text: `${display} · 释放 ${release}` };
  }
  // Old firmware in ITO 稳星 mode rewrites 65535 to 65534 (always-on noise
  // floor), so the switch is locked there until the firmware is upgraded.
  function curvaZoneDisableSupport(capabilities, touchMode) {
    if (capabilities?.curvaZoneDisable === false && touchMode === 2)
      return {
        allowed: false,
        hint: "当前固件在 ITO 稳星模式下不支持禁用分区，请先升级 Curva 固件",
      };
    return { allowed: true, hint: "" };
  }
  // `preferredLevel` (the level the user last picked on this device) wins
  // when it matches: once thresholds clamp at 1 (or 999) several levels map
  // to identical values, and the fixed search order alone would report 0.
  function curvaMatchPreset(rawThresholds34, baseDisplay34, preferredLevel = null) {
    if (
      !Array.isArray(rawThresholds34) ||
      rawThresholds34.length !== CURVA_ZONES
    )
      return null;
    const current = rawThresholds34.map((r) => thresholdDisplay(r));
    const order = [0, -1, 1, -2, 2, -3, 3, -4, 4, -5, 5];
    if (
      Number.isInteger(preferredLevel) &&
      preferredLevel >= -5 &&
      preferredLevel <= 5
    )
      order.unshift(preferredLevel);
    for (const level of order) {
      const expected = curvaPresetDisplay(baseDisplay34, level);
      if (expected.every((v, i) => v === current[i])) return level;
    }
    return null;
  }
  function metronomeMedian(values) {
    if (!Array.isArray(values) || !values.length) return 0;
    const s = [...values].sort((a, b) => a - b);
    const trimmed = s.length >= 5 ? s.slice(1, -1) : s;
    const mid = Math.floor(trimmed.length / 2);
    return trimmed.length % 2
      ? trimmed[mid]
      : (trimmed[mid - 1] + trimmed[mid]) / 2;
  }
  function metronomeBeatOffset(
    tapTimeMs,
    beat0Ms,
    periodMs = METRONOME_PERIOD_MS,
  ) {
    const rel = tapTimeMs - beat0Ms;
    const nearest = Math.round(rel / periodMs) * periodMs;
    return Math.round(rel - nearest);
  }
  function metronomeSummarize(touchOffsets, buttonOffsets, options = {}) {
    if (
      !Array.isArray(touchOffsets) ||
      !touchOffsets.length ||
      !Array.isArray(buttonOffsets) ||
      !buttonOffsets.length
    )
      throw Error("节拍采样数据不足");
    const existingTouchDelayMs = Number.isFinite(options.existingTouchDelayMs)
        ? options.existingTouchDelayMs
        : 0,
      existingButtonDelayMs = Number.isFinite(options.existingButtonDelayMs)
        ? options.existingButtonDelayMs
        : 0,
      buttonCadenceBiasMs = Number.isFinite(options.buttonCadenceBiasMs)
        ? options.buttonCadenceBiasMs
        : 0,
      maxDelayMs = Number.isInteger(options.maxDelayMs)
        ? options.maxDelayMs
        : METRONOME_MAX_UI_DELAY_MS;
    const touchMs = Math.round(metronomeMedian(touchOffsets)),
      buttonMs = Math.round(metronomeMedian(buttonOffsets));
    const touchJitterMs = Math.round(
        metronomeMedian(touchOffsets.map((v) => Math.abs(v - touchMs))),
      ),
      buttonJitterMs = Math.round(
        metronomeMedian(buttonOffsets.map((v) => Math.abs(v - buttonMs))),
      );
    const rawTouchMs = touchMs - existingTouchDelayMs,
      rawButtonMs = buttonMs - existingButtonDelayMs - buttonCadenceBiasMs,
      diffMs = Math.round(rawTouchMs - rawButtonMs);
    let faster = "aligned",
      recommendedTouchDelayMs = 0,
      recommendedButtonDelayMs = 0;
    if (diffMs < -2) {
      faster = "touch";
      recommendedTouchDelayMs = Math.min(maxDelayMs, Math.max(0, -diffMs));
    } else if (diffMs > 2) {
      faster = "button";
      recommendedButtonDelayMs = Math.min(maxDelayMs, Math.max(0, diffMs));
    }
    return {
      touchMs,
      buttonMs,
      rawTouchMs,
      rawButtonMs,
      diffMs,
      absDiffMs: Math.abs(diffMs),
      faster,
      recommendedTouchDelayMs,
      recommendedButtonDelayMs,
      touchJitterMs,
      buttonJitterMs,
    };
  }
  const preferences = () => ({
    presenceMode: "auto",
    manualMask: 1023,
    lightOnConnect: true,
    lightColor: "#579bff",
    lightBrightness: 50,
    lightBrightnessScale: 100,
    lightIdleMinutes: 3,
    lightIdleMode: "sleep",
    lightingConfigured: false,
  });
  function validatePreferences(p) {
    if (!p || typeof p !== "object") throw Error("设置内容无效");
    const legacyBrightness =
      p.lightBrightnessScale === undefined &&
      Number.isInteger(p.lightBrightness) &&
      p.lightBrightness >= 1 &&
      p.lightBrightness <= 20;
    p = { ...preferences(), ...p };
    if (legacyBrightness) p.lightBrightness = p.lightBrightness * 5;
    if (
      !p ||
      !["auto", "manual"].includes(p.presenceMode) ||
      !Number.isInteger(p.manualMask) ||
      p.manualMask < 0 ||
      p.manualMask > 16383 ||
      typeof p.lightOnConnect !== "boolean" ||
      !/^#[0-9a-fA-F]{6}$/.test(p.lightColor) ||
      !Number.isInteger(p.lightBrightness) ||
      p.lightBrightness < 0 ||
      p.lightBrightness > 100 ||
      p.lightBrightnessScale !== 100 ||
      !Number.isInteger(p.lightIdleMinutes) ||
      p.lightIdleMinutes < 1 ||
      p.lightIdleMinutes > 30 ||
      !["sleep", "solid", "breathe", "gradient"].includes(p.lightIdleMode) ||
      typeof p.lightingConfigured !== "boolean"
    )
      throw Error("设置内容无效");
    return p;
  }
  // ---- Card reader (NFC_READER_CONTRACT.md §4) ----
  const NFC_RECENT_LIMIT = 5,
    NFC_IDLE_MODES = Object.freeze(["sleep", "solid", "breathe", "gradient"]),
    NFC_SLEEP_MINUTES = Object.freeze([1, 3, 5, 10, 30]);
  const nfcLightDefaults = () => ({
    color: "#7ce3c6",
    brightness: 65,
    flashOnTap: true,
    idleMode: "breathe",
    sleepMinutes: 5,
  });
  // Masks the middle of a card number for the "最近刷卡" chips: first 4 +
  // "••••" + last 4. Shorter IDs show fewer edge characters so that at least
  // one original character is always hidden (ABCD -> A••D, 12345678 -> 12••••78).
  function maskCardId(id) {
    const s = String(id ?? "");
    if (!s) return "";
    const n = s.length;
    if (n <= 2) return "••••";
    if (n <= 4) return s[0] + "••" + s[n - 1];
    if (n <= 8) return s.slice(0, 2) + "••••" + s.slice(-2);
    return s.slice(0, 4) + "••••" + s.slice(-4);
  }
  function groupThousands(digits) {
    return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  }
  // Integer minor units only (CNY = 分, JPY = 円); never goes through floats.
  // Returns null when there is no displayable balance.
  function formatCardBalance(balance, currency) {
    if (!Number.isInteger(balance)) return null;
    const sign = balance < 0 ? "-" : "",
      abs = Math.abs(balance);
    if (currency === "CNY")
      return (
        "¥ " +
        sign +
        groupThousands(String(Math.trunc(abs / 100))) +
        "." +
        String(abs % 100).padStart(2, "0")
      );
    if (currency === "JPY") return "¥ " + sign + groupThousands(String(abs));
    return null;
  }
  // Recent taps live in page memory only (never persisted). Newest first, at
  // most 5; the same type + id moves to the top with its latest balance/time.
  function pushRecentCard(list, card, at = Date.now(), limit = NFC_RECENT_LIMIT) {
    if (!card || typeof card.type !== "string" || typeof card.id !== "string")
      return Array.isArray(list) ? [...list] : [];
    const entry = {
      type: card.type,
      id: card.id,
      hasBalance: card.hasBalance === true,
      balance: card.hasBalance === true ? card.balance : null,
      currency: card.hasBalance === true ? card.currency : null,
      at,
    };
    return [
      entry,
      ...(Array.isArray(list) ? list : []).filter(
        (c) => !(c.type === entry.type && c.id === entry.id),
      ),
    ].slice(0, limit);
  }
  // Builds the NfcLightRequest for `nfc-light-apply` (contract §4.2).
  function validateNfcLight(req) {
    const r = { ...nfcLightDefaults(), ...(req || {}) };
    if (
      !/^#[0-9a-fA-F]{6}$/.test(r.color) ||
      !Number.isInteger(r.brightness) ||
      r.brightness < 0 ||
      r.brightness > 100 ||
      typeof r.flashOnTap !== "boolean" ||
      !NFC_IDLE_MODES.includes(r.idleMode) ||
      !NFC_SLEEP_MINUTES.includes(r.sleepMinutes)
    )
      throw Error("读卡器灯光设置无效");
    return {
      color: r.color.toLowerCase(),
      brightness: r.brightness,
      flashOnTap: r.flashOnTap,
      idleMode: r.idleMode,
      sleepMinutes: r.sleepMinutes,
    };
  }
  // ---- Curva ITO 稳星 (docs/CURVA_ITO_ULTIMATE_SPEC.md v2.0 §2.1 / §3) ----
  // Pure host-side diagnostics: nothing here feeds back into realtime touch
  // decisions in firmware. All thresholds `T` are raw delta counts (`T_on`),
  // released by firmware at `20 * d < 13 * T` (0.65 T, not user adjustable).
  const CURVA_TOUCH_MODES = Object.freeze([
    Object.freeze({
      id: 0,
      key: "classic",
      name: "经典 Curva (v1.6.1)",
      mode: 0,
      label: "经典 v1.6.1",
      recommended: false,
    }),
    Object.freeze({
      id: 1,
      key: "classic-plus",
      name: "经典增强 (v1.7+1.8)",
      mode: 1,
      label: "经典增强 v1.7+1.8",
      recommended: false,
    }),
    Object.freeze({
      id: 2,
      key: "ito-steady",
      name: "ITO 稳星（推荐）",
      mode: 2,
      label: "ITO 稳星（推荐）",
      recommended: true,
    }),
  ]);
  const CURVA_TOUCH_MODE_DEFAULT = 2,
    CURVA_ITO_SAT_HIGH = 58000, // idle raw above this = trace saturated
    CURVA_ITO_CAL_FRAMES = 16, // firmware confirmed-empty calibration window
    CURVA_ITO_T_MIN = 64,
    CURVA_ITO_T_MAX = 65534,
    CURVA_ITO_RELEASE_NUM = 13, // release line = 13/20 T
    CURVA_ITO_RELEASE_DEN = 20,
    CURVA_ITO_RATIO_AD = 0.45, // A/D outer ring: T_on = 45% of light-press p50
    CURVA_ITO_RATIO_BCE = 0.35, // B/C/E: 35%
    CURVA_ITO_P05_HEADROOM = 0.85, // T_on <= 85% of weakest (p05) light press
    CURVA_ITO_XTALK_REPORT_PCT = 30, // arrows drawn from this rise upward
    CURVA_ITO_XTALK_WARN_PCT = 50,
    CURVA_ITO_XTALK_RED_PCT = 70, // strictly above = 理线红线
    CURVA_ITO_L1_MAX_STEP = 0.25, // L1 moves T by at most ±25% per run
    CURVA_ITO_L1_MIN_TAPS = 3,
    CURVA_ITO_L1_MIN_MARGIN = 1.25, // weakest taps should reach 1.25 T
    CURVA_ITO_SNR_RED = 4, // T_on / sigma
    CURVA_ITO_SNR_WARN = 8,
    CURVA_ITO_FLOAT_MIN_ZONES = 12, // this many noisy zones at once = mains hum
    CURVA_ITO_GAP8_WARN = 10;
  const CURVA_HEALTH_VERDICTS = Object.freeze({
    saturation: Object.freeze({
      label: "走线饱和",
      verdict: "走线寄生电容逼近饱和",
      hint: "空载读数顶满或为 0：检查该区走线是否过长、短路或断线",
    }),
    contact: Object.freeze({
      label: "导电布接触/虚焊",
      verdict: "检查导电布接触或焊点",
      hint: "该区信号不稳：压实导电布，检查 PSoC 焊点与排线后重测",
    }),
    float: Object.freeze({
      label: "浮地50Hz/换手套",
      verdict: "疑似两脚浮地或手套偏厚",
      hint: "多区同时抖动：电源改用带地插头，或换防静电手套后重测",
    }),
    crosstalk: Object.freeze({
      label: "跨线串扰需理线",
      verdict: "跨线串扰超限请理线",
      hint: "按压别的区时该区被明显抬升：分开平行走线或加地线隔离",
    }),
    // Firmware fault codes (cmd30 17-byte extension, ASTRA P2-03).
    link: Object.freeze({
      label: "通信超时/掉线",
      verdict: "PSoC 通信超时或掉线",
      hint: "该区数据中断：检查 PSoC 排线、焊点与供电，重新上电后重测",
    }),
    badchannel: Object.freeze({
      label: "坏通道",
      verdict: "该区读数异常（为 0 或顶满）",
      hint: "检查该区走线是否断线/短路及 PSoC 焊点；修复前可先禁用该分区",
    }),
    drift: Object.freeze({
      label: "基线漂移",
      verdict: "基线漂移超限",
      hint: "双手离开面板后做一次零漂复位；反复出现请检查接地与导电布",
    }),
    disabled: Object.freeze({
      label: "已禁用",
      verdict: "该区已禁用",
      hint: "已在灵敏度设置中禁用，不参与触发与告警",
    }),
    // P2-02: no trusted baseline yet (all-zero placeholder) is a calibration
    // state, never "走线饱和" — nothing physical has been measured.
    nobase: Object.freeze({
      label: "未校准",
      verdict: "尚无可信空载基线（未校准）",
      hint: "双手离开面板后做一次零漂复位即可建立基线；这不是走线故障",
    }),
    healthy: Object.freeze({ label: "健康", verdict: "健康", hint: "" }),
  });
  const CURVA_LEVEL_RANK = { green: 0, yellow: 1, red: 2 };
  // Tie-break among same-level issues: the most physical cause first.
  const CURVA_KIND_RANK = {
    link: 0,
    badchannel: 1,
    saturation: 2,
    contact: 3,
    float: 4,
    drift: 5,
    crosstalk: 6,
    nobase: 7,
  };
  // cmd30 fault codes: 0 OK, 1 timeout / PSoC lost, 2 bad channel,
  // 3 16-frame range over limit, 4 drift over limit (old firmware: null).
  const CURVA_FAULT_CODES = Object.freeze({
    OK: 0,
    TIMEOUT: 1,
    BAD_CHANNEL: 2,
    RANGE: 3,
    DRIFT: 4,
  });
  function curvaFaultCodes(status) {
    const c = status?.faultCodes;
    if (!Array.isArray(c) || c.length !== CURVA_ZONES) return null;
    return c.map((v) => (Number.isInteger(v) && v >= 0 && v <= 4 ? v : 0));
  }
  // Zones the firmware currently flags (non-zero code; legacy faultZones),
  // never a disabled zone.
  function curvaFaultZoneSet(status, thresholds = null) {
    const codes = curvaFaultCodes(status),
      off = (i) => Array.isArray(thresholds) && curvaZoneDisabled(thresholds[i]),
      out = new Set();
    if (codes) codes.forEach((c, i) => c && !off(i) && out.add(i));
    else
      for (const z of Array.isArray(status?.faultZones) ? status.faultZones : [])
        if (Number.isInteger(z) && z >= 0 && z < CURVA_ZONES && !off(z)) out.add(z);
    return out;
  }
  // ---- Zero-drift result dialog (P2-02) ----
  // Per-code wording straight from the firmware cmd30 codes; `null` = the
  // firmware did not say why (old firmware / zone only in faultZones), and
  // then no physical cause is guessed.
  const CURVA_ZD_REASONS = Object.freeze({
    1: Object.freeze({ key: "timeout", label: "通信超时", advice: "检查 PSoC 排线与供电后重试" }),
    2: Object.freeze({
      key: "badchannel",
      label: "坏通道",
      advice: "固件读到 0 或满量程：检查该区走线/焊点，修复前可先禁用该分区",
    }),
    3: Object.freeze({
      key: "range",
      label: "极差超限",
      advice: "16 帧极差超过允许值：确认双手离开面板、远离干扰后重试",
    }),
    4: Object.freeze({ key: "drift", label: "漂移超限", advice: "保持双手离开面板，稍候再试" }),
    unknown: Object.freeze({
      key: "unknown",
      label: "未提供原因",
      advice: "固件未提供原因码，无法判断具体原因；请确认双手离开面板后重试",
    }),
  });
  const someNonZero = (a) =>
    Array.isArray(a) && a.length === CURVA_ZONES && a.some((v) => Number.isFinite(v) && v > 0);
  const allZero = (a) =>
    Array.isArray(a) && a.length === CURVA_ZONES && a.every((v) => v === 0);
  // `result` = curva-zero-drift reply; options: { error, saveRef,
  // status (curva-ito-status read before the run, for refBase / haveBase),
  // thresholds (running config; disabled zones never fail) }.
  // `fallback` reports what the device really keeps after a failure:
  //   "flash-ref" — a trusted Flash reference exists → old baseline kept;
  //   "running"   — only this power cycle's running baseline, no Flash ref;
  //   "none"      — no trusted baseline at all (all-zero placeholder);
  //   "unknown"   — the reply carried nothing to tell.
  function curvaZeroDriftOutcome(result, options = {}) {
    const error = options.error ?? null,
      thresholds = Array.isArray(options.thresholds) ? options.thresholds : null,
      off = (z) => !!thresholds && curvaZoneDisabled(thresholds[z]),
      codes = curvaFaultCodes(result),
      legacy = new Set(
        (Array.isArray(result?.faultZones) ? result.faultZones : []).filter(
          (z) => Number.isInteger(z) && z >= 0 && z < CURVA_ZONES,
        ),
      );
    const faults = [];
    for (let z = 0; z < CURVA_ZONES; z++) {
      if (off(z)) continue;
      const code = codes && codes[z] ? codes[z] : null;
      if (!code && !legacy.has(z)) continue;
      const reason = code ? CURVA_ZD_REASONS[code] : CURVA_ZD_REASONS.unknown;
      faults.push({ zone: z, name: curvaZoneName(z), code, reason: reason.key, label: reason.label });
    }
    const ok = !error && result?.ok === true && !faults.length;
    const refNotSaved = ok && options.saveRef === true && result?.savedRef !== true;
    // A thrown request says nothing about what the board kept: no fallback
    // claim at all in that case.
    let fallback = null;
    if (!ok && !error) {
      const ref = Array.isArray(result?.refBase) ? result.refBase : options.status?.refBase,
        running = result?.newBase;
      if (someNonZero(ref)) fallback = "flash-ref";
      else if (someNonZero(running)) fallback = "running";
      else if (allZero(running) || options.status?.haveBase === false) fallback = "none";
      else fallback = "unknown";
    }
    const FALLBACK_TEXT = {
      "flash-ref": "未写入新基线，已保留旧基线（设备中有 Flash 可信空载参考）。",
      running:
        "未写入新基线；设备 Flash 中没有可信空载参考，目前仅沿用本次上电的运行基线，断电后不保留。",
      none: "未写入新基线；设备当前没有可信空载基线（未校准），排除问题后请重新零漂复位。",
      unknown: "未写入新基线；无法确认设备当前基线状态，请刷新 ITO 状态后再试。",
    };
    let message;
    if (error) message = `零漂复位失败：${options.errorText ?? error?.message ?? String(error)}`;
    else if (ok && options.rebuild)
      message = result.savedRef
        ? "基线已重建并保存至 Flash。请断电重连，复核空载和按下、松开。"
        : refNotSaved
          ? "运行基线已重建，但 Flash 保存失败。请检查连接和空载状态后重试。"
          : "基线已重建，仅本次上电有效。验证触摸正常后，再次空载勾选重建和写入 Flash。";
    else if (ok)
      message = result.savedRef
        ? "新基线已写入，Flash 可信空载参考已保存。"
        : refNotSaved
          ? "新基线已写入，Flash 可信空载参考保存失败。"
          : "新基线已写入。";
    else if (faults.length) {
      const groups = new Map();
      for (const f of faults) {
        const key = f.code ?? "unknown";
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(f.name);
      }
      const parts = [...groups].map(([key, names]) => {
        const r = CURVA_ZD_REASONS[key];
        return `${r.label} ${names.length} 区（${names.join("、")}）：${r.advice}`;
      });
      message = `${parts.join("；")}。${FALLBACK_TEXT[fallback]}`;
    } else message = `设备未确认空载校准成功（未报告具体分区）。${FALLBACK_TEXT[fallback]}`;
    return { ok, refNotSaved, faults, fallback, message };
  }
  // ---- Curva two-stage boot calibration + physical isolation ----
  // (docs/MAIN_TEST_MERGE_AND_BOOTCAL_PLAN.md Phase 1 §2–3 / Phase 2 §2)
  // `curva-ito-status.stage` 0..6; any other value is "未知" and never
  // counts as ready. `null` = firmware without boot calibration.
  const CURVA_BOOT_STAGES = Object.freeze([
    Object.freeze({ stage: 0, key: "idle", label: "空闲" }),
    Object.freeze({ stage: 1, key: "wait", label: "等待空载" }),
    Object.freeze({ stage: 2, key: "estimate", label: "前段估基" }),
    Object.freeze({ stage: 3, key: "verify", label: "后段复验" }),
    Object.freeze({ stage: 4, key: "pass", label: "全部通过" }),
    Object.freeze({ stage: 5, key: "isolated", label: "局部隔离" }),
    Object.freeze({ stage: 6, key: "paused", label: "全局暂停" }),
  ]);
  const CURVA_PHYS_CHANNELS = 34,
    CURVA_PHYS_LIMIT = 1n << BigInt(CURVA_PHYS_CHANNELS);
  function curvaBootStage(stage) {
    if (stage === null || stage === undefined)
      return { stage: null, key: "none", label: "—", supported: false, known: false,
        ready: false, transient: false, paused: false };
    const entry = Number.isInteger(stage) ? CURVA_BOOT_STAGES[stage] : undefined;
    if (!entry)
      return { stage, key: "unknown", label: "未知", supported: true, known: false,
        ready: false, transient: false, paused: false };
    return {
      stage,
      key: entry.key,
      label: entry.label,
      supported: true,
      known: true,
      ready: stage === 4 || stage === 5,
      transient: stage >= 1 && stage <= 3,
      paused: stage === 6,
    };
  }
  // 34-bit physical isolation mask. Accepts the host's decimal string, a
  // BigInt, a safe non-negative integer or { lo, hi } 32-bit halves. All bit
  // math is BigInt: `1 << ch` wraps at 32 and would alias channels 32/33
  // onto 0/1. Returns null for an absent mask, or { mask, channels } with
  // `channels` sorted; a malformed or out-of-range (phys >= 34) mask is
  // { mask: null, channels: [], invalid: true }.
  function parseCurvaPhysMask(value) {
    if (value === null || value === undefined) return null;
    let mask = null;
    try {
      if (typeof value === "bigint") mask = value;
      else if (typeof value === "string" && /^\d{1,20}$/.test(value.trim())) mask = BigInt(value.trim());
      else if (typeof value === "number" && Number.isSafeInteger(value)) mask = BigInt(value);
      else if (value && typeof value === "object" && !Array.isArray(value)) {
        const { lo, hi } = value;
        if (Number.isInteger(lo) && lo >= 0 && lo <= 0xffffffff &&
            Number.isInteger(hi) && hi >= 0 && hi <= 0xffffffff)
          mask = (BigInt(hi) << 32n) | BigInt(lo);
      }
    } catch {
      mask = null;
    }
    if (mask === null || mask < 0n || mask >= CURVA_PHYS_LIMIT)
      return { mask: null, channels: [], invalid: true };
    const channels = [];
    for (let phys = 0; phys < CURVA_PHYS_CHANNELS; phys++)
      if ((mask >> BigInt(phys)) & 1n) channels.push(phys);
    return { mask, channels, invalid: false };
  }
  const validMap = (map) =>
    Array.isArray(map) && map.length === CURVA_ZONES &&
    map.every((p) => Number.isInteger(p) && p >= 0 && p < CURVA_PHYS_CHANNELS) &&
    new Set(map).size === CURVA_ZONES;
  // Isolation view of one `curva-ito-status` (or zero-drift reply).
  // `isolatedZones` (already mapped by the host for the running map) is
  // authoritative; the BigInt mask is only cross-checked against `map`.
  // Old firmware (isolatedZones null) → { supported: false }: hide the UI
  // instead of claiming "0 区隔离".
  function curvaIsolation(status, map = null) {
    const raw = status?.isolatedZones;
    if (!Array.isArray(raw)) return { supported: false, zones: [], channels: [], warning: "" };
    const zones = [...new Set(raw.filter((z) => Number.isInteger(z) && z >= 0 && z < CURVA_ZONES))]
      .sort((a, b) => a - b);
    const parsed = parseCurvaPhysMask(status.isolatedPhysMask);
    const warnings = [];
    if (zones.length !== raw.length) warnings.push("隔离分区列表含无效项，已忽略");
    if (parsed?.invalid) warnings.push("隔离掩码无效（物理通道应为 0～33），以逻辑分区列表为准");
    let mismatch = false;
    if (parsed && !parsed.invalid && validMap(map)) {
      const derived = map.flatMap((phys, zone) => (parsed.channels.includes(phys) ? [zone] : []));
      mismatch = derived.length !== zones.length || derived.some((z, i) => z !== zones[i]);
      if (mismatch) warnings.push("隔离掩码与逻辑分区不一致（映射可能刚改动），以固件换算的分区为准，请刷新状态");
    }
    return {
      supported: true,
      zones,
      channels: parsed && !parsed.invalid ? parsed.channels : [],
      mask: parsed && !parsed.invalid ? parsed.mask.toString() : null,
      mismatch,
      warning: warnings.join("；"),
    };
  }
  // Whole-stream trust: global pause (stage 6), a frame error or a
  // management / snapshot timeout makes every zone untrustworthy.
  function curvaStreamTrust(status, { frameError = false, timeout = false } = {}) {
    if (status?.stage === 6)
      return { trusted: false, reason: "paused", text: "开机校准无法确认空载，触摸已全局暂停（10 s 超时或共同干扰）" };
    if (frameError) return { trusted: false, reason: "frame", text: "触摸数据帧错误，整条流暂不可信" };
    if (timeout) return { trusted: false, reason: "timeout", text: "触摸数据超时，整条流暂不可信" };
    return { trusted: true, reason: "", text: "" };
  }
  function curvaIsolationReason(status, zone) {
    const code = curvaFaultCodes(status)?.[zone];
    return code ? CURVA_ZD_REASONS[code].label : "开机复验未通过";
  }
  // Four-state priority for one logical zone:
  //   untrusted (whole stream) > disabled (65535) > isolated > normal.
  // ctx = { status, map, thresholds, frameError, timeout, isolation? }.
  function curvaZoneState(zone, ctx = {}) {
    if (!Number.isInteger(zone) || zone < 0 || zone >= CURVA_ZONES) return null;
    const trust = curvaStreamTrust(ctx.status, ctx);
    if (!trust.trusted)
      return { state: "untrusted", label: "整条流不可信", hint: trust.text, reason: trust.reason };
    if (Array.isArray(ctx.thresholds) && curvaZoneDisabled(ctx.thresholds[zone]))
      return { state: "disabled", label: "已禁用", hint: "已在灵敏度设置中禁用", reason: "" };
    const iso = ctx.isolation ?? curvaIsolation(ctx.status, ctx.map);
    if (iso.supported && iso.zones.includes(zone))
      return {
        state: "isolated",
        label: "已隔离",
        hint: "本区已隔离，其余区照常可玩",
        reason: curvaIsolationReason(ctx.status, zone),
      };
    return { state: "normal", label: "正常", hint: "", reason: "" };
  }
  // One-line overview summary (click → 高级设置 · ITO 健康状态).
  function curvaIsolationSummary(status, ctx = {}) {
    if (!status || typeof status !== "object") return { visible: false, tone: "none", text: "", zones: [] };
    const stage = curvaBootStage(status.stage),
      iso = ctx.isolation ?? curvaIsolation(status, ctx.map),
      trust = curvaStreamTrust(status, ctx);
    if (!stage.supported && !iso.supported && trust.trusted)
      return { visible: false, tone: "none", text: "", zones: [] };
    const thresholds = Array.isArray(ctx.thresholds) ? ctx.thresholds : null,
      disabled = thresholds ? thresholds.filter(curvaZoneDisabled).length : 0,
      zones = iso.supported
        ? iso.zones.filter((z) => !(thresholds && curvaZoneDisabled(thresholds[z])))
        : [],
      tail = disabled ? ` · ${disabled} 区已禁用` : "";
    let tone, text;
    if (!trust.trusted) {
      tone = "alert";
      text = `触摸整条流不可信 · ${trust.reason === "paused" ? "全局暂停" : trust.reason === "frame" ? "帧错误" : "超时"} · 点此查看`;
    } else if (stage.supported && !stage.known) {
      tone = "unknown";
      text = `开机校准阶段未知（${String(status.stage)}）· 暂不视为就绪`;
    } else if (stage.transient) {
      tone = "pending";
      text = `开机校准中 · ${stage.label}…`;
    } else if (zones.length) {
      tone = "warn";
      text = `⚠ 已隔离 ${zones.length} 区（${zones.map(curvaZoneName).join("、")}）· 其余区照常可玩${tail}`;
    } else if (stage.stage === 4 || (stage.stage === 5 && iso.supported)) {
      // Only a settled pass (4) — or 局部隔离 (5) whose isolated zones are
      // all disabled — is "通过". 0 = 空闲 is never reported as passed.
      tone = "ok";
      text = `开机校准通过 · ${CURVA_ZONES - disabled} 区正常${tail}`;
    } else if (stage.stage === 0) {
      tone = "idle";
      text = `开机校准空闲 · 尚未执行，暂不视为通过${tail}`;
    } else {
      // Isolation-only firmware without a boot stage: nothing proves a pass.
      tone = "unknown";
      text = `开机校准：${stage.supported ? stage.label : "未提供阶段"} · 暂不视为通过${tail}`;
    }
    if (iso.warning) text += " · 状态不一致";
    return { visible: true, tone, text, zones, stage: stage.stage, warning: iso.warning };
  }
  // ---- Curva weak-zone auto boost (capabilities.curvaWeakBoost) ----
  // The firmware silently flags weak zones (low threshold / noisy channel)
  // and boosts them. A weak zone keeps faultCode 0 and never enters
  // isolatedZones / faultZones, so it is NOT a fault: the UI shows it only
  // inside 高级设置 → ITO 健康 (folded) — never on the disc, the overview
  // strip or a calibration result.
  // Telemetry carries the firmware verdict (weakZones) and the effective set
  // (weakBoostZones) but not the per-zone override (firmware RAM, survives
  // a Studio reconnect). The override is therefore only claimed where it is
  // certain: boosted && !weak → "on"; weak && !boosted on an unlocked zone
  // → "off"; otherwise this session's last command when still consistent
  // with the telemetry. Anything else is null (unknown) — the label then
  // shows only the effective state (已开启 / 已关闭) and never claims 自动.
  const CURVA_WEAK_CHOICES = Object.freeze({ auto: null, on: true, off: false });
  // Weak-boost controls refuse any zone the firmware does not treat as
  // enabled: threshold 0 and the 65535 "disabled" sentinel both return
  // status 4 (touch_weak_request), so both lock the switch here too.
  const curvaWeakThresholdOff = (raw) => raw === 0 || curvaZoneDisabled(raw);
  // Optimiser (L1 / L2) result line suffix. A weak zone (r.weak: low tap
  // margin) stays silent by design — weak zones are only shown inside the
  // folded 高级设置 → ITO 健康 card — so only low SNR is reported here.
  function curvaOptimiserWarning(r) {
    return r?.reason === "low-snr" || r?.status === "low-snr" ? " · 信噪比偏低" : "";
  }
  function curvaZoneList(raw) {
    if (!Array.isArray(raw)) return null;
    return [...new Set(raw.filter((z) => Number.isInteger(z) && z >= 0 && z < CURVA_ZONES))]
      .sort((a, b) => a - b);
  }
  // opts = { capabilities, thresholds, isolation, overrides }; overrides is
  // a Map / object zone → "auto" | "on" | "off" (this session's successful
  // commands; cleared on reconnect). zones[i].override: "auto" | "on" |
  // "off" | null (unknown).
  function curvaWeakBoostView(status, opts = {}) {
    const supported = opts.capabilities?.curvaWeakBoost === true;
    const weakZones = curvaZoneList(status?.weakZones),
      boostZones = curvaZoneList(status?.weakBoostZones);
    if (!supported || !weakZones || !boostZones)
      return {
        supported,
        ready: false,
        classic: false,
        weakZones: [],
        boostZones: [],
        zones: [],
        tone: "none",
        text: supported ? "等待读取弱区状态…" : "当前固件不支持弱区自动增强，升级 Curva 固件后可用。",
      };
    const classic = status.mode === 0,
      thresholds = Array.isArray(opts.thresholds) ? opts.thresholds : null,
      iso = opts.isolation ?? curvaIsolation(status),
      isolated = new Set(iso.supported ? iso.zones : []),
      weak = new Set(weakZones),
      boosted = new Set(boostZones),
      recorded = (z) =>
        opts.overrides instanceof Map ? opts.overrides.get(z) : opts.overrides?.[z];
    const zones = Array.from({ length: CURVA_ZONES }, (_, zone) => {
      const isWeak = weak.has(zone),
        isBoosted = boosted.has(zone),
        locked = classic
          ? "经典模式不启用增强"
          : thresholds && curvaWeakThresholdOff(thresholds[zone])
            ? "分区已禁用"
            : isolated.has(zone)
              ? "分区已隔离"
              : "";
      // null = unknown: the firmware may still hold an override set before
      // a reconnect, so "auto" is never assumed.
      let override = null;
      const rec = recorded(zone);
      if (locked) override = null; // firmware forces boost off; override moot
      else if (isBoosted && !isWeak) override = "on";
      else if (isWeak && !isBoosted) override = "off";
      else if (rec === "on" && isBoosted) override = "on";
      else if (rec === "off" && !isBoosted) override = "off";
      else if (rec === "auto" && isBoosted === isWeak) override = "auto";
      const state = isBoosted ? "已开启" : "已关闭",
        label = locked
          ? isWeak ? `弱区 · ${locked}` : state
          : override === "on" || override === "off"
            ? `${state} · 手动`
            : override === "auto"
              ? `${state} · 自动`
              : state;
      return {
        zone,
        name: curvaZoneName(zone),
        weak: isWeak,
        boosted: isBoosted,
        override,
        locked,
        label,
        tone: isWeak || isBoosted ? "caution" : "none",
      };
    });
    let text;
    if (classic) text = "经典模式下固件不启用弱区增强；切换到其他触摸模式后自动生效。";
    else if (!weakZones.length && !boostZones.length) text = "未检测到弱区，所有分区按常规判定。";
    else
      text = `检测到弱区 ${weakZones.length} 个 · 已增强 ${boostZones.length} 个。` +
        "固件已在后台自动处理，无需操作。";
    return {
      supported: true,
      ready: true,
      classic,
      weakZones,
      boostZones,
      zones,
      tone: weakZones.length || boostZones.length ? "caution" : "none",
      text,
    };
  }
  // `curva-weak-boost` argument: choice "auto" → null (follow firmware),
  // "on" → true (force boost), "off" → false (force plain detection).
  function curvaWeakBoostRequest(zone, choice) {
    if (!Number.isInteger(zone) || zone < 0 || zone >= CURVA_ZONES)
      throw Error("弱区增强分区无效（应为 0～33）");
    if (!Object.hasOwn(CURVA_WEAK_CHOICES, choice)) throw Error("弱区增强选项无效");
    return { zone, enabled: CURVA_WEAK_CHOICES[choice] };
  }
  // Zero-drift step bar: 0 等待空载 → 1 前段估基 → 2 后段复验 → 3 结果.
  // The host call blocks for the whole run, so the in-flight step follows
  // the firmware schedule (front window ~2 s, then the raw re-check).
  const CURVA_ZD_STEPS = Object.freeze(["等待空载", "前段估基", "后段复验", "结果"]),
    CURVA_ZD_ESTIMATE_MS = 2000;
  function curvaZdStep(phase, elapsedMs = 0) {
    if (phase === "counting") return 0;
    if (phase === "sampling") return elapsedMs < CURVA_ZD_ESTIMATE_MS ? 1 : 2;
    if (phase === "ok" || phase === "fail") return 3;
    return -1;
  }
  // Result page counts: 通过 / 隔离 / 禁用 (+ 失败 for old firmware that
  // cannot isolate). A global pause passes nothing.
  function curvaBootCalCounts(result, thresholds = null) {
    const off = (z) => Array.isArray(thresholds) && curvaZoneDisabled(thresholds[z]),
      disabled = Array.from({ length: CURVA_ZONES }, (_, z) => z).filter(off).length,
      iso = curvaIsolation(result),
      isolated = iso.supported ? iso.zones.filter((z) => !off(z)) : null,
      failing = new Set(isolated ?? []);
    for (const z of curvaFaultZoneSet(result, thresholds)) failing.add(z);
    const st = curvaBootStage(result?.stage);
    const paused = result?.stage === 6;
    const noPass = paused || (result?.stage !== undefined && result?.stage !== null && !st.passed);
    return {
      passed: noPass ? 0 : CURVA_ZONES - disabled - failing.size,
      isolated: isolated ? isolated.length : null,
      failed: isolated ? failing.size - isolated.length : failing.size,
      disabled,
      paused,
      stage: st,
    };
  }
  // Logical zone label: A1..A8, B1..B8, C1..C2, D1..D8, E1..E8.
  function curvaZoneName(zone) {
    if (!Number.isInteger(zone) || zone < 0 || zone >= CURVA_ZONES) return "?";
    if (zone < 8) return "A" + (zone + 1);
    if (zone < 16) return "B" + (zone - 7);
    if (zone < 18) return "C" + (zone - 15);
    if (zone < 26) return "D" + (zone - 17);
    return "E" + (zone - 25);
  }
  const curvaItoRatio = (zone) =>
    zone < 8 || (zone >= 18 && zone < 26) ? CURVA_ITO_RATIO_AD : CURVA_ITO_RATIO_BCE;
  const round2 = (v) => Math.round(v * 100) / 100;
  const validT = (t) =>
    Number.isInteger(t) && t >= 1 && t <= CURVA_ITO_T_MAX ? t : null;
  function medianOf(values) {
    const s = [...values].sort((a, b) => a - b),
      m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  }
  // 34-zone idle health check over >= 16 mapped raw frames (frames x 34).
  // sigma is the MAD estimate (1.4826 * median |x - median|) so a single
  // spike does not inflate it; p99 is the 99th percentile of |x - median|.
  // range16 is the worst peak-to-peak over any 16 consecutive frames, i.e.
  // exactly what firmware checks against T/2 before committing a baseline.
  // `options.fwRange16` (34 ints, from the firmware 300 Hz stream via
  // curvaStreamRange16) replaces the host-side 16-snapshot range, which
  // only samples the panel at the ~25 Hz snapshot rate.
  function evaluateCurvaIdle(idleFrames, thresholds = null, options = {}) {
    if (
      !Array.isArray(idleFrames) ||
      idleFrames.length < CURVA_ITO_CAL_FRAMES ||
      idleFrames.some(
        (f) =>
          !Array.isArray(f) ||
          f.length !== CURVA_ZONES ||
          f.some((v) => !Number.isFinite(v)),
      )
    )
      throw Error("Curva 空载体检数据无效（至少 16 帧 × 34 区）");
    if (
      thresholds !== null &&
      (!Array.isArray(thresholds) || thresholds.length !== CURVA_ZONES)
    )
      throw Error("Curva 阈值数组应为 34 区");
    const fwRange16 =
      Array.isArray(options?.fwRange16) &&
      options.fwRange16.length === CURVA_ZONES &&
      options.fwRange16.every((v) => Number.isInteger(v) && v >= 0)
        ? options.fwRange16
        : null;
    const n = idleFrames.length,
      out = {
        frames: n,
        // "firmware-300hz": true 16-raw-frame range from the firmware stream;
        // "snapshot": host estimate from ~25 Hz snapshots (reference only).
        range16Source: fwRange16 ? "firmware-300hz" : "snapshot",
        thresholds: Array(CURVA_ZONES),
        mean: Array(CURVA_ZONES),
        median: Array(CURVA_ZONES),
        sigma: Array(CURVA_ZONES),
        p99: Array(CURVA_ZONES),
        min: Array(CURVA_ZONES),
        max: Array(CURVA_ZONES),
        range16: Array(CURVA_ZONES),
        rangeRatio: Array(CURVA_ZONES),
        saturation: Array(CURVA_ZONES),
        saturated: Array(CURVA_ZONES),
        zones: Array(CURVA_ZONES),
      };
    for (let i = 0; i < CURVA_ZONES; i++) {
      const col = idleFrames.map((f) => f[i]),
        med = medianOf(col),
        dev = col.map((v) => Math.abs(v - med)).sort((a, b) => a - b);
      let lo = Infinity,
        hi = -Infinity,
        sum = 0,
        range16 = 0;
      for (const v of col) {
        sum += v;
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
      for (let k = 0; k + CURVA_ITO_CAL_FRAMES <= n; k++) {
        const win = col.slice(k, k + CURVA_ITO_CAL_FRAMES);
        range16 = Math.max(range16, Math.max(...win) - Math.min(...win));
      }
      if (fwRange16) range16 = fwRange16[i];
      const T = thresholds ? validT(thresholds[i]) : null,
        saturation = hi > CURVA_ITO_SAT_HIGH ? "high" : lo === 0 ? "zero" : null;
      out.thresholds[i] = T;
      out.mean[i] = round2(sum / n);
      out.median[i] = med;
      out.sigma[i] = round2(1.4826 * medianOf(dev));
      out.p99[i] = curvaPct(dev, 0.99);
      out.min[i] = lo;
      out.max[i] = hi;
      out.range16[i] = range16;
      out.rangeRatio[i] = T ? Math.round((range16 * 2000) / T) / 1000 : null;
      out.saturation[i] = saturation;
      out.saturated[i] = saturation !== null;
      // Per-zone view (spec §2.1 wording): range = 16-frame peak-to-peak,
      // rangeRatio = range / max(1, T/2) (null without a threshold),
      // saturated = mean > 58000, zeroed = mean <= 0.
      const mean = out.mean[i];
      out.zones[i] = {
        index: i,
        name: curvaZoneName(i),
        mean,
        sigma: out.sigma[i],
        p99: out.p99[i],
        range: range16,
        rangeRatio: T ? round2(range16 / Math.max(1, T / 2)) : null,
        saturated: mean > CURVA_ITO_SAT_HIGH,
        zeroed: mean <= 0,
      };
    }
    return out;
  }
  function assertCurvaIdleStats(s) {
    if (
      !s ||
      ["sigma", "p99", "range16", "saturated"].some(
        (k) => !Array.isArray(s[k]) || s[k].length !== CURVA_ZONES,
      )
    )
      throw Error("Curva 空载体检结果无效");
  }
  // Smallest safe T for one zone: the 0.65 T release line must sit at least
  // 2 x noise_p99 above baseline, and the 16-frame idle range must fit in
  // T/2 so a confirmed-empty recalibration can pass.
  function curvaItoNoiseFloor(idleStats, i) {
    return Math.min(
      CURVA_ITO_T_MAX,
      Math.max(
        CURVA_ITO_T_MIN,
        Math.ceil((idleStats.p99[i] * 2 * CURVA_ITO_RELEASE_DEN) / CURVA_ITO_RELEASE_NUM),
        idleStats.range16[i] * 2,
      ),
    );
  }
  // Accepts raw light-press deltas (>= 5 samples) or precomputed {p50, p05}.
  function curvaPressPercentiles(entry, minSamples) {
    if (Array.isArray(entry)) {
      const vals = entry.filter((v) => Number.isFinite(v) && v > 0);
      if (vals.length < minSamples) return null;
      const s = vals.sort((a, b) => a - b);
      return { p50: medianOf(s), p05: curvaPct(s, 0.05), samples: s.length };
    }
    if (
      entry &&
      Number.isFinite(entry.p50) &&
      Number.isFinite(entry.p05) &&
      entry.p50 > 0 &&
      entry.p05 > 0
    )
      return {
        p50: entry.p50,
        p05: Math.min(entry.p05, entry.p50),
        samples: Number.isInteger(entry.samples) ? entry.samples : null,
      };
    return null;
  }
  function curvaCrosstalkArrows(crosstalkPeaks, selfPeak, thresholds) {
    if (crosstalkPeaks == null) return [];
    if (!Array.isArray(crosstalkPeaks) || crosstalkPeaks.length !== CURVA_ZONES)
      throw Error("Curva 串扰矩阵应为 34 × 34");
    const arrows = [];
    for (let src = 0; src < CURVA_ZONES; src++) {
      const row = crosstalkPeaks[src];
      if (row == null) continue;
      if (!Array.isArray(row) || row.length !== CURVA_ZONES)
        throw Error("Curva 串扰矩阵应为 34 × 34");
      const ref =
        Number.isFinite(row[src]) && row[src] > 0 ? row[src] : selfPeak[src];
      if (!(ref > 0)) continue;
      for (let dst = 0; dst < CURVA_ZONES; dst++) {
        if (dst === src || !Number.isFinite(row[dst]) || row[dst] <= 0) continue;
        const ratioPct = Math.round((row[dst] * 100) / ref);
        if (ratioPct < CURVA_ITO_XTALK_REPORT_PCT) continue;
        const srcName = curvaZoneName(src),
          dstName = curvaZoneName(dst);
        arrows.push({
          src,
          dst,
          srcName,
          dstName,
          peak: row[dst],
          ratioPct,
          severity:
            ratioPct > CURVA_ITO_XTALK_RED_PCT
              ? "danger"
              : ratioPct >= CURVA_ITO_XTALK_WARN_PCT
                ? "warn"
                : "ok",
          redline: ratioPct > CURVA_ITO_XTALK_RED_PCT,
          wouldTrigger: thresholds[dst] != null && row[dst] > thresholds[dst],
          label: `${srcName} → ${dstName} 抬升 ${ratioPct}%`,
        });
      }
    }
    return arrows.sort(
      (a, b) => b.ratioPct - a.ratioPct || a.src - b.src || a.dst - b.dst,
    );
  }
  // L2 full calibration (shipping / first time): per-zone T_on from idle
  // noise and a gloved light press, plus diagnostic-only crosstalk arrows.
  // `pressStatsByZone[i]`: raw light-press deltas or {p50, p05}; null = skipped.
  // `crosstalkPeaks[src][dst]`: peak d on dst while src is pressed (diagonal
  // = src's own peak; falls back to its press p50).
  // P2-06: `options.thresholds` (device thresholds before the run) applies
  // the enable mask: a disabled (65535) zone is reported as "disabled", is
  // never measured, and is dropped from the crosstalk matrix both as source
  // and as victim, so one bad, disabled trace never blocks the other 33.
  function computeCurvaL2Plan(idleStats, pressStatsByZone, crosstalkPeaks = null, options = {}) {
    assertCurvaIdleStats(idleStats);
    if (!Array.isArray(pressStatsByZone) || pressStatsByZone.length !== CURVA_ZONES)
      throw Error("Curva 单点标定数据应为 34 区");
    const enabled = curvaEnabledMask(options?.thresholds);
    if (Array.isArray(crosstalkPeaks) && crosstalkPeaks.length === CURVA_ZONES)
      crosstalkPeaks = crosstalkPeaks.map((row, src) =>
        !enabled[src]
          ? null
          : Array.isArray(row)
            ? row.map((v, dst) => (enabled[dst] ? v : 0))
            : row,
      );
    const zones = [],
      thresholds = Array(CURVA_ZONES).fill(null),
      selfPeak = Array(CURVA_ZONES).fill(0);
    for (let i = 0; i < CURVA_ZONES; i++) {
      const ratio = curvaItoRatio(i),
        noiseP99 = idleStats.p99[i],
        sigma = idleStats.sigma[i],
        minT = curvaItoNoiseFloor(idleStats, i),
        press = curvaPressPercentiles(pressStatsByZone[i], CURVA_CAL_MIN_PRESS_SAMPLES);
      const z = {
        zone: i,
        name: curvaZoneName(i),
        ratio,
        noiseP99,
        sigma,
        p50: press ? press.p50 : null,
        p05: press ? press.p05 : null,
        minT,
        maxT: null,
        T: null,
        threshold: null,
        releaseLine: null,
        snr: null,
        marginP05: null,
        ok: false,
        reason: null,
      };
      zones.push(z);
      if (!enabled[i]) {
        z.reason = "disabled";
        continue;
      }
      if (idleStats.saturated[i]) {
        z.reason = "saturated";
        continue;
      }
      if (!press) {
        z.reason = "no-press";
        continue;
      }
      selfPeak[i] = press.p50;
      const maxT = Math.min(
          CURVA_ITO_T_MAX,
          Math.floor(press.p05 * CURVA_ITO_P05_HEADROOM),
        ),
        target = Math.round(press.p50 * ratio);
      z.maxT = maxT;
      // Noise safety beats sensitivity: a zone that cannot fit both keeps
      // the noise floor and is reported instead of silently self-triggering.
      if (minT > maxT) {
        z.T = minT;
        z.reason = "low-snr";
      } else {
        z.T = Math.max(minT, Math.min(maxT, target));
        z.ok = true;
      }
      z.releaseLine = round2((z.T * CURVA_ITO_RELEASE_NUM) / CURVA_ITO_RELEASE_DEN);
      z.snr = Math.round((press.p50 / Math.max(sigma, 1)) * 10) / 10;
      z.marginP05 = round2(press.p05 / z.T);
      z.threshold = z.T;
      thresholds[i] = z.T;
    }
    const arrows = curvaCrosstalkArrows(crosstalkPeaks, selfPeak, thresholds);
    return {
      thresholds,
      zones,
      arrows,
      redlineCount: arrows.filter((a) => a.redline).length,
      okCount: zones.filter((z) => z.ok).length,
    };
  }
  // L1 90 s daily quick check: after a zero-drift reset the player taps /
  // slides each zone with their usual glove; refresh T_on gently (±25% per
  // run, never under the noise floor) and report the d/T margin of the
  // weakest taps. `tapPeaksByZone[i]`: peak d per tap; null/[] = not tapped.
  function computeCurvaL1FastPlan(idleStats, tapPeaksByZone, currentThresholds) {
    assertCurvaIdleStats(idleStats);
    if (!Array.isArray(tapPeaksByZone) || tapPeaksByZone.length !== CURVA_ZONES)
      throw Error("Curva 快校拍打数据应为 34 区");
    if (
      !Array.isArray(currentThresholds) ||
      currentThresholds.length !== CURVA_ZONES ||
      currentThresholds.some((t) => !Number.isInteger(t) || t < 1 || t > 65535)
    )
      throw Error("Curva 当前灵敏度数据无效（应为 34 区），请重新读取设备参数");
    const thresholds = [...currentThresholds],
      zones = [];
    for (let i = 0; i < CURVA_ZONES; i++) {
      const T0 = currentThresholds[i],
        minT = curvaItoNoiseFloor(idleStats, i),
        taps = curvaPressPercentiles(tapPeaksByZone[i], CURVA_ITO_L1_MIN_TAPS),
        z = {
          zone: i,
          name: curvaZoneName(i),
          T0,
          T: T0,
          minT,
          taps: taps ? taps.samples : 0,
          p50: taps ? taps.p50 : null,
          p05: taps ? taps.p05 : null,
          marginBefore: null,
          marginAfter: null,
          marginRatio: null, // typical tap d (p50) / new T
          releaseLine: null,
          weak: false,
          status: "kept",
        };
      zones.push(z);
      if (T0 === 65535) {
        z.status = "disabled";
        continue;
      }
      if (idleStats.saturated[i]) {
        z.status = "saturated";
        continue;
      }
      if (!taps) {
        // Untested zone still gets lifted out of a noise floor that rose.
        z.T = Math.max(T0, minT);
        z.status = z.T > T0 ? "raised-noise" : "untested";
      } else {
        const maxT = Math.floor(taps.p05 * CURVA_ITO_P05_HEADROOM),
          lowSnr = minT > maxT,
          cand = lowSnr
            ? minT
            : Math.max(minT, Math.min(maxT, Math.round(taps.p50 * curvaItoRatio(i)))),
          lo = Math.floor(T0 * (1 - CURVA_ITO_L1_MAX_STEP)),
          hi = Math.ceil(T0 * (1 + CURVA_ITO_L1_MAX_STEP));
        z.T = Math.min(
          CURVA_ITO_T_MAX,
          Math.max(minT, Math.min(hi, Math.max(lo, cand))),
        );
        z.marginBefore = round2(taps.p05 / T0);
        z.marginAfter = round2(taps.p05 / z.T);
        z.marginRatio = round2(taps.p50 / z.T);
        z.weak = z.marginAfter < CURVA_ITO_L1_MIN_MARGIN;
        z.status = lowSnr
          ? "low-snr"
          : z.T > T0
            ? "raised"
            : z.T < T0
              ? "lowered"
              : "kept";
      }
      z.releaseLine = round2((z.T * CURVA_ITO_RELEASE_NUM) / CURVA_ITO_RELEASE_DEN);
      thresholds[i] = z.T;
    }
    return {
      thresholds,
      marginRatio: zones.map((z) => z.marginRatio),
      zones,
      changedCount: zones.filter((z) => z.T !== z.T0).length,
      weakZones: zones.filter((z) => z.weak).map((z) => z.zone),
    };
  }
  function curvaIssue(kind, level, detail) {
    return { kind, level, label: CURVA_HEALTH_VERDICTS[kind].label, detail };
  }
  function curvaWorstIssue(issues) {
    return issues.reduce(
      (best, it) =>
        !best ||
        CURVA_LEVEL_RANK[it.level] > CURVA_LEVEL_RANK[best.level] ||
        (it.level === best.level && CURVA_KIND_RANK[it.kind] < CURVA_KIND_RANK[best.kind])
          ? it
          : best,
      null,
    );
  }
  // 34-zone red/yellow/green health card in plain words. Every input is
  // optional so a remote user can export whatever they managed to capture.
  // A noisy zone is "导电布接触/虚焊" when local, but "浮地50Hz/换手套"
  // when >= 12 zones are noisy at once (mains hum is common to the panel).
  // P2-03: `threshold === 65535` (options.thresholds or status.thresholds) is
  // a disabled zone and never warns. `status.faultCodes` (34 × 0..4) splits
  // firmware faults into timeout / bad channel / range / drift; only range
  // (code 3) feeds the floating-ground verdict, and any timeout (code 1) or
  // >100 ms frame gap suppresses it (a lost link is not mains hum). Without
  // faultCodes the legacy `faultZones` list is read as code 3.
  function buildCurvaHealthCard(
    status,
    idleStats = null,
    crosstalkArrows = [],
    options = {},
  ) {
    if (idleStats) assertCurvaIdleStats(idleStats);
    const st = status && typeof status === "object" ? status : null,
      arr = (a) => (Array.isArray(a) && a.length === CURVA_ZONES ? a : null),
      base = arr(st?.base),
      d = arr(st?.d),
      thresholds = arr(options?.thresholds) ?? arr(st?.thresholds),
      codes = curvaFaultCodes(st),
      legacyFaults = new Set(
        (Array.isArray(st?.faultZones) ? st.faultZones : []).filter(
          (z) => Number.isInteger(z) && z >= 0 && z < CURVA_ZONES,
        ),
      ),
      arrows = Array.isArray(crosstalkArrows) ? crosstalkArrows : [];
    // P2-02: an all-zero `base` is the firmware's "no baseline yet"
    // placeholder (also sent with haveBase=false), and an idle capture whose
    // every raw value is 0 carried no data at all. Neither says anything
    // about the traces, so neither may be read as 34 × "空载读数为 0".
    const basePlaceholder = !!base && base.every((v) => v === 0),
      idlePlaceholder =
        !!idleStats && Array.isArray(idleStats.max) && idleStats.max.every((v) => v === 0),
      noBase = !!st && (basePlaceholder || (st.haveBase === false && !base));
    const rows = [];
    for (let i = 0; i < CURVA_ZONES; i++) {
      const disabled = !!thresholds && curvaZoneDisabled(thresholds[i]),
        code = disabled
          ? CURVA_FAULT_CODES.OK
          : codes
            ? codes[i]
            : legacyFaults.has(i)
              ? CURVA_FAULT_CODES.RANGE
              : CURVA_FAULT_CODES.OK;
      const T = idleStats?.thresholds?.[i] ?? null,
        sigma = idleStats ? idleStats.sigma[i] : null,
        rangeRatio = idleStats?.rangeRatio?.[i] ?? null,
        snr =
          T && sigma !== null
            ? Math.round((T / Math.max(sigma, 1)) * 10) / 10
            : null,
        idleSat = idlePlaceholder
          ? null
          : (idleStats?.saturation?.[i] ?? (idleStats?.saturated[i] ? "high" : null)),
        baseSat =
          !base || basePlaceholder
            ? null
            : base[i] > CURVA_ITO_SAT_HIGH
              ? "high"
              : base[i] === 0
                ? "zero"
                : null,
        saturation = idleSat ?? baseSat,
        xt = arrows
          .filter((a) => a && a.dst === i && Number.isFinite(a.ratioPct))
          .reduce((m, a) => (!m || a.ratioPct > m.ratioPct ? a : m), null);
      const noise = [];
      if (code === CURVA_FAULT_CODES.RANGE)
        noise.push(["red", "零漂校准 16 帧极差超限"]);
      if (rangeRatio !== null && rangeRatio > 1)
        noise.push(["red", `16 帧极差为 T/2 的 ${Math.round(rangeRatio * 100)}%`]);
      else if (rangeRatio !== null && rangeRatio > 0.5)
        noise.push(["yellow", `16 帧极差为 T/2 的 ${Math.round(rangeRatio * 100)}%`]);
      if (snr !== null && snr < CURVA_ITO_SNR_RED)
        noise.push(["red", `阈值信噪比仅 ${snr}`]);
      else if (snr !== null && snr < CURVA_ITO_SNR_WARN)
        noise.push(["yellow", `阈值信噪比偏低 ${snr}`]);
      rows.push({
        zone: i,
        name: curvaZoneName(i),
        T,
        sigma,
        snr,
        rangeRatio,
        saturation: disabled ? null : saturation,
        disabled,
        noBase: !disabled && noBase,
        faultCode: codes || legacyFaults.size ? code : null,
        fault: code !== CURVA_FAULT_CODES.OK,
        d: d ? d[i] : null,
        dRatio: d && T ? round2(d[i] / T) : null,
        crosstalkPct: xt ? xt.ratioPct : null,
        crosstalkFrom: xt ? xt.src : null,
        noise: disabled ? [] : noise,
        xt: disabled ? null : xt,
      });
    }
    const gap8ms = Number.isInteger(st?.gap8ms) ? st.gap8ms : 0,
      gap100ms = Number.isInteger(st?.gap100ms) ? st.gap100ms : 0,
      linkZones = rows.filter((r) => r.faultCode === CURVA_FAULT_CODES.TIMEOUT).length,
      linkLost = linkZones > 0 || gap100ms > 0;
    // With firmware faultCodes the panel-wide hum verdict counts strictly
    // the zones whose 16-frame range is over limit (code 3): a code-0 zone
    // with only a host-side SNR / range warning never makes it "floating".
    // Without faultCodes (old firmware) the host idle noise is all we have.
    const noisyZones = rows.filter((r) =>
        r.disabled || r.saturation
          ? false
          : codes
            ? r.faultCode === CURVA_FAULT_CODES.RANGE
            : r.faultCode !== CURVA_FAULT_CODES.TIMEOUT &&
              r.faultCode !== CURVA_FAULT_CODES.BAD_CHANNEL &&
              r.noise.length > 0,
      ).length,
      floatingGround = !linkLost && noisyZones >= CURVA_ITO_FLOAT_MIN_ZONES;
    const zones = rows.map((r) => {
      const issues = [];
      if (r.faultCode === CURVA_FAULT_CODES.TIMEOUT)
        issues.push(curvaIssue("link", "red", "固件报告该区通信超时 / PSoC 掉线"));
      if (r.faultCode === CURVA_FAULT_CODES.BAD_CHANNEL)
        issues.push(curvaIssue("badchannel", "red", "固件报告该区读数为 0 或顶满（坏通道）"));
      if (r.faultCode === CURVA_FAULT_CODES.DRIFT)
        issues.push(curvaIssue("drift", "yellow", "固件报告该区基线漂移超限"));
      if (r.saturation)
        issues.push(
          curvaIssue(
            "saturation",
            "red",
            r.saturation === "zero" ? "空载读数为 0" : "空载读数逼近满量程",
          ),
        );
      else
        for (const [level, detail] of r.noise)
          issues.push(curvaIssue(floatingGround ? "float" : "contact", level, detail));
      if (r.xt && r.xt.ratioPct > CURVA_ITO_XTALK_RED_PCT)
        issues.push(curvaIssue("crosstalk", "red", r.xt.label));
      else if (r.xt && r.xt.ratioPct >= CURVA_ITO_XTALK_WARN_PCT)
        issues.push(curvaIssue("crosstalk", "yellow", r.xt.label));
      // A zone with no baseline and no measured issue is "未校准" (pending),
      // not green: there is nothing to call it healthy against yet.
      const worst = curvaWorstIssue(issues),
        kind = r.disabled ? "disabled" : worst ? worst.kind : r.noBase ? "nobase" : "healthy";
      const { noise, xt, ...row } = r;
      const level = r.disabled
        ? "disabled"
        : worst
          ? worst.level
          : r.noBase
            ? "pending"
            : "green";
      return {
        index: row.zone,
        ...row,
        level,
        grade: level,
        faulted: row.fault,
        saturated: row.saturation !== null,
        kind,
        label: CURVA_HEALTH_VERDICTS[kind].label,
        verdict: CURVA_HEALTH_VERDICTS[kind].verdict,
        hint: CURVA_HEALTH_VERDICTS[kind].hint,
        issues,
      };
    });
    const notes = [];
    if (st && (st.haveBase === false || basePlaceholder))
      notes.push(
        curvaIssue(
          "nobase",
          "red",
          "固件尚无可信空载基线（未校准，并非走线故障），请双手离开面板后零漂复位",
        ),
      );
    if (linkZones > 0)
      notes.push(
        curvaIssue("link", "red", `${linkZones} 区通信超时 / PSoC 掉线：检查 PSoC 排线/焊点与供电（期间不判定浮地）`),
      );
    if (gap100ms > 0)
      notes.push(
        curvaIssue("contact", "red", `PSoC 断流 >100ms 共 ${gap100ms} 次：检查 PSoC 排线/焊点与供电`),
      );
    if (gap8ms >= CURVA_ITO_GAP8_WARN)
      notes.push(
        curvaIssue("contact", "yellow", `帧间隔 >8ms 共 ${gap8ms} 次：稳定慢帧也会计数，请结合断流和接收异常判断`),
      );
    if (floatingGround)
      notes.push(
        curvaIssue(
          "float",
          zones.some((z) => z.kind === "float" && z.level === "red") ? "red" : "yellow",
          `${noisyZones} 区同时噪声偏高，疑似两脚浮地 50Hz 或手套带静电`,
        ),
      );
    const globalWorst = curvaWorstIssue(notes);
    const summary = { red: 0, yellow: 0, green: 0, disabled: 0, pending: 0 };
    for (const z of zones) summary[z.level]++;
    const level =
      summary.red || globalWorst?.level === "red"
        ? "red"
        : summary.yellow || globalWorst?.level === "yellow"
          ? "yellow"
          : "green";
    return {
      level,
      mode: Number.isInteger(st?.mode) ? st.mode : null,
      zones,
      summary,
      global: {
        level: globalWorst ? globalWorst.level : "green",
        kind: globalWorst ? globalWorst.kind : "healthy",
        haveBase: st ? st.haveBase === true && !basePlaceholder : null,
        noBase,
        gap8ms,
        gap100ms,
        floatingGround,
        noisyZones,
        linkZones,
        // "codes": firmware cmd30 fault codes; "legacy": faultZones only.
        faultSource: codes ? "codes" : "legacy",
        disabledZones: zones.filter((z) => z.disabled).map((z) => z.index),
        notes,
      },
      arrows: arrows.filter((a) => a && a.ratioPct >= CURVA_ITO_XTALK_REPORT_PCT),
    };
  }
  // One-click after-sales export. Pure: pass `options.generatedAt` for a
  // reproducible document; non-finite numbers become null.
  function exportCurvaDiagnosticsJson(report = {}, options = {}) {
    const r = report && typeof report === "object" ? report : {},
      st = r.status && typeof r.status === "object" ? r.status : null,
      modeInfo =
        st && Number.isInteger(st.mode) ? CURVA_TOUCH_MODES[st.mode] ?? null : null;
    const doc = {
      schema: "arcdeck.curva-ito.diagnostics",
      version: 1,
      generatedAt: options.generatedAt ?? new Date().toISOString(),
      device: r.device ?? null,
      mode: modeInfo
        ? {
            id: modeInfo.id,
            key: modeInfo.key,
            name: modeInfo.name,
            mode: modeInfo.mode,
            label: modeInfo.label,
          }
        : null,
      status: st,
      idle: r.idleStats ?? null,
      l2: r.l2Plan ?? null,
      l1: r.l1Plan ?? null,
      health: r.healthCard ?? null,
    };
    return JSON.stringify(
      doc,
      (_, v) => (typeof v === "number" && !Number.isFinite(v) ? null : v),
      2,
    );
  }
  // ---- Firmware 20 ms / 300 Hz stream (snapshot.curvaStream, ASTRA P1-03) ----
  // `state` is { generation, lastSeq } from the previous call (null at start).
  // Returns only frames not seen before (deduplicated by seq), and `reset`
  // when the stream broke since last time — a host queue overflow (`gap`),
  // a reconnect (`generation` changed) or the stream disappearing — so any
  // capture window spanning the break must be resampled. `available` is
  // false on old firmware / mock without the extension (curvaStream null).
  //
  // `seq` is the firmware u32 and wraps 0xFFFFFFFF → 0, so ordering and
  // dedupe use serial-number arithmetic (RFC 1982 style, half-range window).
  // Every returned frame carries `gapBefore`: true when the stream is not
  // continuous right before it (a seq jump, the first frame after a
  // generation change, or — when the host flagged `gap` but no jump is
  // visible — conservatively the first new frame). Consumers cut capture
  // windows exactly there instead of at the start of the whole batch (P2-01).
  const CURVA_SEQ_MOD = 0x100000000,
    CURVA_SEQ_HALF = 0x80000000;
  // Forward distance from seq `a` to seq `b` modulo 2^32.
  const curvaSeqAhead = (a, b) => (((b - a) % CURVA_SEQ_MOD) + CURVA_SEQ_MOD) % CURVA_SEQ_MOD;
  function curvaStreamIngest(state, stream) {
    const usable =
      stream &&
      typeof stream === "object" &&
      Number.isInteger(stream.generation) &&
      Array.isArray(stream.frames);
    if (!usable) return { state: null, frames: [], reset: !!state, available: false };
    const sameGen = !!state && state.generation === stream.generation;
    const known = sameGen && Number.isInteger(state.lastSeq) && state.lastSeq >= 0;
    const zoneArr = (a) =>
      Array.isArray(a) &&
      a.length === CURVA_ZONES &&
      a.every((v) => Number.isInteger(v) && v >= 0);
    const raw = stream.frames.filter(
      (f) => f && Number.isInteger(f.seq) && f.seq >= 0 && f.seq < CURVA_SEQ_MOD,
    );
    // Reference point just before the oldest frame we may accept: the last
    // accepted seq, else one before the oldest seq of this batch (a batch
    // spanning the wrap has its oldest frame in the upper half).
    let ref = -1;
    if (known) ref = state.lastSeq;
    else if (raw.length) {
      const seqs = raw.map((f) => f.seq);
      const min = Math.min(...seqs),
        max = Math.max(...seqs);
      const oldest =
        max - min >= CURVA_SEQ_HALF ? Math.min(...seqs.filter((s) => s >= CURVA_SEQ_HALF)) : min;
      ref = (oldest - 1 + CURVA_SEQ_MOD) % CURVA_SEQ_MOD;
    }
    const keyed = raw
      .map((f) => ({ f, key: curvaSeqAhead(ref, f.seq) }))
      .filter((e) => e.key > 0 && e.key < CURVA_SEQ_HALF)
      .sort((a, b) => a.key - b.key);
    const frames = [];
    let lastSeq = known ? state.lastSeq : -1,
      prevKey = 0,
      located = false;
    for (const { f, key } of keyed) {
      if (key === prevKey) continue; // same seq twice in one batch
      // First frame after a generation change is always a break; with no
      // previous state at all (capture start) the caller starts disarmed.
      const gapBefore = lastSeq >= 0 ? curvaSeqAhead(lastSeq, f.seq) !== 1 : !!state && !sameGen;
      if (gapBefore) located = true;
      prevKey = key;
      lastSeq = f.seq;
      const ok = zoneArr(f.peak) && zoneArr(f.range16);
      frames.push({
        seq: f.seq,
        samples: Number.isInteger(f.samples) ? f.samples : 0,
        valid: f.valid === true && ok,
        peak: ok ? [...f.peak] : Array(CURVA_ZONES).fill(0),
        range16: ok ? [...f.range16] : Array(CURVA_ZONES).fill(0),
        gapBefore,
      });
    }
    // Host queue overflow without a visible seq jump: the break position is
    // unknown, so cut conservatively before the first new frame.
    if (stream.gap === true && !located && frames.length) {
      frames[0].gapBefore = true;
      located = true;
    }
    const reset = (!!state && !sameGen) || stream.gap === true || located;
    return {
      state: { generation: stream.generation, lastSeq },
      frames,
      reset,
      available: true,
    };
  }
  // Highest firmware 20 ms-window peak (raw delta) for one logical zone.
  function curvaStreamPeak(frames, zone) {
    let peak = 0;
    for (const f of Array.isArray(frames) ? frames : [])
      if (f?.valid && Number.isFinite(f.peak?.[zone])) peak = Math.max(peak, f.peak[zone]);
    return peak;
  }
  // Worst firmware 16-raw-frame range per zone over valid frames; null when
  // no valid frame was seen (caller falls back to the snapshot estimate).
  function curvaStreamRange16(frames) {
    const out = Array(CURVA_ZONES).fill(0);
    let seen = false;
    for (const f of Array.isArray(frames) ? frames : []) {
      if (!f?.valid) continue;
      seen = true;
      for (let i = 0; i < CURVA_ZONES; i++)
        if (Number.isInteger(f.range16[i]) && f.range16[i] > out[i]) out[i] = f.range16[i];
    }
    return seen ? out : null;
  }
  // Per-zone max of firmware 20 ms-window peaks over valid frames; null when
  // no valid frame was seen (L2 crosstalk peaks fold this in during a hold).
  function curvaStreamPeaks(frames) {
    const out = Array(CURVA_ZONES).fill(0);
    let seen = false;
    for (const f of Array.isArray(frames) ? frames : []) {
      if (!f?.valid || !Array.isArray(f.peak)) continue;
      seen = true;
      for (let i = 0; i < CURVA_ZONES; i++)
        if (Number.isFinite(f.peak[i]) && f.peak[i] > out[i]) out[i] = f.peak[i];
    }
    return seen ? out : null;
  }
  // ---- L1 tap capture from the 300 Hz stream (cross-review P1) ----
  // A 20~30 ms tap can fall entirely between two ~65 ms snapshots, so taps
  // are segmented on the firmware 20 ms windows instead: a run of windows
  // with `peak[target] > onMargin[target]` is one tap, its value the highest
  // window peak (plus any snapshot delta seen during the run). The tracker
  // starts disarmed and only arms after a below-margin window, so a press
  // already held when the zone starts (or across a break) never counts.
  // `batch` = { frames (seq-deduped by curvaStreamIngest, arrival order),
  // reset }. A stream break discards the run in progress *at the break*
  // (P2-01): before a frame marked `gapBefore`, or whose seq does not follow
  // the previous window (mod 2^32, so the u32 wrap is continuous). Runs that
  // completed before the break still count, so every tap's press and release
  // lie inside one continuous stretch. `breakAfter` marks a break after the
  // last frame (stream lost once the release window was queued): the batch
  // is settled first, then the run is cut. `reset` with no locatable break
  // (legacy callers) cuts before the first frame. A snapshot delta never
  // lifts a tap across a break. An invalid window or another zone
  // dominating also discards the run.
  function curvaTapStreamCreate() {
    return { armed: false, inRun: false, peak: 0, seq: null };
  }
  function curvaTapStreamStep(state, batch, target, onMargin, options = {}) {
    if (
      !Number.isInteger(target) ||
      target < 0 ||
      target >= CURVA_ZONES ||
      !Array.isArray(onMargin) ||
      onMargin.length !== CURVA_ZONES
    )
      throw Error("Curva 轻拍采样参数无效");
    const gap = options.dominanceGap ?? CURVA_CAL_DOMINANCE_GAP,
      enabled =
        Array.isArray(options.enabled) && options.enabled.length === CURVA_ZONES
          ? options.enabled
          : null;
    let { armed, inRun, peak, seq } = state ?? curvaTapStreamCreate();
    if (!Number.isInteger(seq)) seq = null;
    const taps = [];
    let wrong = false,
      reset = false;
    const discard = (rearm) => {
      inRun = false;
      peak = 0;
      armed = rearm;
    };
    // Arrival order is kept on purpose: one drained batch may span a
    // generation change or the u32 wrap, where sorting by seq would
    // interleave unrelated windows.
    const frames = Array.isArray(batch?.frames)
      ? batch.frames.filter((f) => f && Number.isInteger(f.seq))
      : [];
    const breakAt = frames.map((f, i) => {
      const prev = i ? frames[i - 1].seq : seq;
      return f.gapBefore === true || (prev !== null && curvaSeqAhead(prev, f.seq) !== 1);
    });
    // `breakAfter`: the break came after the last frame of this batch (e.g.
    // stream lost after the release window was queued), so the frames before
    // it are settled first and the run is cut at the end, not at the entry.
    const breakAfter = batch?.breakAfter === true;
    if (batch?.reset && !breakAfter && !breakAt.includes(true)) {
      reset = true;
      discard(false);
    }
    // Whether the last completed tap is still contiguous with the stream
    // tail; a later break means the live snapshot no longer belongs to it.
    let lastTapLive = false;
    for (let k = 0; k < frames.length; k++) {
      const f = frames[k];
      seq = f.seq;
      if (breakAt[k]) {
        if (inRun) reset = true;
        discard(false);
        lastTapLive = false;
      }
      if (!f.valid || !Array.isArray(f.peak) || f.peak.length !== CURVA_ZONES) {
        if (inRun) reset = true;
        discard(false);
        continue;
      }
      const v = Number.isFinite(f.peak[target]) ? f.peak[target] : 0,
        above = v > onMargin[target];
      let other = -Infinity;
      for (let i = 0; i < CURVA_ZONES; i++)
        if (
          i !== target &&
          (!enabled || enabled[i]) &&
          Number.isFinite(f.peak[i]) &&
          f.peak[i] > onMargin[i] &&
          f.peak[i] > other
        )
          other = f.peak[i];
      if (other !== -Infinity && (!above || other > v + gap)) {
        // Wrong zone (or a stronger neighbour): never counted as a tap.
        wrong = true;
        discard(!above);
      } else if (above) {
        if (armed) {
          inRun = true;
          peak = Math.max(peak, v);
        }
      } else {
        if (inRun) {
          taps.push(peak);
          lastTapLive = true;
        }
        discard(true);
      }
    }
    if (breakAfter) {
      if (inRun) reset = true;
      discard(false);
      lastTapLive = false;
    }
    // A live snapshot delta (already classified as the target) belongs to
    // the run still in progress, else to the run that just ended — never
    // across a break (P2-01: a post-break snapshot must not lift the tap).
    const snap = options.snapshotDelta;
    if (Number.isFinite(snap) && snap > 0 && !wrong) {
      if (inRun) peak = Math.max(peak, snap);
      else if (lastTapLive) taps[taps.length - 1] = Math.max(taps[taps.length - 1], snap);
    }
    return { state: { armed, inRun, peak, seq }, taps, wrong, reset, inRun };
  }
  // ---------- Online update (docs/ONLINE_UPDATE_ARCHITECTURE.md §四/§五) ----------
  // Pure helpers shared by renderer.js (badge, banner, firmware page, 60 s
  // local fallback) and the tests. Nothing here talks to the host.
  const STUDIO_VERSION = "0.1.0-alpha.22",
    UPDATE_SKELETON_MS = 5000,
    UPDATE_FALLBACK_MS = 60000,
    UPDATE_REFRESH_COOLDOWN_MS = 10000,
    UPDATE_BANNER_MS = 8000,
    UPDATE_SKIP_KEY = "arcdeck.update.skipStudio.v1";
  const VERSION_RE =
    /^v?(\d{1,9})\.(\d{1,9})\.(\d{1,9})(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z.-]+)?$/;
  function parseVersion(version) {
    const m = VERSION_RE.exec(String(version ?? "").trim());
    if (!m) return null;
    return { core: [m[1], m[2], m[3]].map(Number), pre: m[4] ? m[4].split(".") : [] };
  }
  // SemVer 2.0 precedence: -1 / 0 / 1, or null when either side is invalid.
  function compareVersions(a, b) {
    const x = parseVersion(a),
      y = parseVersion(b);
    if (!x || !y) return null;
    for (let i = 0; i < 3; i++)
      if (x.core[i] !== y.core[i]) return x.core[i] < y.core[i] ? -1 : 1;
    if (!x.pre.length || !y.pre.length)
      return x.pre.length === y.pre.length ? 0 : x.pre.length ? -1 : 1;
    for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
      const p = x.pre[i],
        q = y.pre[i];
      if (p === undefined) return -1;
      if (q === undefined) return 1;
      const pn = /^\d+$/.test(p),
        qn = /^\d+$/.test(q);
      if (pn && qn) {
        if (Number(p) !== Number(q)) return Number(p) < Number(q) ? -1 : 1;
      } else if (pn !== qn) return pn ? -1 : 1;
      else if (p !== q) return p < q ? -1 : 1;
    }
    return 0;
  }
  const cleanVersion = (v) => String(v).trim().replace(/^v/, "");
  // Header badge text: "0.1.0-alpha.14" → "ALPHA 14"; releases → "v1.0.0".
  function versionBadge(version) {
    const v = parseVersion(version);
    if (!v) return "—";
    const [tag, num] = v.pre;
    if (tag && /^(alpha|beta|rc)$/i.test(tag))
      return tag.toUpperCase() + (num !== undefined ? " " + num : "");
    return "v" + cleanVersion(version);
  }
  // Connected backend → firmware family in manifest.json. Prime 合一 only
  // updates its Keys RP2040; the PRIME touch .bin stays out of this flow.
  const FIRMWARE_TARGETS = Object.freeze({
    curva: Object.freeze({ target: "curva-zero", label: "Curva Zero", note: "" }),
    "prime-combo": Object.freeze({
      target: "prime-keys",
      label: "Prime 合一",
      note: "Prime 合一：在线更新只刷写按键板 RP2040（prime-keys），PRIME 触摸板固件保持不变。",
    }),
    "prime-keys-only": Object.freeze({ target: "prime-keys", label: "Prime 按键", note: "" }),
  });
  function firmwareTarget(backend) {
    return Object.hasOwn(FIRMWARE_TARGETS, backend) ? FIRMWARE_TARGETS[backend] : null;
  }
  const textLines = (lines) =>
    Array.isArray(lines)
      ? lines.filter((s) => typeof s === "string" && s.trim()).map((s) => s.trim())
      : [];
  // One signed manifest entry as offered by the host (offerId binds the
  // artefact the host already verified). Invalid entries are dropped.
  function normalizeRelease(r) {
    if (!r || typeof r !== "object" || !parseVersion(r.version)) return null;
    if (typeof r.offerId !== "string" || !r.offerId) return null;
    return {
      offerId: r.offerId,
      version: cleanVersion(r.version),
      recommended: r.recommended === true,
      forced: r.forced === true,
      changelog: textLines(r.changelog),
      bytes: Number.isSafeInteger(r.bytes) && r.bytes > 0 ? r.bytes : null,
      sha256: typeof r.sha256 === "string" ? r.sha256 : "",
      md5: typeof r.md5 === "string" ? r.md5 : "",
      minDowngradeVersion: parseVersion(r.minDowngradeVersion)
        ? cleanVersion(r.minDowngradeVersion)
        : null,
      // 发布异常 flag from an earlier sortReleases pass (normalizeUpdateCheck
      // → firmwareView sorts twice): never dropped by re-normalising.
      conflict: r.conflict === true,
    };
  }
  const SHA256_RE = /^[0-9a-f]{64}$/i;
  const sha256Of = (v) => (typeof v === "string" && SHA256_RE.test(v.trim()) ? v.trim().toLowerCase() : null);
  const RELEASE_SAME_TEXT = "已是该版本，已跳过",
    RELEASE_CONFLICT_TEXT = "发布异常：同一版本号对应不同的 SHA-256，已禁止刷写";
  // Same-version guard: SemVer precedence (so -test.10 > -test.9) plus the
  // SHA-256 when both sides carry one. Equal version + equal (or unknown)
  // hash → "same" (skip); equal version + different hash → "conflict" (a
  // release was overwritten under an old number: never flash it).
  function releaseIdentity(candidate, installed) {
    const cmp = compareVersions(candidate?.version, installed?.version);
    if (cmp === null) return { state: "unknown", cmp, reason: "无法识别版本号" };
    if (cmp > 0) return { state: "newer", cmp, reason: "" };
    if (cmp < 0) return { state: "older", cmp, reason: "" };
    const a = sha256Of(candidate?.sha256),
      b = sha256Of(installed?.sha256);
    if (a && b && a !== b) return { state: "conflict", cmp, reason: RELEASE_CONFLICT_TEXT };
    return { state: "same", cmp, reason: RELEASE_SAME_TEXT };
  }
  // Valid, de-duplicated releases, newest first. A version listed twice
  // with different SHA-256 values is kept once and flagged `conflict`. The
  // flag is sticky: an input entry already flagged (a list that went
  // through sortReleases before) keeps it, and any duplicate carrying the
  // flag taints the kept entry, so re-sorting is idempotent.
  function sortReleases(list) {
    const byVersion = new Map();
    for (const r of (Array.isArray(list) ? list : []).map(normalizeRelease)) {
      if (!r) continue;
      const seen = byVersion.get(r.version);
      if (!seen) byVersion.set(r.version, { ...r });
      else if (r.conflict || releaseIdentity(r, seen).state === "conflict") seen.conflict = true;
    }
    return [...byVersion.values()].sort((a, b) => compareVersions(b.version, a.version));
  }
  // `update-check` reply → { status, checkedAt, drill, studio, firmware }.
  // Accepts `studioOffer` (architecture §四.2) or `studio.offer`, and
  // honours an explicit `studio.hasUpdate === false` from the host.
  function normalizeUpdateCheck(result, studioVersion = STUDIO_VERSION) {
    if (!result || typeof result !== "object" || Array.isArray(result))
      throw Error("更新服务器返回的数据无效");
    const s = result.studio && typeof result.studio === "object" ? result.studio : {};
    const current = parseVersion(s.current) ? cleanVersion(s.current) : studioVersion;
    const offer = normalizeRelease(result.studioOffer ?? s.offer ?? null);
    const identity = offer ? releaseIdentity(offer, { version: current, sha256: s.sha256 }) : null;
    const newer = identity?.state === "newer";
    const hasUpdate = newer && s.hasUpdate !== false;
    const firmware = {};
    const offers = result.firmwareOffers ?? result.firmware;
    if (offers && typeof offers === "object")
      for (const { target } of Object.values(FIRMWARE_TARGETS))
        if (!firmware[target]) firmware[target] = sortReleases(offers[target]);
    return {
      status: "ok",
      checkedAt: typeof result.checkedAt === "string" ? result.checkedAt : "",
      drill: result.drill === true,
      studio: {
        current,
        latest: hasUpdate ? offer.version : current,
        hasUpdate,
        offer: hasUpdate ? offer : null,
        // Same version offered again: "same" (nothing to do) or "conflict"
        // (发布异常 — same number, different hash).
        identity: identity && (identity.state === "same" || identity.state === "conflict")
          ? identity.state
          : null,
        notice: identity && (identity.state === "same" || identity.state === "conflict")
          ? identity.reason
          : "",
      },
      firmware,
    };
  }
  // Badge dot + launch banner: a skipped version stays quiet unless forced.
  function studioNotice(studio, skippedVersion = null) {
    if (!studio?.hasUpdate) return { notify: false, dot: false, skipped: false };
    const skipped = !studio.offer?.forced && skippedVersion === studio.latest;
    return { notify: !skipped, dot: !skipped, skipped };
  }
  // Firmware page model for one device: latest (⭐ recommended or newest),
  // update state and the history list with current / downgrade / blocked.
  // `currentSha256` (optional) is the installed image hash when the host
  // knows it; an equal version with a different hash is 发布异常.
  function firmwareView(releases, currentVersion, currentSha256 = null) {
    const installed = { version: currentVersion, sha256: currentSha256 };
    // sortReleases keeps a manifest-level conflict; an installed-hash
    // mismatch on the same version is added here. Both block flashing.
    const list = sortReleases(releases).map((r) =>
      r.conflict || releaseIdentity(r, installed).state === "conflict"
        ? { ...r, conflict: true }
        : r,
    );
    const latest = list.find((r) => r.recommended) || list[0] || null;
    const cmp = latest ? compareVersions(latest.version, currentVersion) : null;
    const state = !latest
      ? "none"
      : latest.conflict
        ? "conflict"
        : cmp === null
          ? "unknown"
          : cmp > 0
            ? "update"
            : cmp === 0
              ? "latest"
              : "newer";
    const running = list.find((r) => compareVersions(r.version, currentVersion) === 0);
    // minDowngradeVersion of the running build wins; else the recommended's.
    const floor = running?.minDowngradeVersion ?? latest?.minDowngradeVersion ?? null;
    const history = list.map((r) => {
      const c = compareVersions(r.version, currentVersion);
      const tags = [];
      if (r.conflict) tags.push("conflict");
      if (r === latest) tags.push("recommended");
      if (c === 0) tags.push("current");
      if (!tags.length) tags.push("history");
      const downgrade = c === -1;
      const blocked = r.conflict
        ? RELEASE_CONFLICT_TEXT
        : downgrade && floor && compareVersions(r.version, floor) === -1
          ? `低于最低可降级版本 v${floor}，与当前硬件修订不兼容`
          : "";
      return { ...r, tags, current: c === 0, downgrade, blocked };
    });
    return { latest, state, history, floor };
  }
  // Gate before `firmware-online-flash`: only signed entries of the current
  // manifest, never 发布异常 (same version, different SHA-256), never the
  // version already installed (已是该版本 → skip), never below the
  // downgrade floor, and only after the checkbox.
  function firmwareFlashCheck(view, offerId, { acknowledged = false } = {}) {
    const entry = view?.history?.find((r) => r.offerId === offerId);
    if (!entry) return { ok: false, downgrade: false, reason: "所选版本不在最新已签名清单中，请重新检查更新" };
    if (entry.conflict) return { ok: false, downgrade: false, conflict: true, reason: RELEASE_CONFLICT_TEXT };
    if (entry.current) return { ok: false, downgrade: false, same: true, reason: RELEASE_SAME_TEXT };
    if (entry.blocked) return { ok: false, downgrade: true, reason: entry.blocked };
    if (!acknowledged)
      return {
        ok: false,
        downgrade: entry.downgrade,
        reason: entry.downgrade
          ? "请先勾选确认已了解降级风险"
          : "请先勾选确认写入期间不会拔线或断电",
      };
    return { ok: true, downgrade: entry.downgrade, reason: "", entry };
  }
  // `firmware-online-flash` arguments. The policy is the fourth argument, so
  // the third must be present with it: false = no forced reflash, or the
  // drill's { resume } of a failed job (mock host only).
  function firmwareFlashArgs(offerId, serial, { policy = "", resume = null } = {}) {
    const args = [offerId, serial];
    if (resume) args.push({ resume });
    if (!policy) return args;
    if (!["saved", "discard"].includes(policy)) throw Error("刷机配置选项无效");
    if (!resume) args.push(false);
    return [...args, policy];
  }
  // ---- Unsaved changes: listed before flashing / disconnecting / closing ----
  const UNSAVED_SHOWN = 8,
    UNSAVED_UNKNOWN = "设备内存中有未保存的改动，无法逐项比对（可能改于本次连接之前）",
    UNSAVED_EFFECTS = Object.freeze({
      sleep: "休眠", solid: "单色", breathe: "呼吸", gradient: "渐变",
    });
  const unsavedOnOff = (v) => (v ? "开" : "关"),
    unsavedEffect = (v) => own(UNSAVED_EFFECTS, v) ?? "未知",
    unsavedKey = (k) => (k < 8 ? `按键 ${k + 1}` : `功能 ${k - 7}`),
    unsavedFormat = (v) => (v ? "新格式" : "旧格式");
  function unsavedLine(label, parts) {
    if (!parts.length) return [];
    const more = parts.length > UNSAVED_SHOWN ? ` 等 ${parts.length} 处` : "";
    return [`${label}：${parts.slice(0, UNSAVED_SHOWN).join("、")}${more}`];
  }
  function unsavedCells(from, to, name, show = String) {
    return to.flatMap((v, i) =>
      v === from[i] ? [] : [`${name(i)} ${show(from[i])} → ${show(v)}`],
    );
  }
  function unsavedField(from, to, label, show = String) {
    return from === to ? [] : [`${label}：${show(from)} → ${show(to)}`];
  }
  // RP2040 config. Sensitivities use the 1..999 scale; 65535 reads "已禁用".
  function unsavedConfigChanges(from, to) {
    if (!from || !to) return [];
    const sensitivity = (raw) =>
      curvaZoneDisabled(raw) ? "已禁用" : String(thresholdDisplay(raw));
    const levels = Array.from({ length: 14 }, (_, k) => k)
      .filter((k) => ((from.activeHigh ^ to.activeHigh) >> k) & 1)
      .map((k) => `${unsavedKey(k)} ${(to.activeHigh >> k) & 1 ? "高电平" : "低电平"}`);
    return [
      ...unsavedLine("分区灵敏度", unsavedCells(from.threshold, to.threshold, curvaZoneName, sensitivity)),
      ...unsavedLine("触摸映射", unsavedCells(from.map, to.map, curvaZoneName, (ch) => "CH" + ch)),
      ...unsavedLine("按键绑定", unsavedCells(from.key, to.key, unsavedKey, keyName)),
      ...unsavedLine("按键有效电平", levels),
      ...unsavedField(from.role, to.role, "玩家角色", (r) => r + "P"),
      ...unsavedField(from.debounceMs, to.debounceMs, "按键去抖", (ms) => ms + " ms"),
      ...unsavedField(from.psocFormat, to.psocFormat, "触摸数据格式", unsavedFormat),
    ];
  }
  function unsavedPrimeChanges(from, to) {
    if (!from || !to) return [];
    return [["thresholds", "PRIME 阈值"], ["gates", "PRIME 死区"], ["gains", "PRIME 增益"]]
      .flatMap(([field, label]) =>
        unsavedLine(label, unsavedCells(from[field], to[field], curvaZoneName)));
  }
  function unsavedPreferenceChanges(from, to) {
    if (!from || !to) return [];
    const mask = Array.from({ length: 14 }, (_, k) => k)
      .filter((k) => ((from.manualMask ^ to.manualMask) >> k) & 1)
      .map((k) => `${unsavedKey(k)} ${(to.manualMask >> k) & 1 ? "已连接" : "未连接"}`);
    return [
      ...unsavedField(from.presenceMode, to.presenceMode, "按键识别方式",
        (m) => (m === "manual" ? "手动指定" : "自动识别")),
      ...unsavedLine("手动指定的按键", mask),
      ...unsavedField(from.lightOnConnect, to.lightOnConnect, "连接检测灯", unsavedOnOff),
      ...unsavedField(from.lightColor, to.lightColor, "灯光颜色", (c) => String(c).toUpperCase()),
      ...unsavedField(from.lightBrightness, to.lightBrightness, "灯光亮度", (v) => v + "%"),
      ...unsavedField(from.lightIdleMode, to.lightIdleMode, "空闲灯效", unsavedEffect),
      ...unsavedField(from.lightIdleMinutes, to.lightIdleMinutes, "休眠等待", (v) => v + " 分钟"),
    ];
  }
  function unsavedReaderLightChanges(from, to) {
    if (!from || !to) return [];
    return [
      ...unsavedField(from.color, to.color, "颜色", (c) => String(c).toUpperCase()),
      ...unsavedField(from.brightness, to.brightness, "亮度", (v) => v + "%"),
      ...unsavedField(from.flashOnTap, to.flashOnTap, "刷卡反馈", unsavedOnOff),
      ...unsavedField(from.idleMode, to.idleMode, "空闲灯效", unsavedEffect),
      ...unsavedField(from.sleepMinutes, to.sleepMinutes, "休眠等待", (v) => v + " 分钟"),
    ];
  }
  // One entry per module with something to lose: { id, title, draft, details }.
  // `dirty` is the device flag (null = the firmware cannot tell); main, prime
  // and nfcLight also carry base (last seen saved) / running (device RAM) /
  // draft (page, maybe not applied). `draft: true` = not applied yet.
  function unsavedItems(state = {}) {
    const { main, prime, lighting, delay, nfcLight, ito, link, prefs } = state,
      items = [];
    const add = (id, title, details, draft = false) =>
      items.push({ id, title, draft, details: details.length ? details : [UNSAVED_UNKNOWN] });
    const compare = (id, title, part, diff, { applied: ram = [], forms = [] } = {}) => {
      if (!part) return;
      const dirty = part.dirty === true,
        applied = diff(part.base, part.running),
        drafts = diff(part.running, part.draft);
      if (!dirty && !applied.length && !drafts.length && !ram.length && !forms.length) return;
      const total = part.base ? diff(part.base, part.draft ?? part.running) : drafts;
      add(
        id,
        title,
        [
          ...(dirty && !part.base ? [UNSAVED_UNKNOWN] : []),
          ...(total.length ? total : applied),
          ...unsavedLine("高级参数（已应用）", ram),
          ...unsavedLine("高级参数（未应用）", forms),
        ],
        drafts.length > 0 || forms.length > 0,
      );
    };
    compare("main", main?.keysOnly ? "按键配置" : "触摸阈值 / 映射 / 按键配置", main, unsavedConfigChanges);
    compare("prime", "PRIME 触摸板参数", prime, unsavedPrimeChanges, prime ?? {});
    if (lighting?.dirty === true) add("lighting", "灯光设置", lighting.details ?? []);
    if (delay && (delay.dirty === true || delay.drafts?.length))
      add(
        "delay",
        "按键与触摸延迟",
        delay.drafts?.length
          ? delay.drafts.map(({ label, from, to }) => `${label}：${from ?? "自定义"} → ${to} ms`)
          : (delay.running ?? []).map(({ label, value }) => `${label}：${value} ms，尚未写入 Flash`),
        !!delay.drafts?.length,
      );
    compare("nfcLight", "读卡器灯光设置", nfcLight, unsavedReaderLightChanges);
    if (ito?.dirty === true) {
      const mode = CURVA_TOUCH_MODES[ito.mode]?.label;
      add("ito", "Curva ITO 触摸模式", mode ? [`当前模式「${mode}」尚未写入 Flash`] : []);
    }
    if (link) {
      const draft = !!link.baud && !!link.draft && link.draft !== link.baud;
      if (link.dirty === true || draft)
        add(
          "link",
          "PSoC 链路波特率",
          draft
            ? [`接收速率：${link.baud} → ${link.draft}`]
            : link.baud ? [`当前速率 ${link.baud} 尚未写入 Flash`] : [],
          draft,
        );
    }
    if (prefs?.invalid) add("prefs", "软件偏好设置", ["有无效的输入，请更正后再保存"], true);
    else {
      const changes = unsavedPreferenceChanges(prefs?.base, prefs?.draft);
      if (changes.length) add("prefs", "软件偏好设置", changes, true);
    }
    return items;
  }
  const UNSAVED_PROMPTS = Object.freeze({
    flash: Object.freeze({
      title: "刷机前还有改动没保存",
      lead: "刷写固件会重启设备，未保存的改动会丢失。",
      save: "先保存到设备再刷机",
      discard: "放弃未保存改动直接刷机",
    }),
    boot: Object.freeze({
      title: "进入 BOOTSEL 前还有改动没保存",
      lead: "进入 BOOTSEL 会重启设备，未保存的改动会丢失。",
      save: "先保存到设备再继续",
      discard: "放弃未保存改动直接继续",
    }),
    disconnect: Object.freeze({
      title: "断开前还有改动没保存",
      lead: "断开后未应用的编辑会丢弃；已应用但未保存的参数断电后丢失。",
      save: "先保存再断开",
      discard: "直接断开",
    }),
    close: Object.freeze({
      title: "关闭前还有改动没保存",
      lead: "关闭后未应用的编辑会丢弃；已应用但未保存的参数断电后丢失。",
      save: "保存到设备并关闭",
      discard: "不保存直接关闭",
    }),
  });
  function unsavedPrompt(kind, items) {
    const copy = own(UNSAVED_PROMPTS, kind);
    if (!copy) throw Error("未知的确认类型：" + kind);
    return { ...copy, count: items.length + " 项", summary: copy.lead + "取消不会更改任何内容。" };
  }
  // Asks until nothing is left unsaved or the user decides otherwise:
  // "clean" (nothing to ask) | "saved" | "discard" | "cancel".
  // ask() may also answer "recheck" when the device changed underneath.
  async function resolveUnsaved({ collect, ask, save }) {
    let items = await collect(),
      error = "";
    while (items.length) {
      const choice = await ask(items, error);
      error = "";
      if (choice === "recheck") {
        items = await collect();
        continue;
      }
      if (choice !== "save") return choice === "discard" ? "discard" : "cancel";
      try {
        await save(items);
      } catch (e) {
        error = e?.message || String(e);
      }
      const left = await collect();
      if (!left.length && !error) return "saved";
      // Never report a failed save as done, even if nothing reads dirty now.
      if (left.length) items = left;
      error ||= "以上改动仍未保存到设备，请退出游戏并松开按键后重试。";
    }
    return "clean";
  }
  // Native window close (io/studio_close.hpp). A clean page answers with
  // close-window at once; otherwise the host timeout is held first, then the
  // user decides. The host may re-issue an ID: the latest one is answered.
  function createCloseFlow({ call, pending, resolve, blocked = () => "", onError = () => {} }) {
    let requestId = null,
      active = false;
    const reply = (op) => call(op, requestId);
    async function decide() {
      const reason = blocked();
      if (reason) {
        await reply("cancel-close");
        throw Error(reason);
      }
      if (pending()) {
        await reply("hold-close");
        if ((await resolve()) === "cancel") {
          await reply("cancel-close");
          return "cancelled";
        }
      }
      await reply("close-window");
      return "closing";
    }
    return {
      get active() {
        return active;
      },
      async request(event) {
        if (!Number.isInteger(event?.requestId)) return "ignored";
        requestId = event.requestId;
        if (active) {
          await reply("hold-close").catch(() => {});
          return "active";
        }
        active = true;
        try {
          return await decide();
        } catch (e) {
          // Stale: the host already settled this request by itself.
          if (e?.code !== "stale-close") onError(e);
          return "failed";
        } finally {
          active = false;
        }
      },
    };
  }
  const NETWORK_CODES = new Set(["offline", "network", "dns", "tls", "timeout"]);
  // Offline / DNS / TLS / connect failures reveal the local channel at once.
  function isNetworkError(error) {
    if (!error) return false;
    if (NETWORK_CODES.has(String(error.code ?? "").toLowerCase())) return true;
    return /offline|network|dns|ENOTFOUND|EAI_AGAIN|ECONN(?:REFUSED|RESET)|ETIMEDOUT|ERR_NAME|ERR_INTERNET|TLS|certificate|离线|断网|网络|无法解析|无法连接|证书/i.test(
      String(error.message ?? error),
    );
  }
  // 60 s fallback state machine (§五.2):
  //   offline / immediate failure → local (seconds, not a minute)
  //   checking 0–5 s → skeleton; 5–60 s → connecting + countdown + early exit
  //   checking ≥ 60 s → local (timeout), the request keeps running
  //   ready → online; no release for the device → local stays reachable.
  function updateChannelState({
    phase = "idle",
    startedAt = 0,
    now = Date.now(),
    online = true,
    error = null,
    manualLocal = false,
    hasOffers = true,
  } = {}) {
    let view;
    if (online === false) view = { phase: "local", reason: "offline" };
    else if (phase === "failed")
      view = { phase: "local", reason: isNetworkError(error) ? "offline" : "error" };
    else if (phase === "ready") view = { phase: "online", reason: hasOffers ? "" : "no-offer" };
    else if (phase === "checking") {
      const elapsed = Math.max(0, now - startedAt);
      if (elapsed >= UPDATE_FALLBACK_MS) view = { phase: "local", reason: "timeout" };
      else if (elapsed >= UPDATE_SKELETON_MS)
        view = {
          phase: "connecting",
          reason: "",
          remaining: Math.ceil((UPDATE_FALLBACK_MS - elapsed) / 1000),
        };
      else view = { phase: "skeleton", reason: "" };
    } else view = { phase: "skeleton", reason: "" };
    view.remaining ??= 0;
    view.showLocal = view.phase === "local" || view.reason === "no-offer" || manualLocal;
    view.showEarlyExit = view.phase === "connecting" && !manualLocal;
    view.canReconnect = view.phase === "local";
    return view;
  }
  const FIRMWARE_JOB_STAGES = Object.freeze([
    Object.freeze({ id: "download", label: "下载" }),
    Object.freeze({ id: "verify", label: "校验" }),
    Object.freeze({ id: "flash", label: "刷写" }),
    Object.freeze({ id: "reconnect", label: "重连验证" }),
  ]);
  const STUDIO_JOB_STAGES = Object.freeze([
    Object.freeze({ id: "download", label: "下载" }),
    Object.freeze({ id: "verify", label: "校验" }),
    Object.freeze({ id: "restart", label: "准备重启" }),
  ]);
  const JOB_STATES = new Set(["running", "done", "failed"]);
  // `update-job-status` / `update-progress` / `update-result` → one shape.
  function normalizeJobStatus(raw, previous = null) {
    if (!raw || typeof raw !== "object") return previous;
    const percent = Number(raw.percent);
    const state = JOB_STATES.has(raw.state)
      ? raw.state
      : typeof raw.ok === "boolean"
        ? raw.ok
          ? "done"
          : "failed"
        : (previous?.state ?? "running");
    return {
      jobId: String(raw.jobId ?? previous?.jobId ?? ""),
      stage: typeof raw.stage === "string" && raw.stage ? raw.stage : (previous?.stage ?? ""),
      percent: Number.isFinite(percent)
        ? Math.max(0, Math.min(100, Math.round(percent)))
        : (previous?.percent ?? 0),
      state,
      code: typeof raw.code === "string" ? raw.code : (previous?.code ?? ""),
      message: typeof raw.message === "string" ? raw.message : (previous?.message ?? ""),
      drill: raw.drill === true || previous?.drill === true,
    };
  }
  // Per-stage view for the segmented progress bar: done / active / failed /
  // pending. A failed job stops on its stage so "重试本步" can resume there.
  function updateJobStages(stages, job) {
    const at = stages.findIndex((s) => s.id === job?.stage);
    const done = job?.state === "done";
    return stages.map((s, i) => {
      if (done || (at >= 0 && i < at)) return { ...s, status: "done", percent: 100 };
      if (i === at)
        return {
          ...s,
          status: job.state === "failed" ? "failed" : "active",
          percent: job.percent ?? 0,
        };
      return { ...s, status: "pending", percent: 0 };
    });
  }
  function formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0) return "";
    if (bytes < 1024 * 1024) return Math.max(1, Math.round(bytes / 1024)) + " KB";
    return (bytes / 1024 / 1024).toFixed(1) + " MB";
  }

  // ---------- 舞萌实战体检 (field check): slide trails + ms waterfall ----------
  // Channels 0..33 = touch zones (A1..E8), 34..41 = main keys 1..8. Pure
  // state machine fed with sampled frames; timestamps are caller ms (e.g.
  // performance.now()). State is mutated in place for the 60 fps renderer.
  const FIELD_CHECK_TOUCH = 34,
    FIELD_CHECK_KEYS = 8,
    FIELD_CHECK_CHANNELS = FIELD_CHECK_TOUCH + FIELD_CHECK_KEYS,
    FIELD_CHECK_WINDOW_MS = 3000,
    FIELD_CHECK_TRAIL_MS = 1500,
    // Shorter closed presses count as glitches (疑似鬼触 / 抖动), not as the
    // shortest valid trigger.
    FIELD_CHECK_GHOST_MS = 20,
    // A key press and the A zone beside it (key i ↔ A(i+1)) pair up when
    // their rising edges are at most this far apart.
    FIELD_CHECK_SYNC_WINDOW_MS = 150,
    // Consecutive touch rises closer than this are drawn as one slide.
    FIELD_CHECK_LINK_MS = 160,
    FIELD_CHECK_SYNC_KEEP = 64;
  function fieldCheckCreate() {
    return {
      touch: new Array(FIELD_CHECK_TOUCH).fill(false),
      keys: 0,
      open: new Array(FIELD_CHECK_CHANNELS).fill(null),
      releasedAt: new Array(FIELD_CHECK_TOUCH).fill(null),
      events: [],
      rises: [],
      trail: [],
      syncSamples: [],
      minTouchMs: null,
      minKeyMs: null,
      ghostCount: 0,
      peakConcurrent: 0,
      touches: 0,
      keyPresses: 0,
      // Touch and keys keep separate clocks (combo boards feed them from two
      // streams): a stalled touch stream released at its last-seen time must
      // not be pushed later by key frames that kept arriving.
      lastT: null,
      lastTouchT: null,
      lastKeyT: null,
    };
  }
  function fieldCheckChannelName(ch, names) {
    if (ch >= FIELD_CHECK_TOUCH) return "键" + (ch - FIELD_CHECK_TOUCH + 1);
    return names?.[ch] ?? curvaZoneName(ch);
  }
  function fieldCheckPair(state, rise) {
    const touch = rise.ch < FIELD_CHECK_TOUCH,
      idx = touch ? rise.ch : rise.ch - FIELD_CHECK_TOUCH;
    if (idx >= FIELD_CHECK_KEYS) return;
    const partner = touch ? FIELD_CHECK_TOUCH + idx : idx;
    for (let k = state.rises.length - 1; k >= 0; k--) {
      const r = state.rises[k];
      if (rise.t - r.t > FIELD_CHECK_SYNC_WINDOW_MS) break;
      if (r.ch !== partner || r.paired) continue;
      r.paired = rise.paired = true;
      const keyT = touch ? r.t : rise.t,
        touchT = touch ? rise.t : r.t;
      state.syncSamples.push(keyT - touchT);
      if (state.syncSamples.length > FIELD_CHECK_SYNC_KEEP) state.syncSamples.shift();
      return;
    }
  }
  function fieldCheckEdge(state, ch, down, t) {
    const touch = ch < FIELD_CHECK_TOUCH;
    if (down) {
      if (state.open[ch] !== null) return;
      state.open[ch] = t;
      const rise = { ch, t, paired: false };
      fieldCheckPair(state, rise);
      state.rises.push(rise);
      if (touch) {
        state.touches++;
        state.trail.push({ zone: ch, t });
      } else state.keyPresses++;
      return;
    }
    const start = state.open[ch];
    if (start === null) return;
    state.open[ch] = null;
    const dur = t - start;
    state.events.push({ ch, start, end: t });
    if (touch) state.releasedAt[ch] = t;
    if (dur < FIELD_CHECK_GHOST_MS) state.ghostCount++;
    else if (touch) state.minTouchMs = Math.min(state.minTouchMs ?? dur, dur);
    else state.minKeyMs = Math.min(state.minKeyMs ?? dur, dur);
  }
  function fieldCheckPrune(state, t) {
    const from = t - FIELD_CHECK_WINDOW_MS;
    let n = 0;
    while (n < state.events.length && state.events[n].end < from) n++;
    if (n) state.events.splice(0, n);
    n = 0;
    while (n < state.rises.length && state.rises[n].t < from) n++;
    if (n) state.rises.splice(0, n);
    n = 0;
    while (n < state.trail.length && state.trail[n].t < t - FIELD_CHECK_TRAIL_MS) n++;
    if (n) state.trail.splice(0, n);
  }
  // frame = { touch?: 34 truthy flags, keys?: 8-bit mask }; a missing part
  // keeps its previous level (PRIME combo: touch and keys arrive separately).
  // Each part is only clamped against its own previous time (P2: a touch
  // stall released at `touchAt` stays there even after newer key frames).
  function fieldCheckIngest(state, frame, t) {
    if (!Number.isFinite(t)) return state;
    const touch = frame?.touch,
      hasTouch = !!touch && typeof touch.length === "number",
      hasKeys = Number.isInteger(frame?.keys);
    if (!hasTouch && !hasKeys) return state;
    const clampTo = (prev) => (prev !== null && prev !== undefined && t < prev ? prev : t);
    if (hasTouch) {
      const tt = clampTo(state.lastTouchT);
      state.lastTouchT = tt;
      for (let i = 0; i < FIELD_CHECK_TOUCH; i++) {
        const v = !!touch[i];
        if (v !== state.touch[i]) {
          state.touch[i] = v;
          fieldCheckEdge(state, i, v, tt);
        }
      }
    }
    if (hasKeys) {
      const tk = clampTo(state.lastKeyT);
      state.lastKeyT = tk;
      const keys = frame.keys & 0xff;
      for (let k = 0; k < FIELD_CHECK_KEYS; k++) {
        const v = !!(keys & (1 << k));
        if (v !== !!(state.keys & (1 << k))) fieldCheckEdge(state, FIELD_CHECK_TOUCH + k, v, tk);
      }
      state.keys = keys;
    }
    state.lastT = Math.max(state.lastTouchT ?? -Infinity, state.lastKeyT ?? -Infinity);
    const concurrent = state.touch.reduce((n, v) => n + (v ? 1 : 0), 0);
    if (concurrent > state.peakConcurrent) state.peakConcurrent = concurrent;
    fieldCheckPrune(state, state.lastT);
    return state;
  }
  // ---- 300 Hz stream → field-check touch (P1) ----
  // A 20~30 ms tap can fall entirely between two ~65 ms snapshots, so on
  // Curva the firmware 20 ms windows (snapshot.curvaStream.frames[], seq-
  // deduped by curvaStreamIngest) feed the field check too. Per zone, with
  // the device's raw trigger threshold T (config.threshold; 65535 = off):
  //   • a window with peak >= T raises the zone, but only once armed by an
  //     earlier window below T/2 — a hold the firmware itself suppresses can
  //     never flicker on and off;
  //   • a zone the stream raised falls at the first window below T/2 (under
  //     every firmware release threshold);
  //   • a zone the snapshot holds stays the snapshot's (the stream never
  //     releases it), so held presses behave exactly as before.
  // Window k of an n-frame batch received at `endT` starts at
  // endT - (n - k) * 20 ms; durations are therefore 20 ms-granular.
  const FIELD_CHECK_STREAM_WINDOW_MS = 20;
  function fieldCheckStreamCreate() {
    return {
      armed: new Array(FIELD_CHECK_TOUCH).fill(false),
      owned: new Array(FIELD_CHECK_TOUCH).fill(0),
    };
  }
  function fieldCheckStreamThreshold(thresholds, z) {
    const T = thresholds?.[z];
    return Number.isInteger(T) && T > 0 && T < 65535 ? T : null;
  }
  // Returns [{ t, touch }] (only windows that change the level) to ingest
  // before the snapshot frame; `level` = the field check's current touch[].
  function fieldCheckStreamFrames(
    st,
    level,
    frames,
    thresholds,
    endT,
    windowMs = FIELD_CHECK_STREAM_WINDOW_MS,
  ) {
    const out = [];
    if (
      !st ||
      !Array.isArray(frames) ||
      !Array.isArray(thresholds) ||
      thresholds.length !== FIELD_CHECK_TOUCH ||
      !Number.isFinite(endT)
    )
      return out;
    let cur = Array.from({ length: FIELD_CHECK_TOUCH }, (_, i) => !!level?.[i]);
    const n = frames.length;
    frames.forEach((f, k) => {
      // Unknown frames were lost: nothing may rise until a quiet window.
      if (f?.gapBefore) st.armed.fill(false);
      if (!f?.valid || !Array.isArray(f.peak)) return;
      const next = [...cur];
      let changed = false;
      for (let z = 0; z < FIELD_CHECK_TOUCH; z++) {
        const T = fieldCheckStreamThreshold(thresholds, z),
          p = f.peak[z];
        if (T === null || !Number.isFinite(p)) {
          st.armed[z] = false;
          continue;
        }
        if (p * 2 < T) {
          st.armed[z] = true;
          if (st.owned[z]) {
            st.owned[z] = 0;
            if (next[z]) {
              next[z] = false;
              changed = true;
            }
          }
        } else if (p >= T) {
          if (st.armed[z] && !next[z]) {
            next[z] = true;
            st.owned[z] = 1;
            changed = true;
          }
          st.armed[z] = false;
        }
      }
      if (changed) out.push({ t: endT - (n - k) * windowMs, touch: next });
      cur = next;
    });
    return out;
  }
  // Touch level for the snapshot frame itself: snapshot active[] OR a zone
  // the stream raised. A zone the snapshot confirms becomes the snapshot's;
  // one still unconfirmed a full snapshot later is dropped (the firmware never
  // registered it), so a stream-raised zone can never stick.
  function fieldCheckStreamMerge(st, active) {
    const touch = Array.from({ length: FIELD_CHECK_TOUCH }, (_, i) => !!active?.[i]);
    if (!st) return touch;
    for (let z = 0; z < FIELD_CHECK_TOUCH; z++) {
      if (!st.owned[z]) continue;
      if (touch[z] || st.owned[z] >= 2) st.owned[z] = 0;
      else {
        st.owned[z]++;
        touch[z] = true;
      }
    }
    return touch;
  }
  function fieldCheckStats(state) {
    const s = [...state.syncSamples].sort((a, b) => a - b);
    const syncMs = s.length
      ? Math.round(
          s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2,
        )
      : null;
    const round = (v) => (v === null ? null : Math.round(v));
    return {
      minTouchMs: round(state.minTouchMs),
      minKeyMs: round(state.minKeyMs),
      syncMs,
      syncPairs: s.length,
      peakConcurrent: state.peakConcurrent,
      concurrent: state.touch.reduce((n, v) => n + (v ? 1 : 0), 0),
      ghostCount: state.ghostCount,
      touches: state.touches,
      keyPresses: state.keyPresses,
    };
  }
  function fieldCheckSyncText(syncMs) {
    if (syncMs === null || !Number.isFinite(syncMs)) return "—";
    if (Math.abs(syncMs) <= 2) return "≈ 同步";
    return syncMs > 0 ? `按键晚 ${syncMs} ms` : `按键早 ${-syncMs} ms`;
  }
  // Waterfall bars inside the last `windowMs`: ages are ms before `now`
  // (0 = right edge). Open presses run to the right edge (`live`).
  function fieldCheckBars(state, now, windowMs = FIELD_CHECK_WINDOW_MS) {
    const bars = [];
    const push = (ch, start, end, live) => {
      const endAge = Math.max(0, now - end);
      if (endAge > windowMs) return;
      bars.push({
        ch,
        startAge: Math.min(windowMs, Math.max(0, now - start)),
        endAge,
        durationMs: Math.round(end - start),
        live,
        ghost: !live && end - start < FIELD_CHECK_GHOST_MS,
      });
    };
    for (const e of state.events) push(e.ch, e.start, e.end, false);
    state.open.forEach((start, ch) => {
      if (start !== null) push(ch, start, Math.max(start, now), true);
    });
    return bars;
  }
  function fieldCheckFade(ageMs, lifeMs = FIELD_CHECK_TRAIL_MS) {
    if (!(ageMs > 0)) return 1;
    if (ageMs >= lifeMs) return 0;
    return 1 - ageMs / lifeMs;
  }
  // Per-zone heat (1 while held, fading for `lifeMs` after release) and the
  // slide trail: touch rises of consecutive frames within FIELD_CHECK_LINK_MS
  // link up. Rises sharing one frame (a chord / 多押) are never linked to each
  // other (P2); each links from the previous frame's rises — except frame to
  // frame where both are chords, which is ambiguous and stays unlinked.
  function fieldCheckTrail(state, now, lifeMs = FIELD_CHECK_TRAIL_MS) {
    const heat = state.touch.map((on, i) =>
      on ? 1 : state.releasedAt[i] === null ? 0 : fieldCheckFade(now - state.releasedAt[i], lifeMs),
    );
    const groups = [];
    for (const p of state.trail) {
      const g = groups[groups.length - 1];
      if (g && g.t === p.t) g.zones.push(p.zone);
      else groups.push({ t: p.t, zones: [p.zone] });
    }
    const points = [],
      links = [];
    groups.forEach((g, k) => {
      const alpha = fieldCheckFade(now - g.t, lifeMs);
      if (alpha <= 0) return;
      for (const zone of g.zones) points.push({ zone, alpha });
      const prev = groups[k - 1];
      if (
        !prev ||
        g.t - prev.t > FIELD_CHECK_LINK_MS ||
        (prev.zones.length > 1 && g.zones.length > 1)
      )
        return;
      for (const from of prev.zones)
        for (const to of g.zones) if (from !== to) links.push({ from, to, alpha });
    });
    return { heat, points, links };
  }
  // Built-in drill (模拟预览 only): segments { ch, start, end } in ms. One
  // loop shows an outer-ring star slide, key ↔ A-zone sync taps, a slide
  // through the centre, a 4-zone chord and a deliberate 10 ms ghost blip.
  const FIELD_CHECK_DRILL_MS = 3400;
  function fieldCheckDrillScript() {
    const seg = [];
    const add = (ch, start, len) => seg.push({ ch, start, end: start + len });
    // ① A1 → A8 clockwise star slide, 60 ms steps with 30 ms overlap.
    for (let i = 0; i < 8; i++) add(i, 100 + i * 60, 90);
    // ② Sync taps: key 1 lands 12 ms after A1, key 3 8 ms before A3, key 5
    // 6 ms after A5 (median of +12 / -8 / +6 = +6 → "按键晚 6 ms").
    add(0, 900, 70);
    add(FIELD_CHECK_TOUCH + 0, 912, 60);
    add(FIELD_CHECK_TOUCH + 2, 1100, 60);
    add(2, 1108, 70);
    add(4, 1300, 70);
    add(FIELD_CHECK_TOUCH + 4, 1306, 60);
    // ③ Through-centre slide A1 → B1 → C1 → B5 → A5.
    [0, 8, 16, 12, 4].forEach((z, k) => add(z, 1600 + k * 70, 100));
    // ④ Chord: A2 + A6 + E3 + D4 held together.
    for (const z of [1, 5, 28, 21]) add(z, 2200, 260);
    // ⑤ Ghost blip on E5 (10 ms, below FIELD_CHECK_GHOST_MS).
    add(30, 2800, 10);
    return seg;
  }
  function fieldCheckDrillFrame(script, t) {
    const touch = new Array(FIELD_CHECK_TOUCH).fill(false);
    let keys = 0;
    for (const s of script)
      if (t >= s.start && t < s.end) {
        if (s.ch < FIELD_CHECK_TOUCH) touch[s.ch] = true;
        else keys |= 1 << (s.ch - FIELD_CHECK_TOUCH);
      }
    return { touch, keys };
  }
  // Every segment boundary in (from, to], ascending, so playback can ingest
  // exactly at each edge instead of at the coarser animation-frame times.
  function fieldCheckDrillEdges(script, from, to) {
    const edges = new Set();
    for (const s of script)
      for (const e of [s.start, s.end]) if (e > from && e <= to) edges.add(e);
    return [...edges].sort((a, b) => a - b);
  }

  // ---------- 帮助手册 + 开发预览条 ----------
  const HELP_GUIDE_TABS = Object.freeze([
    Object.freeze({ id: "quick", label: "① 快速上手" }),
    Object.freeze({ id: "ito", label: "② ITO 稳星与三模式" }),
    Object.freeze({ id: "calibrate", label: "③ 一键校准与零漂复位" }),
    Object.freeze({ id: "led", label: "④ LED 呼吸灯与故障色指南" }),
    Object.freeze({ id: "float", label: "⑤ 浮地 50Hz 与常见故障自查" }),
    Object.freeze({ id: "reader", label: "⑥ 读卡器与 1P/2P 绑定" }),
  ]);
  // Roving tablist focus: ArrowLeft/Right wrap, Home/End jump; other keys
  // return the current index unchanged.
  function helpGuideTabStep(index, key, count = HELP_GUIDE_TABS.length) {
    if (key === "ArrowRight" || key === "ArrowDown") return (index + 1) % count;
    if (key === "ArrowLeft" || key === "ArrowUp") return (index - 1 + count) % count;
    if (key === "Home") return 0;
    if (key === "End") return count - 1;
    return index;
  }
  const DEV_PREVIEW_KEY = "arcdeck-dev-preview",
    DEV_PREVIEW_TAPS = 5,
    DEV_PREVIEW_TAP_GAP_MS = 700;
  // The dev preview bar (and the update drill) stay hidden for players unless
  // `?dev=1`, `?transport=mock` or localStorage["arcdeck-dev-preview"] = "1".
  function devPreviewWanted(search, stored) {
    let params;
    try {
      params = new URLSearchParams(typeof search === "string" ? search : "");
    } catch {
      params = new URLSearchParams();
    }
    return params.get("dev") === "1" || params.get("transport") === "mock" || stored === "1";
  }
  const DEV_PREVIEW_MODES = Object.freeze([
    "real",
    "curva",
    "prime-combo",
    "prime-keys-only",
    "prime-touch-only",
  ]);
  // The simulated backend `?transport=mock` pins (same rules as mock-host
  // create(): `backend` param, default curva, DIY-hub scenarios force
  // keys-only); null when the URL does not pin one.
  function devPreviewLockedMode(search) {
    let params;
    try {
      params = new URLSearchParams(typeof search === "string" ? search : "");
    } catch {
      return null;
    }
    if (params.get("transport") !== "mock") return null;
    const scenario = params.get("scenario") || "";
    if (scenario === "diy-hub" || scenario === "diy-hub-busy") return "prime-keys-only";
    const backend = params.get("backend") || "curva";
    return backend !== "real" && DEV_PREVIEW_MODES.includes(backend) ? backend : null;
  }
  // Easter egg: DEV_PREVIEW_TAPS clicks on the logo, each within
  // DEV_PREVIEW_TAP_GAP_MS of the previous, fire one toggle.
  function devPreviewTap(taps, now) {
    const prev = Array.isArray(taps) ? taps : [],
      last = prev[prev.length - 1];
    const chained =
      prev.length > 0 && Number.isFinite(now) && now >= last && now - last <= DEV_PREVIEW_TAP_GAP_MS;
    const kept = chained ? [...prev, now] : [now];
    if (kept.length >= DEV_PREVIEW_TAPS) return { taps: [], fire: true };
    return { taps: kept, fire: false };
  }
  const api = {
    FIELD_CHECK_TOUCH,
    FIELD_CHECK_KEYS,
    FIELD_CHECK_CHANNELS,
    FIELD_CHECK_WINDOW_MS,
    FIELD_CHECK_TRAIL_MS,
    FIELD_CHECK_GHOST_MS,
    FIELD_CHECK_SYNC_WINDOW_MS,
    FIELD_CHECK_LINK_MS,
    FIELD_CHECK_DRILL_MS,
    fieldCheckCreate,
    fieldCheckChannelName,
    fieldCheckIngest,
    fieldCheckStats,
    fieldCheckSyncText,
    fieldCheckBars,
    fieldCheckFade,
    fieldCheckTrail,
    fieldCheckDrillScript,
    fieldCheckDrillFrame,
    fieldCheckDrillEdges,
    FIELD_CHECK_STREAM_WINDOW_MS,
    fieldCheckStreamCreate,
    fieldCheckStreamFrames,
    fieldCheckStreamMerge,
    HELP_GUIDE_TABS,
    helpGuideTabStep,
    DEV_PREVIEW_KEY,
    DEV_PREVIEW_TAPS,
    DEV_PREVIEW_TAP_GAP_MS,
    DEV_PREVIEW_MODES,
    devPreviewWanted,
    devPreviewLockedMode,
    devPreviewTap,
    STUDIO_VERSION,
    UPDATE_SKELETON_MS,
    UPDATE_FALLBACK_MS,
    UPDATE_REFRESH_COOLDOWN_MS,
    UPDATE_BANNER_MS,
    UPDATE_SKIP_KEY,
    FIRMWARE_TARGETS,
    FIRMWARE_JOB_STAGES,
    STUDIO_JOB_STAGES,
    parseVersion,
    compareVersions,
    versionBadge,
    firmwareTarget,
    normalizeRelease,
    sortReleases,
    releaseIdentity,
    normalizeUpdateCheck,
    studioNotice,
    firmwareView,
    firmwareFlashCheck,
    firmwareFlashArgs,
    unsavedConfigChanges,
    unsavedItems,
    unsavedPrompt,
    resolveUnsaved,
    createCloseFlow,
    isNetworkError,
    updateChannelState,
    normalizeJobStatus,
    updateJobStages,
    formatBytes,
    CURVA_TOUCH_MODES,
    CURVA_TOUCH_MODE_DEFAULT,
    CURVA_HEALTH_VERDICTS,
    curvaZoneName,
    evaluateCurvaIdle,
    computeCurvaL2Plan,
    computeCurvaL1FastPlan,
    buildCurvaHealthCard,
    exportCurvaDiagnosticsJson,
    CURVA_FAULT_CODES,
    curvaFaultCodes,
    curvaFaultZoneSet,
    curvaZeroDriftOutcome,
    CURVA_BOOT_STAGES,
    CURVA_PHYS_CHANNELS,
    CURVA_ZD_STEPS,
    CURVA_ZD_ESTIMATE_MS,
    curvaBootStage,
    parseCurvaPhysMask,
    curvaIsolation,
    curvaStreamTrust,
    curvaZoneState,
    curvaIsolationSummary,
    CURVA_WEAK_CHOICES,
    curvaWeakBoostView,
    curvaWeakBoostRequest,
    curvaWeakThresholdOff,
    curvaOptimiserWarning,
    curvaZdStep,
    curvaBootCalCounts,
    curvaStreamIngest,
    curvaStreamPeak,
    curvaStreamRange16,
    curvaStreamPeaks,
    curvaTapStreamCreate,
    curvaTapStreamStep,
    CURVA_ZONE_DISABLED_RAW,
    curvaZoneDisabled,
    curvaEnabledMask,
    curvaEnabledZones,
    curvaNormalizeBase,
    curvaPatchBase,
    curvaZoneToggleRaw,
    curvaSensitivityEdited,
    curvaRebaseFromThresholds,
    curvaBatchThresholdTargets,
    curvaThresholdView,
    curvaZoneDisableSupport,
    NFC_RECENT_LIMIT,
    NFC_IDLE_MODES,
    NFC_SLEEP_MINUTES,
    nfcLightDefaults,
    maskCardId,
    formatCardBalance,
    pushRecentCard,
    validateNfcLight,
    CURVA_CAL_IDLE_SECONDS,
    CURVA_CAL_PRESS_WINDOW_MS,
    CURVA_CAL_PRESS_SETTLE_MS,
    CURVA_CAL_MAX_SAMPLE_GAP_MS,
    CURVA_CAL_MIN_PRESS_SAMPLES,
    CURVA_CAL_DOMINANCE_GAP,
    CURVA_CAL_MAX_IDLE_NOISE,
    CURVA_CAL_PROFILES,
    CURVA_DEFAULT_DISPLAY_THRESHOLD,
    CURVA_PRESET_STEP,
    METRONOME_PERIOD_MS,
    METRONOME_TAPS,
    METRONOME_MAX_UI_DELAY_MS,
    thresholdDisplay,
    curvaDeltaDisplay,
    curvaSnapshotDelta,
    CURVA_LEGACY_MAP,
    CURVA_ZERO_MAP,
    readCurvaReceive,
    saveCurvaReceive,
    thresholdRaw,
    intensity,
    curvaBaselineWindow,
    curvaIdleStats,
    curvaIdleUnstableZone,
    classifyCurvaFrame,
    curvaPressHoldProgress,
    curvaPressWindow,
    curvaMeasureZone,
    curvaSolveThreshold,
    curvaPresetDisplay,
    curvaPresetThresholds,
    curvaMatchPreset,
    metronomeBeatOffset,
    metronomeSummarize,
    swapMapping,
    keyUsage,
    keyName,
    presence,
    inputSupportMask,
    curvaInputSummary,
    curvaVisibleKeys,
    curvaButtonPresence,
    curvaOpticalText,
    curvaOpticalEvidence,
    countBits,
    triggerMask,
    focusZone,
    preferences,
    validatePreferences,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.ArcDeckUI = api;
})(typeof window === "undefined" ? globalThis : window);
