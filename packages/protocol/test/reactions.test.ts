import { expect, test } from "bun:test";
import { isReaction, QUICK_REACTIONS } from "../src/reactions.ts";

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
