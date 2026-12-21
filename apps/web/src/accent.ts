// The accent that follows an agent's avatar: across the app (Settings → Appearance → Match the
// Skish's avatar), and in the New Skish window, which always matches the avatar being made.
// A palette glow uses the hand-tuned accent of its palette in styles.css. A solid color, or a
// custom glow's top-left color, becomes a deeper tone for light mode and a brighter one for
// dark mode, each readable under its text.

import { customGlowColors, isGlowColor, type AgentAvatar, type Palette } from "@skishes/protocol";
import type { CSSProperties } from "react";
import { fromHsl, luminance, paintFor, toHsl } from "./avatar/palette.ts";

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
  // A custom glow follows its top-left color, the one that its editor treats as the main color.
  const glow = customGlowColors(avatar.color);
  if (glow) return solidAccent(glow.top);
  const paint = paintFor(avatar.color);
  // Ink follows the theme, so Mono, the gray palette, matches it.
  if (paint.kind !== "solid" || !/^#[0-9a-f]{6}$/i.test(paint.fill)) return { palette: "mono" };
  return solidAccent(paint.fill);
}

/**
 * Props that give one element, and everything inside it, the accent of an avatar. An avatar
 * with no single color keeps the accent of the page. styles.css picks the tone for the theme.
 */
export function accentScope(avatar: AgentAvatar): { "data-palette"?: string; style?: CSSProperties } {
  const accent = avatarAccent(avatar);
  if (!accent) return {};
  if ("palette" in accent) return { "data-palette": accent.palette };
  return { "data-palette": "custom", style: { "--accent-light": accent.light, "--accent-dark": accent.dark } as CSSProperties };
}

/** A solid color's accent in each theme, keeping its hue and changing only its lightness. */
export function solidAccent(hex: string): { light: string; dark: string } {
  return { light: readableOn(hex, LIGHT_TEXT, -1), dark: readableOn(hex, DARK_TEXT, 1) };
}

/**
 * The accent of each palette, as in styles.css, for the tones that are used as text. A test
 * keeps the two lists equal.
 */
export const PALETTE_ACCENTS: Record<Palette, { light: string; dark: string }> = {
  bubblegum: { light: "#d81b74", dark: "#ff6eb4" },
  lagoon: { light: "#0b6fd0", dark: "#3cc8f5" },
  marigold: { light: "#b85a00", dark: "#ffb83d" },
  grape: { light: "#8a2be2", dark: "#c08aff" },
  lime: { light: "#23853a", dark: "#8fe04a" },
  aurora: { light: "#3d3fe0", dark: "#7d8cff" },
  mono: { light: "#5a5a56", dark: "#c4c4bf" },
};

/**
 * The backgrounds that a name is hardest to read on: the person's bubble on a phone, in each
 * theme. A name that is readable there is readable on the page and in every other bubble.
 */
export const MENTION_BACKGROUNDS = { light: "#e5e5ea", dark: "#262629" } as const;

/**
 * The color of an agent's name in running text, or null when its avatar is a picture. The
 * accent is made for white text or the page color, so a name on a gray bubble needs a little
 * more contrast than the accent has.
 */
export function mentionColors(avatar: AgentAvatar | undefined): { light: string; dark: string } | null {
  const accent = avatarAccent(avatar);
  return accent && textTones(accent, MENTION_BACKGROUNDS);
}

/** The backgrounds that a working agent's time is hardest to read on: the sidebar's selected row. */
export const ACTIVITY_BACKGROUNDS = { light: "#ddddda", dark: "#2a2a2a" } as const;

/**
 * The accent as small text that marks a working agent, `--activity` in styles.css. The plain
 * accent holds white text, but it is too faint as text on the gray of the sidebar.
 */
export function activityColors(accent: AvatarAccent): { light: string; dark: string } {
  return textTones(accent, ACTIVITY_BACKGROUNDS);
}

/**
 * Props that give one working mark, such as a row's time, the activity color of the agent that
 * is working instead of the page's. An avatar with no single color keeps the page's.
 */
export function activityScope(avatar: AgentAvatar | undefined): { className?: string; style?: CSSProperties } {
  const accent = avatarAccent(avatar);
  if (!accent) return {};
  const { light, dark } = activityColors(accent);
  return { className: "agent-activity", style: { "--activity-light": light, "--activity-dark": dark } as CSSProperties };
}

/** An accent's tones, deepened or brightened only as far as text on these backgrounds needs. */
function textTones(accent: AvatarAccent, backgrounds: { light: string; dark: string }): { light: string; dark: string } {
  const { light, dark } = "palette" in accent ? PALETTE_ACCENTS[accent.palette] : accent;
  return { light: readableOn(light, backgrounds.light, -1), dark: readableOn(dark, backgrounds.dark, 1) };
}

/** Gives one element the color of an agent's name. Without one, it keeps the color of links. */
export function mentionStyle(avatar: AgentAvatar | undefined): CSSProperties {
  const colors = mentionColors(avatar);
  return colors ? ({ "--mention-light": colors.light, "--mention-dark": colors.dark } as CSSProperties) : {};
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
