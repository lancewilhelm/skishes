import { describe, expect, test } from "bun:test";
import { isReaction, type CustomEmoji } from "@skishes/protocol";
import { EMOJI_CATEGORIES, searchEmoji } from "../src/emoji-search.ts";
import { quickReactions, reactionChips } from "../src/reactions.ts";

const custom = (name: string, description = ""): CustomEmoji => ({ name, description, version: 1, canEdit: true });

describe("Reaction chips", () => {
  test("join the people who used the same emoji, in the order of the first", () => {
    expect(
      reactionChips([{ emoji: "👍", agentId: "ada" }, { emoji: "❤️" }, { emoji: "👍", agentId: "bo" }, { emoji: "👍" }]),
    ).toEqual([
      { emoji: "👍", mine: true, agentIds: ["ada", "bo"] },
      { emoji: "❤️", mine: true, agentIds: [] },
    ]);
    expect(reactionChips(undefined)).toEqual([]);
  });

  test("the quick row keeps its first places and gives the last ones to recent reactions", () => {
    expect(quickReactions([])).toEqual(["👍", "❤️", "😂", "😮", "😢", "🙏"]);
    expect(quickReactions([":parrot:"])).toEqual(["👍", "❤️", "😂", "😮", ":parrot:", "😢"]);
    expect(quickReactions([":parrot:", "🎉"])).toEqual(["👍", "❤️", "😂", "😮", ":parrot:", "🎉"]);
    expect(quickReactions(["🙏", "👍"])).toEqual(["👍", "❤️", "😂", "😮", "🙏", "😢"]);
  });
});

describe("The emoji list", () => {
  test("the host accepts every emoji that the picker offers, and none repeats", () => {
    const all = EMOJI_CATEGORIES.flatMap((category) => category.entries);
    expect(all.length).toBeGreaterThan(1_800);
    expect(all.filter(({ emoji, name }) => !isReaction(emoji) || !name)).toEqual([]);
    expect(new Set(all.map(({ emoji }) => emoji)).size).toBe(all.length);
  });

  test("a search finds names first, then other words, and starts at the start of a word", () => {
    expect(searchEmoji("fire", [])[0]!.emoji).toBe("🔥");
    expect(searchEmoji("lol", []).map(({ emoji }) => emoji)).toContain("😂");
    expect(searchEmoji("thumbs up", [])[0]!.emoji).toBe("👍");
    expect(searchEmoji("cat", []).map(({ name }) => name)).not.toContain("graduation cap");
    expect(searchEmoji("zzznothing", [])).toEqual([]);
    expect(searchEmoji("  ", [])).toEqual([]);
  });

  test("a search finds a custom emoji by its name and by what it means", () => {
    const emoji = [custom("thumbs-up-kid", "Sarcastic approval"), custom("parrot")];
    expect(searchEmoji(":thumbs-up-kid:", emoji)[0]!.emoji).toBe(":thumbs-up-kid:");
    expect(searchEmoji("thumbs up k", emoji)[0]!.emoji).toBe(":thumbs-up-kid:");
    expect(searchEmoji("sarcastic approval", emoji).map((entry) => entry.emoji)).toEqual([":thumbs-up-kid:"]);
  });
});
