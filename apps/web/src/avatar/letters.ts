// Letters avatars as SVG markup. Bubble draws the sticker capitals traced from the artist's
// sheet (letter-glyphs.ts) and paints them in the avatar's color. Plain draws the app font;
// its colored tile is the element's background, so it matches the swatches exactly.
// See docs/avatars.md.

import { LETTERS_LIMITS, type AvatarColor, type LettersAvatar } from "@skishes/protocol";
import { LETTER_GLYPHS } from "./letter-glyphs.ts";
import { paintFor, stickerTones } from "./palette.ts";

/** Every setting of a letters avatar, with the defaults filled in. */
export interface LettersLook {
  text: string;
  bubble: boolean;
  colors: [AvatarColor, AvatarColor];
  shine: boolean;
  shadow: boolean;
  border: number;
  rim: number;
  angle: number;
  spacing: number;
  rotate: number;
  firstOnTop: boolean;
  oneSticker: boolean;
  letters: { size: number; tilt: number; raise: number }[];
}

export function lettersLook(avatar: LettersAvatar): LettersLook {
  const L = LETTERS_LIMITS;
  const f = avatar.finish ?? {};
  const l = avatar.layout ?? {};
  const chars = Array.from(avatar.text);
  return {
    text: avatar.text,
    bubble: avatar.style === "bubble",
    colors: [avatar.color, avatar.color2 ?? avatar.color],
    shine: f.shine !== false,
    shadow: f.shadow !== false,
    border: f.border ?? L.border.default,
    rim: f.rim ?? L.rim.default,
    angle: f.angle ?? L.angle.default,
    spacing: l.spacing ?? L.spacing.default,
    rotate: l.rotate ?? L.rotate.default,
    firstOnTop: l.firstOnTop === true,
    oneSticker: l.oneSticker === true,
    letters: chars.map((_, i) => ({
      size: l.letters?.[i]?.size ?? L.size.default,
      tilt: l.letters?.[i]?.tilt ?? L.tilt.default,
      raise: l.letters?.[i]?.raise ?? L.raise.default,
    })),
  };
}

/** Below this size, the gloss and the rim's bands would be smaller than a pixel, so they are left out. */
const COMPACT = 36;
/** The shadow's offset, down and to the right, in letter units. */
const SHADOW_X = 1.4;
const SHADOW_Y = 2.6;
/** The font size and weight of a character that has no bubble glyph, such as an emoji. */
const FALLBACK_SIZE = 118;
const FALLBACK_WEIGHT = 800;

type Measure = (char: string, px: number, weight: number) => number;

let context: CanvasRenderingContext2D | null | undefined;
/** Measures text in the app font, or estimates it where there is no canvas, as in tests. */
const measureText: Measure = (char, px, weight) => {
  if (context === undefined) context = typeof document === "undefined" ? null : document.createElement("canvas").getContext("2d");
  if (!context) return px * 0.62;
  context.font = `${weight} ${px}px ${getComputedStyle(document.body).fontFamily}`;
  return context.measureText(char).width;
};

const round = (n: number) => +n.toFixed(2);
const escape = (text: string) =>
  text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/**
 * A traced outline's outer contours, without its counters, so the sticker fills them with
 * white as the sheet does. Potrace winds counters the other way round, so their signed area
 * has the opposite sign.
 */
export function outerContours(d: string): string {
  const parts = d.match(/M[^M]*/g) ?? [];
  const area = (part: string) => {
    const n = (part.match(/-?\d*\.?\d+/g) ?? []).map(Number);
    let sum = 0;
    for (let i = 0; i + 3 < n.length; i += 2) sum += n[i]! * n[i + 3]! - n[i + 2]! * n[i + 1]!;
    return sum;
  };
  const areas = parts.map(area);
  let largest = 0;
  areas.forEach((a, i) => {
    if (Math.abs(a) > Math.abs(areas[largest]!)) largest = i;
  });
  return parts.filter((_, i) => Math.sign(areas[i]!) === Math.sign(areas[largest]!)).join("");
}

const outers = new Map<string, string>();

interface Placed {
  char: string;
  id: string;
  /** The traced glyph, or null for a character drawn in the app font. */
  glyph: { d: string; outer: string; gloss: string } | null;
  box: [number, number, number, number];
  center: [number, number];
  tones: ReturnType<typeof stickerTones>;
  tweak: LettersLook["letters"][number];
  x: number;
  y: number;
}

/** The SVG for a letters avatar. `id` prefixes the ids of its gradients and clips. */
export function lettersSvg(avatar: LettersAvatar, size: number, id: string, measure: Measure = measureText): string {
  const look = lettersLook(avatar);
  return look.bubble ? bubbleSvg(look, size, id, measure) : plainSvg(look, size, measure);
}

function bubbleSvg(look: LettersLook, size: number, id: string, measure: Measure): string {
  const compact = size < COMPACT;
  const border = look.border;
  const pad = border + (look.shadow ? SHADOW_Y : 0) + 1;
  const placed: Placed[] = Array.from(look.text).map((char, i) => {
    const traced = LETTER_GLYPHS[char];
    let glyph: Placed["glyph"] = null;
    let box: Placed["box"];
    if (traced) {
      if (!outers.has(char)) outers.set(char, outerContours(traced.d));
      glyph = { d: traced.d, outer: outers.get(char)!, gloss: traced.g };
      box = [0, 0, traced.w, traced.h];
    } else {
      box = [0, 0, Math.max(64, measure(char, FALLBACK_SIZE, FALLBACK_WEIGHT)), 100];
    }
    // Letters turn and scale around the middle of the cap height, so Q's tail doesn't move it.
    return { char, id: `${id}-${i}`, glyph, box, center: [box[2] / 2, 50], tones: stickerTones(look.colors[i]!), tweak: look.letters[i]!, x: 0, y: 0 };
  });

  // The second letter sits after the first, a border's width apart when spacing is zero.
  placed.forEach((p, i) => {
    p.y = -p.tweak.raise;
    if (i === 0) return;
    const prev = placed[i - 1]!;
    p.x = prev.x + (prev.box[2] / 2) * (prev.tweak.size / 100) + (p.box[2] / 2) * (p.tweak.size / 100) + border + look.spacing;
  });

  // Fit the whole group in the square: each letter's padded box, turned and scaled, then the group's turn.
  const corners: [number, number][] = [];
  for (const p of placed) {
    const [x0, y0, x1, y1] = p.box;
    for (const [x, y] of [[x0 - pad, y0 - pad], [x1 + pad, y0 - pad], [x0 - pad, y1 + pad], [x1 + pad, y1 + pad]] as const) {
      const k = p.tweak.size / 100;
      const [tx, ty] = turn([(x - p.center[0]) * k, (y - p.center[1]) * k], 0, 0, p.tweak.tilt);
      corners.push([tx + p.x, ty + p.y]);
    }
  }
  let [minX, minY, maxX, maxY] = bounds(corners);
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  [minX, minY, maxX, maxY] = bounds(corners.map((c) => turn(c, cx, cy, look.rotate)));
  const side = Math.max(maxX - minX, maxY - minY) * 1.02;
  const vx = (minX + maxX) / 2 - side / 2;
  const vy = (minY + maxY) / 2 - side / 2;

  const place = (p: Placed) =>
    `translate(${round(p.x)} ${round(p.y)}) rotate(${p.tweak.tilt}) scale(${p.tweak.size / 100}) translate(${round(-p.center[0])} ${round(-p.center[1])})`;
  const options = { border, rim: look.rim, shadow: look.shadow, shine: look.shine, compact };
  // The later letter is drawn last, so it sits on top, unless the first is on top.
  const order = placed.length === 2 && look.firstOnTop ? [placed[1]!, placed[0]!] : placed;
  const group = (p: Placed, layers: string) => `<g transform="${place(p)}">${layers}</g>`;
  let body = "";
  if (look.oneSticker && placed.length === 2) {
    // One sticker: both letters' shadows and borders first, then both bodies over them.
    for (const layer of ["shadow", "edge", "sticker"] as const) for (const p of order) body += group(p, paintLayer(layer, p, options));
    for (const p of order) body += group(p, paintLayer("body", p, options));
  } else {
    for (const p of order) body += group(p, (["shadow", "edge", "sticker", "body"] as const).map((layer) => paintLayer(layer, p, options)).join(""));
  }
  const defs = placed.map((p) => definitions(p, look.angle)).join("");
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${round(vx)} ${round(vy)} ${round(side)} ${round(side)}" width="${size}" height="${size}" aria-hidden="true" focusable="false">` +
    `<defs>${defs}</defs><g transform="rotate(${look.rotate} ${round(cx)} ${round(cy)})">${body}</g></svg>`
  );
}

interface PaintOptions {
  border: number;
  rim: number;
  shadow: boolean;
  shine: boolean;
  compact: boolean;
}

/**
 * One layer of one letter, in the letter's own units. Only fills, strokes, and clips, with no
 * filters, so the edges stay crisp at every size.
 */
function paintLayer(layer: "shadow" | "edge" | "sticker" | "body", p: Placed, o: PaintOptions): string {
  const { shade } = p.tones;
  const gradient = `url(#${p.id}g)`;
  const shadowAt = `translate(${SHADOW_X} ${SHADOW_Y})`;
  if (!p.glyph) {
    // A character with no glyph keeps the app font, with the same border, shadow, and rim.
    const thickness = 4;
    const x = round((p.box[0] + p.box[2]) / 2);
    const text = (width: number, color: string) =>
      `<text x="${x}" y="52" text-anchor="middle" dominant-baseline="central" font-size="${FALLBACK_SIZE}" font-weight="${FALLBACK_WEIGHT}" stroke-width="${round(width)}" stroke-linejoin="round" style="fill:${color};stroke:${color}">${escape(p.char)}</text>`;
    if (layer === "shadow") return o.shadow ? `<g transform="${shadowAt}">${text(thickness + 2 * o.border, "var(--letters-shadow)")}</g>` : "";
    if (layer === "edge") return o.border ? text(thickness + 2 * o.border + 1.6, "var(--letters-edge)") : "";
    if (layer === "sticker") return o.border ? text(thickness + 2 * o.border, "#ffffff") : "";
    return text(thickness, shade) + `<g transform="translate(-0.6 -0.9)">${text(thickness * 0.4, gradient)}</g>`;
  }
  const outline = (color: string, width: number) =>
    `<path d="${p.glyph!.outer}" stroke-width="${round(width)}" stroke-linejoin="round" style="fill:${color};stroke:${color}"/>`;
  switch (layer) {
    case "shadow":
      return o.shadow ? `<g transform="${shadowAt}">${outline("var(--letters-shadow)", 2 * o.border)}</g>` : "";
    case "edge":
      // A faint line outside the border, so the white sticker shows on a light page.
      return o.border ? outline("var(--letters-edge)", 2 * o.border + 1.6) : "";
    case "sticker":
      return o.border ? outline("#ffffff", 2 * o.border) : "";
    case "body": {
      const d = p.glyph.d;
      // The rim: the shade shows along the bottom right where the body is nudged up and left,
      // and three thin bands darken in steps toward every edge.
      const r = (o.rim / 100) * 8;
      let paint = `<path d="${d}" style="fill:${gradient}"/>`;
      if (r > 0) {
        paint =
          `<path d="${d}" style="fill:${shade}"/>` +
          `<path d="${d}" transform="translate(${round(-0.3 * r)} ${round(-0.42 * r)})" style="fill:${gradient}"/>`;
        if (!o.compact) {
          paint += [2, 1.25, 0.6].map((k) => `<path d="${d}" fill="none" stroke-width="${round(k * r)}" opacity="0.2" style="stroke:${shade}"/>`).join("");
        }
      }
      const gloss = o.shine && !o.compact && p.glyph.gloss ? `<path d="${p.glyph.gloss}" fill="#ffffff" opacity="0.9"/>` : "";
      return `<g clip-path="url(#${p.id}c)">${paint}${gloss}</g>`;
    }
  }
}

/** A letter's gradient along the color direction, and the clip that keeps its rim and gloss inside. */
function definitions(p: Placed, angle: number): string {
  const [x0, y0, x1, y1] = p.box;
  const cx = (x0 + x1) / 2;
  const cy = (y0 + y1) / 2;
  const reach = Math.max(x1 - x0, y1 - y0) * 0.55;
  // A CSS gradient angle: 0 runs bottom to top, 90 left to right, 180 top to bottom.
  const t = (angle * Math.PI) / 180;
  const dx = Math.sin(t) * reach;
  const dy = -Math.cos(t) * reach;
  const stops = p.tones.stops
    .map((color, i, all) => `<stop offset="${round(i / (all.length - 1))}" style="stop-color:${color}"/>`)
    .join("");
  const gradient = `<linearGradient id="${p.id}g" gradientUnits="userSpaceOnUse" x1="${round(cx - dx)}" y1="${round(cy - dy)}" x2="${round(cx + dx)}" y2="${round(cy + dy)}">${stops}</linearGradient>`;
  return gradient + (p.glyph ? `<clipPath id="${p.id}c"><path d="${p.glyph.d}"/></clipPath>` : "");
}

/** Plain letters: the app font, in the color that reads on the tile behind it. */
function plainSvg(look: LettersLook, size: number, measure: Measure): string {
  const chars = Array.from(look.text);
  const ink = paintFor(look.colors[0]).letterColor;
  const fontSize = chars.length > 1 ? 38 : 46;
  const items = chars.map((char, i) => ({ char, tweak: look.letters[i]!, advance: measure(char, fontSize, 650), x: 0 }));
  items.forEach((item, i) => {
    if (i === 0) return;
    const prev = items[i - 1]!;
    item.x = prev.x + (prev.advance * prev.tweak.size) / 200 + (item.advance * item.tweak.size) / 200 + (look.spacing * fontSize) / 150;
  });
  const offset = 50 - items[items.length - 1]!.x / 2;
  const order = items.length === 2 && look.firstOnTop ? [items[1]!, items[0]!] : items;
  // When the letters overlap, the one on top gets an outline in the tile's color.
  const outline = paintFor(look.colors[0]);
  const outlineColor = outline.kind === "solid" ? outline.fill : outline.glow[0];
  const text = order
    .map((item, i) => {
      const onTop = items.length === 2 && i === 1;
      return (
        `<g transform="translate(${round(offset + item.x)} ${round(50 - (item.tweak.raise * fontSize) / 150)}) rotate(${item.tweak.tilt}) scale(${item.tweak.size / 100})">` +
        `<text text-anchor="middle" dominant-baseline="central" font-size="${fontSize}" font-weight="650" stroke-width="${onTop ? 3 : 0}" stroke-linejoin="round" style="fill:${ink};stroke:${outlineColor};paint-order:stroke">${escape(item.char)}</text></g>`
      );
    })
    .join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width="${size}" height="${size}" aria-hidden="true" focusable="false"><g transform="rotate(${look.rotate} 50 50)">${text}</g></svg>`;
}

function turn([x, y]: [number, number], cx: number, cy: number, degrees: number): [number, number] {
  const a = (degrees * Math.PI) / 180;
  const c = Math.cos(a);
  const s = Math.sin(a);
  return [cx + (x - cx) * c - (y - cy) * s, cy + (x - cx) * s + (y - cy) * c];
}

function bounds(points: [number, number][]): [number, number, number, number] {
  let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of points) {
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  return [minX, minY, maxX, maxY];
}
