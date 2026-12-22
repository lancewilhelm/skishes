/** The reactions that the web app offers first on an agent's answer. */
export const QUICK_REACTIONS = ["👍", "❤️", "😂", "😮", "😢", "🙏"] as const;

/** The most reactions that each side can put on one message. */
export const MAX_REACTIONS = 20;

/**
 * One reaction on a message. `emoji` is a standard emoji, or a custom one by name, such as
 * ":party-parrot:". `agentId` names the agent that reacted. The person's own reactions have none.
 */
export interface MessageReaction {
  emoji: string;
  agentId?: string;
}

/** An emoji that someone on this host added. Everyone on the host shares the same set. */
export interface CustomEmoji {
  /** Without the colons. A reaction names the emoji by it, so it never changes. */
  name: string;
  /** What the emoji means, for agents, which read it instead of the picture. Empty when nobody wrote one. */
  description: string;
  /** Goes in the picture's address, so that a browser can keep the picture. */
  version: number;
  /** Whether the person who asked may change or delete it: they added it, or they own the host. */
  canEdit: boolean;
}

export const EMOJI_DESCRIPTION_MAX = 200;
export const EMOJI_IMAGE_MAX_BYTES = 512 * 1024;
const EMOJI_NAME_MAX = 40;
const EMOJI_NAME = /^[a-z0-9][a-z0-9_+-]*$/;

const EMOJI = /\p{Extended_Pictographic}|\p{Emoji_Presentation}/u;
const KEYCAP = /^[0-9#*]️?⃣$/u;
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

export function isEmojiName(value: unknown): value is string {
  return typeof value === "string" && value.length <= EMOJI_NAME_MAX && EMOJI_NAME.test(value);
}

/** The custom emoji that a reaction such as ":party-parrot:" names, or null for a standard emoji. */
export function customEmojiName(reaction: string): string | null {
  const name = /^:(.+):$/.exec(reaction)?.[1];
  return isEmojiName(name) ? name : null;
}

const EMOJI_IN_TEXT = /(?<![\p{L}\p{N}]):([a-z0-9][a-z0-9_+-]*):(?![\p{L}\p{N}])/gu;

/**
 * Splits text at each custom emoji from `emoji`, such as ":party-parrot:". Other names stay text,
 * and so does a name that touches a letter or a digit, such as the 30 in "10:30:45".
 */
export function splitCustomEmoji<T extends Pick<CustomEmoji, "name">>(text: string, emoji: readonly T[]): Array<string | T> {
  const parts: Array<string | T> = [];
  let end = 0;
  for (const match of text.matchAll(EMOJI_IN_TEXT)) {
    const found = emoji.find((item) => item.name === match[1]);
    if (!found) continue;
    if (match.index > end) parts.push(text.slice(end, match.index));
    parts.push(found);
    end = match.index + match[0].length;
  }
  if (end < text.length) parts.push(text.slice(end));
  return parts;
}

/**
 * Whether a value is exactly one standard emoji, such as "👍", "❤️", "👋🏽", "👨‍👩‍👧", or "🇯🇵", or
 * the name of a custom one between colons. The host also checks that a custom one exists.
 */
export function isReaction(value: unknown): value is string {
  if (typeof value !== "string") return false;
  if (customEmojiName(value)) return true;
  if (value.length === 0 || value.length > 32) return false;
  let count = 0;
  for (const _ of graphemes.segment(value)) if (++count > 1) return false;
  return EMOJI.test(value) || KEYCAP.test(value);
}

/** Whether a line of text is exactly one emoji: a standard one, or a custom one from `emoji`. */
export function isLoneEmoji(line: string, emoji: readonly Pick<CustomEmoji, "name">[]): boolean {
  const text = line.trim();
  const name = customEmojiName(text);
  return name ? emoji.some((item) => item.name === name) : isReaction(text);
}

/**
 * A name for a picture, from its file name: "7421-Thumbs Up Kid.png" becomes "thumbs-up-kid".
 * Emoji sites often put their own number in front, which says nothing about the emoji.
 */
export function emojiNameFromFile(fileName: string): string {
  return fileName
    .replace(/\.[^.]+$/, "")
    .toLowerCase()
    .replace(/^\d+[-_](?=.*[a-z])/, "")
    .replace(/[^a-z0-9_+]+/g, "-")
    .replace(/^[-_+]+|-+$/g, "")
    .slice(0, EMOJI_NAME_MAX);
}

/** The address of a custom emoji's picture. */
export function customEmojiPath(emoji: Pick<CustomEmoji, "name" | "version">): string {
  return `/api/emoji/${encodeURIComponent(emoji.name)}/image?v=${emoji.version}`;
}
