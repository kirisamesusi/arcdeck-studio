"use strict";
const M = require("./ui-model.js");
const modes = ["sleep", "solid", "breathe", "gradient"];
function encodeLighting(prefs) {
  const p = M.validatePreferences(prefs);
  return Buffer.from([
    1,
    +p.lightOnConnect,
    modes.indexOf(p.lightIdleMode),
    p.lightBrightness,
    p.lightIdleMinutes,
    ...p.lightColor
      .slice(1)
      .match(/../g)
      .map((x) => parseInt(x, 16)),
  ]);
}
function decodeLighting(bytes) {
  const b = Buffer.from(bytes);
  if (
    b.length !== 10 ||
    b[0] !== 1 ||
    b[1] > 1 ||
    b[2] > 3 ||
    b[3] > 100 ||
    b[4] < 1 ||
    b[4] > 30 ||
    b[8] > 3 ||
    b[9] > 1
  )
    throw Error("设备灯光策略格式无效");
  return {
    lightOnConnect: !!b[1],
    lightIdleMode: modes[b[2]],
    lightBrightness: b[3],
    // The wire carries 0..100 %; never let 1..20 % pass for a legacy
    // 1..20 step value when re-encoded (validatePreferences would ×5 it).
    lightBrightnessScale: 100,
    lightIdleMinutes: b[4],
    lightColor: "#" + b.subarray(5, 8).toString("hex"),
    state: b[8],
    dirty: !!b[9],
  };
}
module.exports = { encodeLighting, decodeLighting };
