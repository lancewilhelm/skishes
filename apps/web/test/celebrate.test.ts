import { describe, expect, test } from "bun:test";
import { isThanks } from "../src/celebrate.ts";

describe("isThanks", () => {
  test.each([
    "thanks",
    "Thanks!",
    "thank you so much",
    "Thank u",
    "thx",
    "ty!",
    "tysm",
    "Perfect, you’re the best",
    "you rock",
    "Great job on that one",
    "much appreciated",
    "I appreciate it",
    "cheers mate",
    "merci beaucoup",
    "That worked, thanks! Can you also rename the file?",
  ])("celebrates %p", (text) => {
    expect(isThanks(text)).toBe(true);
  });

  test.each([
    "",
    "hello",
    "no thanks",
    "Nah, thank you though",
    "Thanks in advance for looking at this",
    "Can you type this up?",
    "What does the Thanksgiving schedule look like?",
    `Please summarize this report and list every action item from it. ${"x".repeat(160)} thanks`,
  ])("does not celebrate %p", (text) => {
    expect(isThanks(text)).toBe(false);
  });
});
