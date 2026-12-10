/**
 * Solid bodies for the bubble style. A body is a 2D outline with depth and a rounded edge.
 * It is stored as a stack of flat slices from back to front, where each slice is the outline
 * moved inward by however far the rounded edge has curved in at that depth. A flat slice of
 * a turned body projects to the same path under an affine transform, so turning the body
 * costs one transform per slice, and the slices together cover the body's true silhouette.
 *
 * This file is plain math with no DOM, so tests can run it. See docs/avatars.md.
 */

export type Point = [number, number];

/** A rotation as a row-major 3 by 3 matrix. x is right, y is down, and z is toward the viewer. */
export interface Rotation {
  r00: number; r01: number; r02: number;
  r10: number; r11: number; r12: number;
  r20: number; r21: number; r22: number;
}

export interface Slice {
  /** Depth: negative at the back, positive at the front. */
  z: number;
  /** The slice as an SVG path. */
  d: string;
  /** Some of the slice's points, as x, y pairs. */
  points: Float32Array;
}

export interface Solid {
  /** Back to front. */
  slices: Slice[];
  /** The lit face: a slice part of the way round the edge. */
  cap: { z: number; d: string; points: Float32Array };
  /** Whether the outline has notches, so a straight line between two of its points can leave it. */
  notched: boolean;
}

const rad = (deg: number) => (deg * Math.PI) / 180;

/** Turns by `yaw` (to the right), then nods by `pitch` (downward), then tilts by `roll` (clockwise). Degrees. */
export function rotation(yaw: number, pitch: number, roll: number): Rotation {
  const cy = Math.cos(rad(yaw)), sy = Math.sin(rad(yaw));
  const cx = Math.cos(rad(pitch)), sx = Math.sin(rad(pitch));
  const cr = Math.cos(rad(roll)), sr = Math.sin(rad(roll));
  const a00 = cy, a02 = sy;
  const a10 = -sx * sy, a11 = cx, a12 = sx * cy;
  return {
    r00: cr * a00 - sr * a10, r01: -sr * a11, r02: cr * a02 - sr * a12,
    r10: sr * a00 + cr * a10, r11: cr * a11, r12: sr * a02 + cr * a12,
    r20: -cx * sy, r21: -sx, r22: cx * cy,
  };
}

/** Flattens an SVG path that uses absolute M, L, H, Q, C, and Z into a closed list of points. */
export function flattenPath(d: string, steps = 24): Point[] {
  const tokens = d.match(/[MLHQCZ]|-?\d*\.?\d+/g) ?? [];
  const out: Point[] = [];
  let i = 0;
  let command = "M";
  let x = 0;
  let y = 0;
  const next = () => Number(tokens[i++]);
  while (i < tokens.length) {
    if (/[A-Z]/.test(tokens[i]!)) {
      command = tokens[i++]!;
      if (command === "Z") continue;
    }
    if (command === "M" || command === "L") {
      x = next();
      y = next();
      out.push([x, y]);
      if (command === "M") command = "L";
    } else if (command === "H") {
      x = next();
      out.push([x, y]);
    } else if (command === "Q") {
      const cx = next(), cy = next(), ex = next(), ey = next();
      for (let s = 1; s <= steps; s++) {
        const t = s / steps, u = 1 - t;
        out.push([u * u * x + 2 * u * t * cx + t * t * ex, u * u * y + 2 * u * t * cy + t * t * ey]);
      }
      x = ex;
      y = ey;
    } else if (command === "C") {
      const ax = next(), ay = next(), bx = next(), by = next(), ex = next(), ey = next();
      for (let s = 1; s <= steps; s++) {
        const t = s / steps, u = 1 - t;
        out.push([
          u * u * u * x + 3 * u * u * t * ax + 3 * u * t * t * bx + t * t * t * ex,
          u * u * u * y + 3 * u * u * t * ay + 3 * u * t * t * by + t * t * t * ey,
        ]);
      }
      x = ex;
      y = ey;
    } else {
      throw new Error(`Unsupported path command ${command}`);
    }
  }
  return out;
}

/** A rounded rectangle centered on the origin, as a closed list of points. */
export function roundedRect(w: number, h: number, r: number): Point[] {
  const out: Point[] = [];
  const radius = Math.min(r, w / 2, h / 2);
  const corners: [number, number, number][] = [
    [w / 2 - radius, -h / 2 + radius, -90],
    [w / 2 - radius, h / 2 - radius, 0],
    [-w / 2 + radius, h / 2 - radius, 90],
    [-w / 2 + radius, -h / 2 + radius, 180],
  ];
  for (const [cx, cy, start] of corners) {
    for (let a = 0; a <= 90; a += 3) out.push([cx + radius * Math.cos(rad(start + a)), cy + radius * Math.sin(rad(start + a))]);
  }
  return out;
}

/** Spreads `count` points evenly along a closed outline. */
export function resample(points: Point[], count: number): Point[] {
  const n = points.length;
  const lengths: number[] = [0];
  for (let i = 0; i < n; i++) {
    const a = points[i]!, b = points[(i + 1) % n]!;
    lengths.push(lengths[i]! + Math.hypot(b[0] - a[0], b[1] - a[1]));
  }
  const total = lengths[n]!;
  const out: Point[] = [];
  let seg = 0;
  for (let k = 0; k < count; k++) {
    const at = (total * k) / count;
    while (seg < n - 1 && lengths[seg + 1]! < at) seg++;
    const a = points[seg]!, b = points[(seg + 1) % n]!;
    const span = lengths[seg + 1]! - lengths[seg]! || 1;
    const f = (at - lengths[seg]!) / span;
    out.push([a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f]);
  }
  return out;
}

/**
 * Moves an outline inward by `by`. Points that land closer than that to the outline come
 * from corners tighter than the inset, so they are dropped.
 */
export function inset(points: Point[], by: number): Point[] {
  const n = points.length;
  let area = 0;
  for (let i = 0; i < n; i++) {
    const p = points[i]!, q = points[(i + 1) % n]!;
    area += p[0] * q[1] - q[0] * p[1];
  }
  const sign = area > 0 ? 1 : -1;
  const limit = (by * 0.98) ** 2;
  const out: Point[] = [];
  for (let i = 0; i < n; i++) {
    const a = points[(i - 1 + n) % n]!, b = points[(i + 1) % n]!;
    const tx = b[0] - a[0], ty = b[1] - a[1];
    const length = Math.hypot(tx, ty) || 1;
    const x = points[i]![0] - (sign * ty * by) / length;
    const y = points[i]![1] + (sign * tx * by) / length;
    let keep = true;
    for (let j = 0; j < n; j++) {
      const dx = x - points[j]![0], dy = y - points[j]![1];
      if (dx * dx + dy * dy < limit) {
        keep = false;
        break;
      }
    }
    if (keep) out.push([x, y]);
  }
  return out;
}

const pathOf = (points: Point[]) => `M${points.map((p) => `${p[0].toFixed(2)} ${p[1].toFixed(2)}`).join("L")}Z`;
const thin = (points: Point[], every: number) => new Float32Array(points.filter((_, i) => i % every === 0).flat());

/** How far round the edge the lit face begins, in radians. */
const CAP_ANGLE = 0.75;
/** The angles round the edge, in degrees, at which the body is sliced. */
const EDGE_STEPS = [14, 28, 41, 53, 64, 73, 81];

/**
 * Builds a solid from an outline. `depth` is half of its thickness, and `edge` is the radius
 * of its rounded edge, which is at most `depth`.
 */
export function buildSolid(outline: Point[], depth: number, edge: number, notched = false): Solid {
  const points = resample(outline, 240);
  const flat = depth - edge;
  const slices: Slice[] = [];
  const add = (z: number, by: number) => {
    const shape = by > 0.01 ? inset(points, by) : points;
    if (shape.length > 2) slices.push({ z, d: pathOf(shape), points: thin(shape, 3) });
  };
  if (flat > 0.01) {
    const count = Math.max(1, Math.ceil((2 * flat) / 5));
    for (let j = 0; j <= count; j++) add(-flat + (2 * flat * j) / count, 0);
  } else {
    add(0, 0);
  }
  for (const deg of EDGE_STEPS) {
    const z = flat + edge * Math.sin(rad(deg));
    const by = edge * (1 - Math.cos(rad(deg)));
    add(z, by);
    add(-z, by);
  }
  slices.sort((a, b) => a.z - b.z);
  const cap = inset(points, edge * (1 - Math.cos(CAP_ANGLE)));
  return { slices, cap: { z: flat + edge * Math.sin(CAP_ANGLE), d: pathOf(cap), points: thin(cap, 2) }, notched };
}

/**
 * The polygon that fills a turned body's side. Seen from the side, each slice is nearly a
 * line, and the slices alone leave gaps between them. This joins each slice's two farthest
 * points across the turn, from the back slice to the front. It returns an empty path when
 * the body faces the viewer, where the slices overlap and need no fill.
 */
export function sidePath(solid: Solid, r: Rotation, scale = 1, dy = 0): string {
  const length = Math.hypot(r.r02, r.r12);
  // A notched outline is filled only near edge-on, so the fill never covers a notch from the front.
  if (length < 0.03 || (solid.notched && Math.abs(r.r22) > 0.7)) return "";
  const nx = -r.r12 / length, ny = r.r02 / length;
  const ux = r.r00 * nx + r.r10 * ny, uy = r.r01 * nx + r.r11 * ny;
  let near = "";
  let far = "";
  for (const slice of solid.slices) {
    const p = slice.points;
    let hi = -Infinity, lo = Infinity, hx = 0, hy = 0, lx = 0, ly = 0;
    for (let i = 0; i < p.length; i += 2) {
      const v = ux * p[i]! + uy * p[i + 1]!;
      if (v > hi) {
        hi = v;
        hx = p[i]!;
        hy = p[i + 1]!;
      }
      if (v < lo) {
        lo = v;
        lx = p[i]!;
        ly = p[i + 1]!;
      }
    }
    const ox = r.r02 * slice.z, oy = r.r12 * slice.z;
    near += `${near ? "L" : "M"}${((r.r00 * hx + r.r01 * hy + ox) * scale).toFixed(2)} ${((r.r10 * hx + r.r11 * hy + oy) * scale + dy).toFixed(2)}`;
    far = `L${((r.r00 * lx + r.r01 * ly + ox) * scale).toFixed(2)} ${((r.r10 * lx + r.r11 * ly + oy) * scale + dy).toFixed(2)}${far}`;
  }
  return `${near}${far}Z`;
}

/** How far a turned solid reaches from its center: to either side, upward (negative), and downward. */
export function solidExtent(solid: Solid, r: Rotation): { x: number; top: number; bottom: number } {
  let x = 0, top = 0, bottom = 0;
  for (const slice of solid.slices) {
    const p = slice.points;
    for (let i = 0; i < p.length; i += 2) {
      const px = r.r00 * p[i]! + r.r01 * p[i + 1]! + r.r02 * slice.z;
      const py = r.r10 * p[i]! + r.r11 * p[i + 1]! + r.r12 * slice.z;
      x = Math.max(x, Math.abs(px));
      top = Math.min(top, py);
      bottom = Math.max(bottom, py);
    }
  }
  return { x, top, bottom };
}

/**
 * The outline of a turned ellipsoid with radii a, b, and c, which is always an ellipse:
 * its two radii and its angle in degrees.
 */
export function ellipsoidOutline(a: number, b: number, c: number, r: Rotation): { rx: number; ry: number; angle: number } {
  const A = a * a, B = b * b, C = c * c;
  const q11 = r.r00 * r.r00 * A + r.r01 * r.r01 * B + r.r02 * r.r02 * C;
  const q12 = r.r00 * r.r10 * A + r.r01 * r.r11 * B + r.r02 * r.r12 * C;
  const q22 = r.r10 * r.r10 * A + r.r11 * r.r11 * B + r.r12 * r.r12 * C;
  const mid = (q11 + q22) / 2;
  const spread = Math.hypot((q11 - q22) / 2, q12);
  return {
    rx: Math.sqrt(Math.max(0, mid + spread)),
    ry: Math.sqrt(Math.max(0, mid - spread)),
    angle: (Math.atan2(2 * q12, q11 - q22) / 2) * (180 / Math.PI),
  };
}

/**
 * The highlight: the longest run of an outline's points whose angle from a center falls in
 * a window, moved toward the center. The light stays put, so the caller passes the outline
 * as it appears on screen, and the bar slides along it as the body turns. It returns the
 * bar as an SVG path, and the outline point nearest `dotAngle` for the dot.
 */
export function highlightBar(
  xs: Float32Array,
  ys: Float32Array,
  count: number,
  cx: number,
  cy: number,
  from: number,
  to: number,
  inward: number,
  dotAngle: number,
): { d: string; dot: Point } | null {
  let off = -1;
  let dot = 0;
  let dotGap = Infinity;
  const inside = (i: number) => {
    const angle = Math.atan2(ys[i]! - cy, xs[i]! - cx) * (180 / Math.PI);
    const gap = Math.abs((((angle - dotAngle) % 360) + 540) % 360 - 180);
    if (gap < dotGap) {
      dotGap = gap;
      dot = i;
    }
    return angle >= from && angle <= to;
  };
  const on = new Uint8Array(count);
  for (let i = 0; i < count; i++) {
    on[i] = inside(i) ? 1 : 0;
    if (off < 0 && !on[i]) off = i;
  }
  if (off < 0) off = 0;
  let best = 0, bestAt = 0, run = 0, at = 0;
  for (let j = 1; j <= count; j++) {
    const i = (off + j) % count;
    if (on[i]) {
      if (!run) at = i;
      run++;
      if (run > best) {
        best = run;
        bestAt = at;
      }
    } else {
      run = 0;
    }
  }
  if (best < 2) return null;
  let d = "";
  for (let j = 0; j < best; j++) {
    const i = (bestAt + j) % count;
    d += `${j ? "L" : "M"}${(cx + (xs[i]! - cx) * inward).toFixed(2)} ${(cy + (ys[i]! - cy) * inward).toFixed(2)}`;
  }
  return { d, dot: [cx + (xs[dot]! - cx) * inward, cy + (ys[dot]! - cy) * inward] };
}
