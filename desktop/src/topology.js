/* Display contours reconstructed from cabinet touch-test photographs.
   Shared dimensions and mirrored quadrants avoid tracing noise. These paths
   describe the UI only; logical channel identities and hit processing stay fixed. */
(function (root) {
  "use strict";
  const center = 450;
  const regions = [];
  const rounded = (n) => Math.round(n * 1000) / 1000;
  const point = ([x, y]) => `${rounded(x)} ${rounded(y)}`;
  const rotate = ([x, y], degrees) => {
    const a = (degrees * Math.PI) / 180;
    return [
      center + x * Math.cos(a) - y * Math.sin(a),
      center + x * Math.sin(a) + y * Math.cos(a),
    ];
  };
  const polar = (radius, degrees) => rotate([0, -radius], degrees);
  const polygon = (points) => "M " + points.map(point).join(" L ") + " Z";
  const add = (name, path, label) =>
    regions.push({
      index: regions.length,
      name,
      path,
      label: label.map(rounded),
    });
  // A/B alternate between a contour and its diagonal reflection. A generic
  // 45-degree copy would turn B into a different, star-shaped arrangement.
  const paired = (points, index) => {
    const base = index % 2 ? points.map(([x, y]) => [-y, -x]) : points;
    return base.map((p) => rotate(p, Math.floor(index / 2) * 90));
  };

  // Clockwise inner edge, from the end of the A1 outer arc back to its start.
  const aContour = [
    [154, -206],
    [110, -206],
    [65, -226],
    [44, -254],
  ];
  // A1..A8 split at the dashed divider radius: the outer band is the key
  // (button) surface, the rest of the sector stays the touch surface. The
  // band is inset by half the zone stroke so it never paints over the
  // sector outline. Sides follow the sector's own (not quite radial) edges.
  const BUTTON_RING_INNER = 380,
    BUTTON_RING_OUTER = 400,
    BUTTON_RING_INSET = 3;
  // Point at `radius` on segment outer → inner, shifted `inset` units
  // toward `inside`. The segment runs from r=400 down to r≈257, so the
  // nearer quadratic root is the one on the segment.
  const sideAt = (outer, inner, inside, radius, inset) => {
    const dx = inner[0] - outer[0],
      dy = inner[1] - outer[1],
      len = Math.hypot(dx, dy);
    let nx = -dy / len,
      ny = dx / len;
    if (nx * (inside[0] - outer[0]) + ny * (inside[1] - outer[1]) < 0) {
      nx = -nx;
      ny = -ny;
    }
    const ax = outer[0] + nx * inset - center,
      ay = outer[1] + ny * inset - center,
      a = dx * dx + dy * dy,
      b = ax * dx + ay * dy,
      c = ax * ax + ay * ay - radius * radius,
      t = (-b - Math.sqrt(b * b - a * c)) / a;
    return [center + ax + t * dx, center + ay + t * dy];
  };
  for (let i = 0; i < 8; i++) {
    const points = paired(aContour, i);
    // A reflected quadrant reverses winding, so reverse its inner edge too.
    if (i % 2) points.reverse();
    const start = polar(BUTTON_RING_OUTER, 8.5 + i * 45);
    const end = polar(BUTTON_RING_OUTER, 36.5 + i * 45);
    const inside = polar(390, 22.5 + i * 45),
      outerR = BUTTON_RING_OUTER - BUTTON_RING_INSET,
      innerR = BUTTON_RING_INNER;
    const left = (r) => sideAt(start, points[points.length - 1], inside, r, BUTTON_RING_INSET),
      right = (r) => sideAt(end, points[0], inside, r, BUTTON_RING_INSET);
    add(
      "A" + (i + 1),
      `M ${point(start)} A 400 400 0 0 1 ${point(end)} L ` +
        points.map(point).join(" L ") +
        " Z",
      polar(329, 22.5 + i * 45),
    );
    regions[regions.length - 1].buttonRing =
      `M ${point(left(outerR))} A ${outerR} ${outerR} 0 0 1 ${point(right(outerR))}` +
      ` L ${point(right(innerR))} A ${innerR} ${innerR} 0 0 0 ${point(left(innerR))} Z`;
  }

  const bContour = [
    [44, -202],
    [5, -165],
    [5, -135],
    [42, -98],
    [95, -98],
    [115, -118],
    [115, -174],
  ];
  for (let i = 0; i < 8; i++) {
    add("B" + (i + 1), polygon(paired(bContour, i)), polar(163, 22.5 + i * 45));
  }

  const cRight = [
    [4, -74],
    [32, -74],
    [74, -32],
    [74, 32],
    [32, 74],
    [4, 74],
  ];
  add("C1", polygon(cRight.map((p) => rotate(p, 0))), [487, 450]);
  add("C2", polygon(cRight.map(([x, y]) => rotate([-x, y], 0))), [413, 450]);

  for (let i = 0; i < 8; i++) {
    const angle = i * 45;
    const inner = [
      [34, -266],
      [0, -295],
      [-34, -266],
    ].map((p) => rotate(p, angle));
    add(
      "D" + (i + 1),
      `M ${point(polar(400, angle - 7.5))} A 400 400 0 0 1 ${point(polar(400, angle + 7.5))} L ` +
        inner.map(point).join(" L ") +
        " Z",
      polar(337, angle),
    );
  }

  // All E regions are congruent 76-unit squares, alternating square/diamond.
  // Leave the cabinet's dark clearance around them; do not enlarge them to
  // touch the surrounding A/B/D edges.
  const eHalfDiagonal = 38 * Math.SQRT2;
  const eContour = [
    [0, -226 - eHalfDiagonal],
    [eHalfDiagonal, -226],
    [0, -226 + eHalfDiagonal],
    [-eHalfDiagonal, -226],
  ];
  for (let i = 0; i < 8; i++) {
    add(
      "E" + (i + 1),
      polygon(eContour.map((p) => rotate(p, i * 45))),
      polar(226, i * 45),
    );
  }

  const api = {
    regions,
    viewBox: "0 0 900 900",
    buttonRingRadii: Object.freeze({
      inner: BUTTON_RING_INNER,
      outer: BUTTON_RING_OUTER - BUTTON_RING_INSET,
    }),
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.ArcDeckTopology = api;
})(typeof window === "undefined" ? globalThis : window);
