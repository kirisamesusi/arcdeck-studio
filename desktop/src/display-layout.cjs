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
function cabinetGeometry(area, content, zoom, active) {
  const legacy = maximizedCabinet(area, content, zoom, active);
  if (!legacy) return null;
  // Keep the 9:16 CSS anchor intact. The physical opening is slightly smaller.
  const topVisibleH = Math.round((area.height * 0.244) / zoom);
  return {
    ...legacy,
    topVisibleH,
    beamTop: topVisibleH,
    beamBottom: Math.round((area.height * 0.44) / zoom),
    circleDiameter: Math.min(area.width, (area.height * 522) / 946) / zoom,
    circleBottom:
      (content.y + content.height - (area.y + area.height * 0.995)) / zoom,
    circleX: legacy.x,
  };
}

function displaySignature(display) {
  const { id, label } = display;
  const { width, height } = display.size ?? display.bounds;
  return { id, label, width, height, portrait: height > width };
}

function matchCabinetDisplay(displays, savedSig) {
  if (savedSig?.portrait !== true) return null;
  const exact = displays.find((d) => d.id === savedSig.id && d.id !== -1);
  if (exact && (!savedSig.label || !exact.label || exact.label === savedSig.label))
    return displaySignature(exact).portrait ? exact : null;
  if (!savedSig.label) return null;
  const matches = displays.filter((d) => {
    const { label, width, height, portrait } = displaySignature(d);
    return (
      portrait &&
      label === savedSig.label &&
      width === savedSig.width &&
      height === savedSig.height
    );
  });
  // Two indistinguishable panels are not enough evidence to take either over.
  return matches.length === 1 ? matches[0] : null;
}

function resolveWindowShell({
  display,
  isFullScreen,
  cabinetRequested,
  savedSig,
}) {
  // Only pass a saved signature when its preference is enabled. Maximization
  // alone activates geometry, never the cabinet shell.
  const shouldFullScreen =
    displaySignature(display).portrait &&
    (cabinetRequested === true || !!matchCabinetDisplay([display], savedSig));
  return {
    shell: shouldFullScreen ? "cabinet" : "desktop",
    shouldFullScreen,
    areaKind: isFullScreen ? "bounds" : "workArea",
  };
}

module.exports = {
  portraitZoom,
  cabinetCircle,
  maximizedCabinet,
  cabinetGeometry,
  displaySignature,
  matchCabinetDisplay,
  resolveWindowShell,
};
