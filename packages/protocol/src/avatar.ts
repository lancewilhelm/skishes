import { LEGACY_GLOWS, PALETTES } from "./palette.ts";

/**
 * How an agent looks in the app: an animated bot (the default), one or two letters, or a
 * picture. See docs/avatars.md.
 */

/** Body shapes for bot avatars. */
export const AVATAR_SHAPES = ["block", "coin", "capsule", "tower", "sphere", "egg", "drop", "triangle", "clover", "spark"] as const;
export type AvatarShape = (typeof AVATAR_SHAPES)[number];

/**
 * Solid colors, then glows, which light the body and drift color inside it. The glows are
 * the shared palettes, so each one matches the app icon and accent of the same name.
 */
export const AVATAR_SOLIDS = ["ink", "coral", "amber", "green", "mint", "blue", "violet", "rose"] as const;
export const AVATAR_GLOWS = PALETTES;
export type AvatarPaletteColor = (typeof AVATAR_SOLIDS)[number] | (typeof AVATAR_GLOWS)[number];

/**
 * A palette color by name, a custom solid color as `#rrggbb`, or a custom glow as
 * `glow:#rrggbb:#rrggbb`. A glow lists its top-left color, then its bottom-right one. A third
 * color in the middle, as `glow:#top:#middle:#bottom`, replaces the mix of the other two.
 */
export type AvatarColor = AvatarPaletteColor | `#${string}` | CustomGlow;
export type CustomGlow = `glow:${string}`;

/** How a bot is drawn. Flat is the default. */
export const AVATAR_STYLES = ["flat", "gummy"] as const;
export type AvatarStyle = (typeof AVATAR_STYLES)[number];

export type AgentAvatar =
  /**
   * `mouth` adds a smile below the eyes. It is left out when false. `style` is left out
   * for the flat style.
   */
  | { kind: "bot"; shape: AvatarShape; color: AvatarColor; mouth?: true; style?: Exclude<AvatarStyle, "flat"> }
  | { kind: "letters"; text: string; color: AvatarColor }
  /** `version` changes with each upload, so the picture's URL changes with it. */
  | { kind: "image"; version: number };

export const AVATAR_LETTERS_MAX = 2;
/** The largest picture that the host stores, after the web app shrinks it. */
export const AVATAR_IMAGE_MAX_BYTES = 512 * 1024;

const HEX = /^#[0-9a-f]{6}$/;
const CUSTOM_GLOW = /^glow(:#[0-9a-f]{6}){2,3}$/;
const PALETTE = new Set<string>([...AVATAR_SOLIDS, ...AVATAR_GLOWS]);

export function isAvatarColor(value: unknown): value is AvatarColor {
  return typeof value === "string" && (PALETTE.has(value) || HEX.test(value) || CUSTOM_GLOW.test(value));
}

/** A custom glow from its colors: top left, bottom right, and an optional middle. */
export function customGlow(top: string, bottom: string, middle?: string): CustomGlow {
  return `glow:${[top, ...(middle ? [middle] : []), bottom].map((hex) => hex.toLowerCase()).join(":")}`;
}

/** The colors of a custom glow, or null when the color is not one. */
export function customGlowColors(color: AvatarColor): { top: string; bottom: string; middle?: string } | null {
  if (!CUSTOM_GLOW.test(color)) return null;
  const hexes = color.split(":").slice(1);
  const top = hexes[0]!, bottom = hexes[hexes.length - 1]!;
  return hexes.length === 3 ? { top, bottom, middle: hexes[1]! } : { top, bottom };
}

/** Reads a saved color, mapping a glow that an older build offered to the palette that replaced it. */
export function readAvatarColor(value: unknown): AvatarColor | null {
  if (isAvatarColor(value)) return value;
  return typeof value === "string" && Object.hasOwn(LEGACY_GLOWS, value) ? LEGACY_GLOWS[value]! : null;
}

/** Whether a color is one of the palette glows. A custom glow is not one. */
export function isGlowColor(color: AvatarColor): boolean {
  return (AVATAR_GLOWS as readonly string[]).includes(color);
}

/** Reads an avatar from JSON. Returns null when the value is not a valid avatar. */
export function parseAvatar(value: unknown): AgentAvatar | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  switch (v.kind) {
    case "bot": {
      const color = readAvatarColor(v.color);
      if (!(AVATAR_SHAPES as readonly unknown[]).includes(v.shape) || !color) return null;
      if (v.mouth !== undefined && typeof v.mouth !== "boolean") return null;
      // Older profiles stored the glossy style as Bubble.
      const style = v.style === "bubble" ? "gummy" : v.style;
      if (style !== undefined && !(AVATAR_STYLES as readonly unknown[]).includes(style)) return null;
      return {
        kind: "bot",
        shape: v.shape as AvatarShape,
        color,
        ...(v.mouth ? { mouth: true as const } : {}),
        ...(style === "gummy" ? { style: "gummy" as const } : {}),
      };
    }
    case "letters": {
      const color = readAvatarColor(v.color);
      if (typeof v.text !== "string" || !color) return null;
      const text = cleanLetters(v.text);
      if (!text || text !== v.text) return null;
      return { kind: "letters", text, color };
    }
    case "image":
      if (typeof v.version !== "number" || !Number.isSafeInteger(v.version) || v.version < 0) return null;
      return { kind: "image", version: v.version };
    default:
      return null;
  }
}

/** Trims letters to at most two visible characters, so emoji and accented letters count as one. */
export function cleanLetters(text: string): string {
  const chars = Array.from(text.replace(/\s+/g, ""));
  return chars.slice(0, AVATAR_LETTERS_MAX).join("");
}

/** The first letter of each of the first two words, such as "MP" for "Morning paper". */
export function defaultLetters(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const letters = words.slice(0, 2).map((word) => Array.from(word)[0] ?? "").join("");
  return (letters || "S").toLocaleUpperCase();
}

/**
 * Picks a bot for a new agent. It prefers a shape and a color that the person's other
 * agents use least, so that each agent looks different, and picks at random among the best.
 */
export function randomAvatar(taken: readonly AgentAvatar[], random: () => number = Math.random): AgentAvatar {
  const shapeUses = new Map<string, number>();
  const colorUses = new Map<string, number>();
  const combos = new Set<string>();
  for (const avatar of taken) {
    if (avatar.kind !== "bot") continue;
    shapeUses.set(avatar.shape, (shapeUses.get(avatar.shape) ?? 0) + 1);
    colorUses.set(avatar.color, (colorUses.get(avatar.color) ?? 0) + 1);
    combos.add(`${avatar.shape}:${avatar.color}`);
  }
  const colors: AvatarPaletteColor[] = [...AVATAR_SOLIDS, ...AVATAR_GLOWS];
  let best: { shape: AvatarShape; color: AvatarPaletteColor }[] = [];
  let bestScore = Infinity;
  for (const shape of AVATAR_SHAPES) {
    for (const color of colors) {
      const score =
        (combos.has(`${shape}:${color}`) ? 1000 : 0) + (shapeUses.get(shape) ?? 0) + (colorUses.get(color) ?? 0);
      if (score < bestScore) {
        bestScore = score;
        best = [];
      }
      if (score === bestScore) best.push({ shape, color });
    }
  }
  const pick = best[Math.min(best.length - 1, Math.floor(random() * best.length))]!;
  return { kind: "bot", ...pick };
}

/**
 * A stable bot for an agent whose settings have no avatar, such as one made by hand. The
 * host assigns a real one at startup, so this only covers the gap.
 */
export function seededAvatar(seed: string): AgentAvatar {
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i++) hash = Math.imul(hash ^ seed.charCodeAt(i), 16777619) >>> 0;
  const colors = [...AVATAR_SOLIDS, ...AVATAR_GLOWS];
  return {
    kind: "bot",
    shape: AVATAR_SHAPES[hash % AVATAR_SHAPES.length]!,
    color: colors[Math.floor(hash / AVATAR_SHAPES.length) % colors.length]!,
  };
}
