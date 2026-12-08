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
