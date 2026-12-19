import { expect, test } from "bun:test";
import { customEmojiName, emojiNameFromFile, isReaction, QUICK_REACTIONS } from "../src/reactions.ts";

test("isReaction accepts exactly one emoji, including sequences, skin tones, flags, and keycaps", () => {
  for (const emoji of [...QUICK_REACTIONS, "👋🏽", "👨‍👩‍👧", "🏳️‍🌈", "🇯🇵", "1️⃣", "❤"]) {
    expect(isReaction(emoji)).toBe(true);
  }
});

test("isReaction refuses text, several emoji, and non-strings", () => {
  for (const value of ["", "a", "ok", "👍👍", "👍 ", " ❤️", "👍a", "1", 7, null, undefined, {}]) {
    expect(isReaction(value)).toBe(false);
  }
});

test("a custom emoji is its name between colons", () => {
  expect(isReaction(":thumbs-up-kid:")).toBe(true);
  expect(customEmojiName(":thumbs-up-kid:")).toBe("thumbs-up-kid");
  for (const value of ["thumbs-up-kid", "::", ":Thumbs:", ":a b:", ":a::b:", `:${"a".repeat(41)}:`, "👍"]) {
    expect(customEmojiName(value)).toBeNull();
  }
});

test("a picture's file name becomes a name for the emoji", () => {
  expect(emojiNameFromFile("thumbsup-kid.png")).toBe("thumbsup-kid");
  expect(emojiNameFromFile("7421-Thumbs Up Kid.gif")).toBe("thumbs-up-kid");
  expect(emojiNameFromFile("party_parrot (1).gif")).toBe("party_parrot-1");
  expect(emojiNameFromFile("100.png")).toBe("100");
  expect(emojiNameFromFile("猫.png")).toBe("");
});
