import { AVATAR_GLOWS, AVATAR_SOLIDS, type AvatarColor, type AvatarPaletteColor } from "@staf/protocol";

/** How a color paints a bot: a flat fill, or a lit body with three drifting colors inside. */
export type Paint =
  | { kind: "solid"; fill: string; letterColor: string }
  | { kind: "glow"; glow: [string, string, string]; deep: string; letterColor: string };

const PAINTS: Record<AvatarPaletteColor, Paint> = {
  // Ink follows the theme: dark in light mode, light in dark mode.
  ink: { kind: "solid", fill: "var(--accent)", letterColor: "var(--accent-text)" },
  coral: { kind: "solid", fill: "#e8664a", letterColor: "#ffffff" },
  amber: { kind: "solid", fill: "#f2b33d", letterColor: "#2a1d05" },
  green: { kind: "solid", fill: "#3aa565", letterColor: "#ffffff" },
  mint: { kind: "solid", fill: "#63d9b4", letterColor: "#1b1b1a" },
  blue: { kind: "solid", fill: "#3f7cf0", letterColor: "#ffffff" },
  violet: { kind: "solid", fill: "#8b5cf6", letterColor: "#ffffff" },
  rose: { kind: "solid", fill: "#ce3b79", letterColor: "#ffffff" },
  aurora: { kind: "glow", glow: ["#6f9dff", "#b68cff", "#4fd1c0"], deep: "#2b2f6e", letterColor: "#ffffff" },
  sunset: { kind: "glow", glow: ["#ff8a5a", "#ff5f9a", "#ffd36b"], deep: "#6b1f4a", letterColor: "#ffffff" },
  lagoon: { kind: "glow", glow: ["#38cfa9", "#5ab8ff", "#b5f07a"], deep: "#0f4a55", letterColor: "#ffffff" },
  dusk: { kind: "glow", glow: ["#8b7bff", "#ff7ac6", "#5a6bff"], deep: "#241a52", letterColor: "#ffffff" },
  ember: { kind: "glow", glow: ["#ff6a3d", "#ffb347", "#e8364f"], deep: "#4a1208", letterColor: "#ffffff" },
  mono: { kind: "glow", glow: ["#9a9a98", "#e8e8e6", "#5c5c5a"], deep: "#1d1d1c", letterColor: "#ffffff" },
};

export const COLOR_LABELS: Record<AvatarPaletteColor, string> = {
  ink: "Ink",
  coral: "Coral",
  amber: "Amber",
  green: "Green",
  mint: "Mint",
  blue: "Blue",
  violet: "Violet",
  rose: "Rose",
  aurora: "Aurora glow",
  sunset: "Sunset glow",
  lagoon: "Lagoon glow",
  dusk: "Dusk glow",
  ember: "Ember glow",
  mono: "Mono glow",
};

export const SOLID_COLORS = AVATAR_SOLIDS;
export const GLOW_COLORS = AVATAR_GLOWS;

export function paintFor(color: AvatarColor): Paint {
  if (color in PAINTS) return PAINTS[color as AvatarPaletteColor];
  return { kind: "solid", fill: color, letterColor: inkOn(color) };
}

/** Dark ink on a light color, white on a dark one, so letters stay readable. */
export function inkOn(hex: string): string {
  const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!match) return "#ffffff";
  const [r, g, b] = match.slice(1).map((part) => {
    const c = parseInt(part, 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return luminance > 0.4 ? "#1b1b1a" : "#ffffff";
}

/** A CSS background for a swatch or a letters avatar. */
export function colorBackground(color: AvatarColor): string {
  const paint = paintFor(color);
  if (paint.kind === "solid") return paint.fill;
  return `radial-gradient(circle at 36% 30%, rgba(255,255,255,.55), ${paint.glow[0]} 35%, ${paint.glow[1]} 62%, ${paint.deep})`;
}

export function colorLabel(color: AvatarColor): string {
  return color in COLOR_LABELS ? COLOR_LABELS[color as AvatarPaletteColor] : `Custom ${color}`;
}

/** The colors of a bubble-style bot: a lit body, its shaded edge, a pale rim, and dark eyes. */
export interface BubbleTones {
  /** The lit face's gradient, from the top left to the bottom right. */
  face: [string, string, string];
  /** The rounded edge's gradient: lighter than the face above, darker below. */
  edge: [string, string, string];
  rim: string;
  eye: string;
}

/** Mixes two CSS colors. Hex colors mix here; anything else, such as a theme variable, mixes in the browser. */
function mix(a: string, b: string, amount: number): string {
  const parse = (hex: string) => /^#[0-9a-f]{6}$/i.test(hex) && [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const x = parse(a), y = parse(b);
  if (!x || !y) return `color-mix(in srgb, ${a} ${Math.round((1 - amount) * 100)}%, ${b})`;
  return `#${x.map((v, i) => Math.round(v + (y[i]! - v) * amount).toString(16).padStart(2, "0")).join("")}`;
}

function toHsl(hex: string): [number, number, number] {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as [number, number, number];
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2, d = max - min;
  if (!d) return [0, 0, l];
  const s = d / (1 - Math.abs(2 * l - 1));
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [(h * 60 + 360) % 360, s, l];
}

function fromHsl(h: number, s: number, l: number): string {
  const c = (1 - Math.abs(2 * l - 1)) * s, x = c * (1 - Math.abs(((h / 60) % 2) - 1)), m = l - c / 2;
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return `#${[r, g, b].map((v) => Math.round((v + m) * 255).toString(16).padStart(2, "0")).join("")}`;
}

/**
 * The bubble style's tones for a color. A solid color's light tone leans toward yellow or
 * cyan and its deep tone leans the other way, so the body shifts hue from top to bottom. A
 * glow uses its own three colors.
 */
export function bubbleTones(color: AvatarColor): BubbleTones {
  const paint = paintFor(color);
  let face: [string, string, string];
  let eye: string;
  if (paint.kind === "glow") {
    face = [paint.glow[2], paint.glow[0], paint.glow[1]];
    eye = paint.deep;
  } else if (/^#[0-9a-f]{6}$/i.test(paint.fill)) {
    const [h, s, l] = toHsl(paint.fill);
    const lean = h >= 60 && h < 240 ? 1 : -1;
    face = [
      fromHsl((h - 16 * lean + 360) % 360, s, l + (1 - l) * 0.45),
      paint.fill,
      fromHsl((h + 16 * lean + 360) % 360, s, l * 0.86),
    ];
    eye = fromHsl(h, s * 0.85, Math.min(l * 0.36, 0.22));
  } else {
    // Ink follows the theme. Pull it toward gray, so the white highlight shows in dark mode too.
    const base = mix(paint.fill, "#7c7c80", 0.4);
    face = [mix(base, "#ffffff", 0.3), base, mix(base, "#000000", 0.2)];
    eye = mix(base, "#000000", 0.7);
  }
  return {
    face,
    edge: [mix(face[0], "#ffffff", 0.35), mix(face[1], face[2], 0.45), mix(face[2], "#000000", 0.3)],
    rim: mix(face[0], "#ffffff", 0.45),
    eye,
  };
}
