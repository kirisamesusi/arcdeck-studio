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
    let wrongZone = null,
      wrongDelta = -Infinity;
    for (let i = 0; i < CURVA_ZONES; i++) {
      if (i === target) continue;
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
  function intensity(raw, baseline) {
    return Math.max(
      0,
      Math.min(999, Math.round(((raw - baseline) * STEPS) / SCALE)),
    );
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
  function curvaMatchPreset(rawThresholds34, baseDisplay34) {
    if (
      !Array.isArray(rawThresholds34) ||
      rawThresholds34.length !== CURVA_ZONES
    )
      return null;
    const current = rawThresholds34.map((r) => thresholdDisplay(r));
    const order = [0, -1, 1, -2, 2, -3, 3, -4, 4, -5, 5];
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
  const api = {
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
    countBits,
    triggerMask,
    focusZone,
    preferences,
    validatePreferences,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.ArcDeckUI = api;
})(typeof window === "undefined" ? globalThis : window);
