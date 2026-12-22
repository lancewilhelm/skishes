import { LEGACY_GLOWS, PALETTES } from "./palette.ts";

/**
 * How an agent looks in the app: an animated bot (the default), a Little Skish, one or two
 * letters, or a picture. See docs/avatars.md.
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

/**
 * What a bot can wear: at most one piece in each place, so a hat, glasses, a mustache, and a
 * bow tie go together.
 */
export const WEAR_ITEMS = {
  head: ["top-hat", "party-hat", "beanie", "crown", "sprout", "antenna", "headphones"],
  eyes: ["monocle", "glasses"],
  face: ["mustache"],
  neck: ["bow-tie", "scarf"],
} as const;
export type WearPlace = keyof typeof WEAR_ITEMS;
export const WEAR_PLACES = Object.keys(WEAR_ITEMS) as WearPlace[];
export type WearItem = (typeof WEAR_ITEMS)[WearPlace][number];

/** One piece. Without a color, it matches the body, or is cut out of it like the eyes. */
export interface WornPiece<P extends WearPlace = WearPlace> {
  item: (typeof WEAR_ITEMS)[P][number];
  color?: AvatarColor;
}
export type AvatarWear = { [P in WearPlace]?: WornPiece<P> };

/**
 * Little Skishes: a flat body in one color with two small eyes. The first shape and the
 * first face are the defaults.
 */
export const LITTLE_SHAPES = ["squircle", "circle", "puddle", "pill", "mochi"] as const;
export type LittleShape = (typeof LITTLE_SHAPES)[number];
export const LITTLE_FACES = ["pills", "dots", "wide", "smile", "cheeks"] as const;
export type LittleFace = (typeof LITTLE_FACES)[number];

/** A Little Skish. `shape` and `face` are left out at their defaults, so equal avatars compare equal. */
export interface LittleAvatar {
  kind: "little";
  color: AvatarColor;
  shape?: Exclude<LittleShape, "squircle">;
  face?: Exclude<LittleFace, "pills">;
}

export type AgentAvatar =
  /**
   * `mouth` adds a smile below the eyes. It is left out when false. `style` is left out
   * for the flat style, and `wear` when the bot wears nothing.
   */
  | { kind: "bot"; shape: AvatarShape; color: AvatarColor; mouth?: true; style?: Exclude<AvatarStyle, "flat">; wear?: AvatarWear }
  | LittleAvatar
  | LettersAvatar
  /** `version` changes with each upload, so the picture's URL changes with it. */
  | { kind: "image"; version: number };

/**
 * How letters are drawn. Plain, the default, is the app font on a color. Bubble draws the
 * glossy sticker capitals from scripts/letters/sheet.webp in the avatar's color.
 */
export const LETTERS_STYLES = ["plain", "bubble"] as const;

/**
 * One or two characters. Every field after `color` is optional and left out at its default,
 * so equal avatars compare equal. `color2`, `finish`, and `oneSticker` apply only to Bubble.
 */
export interface LettersAvatar {
  kind: "letters";
  text: string;
  color: AvatarColor;
  style?: "bubble";
  /** The second letter's color, when it differs from the first. */
  color2?: AvatarColor;
  finish?: LettersFinish;
  layout?: LettersLayout;
}

/** How bubble letters are painted. */
export interface LettersFinish {
  /** False turns off the white gloss. */
  shine?: false;
  /** False turns off the shadow under the sticker. */
  shadow?: false;
  /** The white border's width, in units where the cap height is 100. */
  border?: number;
  /** How strongly the darker rim shows inside each edge, from 0 to 100. */
  rim?: number;
  /** Where the color runs, as a CSS gradient angle: 180 is top to bottom. */
  angle?: number;
}

/** How the letters sit together. Lengths are in units where the cap height is 100. */
export interface LettersLayout {
  /** The gap between two letters. Below zero, they overlap. */
  spacing?: number;
  /** Turns the whole group, in degrees. */
  rotate?: number;
  /** Draws the first letter over the second, instead of the second over the first. */
  firstOnTop?: true;
  /** Joins two bubble letters into one sticker, instead of two stacked stickers. */
  oneSticker?: true;
  /** Each letter's own changes, in order. An empty object keeps a letter as it is. */
  letters?: LetterTweak[];
}

export interface LetterTweak {
  /** The letter's size, in percent. */
  size?: number;
  /** Turns the letter, in degrees. */
  tilt?: number;
  /** Moves the letter up, or down below zero. */
  raise?: number;
}

/** The range, the default, and the rounding step of each number in `finish` and `layout`. */
export const LETTERS_LIMITS = {
  border: { min: 0, max: 12, step: 0.5, default: 6.5 },
  rim: { min: 0, max: 100, step: 1, default: 60 },
  angle: { min: 0, max: 359, step: 1, default: 150 },
  spacing: { min: -60, max: 40, step: 1, default: 0 },
  rotate: { min: -45, max: 45, step: 1, default: 0 },
  size: { min: 60, max: 150, step: 1, default: 100 },
  tilt: { min: -45, max: 45, step: 1, default: 0 },
  raise: { min: -40, max: 40, step: 1, default: 0 },
} as const;
export type LettersLimit = keyof typeof LETTERS_LIMITS;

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
      const wear = parseWear(v.wear);
      if (!wear) return null;
      return {
        kind: "bot",
        shape: v.shape as AvatarShape,
        color,
        ...(v.mouth ? { mouth: true as const } : {}),
        ...(style === "gummy" ? { style: "gummy" as const } : {}),
        ...(Object.keys(wear).length ? { wear } : {}),
      };
    }
    case "little":
      return parseLittle(v);
    case "letters":
      return parseLetters(v);
    case "image":
      if (typeof v.version !== "number" || !Number.isSafeInteger(v.version) || v.version < 0) return null;
      return { kind: "image", version: v.version };
    default:
      return null;
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Reads what a bot wears, with the places in a fixed order, so equal avatars compare equal.
 * Returns null when a place, a piece, or a color is not valid.
 */
function parseWear(value: unknown): AvatarWear | null {
  if (value === undefined) return {};
  if (!isRecord(value) || Object.keys(value).some((key) => !Object.hasOwn(WEAR_ITEMS, key))) return null;
  const wear: Partial<Record<WearPlace, WornPiece>> = {};
  for (const place of WEAR_PLACES) {
    const piece = value[place];
    if (piece === undefined) continue;
    if (!isRecord(piece) || !(WEAR_ITEMS[place] as readonly unknown[]).includes(piece.item)) return null;
    const color = piece.color === undefined ? undefined : readAvatarColor(piece.color);
    if (color === null) return null;
    wear[place] = { item: piece.item as WearItem, ...(color ? { color } : {}) };
  }
  return wear as AvatarWear;
}

/**
 * Reads a number in `finish` or `layout`: clamped to its range and rounded to its step.
 * Returns undefined when it is missing or at its default, and null when it is not a number.
 */
function readLimit(value: unknown, key: LettersLimit): number | undefined | null {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  const { min, max, step, default: fallback } = LETTERS_LIMITS[key];
  // An angle turns all the way around, so 360 is 0 and -30 is 330.
  const turned = key === "angle" ? ((value % 360) + 360) % 360 : value;
  const number = Math.min(max, Math.max(min, Math.round(turned / step) * step));
  return number === fallback ? undefined : number;
}

/** Sets each number that is not undefined. Returns false when one of them is invalid. */
function readLimits<K extends LettersLimit>(source: Record<string, unknown>, keys: readonly K[], into: Partial<Record<K, number>>): boolean {
  for (const key of keys) {
    const number = readLimit(source[key], key);
    if (number === null) return false;
    if (number !== undefined) into[key] = number;
  }
  return true;
}

function parseLittle(v: Record<string, unknown>): LittleAvatar | null {
  const color = readAvatarColor(v.color);
  if (!color) return null;
  if (v.shape !== undefined && !(LITTLE_SHAPES as readonly unknown[]).includes(v.shape)) return null;
  if (v.face !== undefined && !(LITTLE_FACES as readonly unknown[]).includes(v.face)) return null;
  const avatar: LittleAvatar = { kind: "little", color };
  if (v.shape !== undefined && v.shape !== "squircle") avatar.shape = v.shape as Exclude<LittleShape, "squircle">;
  if (v.face !== undefined && v.face !== "pills") avatar.face = v.face as Exclude<LittleFace, "pills">;
  return avatar;
}

/** A Little Skish with the given shape and face, leaving out the defaults. */
export function littleAvatar(color: AvatarColor, shape: LittleShape = "squircle", face: LittleFace = "pills"): LittleAvatar {
  return {
    kind: "little",
    color,
    ...(shape !== "squircle" ? { shape } : {}),
    ...(face !== "pills" ? { face } : {}),
  };
}

function parseLetters(v: Record<string, unknown>): LettersAvatar | null {
  const color = readAvatarColor(v.color);
  if (typeof v.text !== "string" || !color) return null;
  const cleaned = cleanLetters(v.text);
  if (!cleaned || cleaned !== v.text) return null;
  if (v.style !== undefined && !(LETTERS_STYLES as readonly unknown[]).includes(v.style)) return null;
  const bubble = v.style === "bubble";
  const text = bubble ? capitalLetters(cleaned) : cleaned;
  const two = Array.from(text).length === 2;
  const avatar: LettersAvatar = { kind: "letters", text, color };
  if (bubble) avatar.style = "bubble";

  if (v.color2 !== undefined) {
    const color2 = readAvatarColor(v.color2);
    if (!color2) return null;
    if (bubble && two && color2 !== color) avatar.color2 = color2;
  }

  if (v.finish !== undefined) {
    if (!isRecord(v.finish)) return null;
    const f = v.finish;
    if ((f.shine !== undefined && typeof f.shine !== "boolean") || (f.shadow !== undefined && typeof f.shadow !== "boolean")) return null;
    const finish: LettersFinish = {};
    if (f.shine === false) finish.shine = false;
    if (f.shadow === false) finish.shadow = false;
    if (!readLimits(f, ["border", "rim", "angle"], finish)) return null;
    if (bubble && Object.keys(finish).length) avatar.finish = finish;
  }

  if (v.layout !== undefined) {
    if (!isRecord(v.layout)) return null;
    const l = v.layout;
    if ((l.firstOnTop !== undefined && typeof l.firstOnTop !== "boolean") || (l.oneSticker !== undefined && typeof l.oneSticker !== "boolean")) return null;
    const layout: LettersLayout = {};
    const numbers: { spacing?: number; rotate?: number } = {};
    if (!readLimits(l, ["spacing", "rotate"], numbers)) return null;
    if (two && numbers.spacing !== undefined) layout.spacing = numbers.spacing;
    if (numbers.rotate !== undefined) layout.rotate = numbers.rotate;
    if (two && l.firstOnTop === true) layout.firstOnTop = true;
    if (two && bubble && l.oneSticker === true) layout.oneSticker = true;
    if (l.letters !== undefined) {
      if (!Array.isArray(l.letters) || l.letters.length > AVATAR_LETTERS_MAX) return null;
      const tweaks: LetterTweak[] = [];
      for (const entry of l.letters) {
        if (!isRecord(entry)) return null;
        const tweak: LetterTweak = {};
        if (!readLimits(entry, ["size", "tilt", "raise"], tweak)) return null;
        tweaks.push(tweak);
      }
      // Keep a tweak for each letter that the text has, and drop empty ones at the end.
      const kept = tweaks.slice(0, Array.from(text).length);
      while (kept.length && Object.keys(kept[kept.length - 1]!).length === 0) kept.pop();
      if (kept.length) layout.letters = kept;
    }
    if (Object.keys(layout).length) avatar.layout = layout;
  }
  return avatar;
}

/**
 * Bubble letters are capitals only, so each letter becomes its capital. A letter whose
 * capital is more than one character, such as ß, stays as it is.
 */
export function capitalLetters(text: string): string {
  return Array.from(text)
    .map((char) => {
      const upper = char.toLocaleUpperCase();
      return Array.from(upper).length === 1 ? upper : char;
    })
    .join("");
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
