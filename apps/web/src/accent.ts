// The accent that follows an agent's avatar (Settings → Appearance → Match the Skish's avatar).
// A glow uses the hand-tuned accent of its palette in styles.css. A solid color becomes a
// deeper tone for light mode and a brighter one for dark mode, each readable under its text.

import { isGlowColor, type AgentAvatar, type Palette } from "@skishes/protocol";
import { fromHsl, paintFor, toHsl } from "./avatar/palette.ts";

export type AvatarAccent = { palette: Palette } | { light: string; dark: string };

/** The page colors that sit on the accent: white in light mode, and `--bg` in dark mode. */
const LIGHT_TEXT = "#ffffff";
const DARK_TEXT = "#101010";
/** The contrast that every accent keeps with its text, the same as the palettes. */
const MIN_CONTRAST = 4.5;

/** The accent for an avatar, or null when the avatar has no single color, such as a picture. */
export function avatarAccent(avatar: AgentAvatar | undefined): AvatarAccent | null {
  if (!avatar || avatar.kind === "image") return null;
  if (isGlowColor(avatar.color)) return { palette: avatar.color as Palette };
  const paint = paintFor(avatar.color);
  // Ink follows the theme, so Mono, the gray palette, matches it.
  if (paint.kind !== "solid" || !/^#[0-9a-f]{6}$/i.test(paint.fill)) return { palette: "mono" };
  return solidAccent(paint.fill);
}

/** A solid color's accent in each theme, keeping its hue and changing only its lightness. */
export function solidAccent(hex: string): { light: string; dark: string } {
  return { light: readableOn(hex, LIGHT_TEXT, -1), dark: readableOn(hex, DARK_TEXT, 1) };
}

/** Moves a color's lightness toward black (-1) or white (1) until it reaches the contrast. */
function readableOn(hex: string, text: string, direction: -1 | 1): string {
  const [h, s, l] = toHsl(hex);
  for (let step = 0; step <= 100; step++) {
    const lightness = Math.min(Math.max(l + direction * step * 0.01, 0), 1);
    const color = fromHsl(h, s, lightness);
    if (contrast(color, text) >= MIN_CONTRAST) return color;
  }
  return direction < 0 ? "#000000" : "#ffffff";
}

export function contrast(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)].sort((m, n) => n - m) as [number, number];
  return (x + 0.05) / (y + 0.05);
}

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
