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
  for (let i = 0; i < 8; i++) {
    const points = paired(aContour, i);
    // A reflected quadrant reverses winding, so reverse its inner edge too.
    if (i % 2) points.reverse();
    const start = polar(400, 8.5 + i * 45);
    const end = polar(400, 36.5 + i * 45);
    add(
      "A" + (i + 1),
      `M ${point(start)} A 400 400 0 0 1 ${point(end)} L ` +
        points.map(point).join(" L ") +
        " Z",
      polar(329, 22.5 + i * 45),
    );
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

  const api = { regions, viewBox: "0 0 900 900" };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.ArcDeckTopology = api;
})(typeof window === "undefined" ? globalThis : window);
