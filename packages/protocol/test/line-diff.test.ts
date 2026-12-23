import { expect, test } from "bun:test";
import { lineDiff } from "../src/line-diff.ts";

const show = (before: string, after: string) =>
  lineDiff(before, after).map(({ kind, text }) => `${{ same: " ", added: "+", removed: "-", gap: "~" }[kind]}${text}`);

test("shows changed lines with the lines around them, and folds the rest", () => {
  const before = ["1", "2", "3", "4", "5", "6", "7", "8", "9"];
  expect(show(before.join("\n"), before.with(4, "five").join("\n"))).toEqual(["~", " 2", " 3", " 4", "-5", "+five", " 6", " 7", " 8", "~"]);
});

test("keeps the lines that two changes share, and handles added and removed ends", () => {
  expect(show("a\nkeep\nb", "x\nkeep\ny")).toEqual(["-a", "+x", " keep", "-b", "+y"]);
  expect(show("a", "a\nb")).toEqual([" a", "+b"]);
  expect(show("a\nb", "b")).toEqual(["-a", " b"]);
});

test("still shows every line of a change that is too large to compare", () => {
  const old = Array.from({ length: 2500 }, (_, i) => `old ${i}`).join("\n");
  const lines = lineDiff(old, old.replaceAll("old", "new"));
  expect(lines.filter((line) => line.kind === "removed")).toHaveLength(2500);
  expect(lines.filter((line) => line.kind === "added")).toHaveLength(2500);
});
