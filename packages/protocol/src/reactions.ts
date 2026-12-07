/** The reactions that the web app offers on an agent's answer. */
export const QUICK_REACTIONS = ["👍", "❤️", "😂", "😮", "😢", "🙏"] as const;

const EMOJI = /\p{Extended_Pictographic}|\p{Emoji_Presentation}/u;
const KEYCAP = /^[0-9#*]️?⃣$/u;
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/**
 * Whether a value is exactly one emoji, such as "👍", "❤️", "👋🏽", "👨‍👩‍👧", or "🇯🇵". A reaction is
 * one emoji and nothing else.
 */
export function isReaction(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0 || value.length > 32) return false;
  let count = 0;
  for (const _ of graphemes.segment(value)) if (++count > 1) return false;
  return EMOJI.test(value) || KEYCAP.test(value);
}
