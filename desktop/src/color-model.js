(function (root) {
  "use strict";
  const clamp = (value) => Math.max(0, Math.min(1, value));
  function fromHex(hex, previousHue = 0) {
    if (!/^#[0-9a-f]{6}$/i.test(hex)) throw Error("颜色格式应为 #RRGGBB");
    const [r, g, b] = hex
      .slice(1)
      .match(/../g)
      .map((c) => parseInt(c, 16) / 255);
    const high = Math.max(r, g, b),
      low = Math.min(r, g, b),
      delta = high - low;
    let h = Number.isFinite(previousHue) ? previousHue : 0;
    if (delta) {
      if (high === r) h = 60 * ((g - b) / delta);
      else if (high === g) h = 60 * ((b - r) / delta + 2);
      else h = 60 * ((r - g) / delta + 4);
    }
    return { h: ((h % 360) + 360) % 360, s: high ? delta / high : 0, v: high };
  }
  function toHex({ h, s, v }) {
    if (![h, s, v].every(Number.isFinite)) throw Error("颜色数值无效");
    h = ((h % 360) + 360) % 360;
    s = clamp(s);
    v = clamp(v);
    const c = v * s,
      x = c * (1 - Math.abs(((h / 60) % 2) - 1)),
      m = v - c;
    const rgb = [
      [c, x, 0],
      [x, c, 0],
      [0, c, x],
      [0, x, c],
      [x, 0, c],
      [c, 0, x],
    ][Math.floor(h / 60)];
    return (
      "#" +
      rgb
        .map((channel) =>
          Math.round((channel + m) * 255)
            .toString(16)
            .padStart(2, "0"),
        )
        .join("")
    );
  }
  function point(x, y, width, height) {
    return {
      s: clamp(x / Math.max(1, width)),
      v: 1 - clamp(y / Math.max(1, height)),
    };
  }
  const api = { fromHex, toHex, point };
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.ArcDeckColor = api;
})(typeof window === "undefined" ? globalThis : window);
