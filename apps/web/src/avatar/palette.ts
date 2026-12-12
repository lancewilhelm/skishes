import { customGlowColors, PALETTES, type AvatarColor, type AvatarPaletteColor, type Palette } from "@skishes/protocol";
import { PALETTE_COLORS, PALETTE_LABELS } from "../brand.ts";

/** How a color paints a bot: a flat fill, or a lit body with three drifting colors inside. */
type Paint =
  | { kind: "solid"; fill: string; letterColor: string }
  | { kind: "glow"; glow: [string, string, string]; deep: string; letterColor: string };

/**
 * A glow made from a shared palette, so an avatar matches the app icon of the same name.
 * The bubble style draws its face from the top-left color to the bottom-right one, through
 * their middle. The deep tone, for the eyes and shading, is a dark version of the shade.
 */
function paletteGlow(palette: Palette): Paint {
  const { a, b, shade } = PALETTE_COLORS[palette];
  return glowPaint(a, b, shade);
}

/**
 * A glow from its top-left and bottom-right colors. The middle color defaults to their mix,
 * and the shade, which the eyes and shading darken, defaults to a deeper version of the top left.
 */
function glowPaint(top: string, bottom: string, shade?: string, middle = mix(top, bottom, 0.5)): Paint {
  const [h, s, l] = toHsl(top);
  const deep = mix(shade ?? fromHsl(h, Math.min(1, s * 1.05), l * 0.72), "#000000", 0.55);
  return { kind: "glow", glow: [middle, bottom, top], deep, letterColor: inkOn(middle) };
}

const PAINTS: Record<AvatarPaletteColor, Paint> = {
  // Ink follows the theme: dark in light mode, light in dark mode.
  ink: { kind: "solid", fill: "var(--text)", letterColor: "var(--bg)" },
  coral: { kind: "solid", fill: "#e8664a", letterColor: "#ffffff" },
  amber: { kind: "solid", fill: "#f2b33d", letterColor: "#2a1d05" },
  green: { kind: "solid", fill: "#3aa565", letterColor: "#ffffff" },
  mint: { kind: "solid", fill: "#63d9b4", letterColor: "#1b1b1a" },
  blue: { kind: "solid", fill: "#3f7cf0", letterColor: "#ffffff" },
  violet: { kind: "solid", fill: "#8b5cf6", letterColor: "#ffffff" },
  rose: { kind: "solid", fill: "#ce3b79", letterColor: "#ffffff" },
  ...(Object.fromEntries(PALETTES.map((palette) => [palette, paletteGlow(palette)])) as Record<Palette, Paint>),
};

const COLOR_LABELS: Record<AvatarPaletteColor, string> = {
  ink: "Ink",
  coral: "Coral",
  amber: "Amber",
  green: "Green",
  mint: "Mint",
  blue: "Blue",
  violet: "Violet",
  rose: "Rose",
  ...(Object.fromEntries(PALETTES.map((palette) => [palette, `${PALETTE_LABELS[palette]} glow`])) as Record<Palette, string>),
};


export function paintFor(color: AvatarColor): Paint {
  if (color in PAINTS) return PAINTS[color as AvatarPaletteColor];
  const custom = customGlowColors(color);
  if (custom) return glowPaint(custom.top, custom.bottom, undefined, custom.middle);
  return { kind: "solid", fill: color, letterColor: inkOn(color) };
}

/** Dark ink on a light color, white on a dark one, so letters stay readable. */
function inkOn(hex: string): string {
  if (!/^#[0-9a-f]{6}$/i.test(hex)) return "#ffffff";
  return luminance(hex) > 0.4 ? "#1b1b1a" : "#ffffff";
}

/** The relative luminance of a hex color, from 0 for black to 1 for white. */
export function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** A CSS background for a swatch or a letters avatar. */
export function colorBackground(color: AvatarColor): string {
  const paint = paintFor(color);
  if (paint.kind === "solid") return paint.fill;
  return `radial-gradient(circle at 36% 30%, rgba(255,255,255,.55), ${paint.glow[0]} 35%, ${paint.glow[1]} 62%, ${paint.deep})`;
}

export function colorLabel(color: AvatarColor): string {
  if (color in COLOR_LABELS) return COLOR_LABELS[color as AvatarPaletteColor];
  return customGlowColors(color) ? "Custom glow" : `Custom ${color}`;
}

/** The colors of a bubble-style bot: a lit body, its shaded edge, a pale rim, and dark eyes. */
interface BubbleTones {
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

export function toHsl(hex: string): [number, number, number] {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as [number, number, number];
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2, d = max - min;
  if (!d) return [0, 0, l];
  const s = d / (1 - Math.abs(2 * l - 1));
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [(h * 60 + 360) % 360, s, l];
}

export function fromHsl(h: number, s: number, l: number): string {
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

/** A gummy keeps the palette's middle color, with a lighter top and a cool translucent rim. */
export function gummyTones(color: AvatarColor): BubbleTones {
  const tones = bubbleTones(color);
  const [top, middle] = tones.face;
  const paint = paintFor(color);
  const rim = mix(middle, "#ffffff", 0.55);
  if (paint.kind === "glow" || color === "ink") return { ...tones, rim };
  const [h, s, l] = toHsl(middle);
  const saturation = Math.min(1, s * 1.65);
  const hue = color === "mint" ? 175 : h;
  const lightness = Math.max(0.35, Math.min(0.7, l));
  return {
    ...tones,
    face: [top, fromHsl(hue, saturation, lightness), fromHsl((hue + 14) % 360, saturation, lightness * 0.77)],
    rim: fromHsl((hue + 340) % 360, saturation, 0.77),
    eye: fromHsl(h, s, 0.12),
  };
}
