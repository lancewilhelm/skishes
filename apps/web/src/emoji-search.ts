import type { CustomEmoji } from "@skishes/protocol";
import { EMOJI_DATA } from "./emoji-data.ts";

/** An emoji in the picker. `emoji` is what a reaction stores, so a custom one is ":name:". */
export interface EmojiEntry {
  emoji: string;
  name: string;
  /** More words that find it. For a custom emoji, what it means. */
  words: string;
}

export interface EmojiCategory {
  label: string;
  entries: EmojiEntry[];
}

export const EMOJI_CATEGORIES: readonly EmojiCategory[] = EMOJI_DATA.map(([label, entries]) => ({
  label,
  entries: entries.split("|").map((entry) => {
    const space = entry.indexOf(" ");
    const [name = "", words = ""] = entry.slice(space + 1).split(";");
    return { emoji: entry.slice(0, space), name, words };
  }),
}));

export function customEntries(custom: readonly CustomEmoji[]): EmojiEntry[] {
  return custom.map(({ name, description }) => ({ emoji: `:${name}:`, name, words: description }));
}

/** The emoji that match every word of a search: the closest names first, then other words. */
export function searchEmoji(query: string, custom: readonly CustomEmoji[]): EmojiEntry[] {
  const terms = query.toLowerCase().replaceAll(":", " ").split(/\s+/).filter(Boolean);
  if (terms.length === 0) return [];
  const phrase = terms.join(" ");
  const found: Array<{ entry: EmojiEntry; rank: number }> = [];
  for (const entry of [...customEntries(custom), ...EMOJI_CATEGORIES.flatMap((category) => category.entries)]) {
    const name = entry.name.toLowerCase().replace(/[-_]/g, " ");
    const words = ` ${name} ${entry.words.toLowerCase()}`;
    // Each term starts a word, so "cat" does not find "education".
    if (!terms.every((term) => words.includes(` ${term.replace(/[-_]/g, " ")}`))) continue;
    found.push({ entry, rank: name === phrase ? 0 : name.startsWith(phrase) ? 1 : terms.every((term) => ` ${name}`.includes(` ${term}`)) ? 2 : 3 });
  }
  return found.sort((a, b) => a.rank - b.rank).map(({ entry }) => entry);
}
