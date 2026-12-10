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
    "Cool! Next thing I want is an L2 for intel.",
    "Perfect. Now add a second agent for travel that books flights and hotels, keeps my loyalty numbers, and checks prices every morning before I wake up.",
    "Oh nice, that's exactly it",
    "Love it!",
    "looks great — ship it",
    `Thanks so much, that fixed it. ${"Here is the next thing I would like you to look at. ".repeat(5)}`,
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
    "Cool down the living room to 68",
    "Great Britain's population",
    "Nice to meet you",
    `Please summarize this report and list every action item from it, with owners and dates. ${"More detail. ".repeat(8)} Thanks!`,
    `Please summarize this report and list every action item from it. ${"x".repeat(160)} thanks`,
  ])("does not celebrate %p", (text) => {
    expect(isThanks(text)).toBe(false);
  });
});
