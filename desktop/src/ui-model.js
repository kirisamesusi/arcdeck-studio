(function (root) {
  "use strict";
  const SCALE = 16384,
    STEPS = 999;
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
      {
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
      }[code] ?? null
    );
  }
  function keyName(usage) {
    if (usage >= 4 && usage <= 29) return String.fromCharCode(usage - 4 + 65);
    if (usage >= 30 && usage <= 38) return String(usage - 29);
    if (usage >= 58 && usage <= 69) return "F" + (usage - 57);
    return (
      {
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
      }[usage] ?? "键码 " + usage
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
  const preferences = () => ({
    presenceMode: "auto",
    manualMask: 1023,
    lightOnConnect: true,
    lightColor: "#579bff",
    lightBrightness: 8,
    lightIdleMinutes: 3,
    lightIdleMode: "sleep",
    lightingConfigured: false,
  });
  function validatePreferences(p) {
    if (!p || typeof p !== "object") throw Error("设置内容无效");
    p = { ...preferences(), ...p };
    if (
      !p ||
      !["auto", "manual"].includes(p.presenceMode) ||
      !Number.isInteger(p.manualMask) ||
      p.manualMask < 0 ||
      p.manualMask > 16383 ||
      typeof p.lightOnConnect !== "boolean" ||
      !/^#[0-9a-fA-F]{6}$/.test(p.lightColor) ||
      !Number.isInteger(p.lightBrightness) ||
      p.lightBrightness < 1 ||
      p.lightBrightness > 20 ||
      !Number.isInteger(p.lightIdleMinutes) ||
      p.lightIdleMinutes < 1 ||
      p.lightIdleMinutes > 30 ||
      !["sleep", "solid", "breathe", "gradient"].includes(p.lightIdleMode) ||
      typeof p.lightingConfigured !== "boolean"
    )
      throw Error("设置内容无效");
    return p;
  }
  const api = {
    thresholdDisplay,
    thresholdRaw,
    intensity,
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
