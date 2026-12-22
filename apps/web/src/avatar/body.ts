/**
 * Flat and Gummy share one projected solid, face, and animation. Only Gummy adds
 * a rim, light, reflection, and shadow. See solid.ts for the geometry.
 */
import type { AvatarColor, AvatarShape, AvatarWear } from "@skishes/protocol";
import type { Geometry } from "./engine.ts";
import { CUT, flatFill, gummyTones } from "./palette.ts";
import { buildSolid, ellipsoidOutline, flattenPath, highlightBar, type Point, rotation, type Rotation, roundedRect, sidePath, type Solid, solidExtent } from "./solid.ts";
import { Outfit, WearLayer } from "./wear.ts";

interface Spec {
  /** Half of the body's thickness. */
  depth: number;
  /** The radius of the rounded edge. */
  edge: number;
  /** The highlight: the window of angles that it covers, how far inward it sits, and its center. */
  bar: [from: number, to: number, inward: number, cx: number, cy: number];
  /** The angle of the highlight's dot. */
  dot: number;
  notched?: true;
}

/** Round shapes need no depth or edge. */
const ROUND = { depth: 0, edge: 0, bar: [-150.64, -117.36, 0.74, 0, 0], dot: -171 } satisfies Spec;

const SPECS: Record<AvatarShape, Spec> = {
  block: { depth: 36, edge: 24, bar: [-152.56, -123.44, 0.8, 0, 0], dot: -171 },
  coin: { depth: 12, edge: 8, bar: [-149.12, -116.88, 0.84, 0, 0], dot: -169 },
  capsule: { depth: 39, edge: 36, bar: [-154, -128, 0.8, 0, 0], dot: -171 },
  tower: { depth: 35, edge: 31, bar: [-135.92, -114.08, 0.8, 0, 0], dot: -151 },
  sphere: ROUND,
  egg: ROUND,
  drop: ROUND,
  triangle: { depth: 24, edge: 15, bar: [-131.84, -114.16, 0.78, 0, 11], dot: -145 },
  // The clover's highlight sits on its top left leaf.
  clover: { depth: 29, edge: 21, bar: [-154.48, -103.52, 0.66, -38, -38], dot: -183, notched: true },
  spark: { depth: 20, edge: 13, bar: [-121.28, -106.72, 0.78, 0, 0], dot: -133, notched: true },
};

const solids = new Map<AvatarShape, Solid>();
function solidFor(shape: AvatarShape, g: Geometry): Solid | null {
  if (g.type !== "prism") return null;
  let solid = solids.get(shape);
  if (!solid) {
    const spec = SPECS[shape];
    const outline: Point[] = "outline" in g
      ? flattenPath(g.outline).map(([x, y]) => [(x * g.w) / 100, (y * g.h) / 100])
      : roundedRect(g.w, g.h, g.rx);
    solid = buildSolid(outline, spec.depth, spec.edge, spec.notched === true);
    solids.set(shape, solid);
  }
  return solid;
}

/** Half of a flat-sided body's thickness. */
export const bodyDepth = (shape: AvatarShape): number => SPECS[shape].depth;

/** How far the ground shadow reaches below the body's center at rest. */
const SHADOW_DROP = 22;

/**
 * How far a body reaches from its center when turned: to either side, upward
 * (negative), and downward. The engine sizes the view box from it. Angles are in degrees,
 * and `pitch` is positive upward, as in the engine.
 */
export function bodyExtent(shape: AvatarShape, g: Geometry, yaw: number, pitch: number, roll: number): { x: number; top: number; bottom: number } {
  const r = rotation(yaw, -pitch, roll);
  const solid = solidFor(shape, g);
  if (solid) return solidExtent(solid, r);
  if (g.type === "drop") {
    const base = g.ry - g.rx, tip = g.tip - g.ry;
    return {
      x: Math.max(Math.abs(base * r.r01) + g.rx, Math.abs(tip * r.r01) + g.tip),
      top: Math.min(base * r.r11 - g.rx, tip * r.r11 - g.tip),
      bottom: Math.max(base * r.r11 + g.rx, tip * r.r11 + g.tip),
    };
  }
  if (g.type !== "round") throw new Error("unreachable");
  const e = ellipsoidOutline(g.rx, g.ry, g.rx, r);
  const c = Math.cos((e.angle * Math.PI) / 180), s = Math.sin((e.angle * Math.PI) / 180);
  const x = Math.hypot(e.rx * c, e.ry * s), y = Math.hypot(e.rx * s, e.ry * c);
  return { x, top: -y, bottom: y };
}

/** The room that a large Gummy bot's ground shadow needs below the body's center. */
export function shadowReach(g: Geometry): number {
  return (g.type === "prism" ? g.h / 2 : g.ry) + SHADOW_DROP;
}

/** One frame's pose, worked out by the engine. Angles are in degrees. */
interface BodyFrame {
  yaw: number;
  /** Positive looks up. */
  pitch: number;
  roll: number;
  dx: number;
  dy: number;
  scale: number;
  /** The squash factors, about the body's bottom. */
  sx: number;
  sy: number;
  /** 1 turns the body into three drops. */
  morph: number;
  opacity: number;
  /** The vertical ripple of the left drop, the body, and the right drop. */
  wave: [number, number, number];
  /** The left eye's curve and width, as in the engine's `FACES`. */
  face: number[];
  blink: number;
  /** How far the eyes move up to make room for a mouth. */
  eyeLift: number;
  /** The mouth's path, and how far below the eyes' usual place it sits. */
  mouth: { d: string; down: number } | null;
  /** The time of the frame, in milliseconds. */
  now: number;
}

const NS = "http://www.w3.org/2000/svg";
function el<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>, parent?: Element): SVGElementTagNameMap[K] {
  const node = document.createElementNS(NS, tag);
  for (const key in attrs) node.setAttribute(key, String(attrs[key]));
  parent?.appendChild(node);
  return node;
}
export const clamp = (x: number, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, x));
const matrix = (a: number, b: number, c: number, d: number, e: number, f: number) =>
  `matrix(${a.toFixed(4)} ${b.toFixed(4)} ${c.toFixed(4)} ${d.toFixed(4)} ${e.toFixed(2)} ${f.toFixed(2)})`;

/** Points around a unit circle, for a round body's outline. */
const CIRCLE = 72;
const circleX = new Float32Array(CIRCLE);
const circleY = new Float32Array(CIRCLE);
for (let i = 0; i < CIRCLE; i++) {
  circleX[i] = Math.cos((i / CIRCLE) * Math.PI * 2);
  circleY[i] = Math.sin((i / CIRCLE) * Math.PI * 2);
}

/** The body's size in a morph: the middle one of three drops. */
const DROP_SIZE = 26;
const DROP_RADIUS = 13;
const DROP_SPREAD = 36;

interface EyeNodes {
  side: 1 | -1;
  group: SVGGElement;
  inner: SVGGElement;
  path: SVGPathElement;
  lip: SVGPathElement | null;
}

/** One bot's drawing. The engine makes a new one when the shape, color, or mouth changes. */
export class BotBody {
  private readonly spec: Spec;
  private lastTurn: BodyFrame | undefined;
  private readonly turnThreshold: number;
  private readonly solid: Solid | null;
  private readonly bottom: number;
  private readonly size: number;
  private readonly root: SVGGElement;
  private readonly squash: SVGGElement;
  private readonly shadow: SVGEllipseElement | null;
  private readonly slices: SVGPathElement[] = [];
  private readonly side: SVGPathElement | null = null;
  private readonly drop: SVGPathElement | null = null;
  private readonly ball: SVGEllipseElement | null = null;
  private readonly drops: SVGCircleElement[] = [];
  private readonly shine: {
    group: SVGGElement;
    bar: SVGPathElement;
    dot: SVGCircleElement | null;
    xs: Float32Array;
    ys: Float32Array;
  } | null = null;
  private readonly eyes: EyeNodes[];
  private readonly mouthGroup: SVGGElement | null = null;
  private readonly mouthPath: SVGPathElement | null = null;
  private readonly wear: WearLayer | null = null;

  constructor(svg: SVGSVGElement, id: string, shape: AvatarShape, private readonly g: Geometry, color: AvatarColor, options: { compact: boolean; mouth: boolean; gummy: boolean; wear: AvatarWear | null; springs: boolean }) {
    const { gummy } = options;
    // A degree moves the edge of a 36 px bot by at most a third of a pixel.
    // Keep the face and squash continuous even when reusing the outline.
    this.turnThreshold = options.compact ? 1 : 0.12;
    const tones = gummy ? gummyTones(color) : null;
    this.spec = SPECS[shape];
    this.solid = solidFor(shape, g);
    const w = g.type === "prism" ? g.w : g.rx * 2;
    const h = g.type === "prism" ? g.h : g.ry * 2;
    this.bottom = h / 2;
    this.size = Math.max(w, h);
    const defs = el("defs", {}, svg);
    // The silhouette: every slice, the side fill, and the two drops of a morph.
    const outline = el("clipPath", { id: `${id}clip` }, defs);
    if (this.solid) {
      for (const slice of this.solid.slices) this.slices.push(el("path", { d: slice.d }, outline));
      this.side = el("path", { d: "M0 0" }, outline);
    } else if (g.type === "drop") {
      this.drop = el("path", {}, outline);
    } else {
      this.ball = el("ellipse", {}, outline);
    }
    this.drops.push(el("circle", {}, outline), el("circle", {}, outline));

    this.shadow = null;
    if (gummy && !options.compact) {
      const soft = el("radialGradient", { id: `${id}shadow` }, defs);
      el("stop", { offset: 0, "stop-color": "#000", "stop-opacity": 0.38 }, soft);
      el("stop", { offset: 1, "stop-color": "#000", "stop-opacity": 0 }, soft);
      this.shadow = el("ellipse", { cx: 0, cy: this.bottom + SHADOW_DROP - 9, rx: w * 0.4, ry: 8, fill: `url(#${id}shadow)` }, svg);
    }
    this.root = el("g", {}, svg);
    this.squash = el("g", {}, this.root);
    const big = { x: -300, y: -300, width: 600, height: 600 };
    const clipped = `url(#${id}clip)`;
    const surface = el("g", { "clip-path": clipped }, this.squash);
    if (!tones) {
      el("rect", { ...big, fill: flatFill(color) }, surface);
    } else {
      const gradient = el("linearGradient", {
        id: `${id}face`, gradientUnits: "userSpaceOnUse",
        x1: -0.08 * this.size, y1: -0.5 * this.size, x2: 0.08 * this.size, y2: 0.5 * this.size,
      }, defs);
      tones.face.forEach((stop, i) => el("stop", { offset: i / 2, style: `stop-color:${stop}` }, gradient));
      el("rect", { ...big, style: `fill:${tones.rim}` }, surface);
      const body = el("g", { "clip-path": clipped, transform: "translate(-3 -7)" }, surface);
      // A single wash spans the face and sides, without a hard bevel at the cap.
      el("rect", { ...big, fill: `url(#${id}face)` }, body);
      const light = el("radialGradient", { id: `${id}soft` }, defs);
      el("stop", { offset: 0, "stop-color": "#fff", "stop-opacity": 0.32 }, light);
      el("stop", { offset: 1, "stop-color": "#fff", "stop-opacity": 0 }, light);
      if (shape === "clover") {
        for (const x of [-29, 29]) for (const y of [-27, 27]) {
          el("circle", { cx: x, cy: y, r: 36, fill: `url(#${id}soft)` }, body);
        }
      } else {
        el("ellipse", { cx: 0, cy: -h * 0.18, rx: w * 0.54, ry: h * 0.58, fill: `url(#${id}soft)` }, body);
      }
      // At small sizes the bar is thicker and the dot is left out, so the highlight still reads.
      const width = options.compact ? 9.5 : 7.4;
      const group = el("g", { fill: "#fff", stroke: "#fff", opacity: 0.94, transform: "translate(3 7)" }, body);
      const count = this.solid ? this.solid.cap.points.length / 2 : CIRCLE;
      this.shine = {
        group,
        bar: el("path", { fill: "none", "stroke-width": width, "stroke-linecap": "round", "stroke-linejoin": "round" }, group),
        dot: options.compact ? null : el("circle", { r: width * 0.52, stroke: "none" }, group),
        xs: new Float32Array(count),
        ys: new Float32Array(count),
      };
    }

    const eyeColor = tones?.eye ?? CUT;
    this.eyes = ([-1, 1] as const).map((side) => {
      const group = el("g", {}, surface);
      const inner = el("g", { fill: "none", "stroke-linecap": "round" }, group);
      // A pale copy just below each eye makes it look set into the body.
      const lip = tones ? el("path", { style: `stroke:${tones.rim}`, opacity: 0.3, transform: "translate(0 2.4)" }, inner) : null;
      const path = el("path", { style: `stroke:${eyeColor}` }, inner);
      return { side, group, inner, path, lip };
    });
    if (options.mouth) {
      this.mouthGroup = el("g", {}, surface);
      this.mouthPath = el("path", { style: `fill:${eyeColor};stroke:${eyeColor}`, "stroke-width": 7, "stroke-linecap": "round", "stroke-linejoin": "round" }, this.mouthGroup);
    }
    if (options.wear) {
      const outfit = new Outfit(shape, g, bodyDepth(shape), color, gummy, options.compact, options.wear);
      this.wear = new WearLayer(outfit, options.wear, surface, defs, id, options.springs);
    }
  }

  render(f: BodyFrame): void {
    const m = f.morph < 0.0001 ? 0 : f.morph;
    const shown = clamp(1 - m * 1.8);
    // In a morph the body shrinks to the middle drop.
    const q = 1 + (DROP_SIZE / this.size - 1) * m;
    const oy = f.wave[1];
    const r = rotation(f.yaw, -f.pitch, f.roll);

    this.root.setAttribute("transform", `translate(${f.dx.toFixed(2)} ${f.dy.toFixed(2)}) scale(${f.scale.toFixed(4)})`);
    this.root.setAttribute("opacity", f.opacity.toFixed(3));
    this.squash.setAttribute("transform", `translate(0 ${this.bottom}) scale(${f.sx.toFixed(4)} ${f.sy.toFixed(4)}) translate(0 ${-this.bottom})`);
    if (this.shadow) {
      // The shadow stays on the ground and shrinks while the body is in the air.
      const near = clamp(1 + f.dy / 60, 0.45, 1) * (1 - 0.35 * m);
      this.shadow.setAttribute("transform", `scale(${near.toFixed(3)} 1)`);
      this.shadow.setAttribute("opacity", (near * f.opacity).toFixed(3));
    }
    // Breathing, blinking and speech can change the face or squash without turning the solid.
    const last = this.lastTurn;
    const moved = !last || m > 0 || Math.abs(last.yaw - f.yaw) > this.turnThreshold ||
        Math.abs(last.pitch - f.pitch) > this.turnThreshold || Math.abs(last.roll - f.roll) > this.turnThreshold;
    if (moved) {
      this.project(f, r, q, oy, shown);
      this.lastTurn = m > 0 ? undefined : f;
    }

    const face = f.face;
    for (const eye of this.eyes) {
      const k = -eye.side;
      const d = `M${face[0]! * k} ${face[1]} Q${face[2]! * k} ${face[3]} ${face[4]! * k} ${face[5]}`;
      eye.path.setAttribute("d", d);
      eye.lip?.setAttribute("d", d);
      eye.path.setAttribute("stroke-width", String(face[6]));
      eye.lip?.setAttribute("stroke-width", String(face[6]));
      eye.inner.setAttribute("transform", `scale(1 ${1 - 0.9 * f.blink})`);
      this.place(eye.group, r, eye.side, -f.eyeLift, q, oy, shown);
    }
    if (this.mouthGroup && this.mouthPath && f.mouth) {
      this.mouthPath.setAttribute("d", f.mouth.d);
      this.place(this.mouthGroup, r, 0, f.mouth.down, q, oy, shown);
    }
    this.wear?.render({ r, q, oy, morph: m, shown, eyeLift: f.eyeLift }, f.yaw, f.dy, f.now, moved);
  }

  private project(f: BodyFrame, r: Rotation, q: number, oy: number, shown: number): void {
    const { solid, spec, g, shine } = this;
    const m = f.morph < 0.0001 ? 0 : f.morph;
    this.drops.forEach((drop, i) => {
      const right = i % 2 === 1;
      drop.setAttribute("cx", String((right ? 1 : -1) * DROP_SPREAD * m));
      drop.setAttribute("cy", f.wave[right ? 2 : 0].toFixed(2));
      drop.setAttribute("r", String(DROP_RADIUS * m));
    });

    const front = r.r22 >= 0 ? 1 : -1;
    let barFade = shown;
    let found: ReturnType<typeof highlightBar>;
    if (solid) {
      this.slices.forEach((node, i) => {
        const z = solid.slices[i]!.z;
        node.setAttribute("transform", matrix(q * r.r00, q * r.r10, q * r.r01, q * r.r11, q * r.r02 * z, q * r.r12 * z + oy));
      });
      this.side!.setAttribute("d", sidePath(solid, r, q, oy) || "M0 0");
      if (!shine) return;
      const cz = solid.cap.z * front;
      const tx = q * r.r02 * cz, ty = q * r.r12 * cz + oy;
      // Nearly edge-on, the face is a sliver, so its highlight fades out.
      const edgeOn = clamp((Math.abs(r.r22) - 0.12) * 5);
      barFade *= edgeOn;
      const p = solid.cap.points;
      const count = p.length / 2;
      for (let i = 0; i < count; i++) {
        shine.xs[i] = q * (r.r00 * p[i * 2]! + r.r01 * p[i * 2 + 1]!) + tx;
        shine.ys[i] = q * (r.r10 * p[i * 2]! + r.r11 * p[i * 2 + 1]!) + ty;
      }
      // From behind, the body is mirrored, so mirror the center to keep the bar at the upper left.
      const bx = spec.bar[3] * front, by = spec.bar[4];
      found = barFade > 0.01
        ? highlightBar(shine.xs, shine.ys, count, q * (r.r00 * bx + r.r01 * by) + tx, q * (r.r10 * bx + r.r11 * by) + ty, spec.bar[0], spec.bar[1], spec.bar[2], spec.dot)
        : null;
    } else if (g.type === "drop") {
      // A sphere projects to a circle at every angle. Join the outermost points
      // of the base and tip in each direction to draw their common envelope.
      const base = g.ry - g.rx, tip = g.tip - g.ry;
      let path = "";
      for (let i = 0; i < CIRCLE; i++) {
        const nx = circleX[i]!, ny = circleY[i]!;
        const axis = nx * r.r01 + ny * r.r11;
        const atTip = tip * axis + g.tip > base * axis + g.rx;
        const center = atTip ? tip : base, radius = atTip ? g.tip : g.rx;
        const x = q * (center * r.r01 + radius * nx);
        const y = q * (center * r.r11 + radius * ny) + oy;
        path += (i ? "L" : "M") + x.toFixed(2) + " " + y.toFixed(2);
        if (shine) {
          shine.xs[i] = x;
          shine.ys[i] = y;
        }
      }
      this.drop!.setAttribute("d", path + "Z");
      if (!shine) return;
      found = barFade > 0.01 ? highlightBar(shine.xs, shine.ys, CIRCLE, q * base * r.r01, q * base * r.r11 + oy, spec.bar[0], spec.bar[1], spec.bar[2], spec.dot) : null;
    } else {
      if (g.type !== "round") return;
      // A turned ellipsoid's outline is always an ellipse.
      const e = ellipsoidOutline(g.rx * q, g.ry * q, g.rx * q, r);
      this.ball!.setAttribute("rx", e.rx.toFixed(2));
      this.ball!.setAttribute("ry", e.ry.toFixed(2));
      this.ball!.setAttribute("transform", `translate(0 ${oy.toFixed(2)}) rotate(${e.angle.toFixed(2)})`);
      if (!shine) return;
      const c = Math.cos((e.angle * Math.PI) / 180), s = Math.sin((e.angle * Math.PI) / 180);
      for (let i = 0; i < CIRCLE; i++) {
        const x = e.rx * circleX[i]!, y = e.ry * circleY[i]!;
        shine.xs[i] = x * c - y * s;
        shine.ys[i] = x * s + y * c + oy;
      }
      found = barFade > 0.01 ? highlightBar(shine.xs, shine.ys, CIRCLE, 0, oy, spec.bar[0], spec.bar[1], spec.bar[2], spec.dot) : null;
    }
    if (found) {
      shine.group.removeAttribute("display");
      shine.group.setAttribute("opacity", (0.94 * barFade).toFixed(3));
      shine.bar.setAttribute("d", found.d);
      shine.dot?.setAttribute("cx", found.dot[0].toFixed(2));
      shine.dot?.setAttribute("cy", found.dot[1].toFixed(2));
    } else {
      shine.group.setAttribute("display", "none");
    }
  }

  /**
   * Puts a face feature on the body's front surface, so it turns and narrows with the body.
   * `side` is -1 or 1 for an eye and 0 for the mouth, and `down` moves it down the face.
   */
  private place(node: SVGGElement, r: Rotation, side: -1 | 0 | 1, down: number, q: number, oy: number, shown: number): void {
    const g = this.g;
    let ax: number, ay: number, x: number, y: number, facing: number;
    if (g.type === "prism") {
      const px = side * g.eyeX, py = g.eyeY + down, pz = this.spec.depth;
      ax = r.r00;
      ay = r.r10;
      x = r.r00 * px + r.r01 * py + r.r02 * pz;
      y = r.r10 * px + r.r11 * py + r.r12 * pz;
      facing = r.r22;
    } else {
      // On a round body, each feature sits on the surface and faces outward from it.
      const a = (side * g.eyeAngle * Math.PI) / 180;
      const ca = Math.cos(a), sa = Math.sin(a);
      const py = g.eyeY + down;
      const center = g.type === "drop" ? g.ry - g.rx : 0;
      const radius = g.type === "drop" ? g.rx : g.ry;
      const out = g.rx * 0.93 * Math.sqrt(Math.max(0, 1 - ((py - center) / (radius * 0.93)) ** 2));
      ax = r.r00 * ca - r.r02 * sa;
      ay = r.r10 * ca - r.r12 * sa;
      const zx = r.r00 * sa + r.r02 * ca, zy = r.r10 * sa + r.r12 * ca;
      x = r.r01 * py + zx * out;
      y = r.r11 * py + zy * out;
      facing = r.r20 * sa + r.r22 * ca;
    }
    const opacity = clamp(facing * 4) * shown;
    if (opacity <= 0.01) {
      node.setAttribute("display", "none");
      return;
    }
    node.removeAttribute("display");
    node.setAttribute("opacity", opacity.toFixed(3));
    node.setAttribute("transform", matrix(q * ax, q * ay, q * r.r01, q * r.r11, q * x, q * y + oy));
  }
}
