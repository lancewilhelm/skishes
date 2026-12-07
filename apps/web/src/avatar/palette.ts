import { AVATAR_GLOWS, AVATAR_SOLIDS, type AvatarColor, type AvatarPaletteColor } from "@staf/protocol";

/** How a color paints a bot: a flat fill, or a lit body with three drifting colors inside. */
export type Paint =
  | { kind: "solid"; fill: string; eye: string }
  | { kind: "glow"; glow: [string, string, string]; deep: string; eye: string };

const PAINTS: Record<AvatarPaletteColor, Paint> = {
  // Ink follows the theme: dark in light mode, light in dark mode.
  ink: { kind: "solid", fill: "var(--accent)", eye: "var(--accent-text)" },
  coral: { kind: "solid", fill: "#e8664a", eye: "#ffffff" },
  amber: { kind: "solid", fill: "#f2b33d", eye: "#2a1d05" },
  green: { kind: "solid", fill: "#3aa565", eye: "#ffffff" },
  blue: { kind: "solid", fill: "#3f7cf0", eye: "#ffffff" },
  violet: { kind: "solid", fill: "#8b5cf6", eye: "#ffffff" },
  aurora: { kind: "glow", glow: ["#6f9dff", "#b68cff", "#4fd1c0"], deep: "#2b2f6e", eye: "#ffffff" },
  sunset: { kind: "glow", glow: ["#ff8a5a", "#ff5f9a", "#ffd36b"], deep: "#6b1f4a", eye: "#ffffff" },
  lagoon: { kind: "glow", glow: ["#38cfa9", "#5ab8ff", "#b5f07a"], deep: "#0f4a55", eye: "#ffffff" },
  dusk: { kind: "glow", glow: ["#8b7bff", "#ff7ac6", "#5a6bff"], deep: "#241a52", eye: "#ffffff" },
  ember: { kind: "glow", glow: ["#ff6a3d", "#ffb347", "#e8364f"], deep: "#4a1208", eye: "#ffffff" },
  mono: { kind: "glow", glow: ["#9a9a98", "#e8e8e6", "#5c5c5a"], deep: "#1d1d1c", eye: "#ffffff" },
};

export const COLOR_LABELS: Record<AvatarPaletteColor, string> = {
  ink: "Ink",
  coral: "Coral",
  amber: "Amber",
  green: "Green",
  blue: "Blue",
  violet: "Violet",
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
  return { kind: "solid", fill: color, eye: inkOn(color) };
}

/** Dark ink on a light color, white on a dark one, so eyes and letters stay readable. */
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
