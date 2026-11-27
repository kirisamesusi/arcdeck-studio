"use strict";
// Electron Display.size is already in device-independent pixels. Do not divide
// it by scaleFactor again. Match the reference app's 1440-wide portrait UI.
function portraitZoom(width, height) {
  if (
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= width
  )
    return 1;
  const value = Math.min(3, Math.max(0.5, width / 1440));
  return Math.abs(value - 1) < 0.02 ? 1 : value;
}
function cabinetCircle(width, height) {
  const diameter = Math.min(width, (height * 9) / 16);
  return { diameter, x: width / 2, y: height - diameter / 2 };
}
function maximizedCabinet(workArea, content, zoom, maximized) {
  if (!maximized || workArea.height <= workArea.width) return null;
  const diameter = Math.min(workArea.width, (workArea.height * 9) / 16);
  return {
    diameter: diameter / zoom,
    x: (workArea.x + workArea.width / 2 - content.x) / zoom,
    bottom: (content.y + content.height - workArea.y - workArea.height) / zoom,
  };
}
module.exports = { portraitZoom, cabinetCircle, maximizedCabinet };
