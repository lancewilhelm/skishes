/**
 * Bubble and Gummy: a bot drawn as a glossy solid that turns in three dimensions. The motion
 * engine in engine.ts works out the pose for each frame, and this file draws it. The light
 * stays at the top left while the body turns, so the shading and the highlight bar stay put
 * and the body moves under them. See solid.ts for the geometry, and docs/avatars.md.
 */
import type { AvatarColor, AvatarShape } from "@skishes/protocol";
import type { Geometry } from "./engine.ts";
import { bubbleTones, gummyTones } from "./palette.ts";
import { buildSolid, ellipsoidOutline, flattenPath, highlightBar, type Point, rotation, type Rotation, roundedRect, sidePath, type Solid, solidExtent } from "./solid.ts";

interface Spec {
  /** Half of the body's thickness. */
  depth: number;
  /** The radius of the rounded edge. */
  edge: number;
  /** The highlight: the window of angles that it covers, how far inward it sits, and its center. */
  bar: [from: number, to: number, inward: number, cx: number, cy: number];
  /** The angle of the highlight's dot. */
  dot: number;
  /** A raised ring on the face. */
  ring?: true;
  notched?: true;
}

/** Round shapes are ellipsoids, so they need no depth or edge. */
const ROUND = { depth: 0, edge: 0, bar: [-166, -102, 0.8, 0, 0], dot: -179 } satisfies Spec;

const SPECS: Record<AvatarShape, Spec> = {
  block: { depth: 36, edge: 24, bar: [-166, -110, 0.86, 0, 0], dot: 178 },
  coin: { depth: 12, edge: 8, bar: [-164, -102, 0.9, 0, 0], dot: -179, ring: true },
  capsule: { depth: 39, edge: 36, bar: [-166, -116, 0.86, 0, 0], dot: 176 },
  tower: { depth: 35, edge: 31, bar: [-146, -104, 0.86, 0, 0], dot: -166 },
  sphere: ROUND,
  egg: ROUND,
  drop: { depth: 31, edge: 24, bar: [-152, -108, 0.86, 0, 21], dot: -168 },
  triangle: { depth: 24, edge: 15, bar: [-140, -106, 0.84, 0, 11], dot: -164 },
  // The clover's highlight sits on its top left leaf.
  clover: { depth: 29, edge: 21, bar: [-178, -80, 0.72, -38, -38], dot: 148, notched: true },
  spark: { depth: 20, edge: 13, bar: [-128, -100, 0.84, 0, 0], dot: -160, notched: true },
};

const solids = new Map<AvatarShape, Solid>();
function solidFor(shape: AvatarShape, g: Geometry): Solid | null {
  if (g.type === "round") return null;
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

/** How far the ground shadow reaches below the body's center at rest. */
const SHADOW_DROP = 22;

/**
 * How far a bubble body reaches from its center when turned: to either side, upward
 * (negative), and downward. The engine sizes the view box from it. Angles are in degrees,
 * and `pitch` is positive upward, as in the engine.
 */
export function bubbleExtent(shape: AvatarShape, g: Geometry, yaw: number, pitch: number, roll: number): { x: number; top: number; bottom: number } {
  const r = rotation(yaw, -pitch, roll);
  const solid = solidFor(shape, g);
  if (solid) return solidExtent(solid, r);
  if (g.type !== "round") throw new Error("unreachable");
  const e = ellipsoidOutline(g.rx, g.ry, g.rx, r);
  const c = Math.cos((e.angle * Math.PI) / 180), s = Math.sin((e.angle * Math.PI) / 180);
  const x = Math.hypot(e.rx * c, e.ry * s), y = Math.hypot(e.rx * s, e.ry * c);
  return { x, top: -y, bottom: y };
}

/** The room that a large bubble bot's ground shadow needs below the body's center. */
export function bubbleShadowReach(g: Geometry): number {
  return (g.type === "prism" ? g.h / 2 : g.ry) + SHADOW_DROP;
}

/** One frame's pose, worked out by the engine. Angles are in degrees. */
interface BubbleFrame {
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
  lids: number;
  /** How far the eyes move up to make room for a mouth. */
  eyeLift: number;
  /** The mouth's path, and how far below the eyes' usual place it sits. */
  mouth: { d: string; down: number } | null;
}

const NS = "http://www.w3.org/2000/svg";
export function el<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>, parent?: Element): SVGElementTagNameMap[K] {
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
/** The body is drawn up and to the left of a pale copy of itself, which shows as a rim at the lower right. */
const RIM_SHIFT = "translate(-2.7 -3.8)";
/** A round body has no face, so its lit side is the body shifted farther. */
const ROUND_LIT_SHIFT = "translate(-7 -10)";

interface EyeNodes {
  side: 1 | -1;
  group: SVGGElement;
  inner: SVGGElement;
  path: SVGPathElement;
  lip: SVGPathElement;
  lid: SVGRectElement;
}

/** One bubble-style bot's drawing. The engine makes a new one when the shape, color, or mouth changes. */
export class BubbleBody {
  private readonly spec: Spec;
  private lastTurn: BubbleFrame | undefined;
  private readonly turnThreshold: number;
  private readonly solid: Solid | null;
  private readonly bottom: number;
  private readonly size: number;
  private readonly root: SVGGElement;
  private readonly squash: SVGGElement;
  private readonly shadow: SVGEllipseElement | null;
  private readonly slices: SVGPathElement[] = [];
  private readonly side: SVGPathElement | null = null;
  private readonly cap: SVGPathElement | null = null;
  private readonly ball: SVGEllipseElement | null = null;
  private readonly drops: SVGCircleElement[] = [];
  private readonly ring: SVGGElement | null = null;
  private readonly highlight: SVGGElement;
  private readonly bar: SVGPathElement;
  private readonly dot: SVGCircleElement | null;
  private readonly eyes: EyeNodes[];
  private readonly mouthGroup: SVGGElement | null = null;
  private readonly mouthPath: SVGPathElement | null = null;
  private readonly xs: Float32Array;
  private readonly ys: Float32Array;

  constructor(svg: SVGSVGElement, id: string, shape: AvatarShape, private readonly g: Geometry, color: AvatarColor, options: { compact: boolean; mouth: boolean; gummy: boolean }) {
    const { gummy } = options;
    // A degree moves the edge of a 36 px bot by at most a third of a pixel.
    // Keep the face and squash continuous even when reusing the outline.
    this.turnThreshold = gummy ? (options.compact ? 1 : 0.12) : 0;
    const tones = gummy ? gummyTones(color) : bubbleTones(color);
    this.spec = SPECS[shape];
    if (gummy) {
      // Shorten the reflection around its middle, keeping it on the same lobe as the dot.
      const [from, to, inset, x, y] = this.spec.bar;
      const trim = (to - from) * 0.24;
      this.spec = { ...this.spec, bar: [from + trim, to - trim, inset - 0.06, x, y], dot: from - 5 };
    }
    this.solid = solidFor(shape, g);
    const w = g.type === "prism" ? g.w : g.rx * 2;
    const h = g.type === "prism" ? g.h : g.ry * 2;
    this.bottom = h / 2;
    this.size = Math.max(w, h);
    const count = this.solid ? this.solid.cap.points.length / 2 : CIRCLE;
    this.xs = new Float32Array(count);
    this.ys = new Float32Array(count);

    const defs = el("defs", {}, svg);
    const gradient = (name: string, stops: string[]) => {
      const node = el("linearGradient", { id: `${id}${name}`, gradientUnits: "userSpaceOnUse", x1: (gummy ? -0.08 : -0.34) * this.size, y1: -0.5 * this.size, x2: (gummy ? 0.08 : 0.34) * this.size, y2: 0.5 * this.size }, defs);
      // Colors go in `style`, because a tone can be a `color-mix()` of a theme variable.
      stops.forEach((stop, i) => el("stop", { offset: i / (stops.length - 1), style: `stop-color:${stop}` }, node));
    };
    gradient("face", tones.face);
    if (!gummy) gradient("edge", tones.edge);
    // The silhouette: every slice, the side fill, and the two drops of a morph.
    const outline = el("clipPath", { id: `${id}clip` }, defs);
    const capClip = gummy ? null : el("clipPath", { id: `${id}cap` }, defs);
    if (this.solid) {
      for (const slice of this.solid.slices) this.slices.push(el("path", { d: slice.d }, outline));
      this.side = el("path", { d: "M0 0" }, outline);
      if (capClip) this.cap = el("path", { d: this.solid.cap.d }, capClip);
    } else {
      this.ball = el("ellipse", {}, outline);
    }
    for (const clip of this.solid && capClip ? [outline, capClip] : [outline]) {
      this.drops.push(el("circle", {}, clip), el("circle", {}, clip));
    }

    this.shadow = null;
    if (!options.compact) {
      const soft = el("radialGradient", { id: `${id}shadow` }, defs);
      el("stop", { offset: 0, "stop-color": "#000", "stop-opacity": 0.38 }, soft);
      el("stop", { offset: 1, "stop-color": "#000", "stop-opacity": 0 }, soft);
      this.shadow = el("ellipse", { cx: 0, cy: this.bottom + SHADOW_DROP - 9, rx: w * 0.4, ry: 8, fill: `url(#${id}shadow)` }, svg);
    }
    this.root = el("g", {}, svg);
    this.squash = el("g", {}, this.root);
    const big = { x: -300, y: -300, width: 600, height: 600 };
    const clipped = `url(#${id}clip)`;
    el("rect", { ...big, style: `fill:${tones.rim}` }, el("g", { "clip-path": clipped }, this.squash));
    const body = el("g", { "clip-path": clipped, transform: gummy ? "translate(-3 -7)" : RIM_SHIFT }, el("g", { "clip-path": clipped }, this.squash));
    if (gummy) {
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
    } else {
      el("rect", { ...big, fill: `url(#${id}edge)` }, body);
      // The face is lit. The rounded edge around it keeps the edge shading: light above, dark below.
      const lit = this.solid ? el("g", { "clip-path": `url(#${id}cap)` }, body) : el("g", { "clip-path": clipped, transform: ROUND_LIT_SHIFT }, body);
      el("rect", { ...big, fill: `url(#${id}face)` }, lit);
    }
    if (this.spec.ring) {
      this.ring = el("g", { fill: "none", "stroke-width": 4.6 }, body);
      const radius = (w / 2) * 0.72;
      el("circle", { r: radius, cx: 1.2, cy: 1.8, style: `stroke:${tones.rim}`, opacity: 0.75 }, this.ring);
      el("circle", { r: radius, cx: -0.7, cy: -1, style: `stroke:${tones.face[2]}`, opacity: 0.5 }, this.ring);
    }
    // At small sizes the bar is thicker and the dot is left out, so the highlight still reads.
    const width = options.compact ? 9.5 : 7.4;
    this.highlight = el("g", { fill: "#fff", stroke: "#fff", opacity: 0.94 }, body);
    if (gummy) this.highlight.setAttribute("transform", "translate(3 7)");
    this.bar = el("path", { fill: "none", "stroke-width": width, "stroke-linecap": "round", "stroke-linejoin": "round" }, this.highlight);
    this.dot = options.compact ? null : el("circle", { r: width * 0.52, stroke: "none" }, this.highlight);

    const faceWrap = gummy ? el("g", { "clip-path": clipped }, this.squash) : el("g", {}, body);
    this.eyes = ([-1, 1] as const).map((side) => {
      const group = el("g", {}, faceWrap);
      const lidClip = el("clipPath", { id: `${id}lid${side}` }, defs);
      const lid = el("rect", { x: -40, width: 80, height: 80 }, lidClip);
      const inner = el("g", { "clip-path": `url(#${id}lid${side})`, fill: "none", "stroke-linecap": "round" }, group);
      // A pale copy just below each eye makes it look set into the body.
      const lip = el("path", { style: `stroke:${tones.rim}`, opacity: gummy ? 0.3 : 0.6, transform: "translate(0 2.4)" }, inner);
      const path = el("path", { style: `stroke:${tones.eye}` }, inner);
      return { side, group, inner, path, lip, lid };
    });
    if (options.mouth) {
      this.mouthGroup = el("g", {}, faceWrap);
      this.mouthPath = el("path", { style: `fill:${tones.eye};stroke:${tones.eye}`, "stroke-width": 7, "stroke-linecap": "round", "stroke-linejoin": "round" }, this.mouthGroup);
    }
  }

  render(f: BubbleFrame): void {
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
    if (!last || m > 0 || Math.abs(last.yaw - f.yaw) > this.turnThreshold ||
        Math.abs(last.pitch - f.pitch) > this.turnThreshold || Math.abs(last.roll - f.roll) > this.turnThreshold) {
      this.project(f, r, q, oy, shown);
      this.lastTurn = m > 0 ? undefined : f;
    }

    const face = f.face;
    const top = Math.min(face[1]!, face[3]!, face[5]!) - face[6]! / 2;
    const low = Math.max(face[1]!, face[3]!, face[5]!) + face[6]! / 2;
    for (const eye of this.eyes) {
      const k = -eye.side;
      const d = `M${face[0]! * k} ${face[1]} Q${face[2]! * k} ${face[3]} ${face[4]! * k} ${face[5]}`;
      eye.path.setAttribute("d", d);
      eye.lip.setAttribute("d", d);
      eye.path.setAttribute("stroke-width", String(face[6]));
      eye.lip.setAttribute("stroke-width", String(face[6]));
      eye.inner.setAttribute("transform", `scale(1 ${1 - 0.9 * f.blink})`);
      eye.lid.setAttribute("y", String(top + clamp(f.lids) * (low - top)));
      this.place(eye.group, r, eye.side, -f.eyeLift, q, oy, shown);
    }
    if (this.mouthGroup && this.mouthPath && f.mouth) {
      this.mouthPath.setAttribute("d", f.mouth.d);
      this.place(this.mouthGroup, r, 0, f.mouth.down, q, oy, shown);
    }
  }

  private project(f: BubbleFrame, r: Rotation, q: number, oy: number, shown: number): void {
    const { solid, spec, g } = this;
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
      // Whichever face points at the viewer is the lit one.
      const cz = solid.cap.z * front;
      const tx = q * r.r02 * cz, ty = q * r.r12 * cz + oy;
      this.cap?.setAttribute("transform", matrix(q * r.r00, q * r.r10, q * r.r01, q * r.r11, tx, ty));
      // Nearly edge-on, the face is a sliver, so its highlight and ring fade out.
      const edgeOn = clamp((Math.abs(r.r22) - 0.12) * 5);
      barFade *= edgeOn;
      if (this.ring) {
        this.ring.setAttribute("transform", matrix(q * r.r00, q * r.r10, q * r.r01, q * r.r11, q * r.r02 * spec.depth * front, q * r.r12 * spec.depth * front + oy));
        this.ring.setAttribute("opacity", (edgeOn * shown).toFixed(3));
      }
      const p = solid.cap.points;
      const count = p.length / 2;
      for (let i = 0; i < count; i++) {
        this.xs[i] = q * (r.r00 * p[i * 2]! + r.r01 * p[i * 2 + 1]!) + tx;
        this.ys[i] = q * (r.r10 * p[i * 2]! + r.r11 * p[i * 2 + 1]!) + ty;
      }
      // From behind, the body is mirrored, so mirror the center to keep the bar at the upper left.
      const bx = spec.bar[3] * front, by = spec.bar[4];
      found = barFade > 0.01
        ? highlightBar(this.xs, this.ys, count, q * (r.r00 * bx + r.r01 * by) + tx, q * (r.r10 * bx + r.r11 * by) + ty, spec.bar[0], spec.bar[1], spec.bar[2], spec.dot)
        : null;
    } else {
      if (g.type !== "round") return;
      // A turned ellipsoid's outline is always an ellipse.
      const e = ellipsoidOutline(g.rx * q, g.ry * q, g.rx * q, r);
      this.ball!.setAttribute("rx", e.rx.toFixed(2));
      this.ball!.setAttribute("ry", e.ry.toFixed(2));
      this.ball!.setAttribute("transform", `translate(0 ${oy.toFixed(2)}) rotate(${e.angle.toFixed(2)})`);
      const c = Math.cos((e.angle * Math.PI) / 180), s = Math.sin((e.angle * Math.PI) / 180);
      for (let i = 0; i < CIRCLE; i++) {
        const x = e.rx * circleX[i]!, y = e.ry * circleY[i]!;
        this.xs[i] = x * c - y * s;
        this.ys[i] = x * s + y * c + oy;
      }
      found = barFade > 0.01 ? highlightBar(this.xs, this.ys, CIRCLE, 0, oy, spec.bar[0], spec.bar[1], spec.bar[2], spec.dot) : null;
    }
    if (found) {
      this.highlight.removeAttribute("display");
      this.highlight.setAttribute("opacity", (0.94 * barFade).toFixed(3));
      this.bar.setAttribute("d", found.d);
      this.dot?.setAttribute("cx", found.dot[0].toFixed(2));
      this.dot?.setAttribute("cy", found.dot[1].toFixed(2));
    } else {
      this.highlight.setAttribute("display", "none");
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
      const out = g.rx * 0.93 * Math.sqrt(Math.max(0, 1 - (py / (g.ry * 0.93)) ** 2));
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
