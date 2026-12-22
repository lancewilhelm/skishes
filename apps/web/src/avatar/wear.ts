/**
 * What a bot wears: hats, eyewear, a mustache, and neckwear in the Cutout style. Each piece is
 * a few solid parts in the body's own space. `Outfit` turns and projects them with the body and
 * returns flat shapes, some behind the body and some in front of it. It is plain math, so tests
 * can run it. `WearLayer` puts the shapes into the bot's SVG. See docs/avatars.md.
 */
import { WEAR_PLACES, type AvatarColor, type AvatarShape, type AvatarWear, type WearItem, type WearPlace } from "@skishes/protocol";
import type { Geometry } from "./engine.ts";
import { CUT, flatFill, gummyTones } from "./palette.ts";
import { flattenPath, type Point, type Rotation, roundedRect } from "./solid.ts";

type V3 = [number, number, number];

/** A part's paint: the piece's color, a darker tone of it for an inside, or a cut to what is behind. */
type Tone = "main" | "dark" | "cut";

/** One flat shape, ready to draw. */
export interface WearPath {
  d: string;
  fill: string;
  stroke: string;
  width: number;
  /** Drawn only above the line where the head meets the hat. */
  clipped: boolean;
}

/** One piece's shapes: the ones behind the body, and the ones in front of it. */
export interface WornShapes {
  back: WearPath[];
  front: WearPath[];
  /** The area for the clipped shapes. */
  clip: string;
  opacity: number;
}

/** How the body stands in one frame, as BotBody works it out. */
export interface WearPose {
  r: Rotation;
  /** The body's size: 1, or less while it turns into three drops. */
  q: number;
  oy: number;
  /** 1 while the body is three drops. */
  morph: number;
  /** How much of the face shows. */
  shown: number;
  eyeLift: number;
  /** How far a hat is above the head after a hop. */
  lift: number;
  /** How far a stem leans after a turn, in degrees. */
  sway: number;
}

interface Fit {
  /** The top of the head, and how far a hat sits below it on a pointed or round one. */
  top: number;
  sink: number;
  /** The hat's size. */
  hat: number;
  /** Where a stem grows. */
  stem: number;
  neck: number;
  /** The hat's tilt, in degrees. */
  lean: number;
}

const FITS: Record<AvatarShape, Fit> = {
  block: { top: -60, sink: 3, hat: 1.05, stem: -58, neck: 43, lean: 6 },
  coin: { top: -62, sink: 9, hat: 0.95, stem: -60, neck: 39, lean: 7 },
  capsule: { top: -48, sink: 2, hat: 1, stem: -46, neck: 33, lean: 7 },
  tower: { top: -70, sink: 6, hat: 0.95, stem: -68, neck: 30, lean: 6 },
  sphere: { top: -64, sink: 9, hat: 1, stem: -62, neck: 43, lean: 7 },
  egg: { top: -70, sink: 11, hat: 0.92, stem: -68, neck: 38, lean: 7 },
  drop: { top: -70, sink: 25, hat: 0.82, stem: -67, neck: 46, lean: 5 },
  triangle: { top: -65, sink: 21, hat: 0.82, stem: -61, neck: 48, lean: 5 },
  // A hat rests on the clover's two upper leaves, and a stem grows from the notch between them.
  clover: { top: -66, sink: 6, hat: 1, stem: -42, neck: 38, lean: 3 },
  spark: { top: -70, sink: 25, hat: 0.76, stem: -66, neck: 34, lean: 5 },
};

/** The size of a hat on the small drop that the body becomes while the bot thinks. */
const DROP_HAT = 0.4;
/** Pieces go on in this order, so a hat covers the glasses' arms and glasses cover a scarf. */
const ORDER: WearPlace[] = ["neck", "face", "eyes", "head"];
const TAU = Math.PI * 2;
const rad = (deg: number) => (deg * Math.PI) / 180;
const range = (n: number) => Array.from({ length: n }, (_, i) => i);
const line = (points: Point[]) => points.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`).join("");
const closed = (points: Point[]) => `${line(points)}Z`;

const MUSTACHE = flattenPath("M0 -5 C6 -11 17 -10 23 -3 C28 3 34 2 38 -5 C38 8 28 13 18 11 C9 10 4 6 0 3 C-4 6 -9 10 -18 11 C-28 13 -38 8 -38 -5 C-34 2 -28 3 -23 -3 C-17 -10 -6 -11 0 -5 Z", 8);

/** Tilts a rotation clockwise by `deg`, in the body's own space. */
function tilt(r: Rotation, deg: number): Rotation {
  const c = Math.cos(rad(deg)), s = Math.sin(rad(deg));
  return {
    r00: r.r00 * c + r.r01 * s, r01: r.r01 * c - r.r00 * s, r02: r.r02,
    r10: r.r10 * c + r.r11 * s, r11: r.r11 * c - r.r10 * s, r12: r.r12,
    r20: r.r20 * c + r.r21 * s, r21: r.r21 * c - r.r20 * s, r22: r.r22,
  };
}

/** The convex hull of some points, which is the outline of a projected convex part. */
export function hull(points: Point[]): Point[] {
  const sorted = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const half = (list: Point[]) => {
    const out: Point[] = [];
    for (const p of list) {
      while (out.length > 1) {
        const a = out[out.length - 2]!, b = out[out.length - 1]!;
        if ((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]) > 0) break;
        out.pop();
      }
      out.push(p);
    }
    out.pop();
    return out;
  };
  return [...half(sorted), ...half(sorted.reverse())];
}

export class Outfit {
  private readonly fit: Fit;
  private readonly outline: Point[] | null;
  private readonly bodyFill: string;
  private readonly cut: string;
  private readonly neckScale: number;
  // The piece being drawn: its color, its turn, its origin on the body, and its size.
  private color: string | undefined;
  private carved = false;
  private r!: Rotation;
  private origin: Point = [0, 0];
  private k = 1;
  private lineScale = 1;
  private pose!: WearPose;
  private eyeY = 0;
  private back: WearPath[] = [];
  private front: WearPath[] = [];
  private clip = "";
  private clipping = false;

  constructor(
    shape: AvatarShape,
    private readonly g: Geometry,
    /** Half of a flat-sided body's thickness. */
    private readonly depth: number,
    color: AvatarColor,
    gummy: boolean,
    private readonly compact: boolean,
    private readonly wear: AvatarWear,
  ) {
    this.fit = FITS[shape];
    this.outline = g.type !== "prism" ? null
      : "outline" in g ? flattenPath(g.outline).map(([x, y]) => [(x * g.w) / 100, (y * g.h) / 100])
      : roundedRect(g.w, g.h, g.rx);
    const tones = gummy ? gummyTones(color) : null;
    this.bodyFill = tones ? tones.face[1] : flatFill(color);
    this.cut = tones ? tones.eye : CUT;
    // Neckwear is a little larger on small avatars, and smaller on the two narrow bodies.
    this.neckScale = (compact ? 1.2 : 1) * (shape === "spark" || shape === "tower" ? 0.88 : 1);
  }

  /** Every worn piece's shapes for one pose, from the lowest piece to the top one. */
  shapes(pose: WearPose): WornShapes[] {
    const out: WornShapes[] = [];
    this.pose = pose;
    for (const place of ORDER) {
      const piece = this.wear[place];
      if (!piece) continue;
      this.back = [];
      this.front = [];
      this.clip = "";
      this.color = piece.color && flatFill(piece.color);
      this.carved = place === "eyes" || place === "face";
      // Hats and stems ride on the middle drop while the bot thinks. The rest fades with the face.
      const rides = place === "head" && piece.item !== "headphones";
      if (rides) {
        const stem = piece.item === "sprout" || piece.item === "antenna";
        const size = (stem ? 1.1 : this.fit.hat) * (this.compact ? 1.12 : 1);
        this.k = size + (DROP_HAT - size) * pose.morph;
        this.lineScale = this.k / size;
        this.r = stem ? pose.r : tilt(pose.r, this.fit.lean);
        const y = stem ? this.fit.stem : this.fit.top + this.fit.sink;
        this.origin = [pose.r.r01 * y * pose.q, pose.r.r11 * y * pose.q + pose.oy - (stem ? 0 : pose.lift)];
      } else {
        this.k = pose.q;
        this.lineScale = 1;
        this.r = pose.r;
        this.origin = [0, pose.oy];
        this.eyeY = this.g.eyeY - pose.eyeLift;
      }
      if (rides || pose.shown > 0.01) this.draw[piece.item]();
      out.push({ back: this.back, front: this.front, clip: this.clip, opacity: rides ? 1 : pose.shown });
    }
    return out;
  }

  // The body's surface.

  /** Half of the body's width at a height. */
  private halfWidth(y: number): number {
    const g = this.g;
    if (g.type === "round") return g.rx * Math.sqrt(Math.max(0.05, 1 - (y / g.ry) ** 2));
    if (g.type === "drop") {
      const base = g.ry - g.rx, shoulder = base - 14, tip = g.tip - g.ry - 3;
      if (y > shoulder) return Math.sqrt(Math.max(9, g.rx ** 2 - (y - base) ** 2));
      return g.tip + (g.rx - 2 - g.tip) * Math.max(0, (y - tip) / (shoulder - tip));
    }
    const p = this.outline!;
    let width = 6;
    p.forEach((a, i) => {
      const b = p[(i + 1) % p.length]!;
      if ((a[1] - y) * (b[1] - y) <= 0 && a[1] !== b[1]) width = Math.max(width, Math.abs(a[0] + ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1])));
    });
    return width;
  }

  private halfDepth(y: number): number {
    return this.g.type === "prism" ? this.depth : this.halfWidth(y);
  }

  /** The point on the body's front at (x, y), moved outward by `out`. */
  private onFront(x: number, y: number, out: number): V3 {
    if (this.g.type === "prism") return [x, y, this.depth + out];
    const w = this.halfWidth(y), c = Math.max(-0.98, Math.min(0.98, x / w));
    return [x + c * out, y, w * Math.sqrt(1 - c * c) + out];
  }

  /** Points around an eye, and how far the eye faces the viewer. */
  private eye(side: 1 | -1): { at: (u: number, v: number) => V3; facing: number } {
    const g = this.g, y = this.eyeY;
    if (g.type === "prism") return { at: (u, v) => [side * g.eyeX + u, y + v, this.depth + 3], facing: this.r.r22 };
    const a = rad(side * g.eyeAngle), sin = Math.sin(a), cos = Math.cos(a), out = this.onFront(0, y, 4)[2];
    return { at: (u, v) => [sin * out + cos * u, y + v, cos * out - sin * u], facing: this.r.r20 * sin + this.r.r22 * cos };
  }

  // Projection and paint.

  private readonly p = ([x, y, z]: V3): Point => {
    const { r, origin, k } = this;
    return [origin[0] + (r.r00 * x + r.r01 * y + r.r02 * z) * k, origin[1] + (r.r10 * x + r.r11 * y + r.r12 * z) * k];
  };

  /** How near the viewer a direction from the origin points. */
  private near(x: number, y: number, z: number): number {
    return this.r.r20 * x + this.r.r21 * y + this.r.r22 * z;
  }

  private tone(tone: Tone): string {
    if (tone === "cut") return this.cut;
    const main = this.color ?? (this.carved ? this.cut : this.bodyFill);
    return tone === "main" ? main : `color-mix(in srgb, ${main} 62%, ${CUT})`;
  }

  private add(front: boolean, d: string, fill: string, stroke: string, width: number): void {
    (front ? this.front : this.back).push({ d, fill, stroke, width: width * this.lineScale, clipped: front && this.clipping });
  }

  /** A filled part. A main part first cuts a gap around itself, so it stays apart from what it covers. */
  private fill(front: boolean, d: string, tone: Tone, width = 2): void {
    if (tone === "main" && !this.carved) this.add(front, d, "none", CUT, width + (this.compact ? 11 : 8));
    const paint = this.tone(tone);
    this.add(front, d, paint, paint, width);
  }

  private stroke(front: boolean, points: Point[], tone: Tone, width: number): void {
    const d = line(points);
    if (tone === "main" && !this.carved) this.add(front, d, "none", CUT, width + (this.compact ? 10 : 8));
    this.add(front, d, "none", this.tone(tone), width);
  }

  private ball(front: boolean, center: V3, radius: number, tone: Tone): void {
    const [x, y] = this.p(center), r = radius * this.k;
    this.fill(front, closed(range(28).map((i) => [x + r * Math.cos((i / 28) * TAU), y + r * Math.sin((i / 28) * TAU)])), tone, 0.5);
  }

  // Parts that turn around the hat's upright axis. A ring is [radius, height].

  private ring([radius, y]: Point): Point[] {
    return range(40).map((i) => this.p([radius * Math.cos((i / 40) * TAU), y, radius * Math.sin((i / 40) * TAU)]));
  }

  /** A turned solid's outline: the hulls of each two neighboring rings, as one path. */
  private lathe(rings: Point[]): string {
    return range(rings.length - 1).map((i) => closed(hull([...this.ring(rings[i]!), ...this.ring(rings[i + 1]!)]))).join("");
  }

  /** The near half of a flat ellipse around the axis, from one side to the other. */
  private nearArc(rx: number, rz: number, y: number): Point[] {
    const middle = Math.atan2(this.r.r22 * rz, this.r.r20 * rx);
    return range(25).map((i) => {
      const a = middle + (i / 24 - 0.5) * Math.PI;
      return this.p([rx * Math.cos(a), y, rz * Math.sin(a)]);
    });
  }

  /** The near side of a strip between two rings, such as a hat's band. */
  private band(a: Point, b: Point): string {
    return closed([...this.nearArc(a[0], a[0], a[1]), ...this.nearArc(b[0], b[0], b[1]).reverse()]);
  }

  /**
   * Draws a hat whose opening has `radius`, with an optional brim. From above, the whole hat is
   * in front of the body. From below, the head covers the hat's near lower edge: the far half of the brim goes
   * behind the body, and the crown is clipped where the head enters it.
   */
  private onHead(radius: number, brim: number, draw: () => void): void {
    const wide = brim > radius;
    const drawBrim = (front: boolean) => this.fill(front, this.lathe([[brim, 0], [brim, -4]]), "main", 3);
    if (this.r.r21 < 0) {
      if (wide) drawBrim(true);
      draw();
      return;
    }
    if (wide) drawBrim(false);
    else this.fill(false, closed(this.ring([radius, 0])), "dark");
    const y = this.fit.top + this.fit.sink;
    const arc = this.nearArc(Math.min(radius, this.halfWidth(y) / this.k), Math.min(radius, this.halfDepth(y) / this.k), 0);
    const first = arc[0]!, last = arc[arc.length - 1]!;
    // The clip follows the arc, then runs far out to the sides and up.
    const n = Math.hypot(this.r.r01, this.r.r11) || 1, far = 400;
    const ux = (-this.r.r01 / n) * far, uy = (-this.r.r11 / n) * far;
    const side = (last[0] - first[0]) * -uy + (last[1] - first[1]) * ux > 0 ? 1 : -1;
    const sx = -uy * side, sy = ux * side;
    this.clip = closed([...arc, [last[0] + sx, last[1] + sy], [last[0] + sx + ux, last[1] + sy + uy], [first[0] - sx + ux, first[1] - sy + uy], [first[0] - sx, first[1] - sy]]);
    this.clipping = true;
    draw();
    this.clipping = false;
    const edge = this.nearArc(brim, brim, 0);
    if (this.r.r21 > 0.02) this.fill(true, closed([...edge, ...arc.reverse()]), wide ? "main" : "dark", wide ? 4 : 1);
    else if (wide) this.stroke(true, edge, "main", 5);
  }

  // The pieces.

  private readonly draw: Record<WearItem, () => void> = {
    "top-hat": () =>
      this.onHead(29, 46, () => {
        this.fill(true, this.lathe([[28, -3], [27, -24], [31, -48]]), "main");
        this.fill(true, this.band([28.6, -4], [28, -15]), "cut", 1);
      }),

    "party-hat": () => {
      const at = (y: number): Point => [28 * (1 + y / 66), y];
      this.onHead(28, 28, () => {
        this.fill(true, this.lathe([at(0), at(-62)]), "main");
        this.fill(true, this.band(at(-10), at(-20)), "cut", 0.5);
        this.fill(true, this.band(at(-31), at(-41)), "cut", 0.5);
      });
      this.ball(true, [0, -66, 0], 9, "main");
    },

    beanie: () => {
      this.onHead(41, 41, () => {
        this.fill(true, this.lathe(range(7).map((i) => [39 * Math.cos((i / 6) * 1.45), -11 - 32 * Math.sin((i / 6) * 1.45)])), "main");
        this.fill(true, this.band([42, 0], [42, -13]), "cut", 3);
      });
      this.ball(true, [0, -51, 0], 11, "main");
    },

    crown: () => {
      const points = 6, steps = 60, radius = 32;
      const at = (i: number, y: number): V3 => {
        const a = (i / steps) * TAU + Math.PI / 2, w = radius - y * 0.12;
        return [w * Math.cos(a), y, w * Math.sin(a)];
      };
      const top = (i: number) => -20 - 17 * Math.abs((((i / steps) * points) % 1) * 2 - 1);
      const isNear = (i: number) => {
        const [x, , z] = at(i, 0);
        return this.near(x, 0, z) > 0;
      };
      const wall = (near: boolean) =>
        range(steps)
          .filter((i) => isNear(i + 0.5) === near)
          .map((i) => closed(hull([at(i, 0), at(i + 1, 0), at(i + 1, top(i + 1)), at(i, top(i))].map(this.p))))
          .join("");
      this.fill(false, wall(false), "dark", 1.5);
      this.onHead(radius, radius, () => {
        this.fill(true, wall(true), "main", 1.5);
        for (const i of range(points)) {
          const jewel = at((i + 0.5) * (steps / points), -11);
          if (this.near(jewel[0], 0, jewel[2]) > 6) this.ball(true, jewel, 4, "cut");
        }
      });
      for (const i of range(points)) this.ball(isNear(i * (steps / points)), at(i * (steps / points), -39), 4.6, "main");
    },

    sprout: () => {
      const front = this.r.r21 <= 0, [x, y] = this.stem(1, 24);
      this.stroke(front, range(8).map((i) => this.p(this.stem(i / 7, 24))), "main", 6.5 * this.k);
      for (const side of [-1, 1]) {
        const leaf = (u: number, width: number): Point => {
          const v = width * Math.sin(Math.PI * u ** 0.8);
          return this.p([x + side * u * 34, y - Math.sin(u * 2.2) * 15 + v * 0.5, v]);
        };
        this.fill(front, closed(hull(range(12).flatMap((i) => [leaf(i / 11, 13), leaf(i / 11, -13)]))), "main", 3);
      }
    },

    antenna: () => {
      const front = this.r.r21 <= 0;
      this.fill(front, this.lathe([[11, 2], [8, -5]]), "main");
      this.stroke(front, range(10).map((i) => this.p(this.stem(i / 9, 34))), "main", 6 * this.k);
      this.ball(front, this.stem(1, 39), 11, "main");
    },

    headphones: () => {
      const y = this.g.eyeY - 2, w = this.halfWidth(y) + 5, height = y - this.fit.top + 10;
      const bend = (n: number) => Math.sign(n) * Math.abs(n) ** 0.75;
      const arc = range(41).map((i): V3 => [w * bend(-Math.cos((i / 40) * Math.PI)), y - height * bend(Math.sin((i / 40) * Math.PI)), 0]);
      // The part of the band that leans toward the viewer goes in front of the body.
      for (const front of [false, true]) {
        let run: Point[] = [];
        arc.forEach((point, i) => {
          const on = this.near(point[0], point[1] - y, 0) >= 0 === front;
          if (on || run.length) run.push(this.p(point));
          if ((!on || i === 40) && run.length > 1) this.stroke(front, run, "main", 9);
          if (!on) run = [];
        });
      }
      for (const side of [-1, 1]) {
        const facing = this.near(side, 0, 0), front = facing >= 0;
        const disc = (x: number, radius: number) => range(28).map((i) => this.p([side * x, y + radius * Math.cos((i / 28) * TAU), radius * Math.sin((i / 28) * TAU)]));
        this.fill(front, closed(hull([...disc(w - 5, 19), ...disc(w + 3, 19)])), "cut");
        this.fill(front, closed(hull([...disc(w + 3, 21), ...disc(w + 11, 17)])), "main", 3);
        if (facing > 0.15) this.fill(true, closed(disc(w + 12, 9)), "cut", 1);
      }
    },

    monocle: () => {
      const { at, facing } = this.eye(1), rx = Math.min(21, this.eyeGap() - 1), y = this.eyeY;
      // The cord hangs from the rim and follows the body's front.
      const from = at(rx * 0.75, 15), low = y + 40;
      const end = Math.min(this.halfWidth(low) * 0.72, from[0] + 8);
      const cord = range(12).map((i) => {
        const t = i / 11;
        return this.p(this.onFront(from[0] + (end - from[0]) * t + Math.sin(t * Math.PI) * 6, from[1] + (low - from[1]) * t, 3));
      });
      this.stroke(facing > 0, cord, "main", this.compact ? 5 : 3.4);
      this.rim(1, rx, 22, this.compact ? 8 : 6);
    },

    glasses: () => {
      const gap = this.eyeGap(), rx = Math.min(21, gap - 2.5), y = this.eyeY - 3, width = this.compact ? 7.5 : 5.5;
      const w = this.halfWidth(y), d = this.halfDepth(y);
      for (const side of [-1, 1] as const) {
        const hinge = this.eye(side).at(side * rx, -3), start = Math.atan2(hinge[0], hinge[2]);
        const arm: V3[] = this.g.type === "prism"
          ? [hinge, [side * w * 0.96, y, d * 0.62], [side * (w + 1), y, 0]]
          : range(8).map((i) => [Math.sin(start + (side * i * 0.95) / 7) * (w + 3), y, Math.cos(start + (side * i * 0.95) / 7) * (w + 3)]);
        this.stroke(this.near(side * 0.8, 0, 0.6) > 0, arm.map(this.p), "main", width);
      }
      const z = this.onFront(0, y, 4)[2];
      const bridge = range(7).map((i) => (i / 3 - 1)).map((t) => this.p([t * (gap - rx), y - 4 * (1 - t * t), z]));
      this.stroke(this.r.r22 > 0, bridge, "main", width);
      for (const side of [-1, 1] as const) this.rim(side, rx, 21, width);
    },

    mustache: () => {
      const y = this.eyeY + 26, size = Math.min(0.92, this.halfWidth(y) / 46);
      this.fill(this.r.r22 > 0, closed(MUSTACHE.map(([u, v]) => this.p(this.onFront(u * size, y + v * size, 3)))), "main", 2.5);
    },

    "bow-tie": () => {
      const y = this.fit.neck, front = this.r.r22 > 0, z = this.onFront(0, y, 3)[2], s = this.neckScale;
      const at = (u: number, v: number, out: number) => this.p([u * s, y + v * s, z + out * s]);
      for (const side of [-1, 1]) {
        const wing = [-1, 1].flatMap((v) => [at(side * 4, v * 6, 0), at(side * 4, v * 6, 7), at(side * 32, v * 14, -1), at(side * 32, v * 14, 8)]);
        this.fill(front, closed(hull([...wing, at(side * 35, 0, 3)])), "main", 6);
      }
      this.fill(front, closed(hull([-6, 6].flatMap((u) => [-7, 7].flatMap((v) => [at(u, v, 0), at(u, v, 11)])))), "main", 5);
    },

    scarf: () => {
      const y = this.fit.neck, w = this.halfWidth(y) + 1, d = this.halfDepth(y) + 1, width = this.compact ? 19 : 17;
      // A loop around the body: rounder on a round body, and squarer on a flat-sided one.
      const bend = (n: number) => Math.sign(n) * Math.abs(n) ** (this.g.type === "prism" ? 0.5 : 1);
      const start = Math.atan2(this.r.r22, this.r.r20) - Math.PI / 2;
      const half = (from: number) => range(37).map((i) => {
        const a = from + (i / 36) * Math.PI;
        return this.p([w * bend(Math.cos(a)), y, d * bend(Math.sin(a))]);
      });
      this.stroke(false, half(start + Math.PI), "dark", width);
      const x = Math.min(w * 0.5, 24), z = this.onFront(x, y, 4)[2], front = this.r.r22 > 0;
      const at = (u: number, v: number, out: number) => this.p([x + u, y + v, z + out]);
      this.fill(front, closed(hull([0, 5].flatMap((out) => [at(-8, 0, out), at(8, 0, out), at(-10, 32, out - 2), at(8, 32, out - 2)]))), "main", 4);
      this.stroke(front, [at(-9, 23, 5), at(7, 23, 5)], "cut", 4.5);
      this.stroke(true, half(start), "main", width);
      if (front) this.ball(true, [x, y, z + 3], 11, "main");
    },
  };

  /** A point along a stem of `height`, which bends when it sways. */
  private stem(t: number, height: number): V3 {
    const a = rad(this.pose.sway) * t;
    return [Math.sin(a) * height * t, -Math.cos(a) * height * t, 0];
  }

  private eyeGap(): number {
    return this.g.type === "prism" ? this.g.eyeX : this.eye(1).at(0, 0)[0];
  }

  private rim(side: 1 | -1, rx: number, ry: number, width: number): void {
    const { at, facing } = this.eye(side);
    this.stroke(facing > 0, range(37).map((i) => this.p(at(rx * Math.cos((i / 36) * TAU), ry * Math.sin((i / 36) * TAU)))), "main", width);
  }
}

const NS = "http://www.w3.org/2000/svg";

/** The nodes of one half of a piece. It keeps its paths between frames and writes only what changed. */
class PathPool {
  readonly group = document.createElementNS(NS, "g");
  private readonly paths: { node: SVGPathElement; last: Partial<WearPath> }[] = [];
  private used = 0;

  constructor(private readonly clipId: string) {}

  update(shapes: WearPath[], opacity: number): void {
    this.group.setAttribute("opacity", opacity.toFixed(3));
    shapes.forEach((shape, i) => {
      let path = this.paths[i];
      if (!path) {
        const node = document.createElementNS(NS, "path");
        node.setAttribute("stroke-linecap", "round");
        node.setAttribute("stroke-linejoin", "round");
        this.group.appendChild(node);
        this.paths.push((path = { node, last: {} }));
      }
      const { node, last } = path;
      if (i >= this.used) node.removeAttribute("display");
      if (last.d !== shape.d) node.setAttribute("d", shape.d);
      // Theme colors need a style, because an SVG attribute cannot read a CSS variable.
      if (last.fill !== shape.fill) node.style.fill = shape.fill;
      if (last.stroke !== shape.stroke) node.style.stroke = shape.stroke;
      if (last.width !== shape.width) node.setAttribute("stroke-width", shape.width.toFixed(2));
      if (last.clipped !== shape.clipped) {
        if (shape.clipped) node.setAttribute("clip-path", `url(#${this.clipId})`);
        else node.removeAttribute("clip-path");
      }
      path.last = shape;
    });
    for (let i = shapes.length; i < this.used; i++) this.paths[i]!.node.setAttribute("display", "none");
    this.used = shapes.length;
  }
}

/** Draws an outfit around a bot's body, and gives hats and stems a little motion of their own. */
export class WearLayer {
  private readonly pieces: { back: PathPool; front: PathPool; clip: SVGPathElement }[] = [];
  private at = 0;
  private last: { yaw: number; dy: number } | null = null;
  private lift = 0;
  private liftSpeed = 0;
  private sway = 0;
  private swaySpeed = 0;
  private settled = false;

  /** `under` is the body's own node. Pieces go right before it and after it. */
  constructor(private readonly outfit: Outfit, wear: AvatarWear, under: SVGGElement, defs: SVGDefsElement, id: string, private readonly springs: boolean) {
    WEAR_PLACES.filter((place) => wear[place]).forEach((_, i) => {
      const clipId = `${id}wear${i}`;
      const area = document.createElementNS(NS, "clipPath");
      area.id = clipId;
      const clip = area.appendChild(document.createElementNS(NS, "path"));
      defs.appendChild(area);
      const back = new PathPool(clipId), front = new PathPool(clipId);
      under.before(back.group);
      under.parentNode!.appendChild(front.group);
      this.pieces.push({ back, front, clip });
    });
  }

  /** `moved` says whether the body's outline changed since the last frame. */
  render(pose: Omit<WearPose, "lift" | "sway">, yaw: number, dy: number, now: number, moved: boolean): void {
    const swinging = this.springs && this.swing(yaw, dy, now);
    // A resting bot only breathes and blinks, which the group around the pieces covers.
    if (!moved && !swinging && this.settled) return;
    this.settled = !swinging;
    this.outfit.shapes({ ...pose, lift: this.lift, sway: this.sway }).forEach((shapes, i) => {
      const piece = this.pieces[i]!;
      piece.clip.setAttribute("d", shapes.clip || "M0 0");
      piece.back.update(shapes.back, shapes.opacity);
      piece.front.update(shapes.front, shapes.opacity);
    });
  }

  /** A hat leaves the head a little as the body drops, and a stem leans against a turn. Returns whether either still moves. */
  private swing(yaw: number, dy: number, now: number): boolean {
    const dt = Math.min(1 / 30, Math.max(0, (now - this.at) / 1000));
    this.at = now;
    const last = this.last ?? { yaw, dy };
    this.last = { yaw, dy };
    const turn = ((((yaw - last.yaw) % 360) + 540) % 360) - 180;
    this.liftSpeed += Math.max(0, dy - last.dy) * 11 - (this.lift * 260 + this.liftSpeed * 13) * dt;
    this.lift = Math.min(14, this.lift + this.liftSpeed * dt);
    if (this.lift <= 0) {
      this.lift = 0;
      this.liftSpeed = Math.max(0, this.liftSpeed);
    }
    this.swaySpeed += -turn * 9 - (this.sway * 170 + this.swaySpeed * 7) * dt;
    this.sway = Math.max(-32, Math.min(32, this.sway + this.swaySpeed * dt));
    if (this.lift > 0.1 || this.liftSpeed > 2 || Math.abs(this.sway) > 0.2 || Math.abs(this.swaySpeed) > 3) return true;
    this.lift = this.sway = 0;
    return false;
  }
}
