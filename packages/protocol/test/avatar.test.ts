import { describe, expect, test } from "bun:test";
import {
  AVATAR_GLOWS,
  AVATAR_SHAPES,
  AVATAR_SOLIDS,
  cleanLetters,
  customGlow,
  customGlowColors,
  defaultLetters,
  parseAvatar,
  randomAvatar,
  seededAvatar,
  type AgentAvatar,
} from "../src/avatar.ts";
import { PALETTES } from "../src/palette.ts";

describe("parseAvatar", () => {
  test("accepts bots, letters, and pictures", () => {
    expect(parseAvatar({ kind: "bot", shape: "egg", color: "aurora" })).toEqual({ kind: "bot", shape: "egg", color: "aurora" });
    expect(parseAvatar({ kind: "bot", shape: "block", color: "#3f7cf0" })).toEqual({ kind: "bot", shape: "block", color: "#3f7cf0" });
    expect(parseAvatar({ kind: "letters", text: "MP", color: "coral" })).toEqual({ kind: "letters", text: "MP", color: "coral" });
    expect(parseAvatar({ kind: "image", version: 3 })).toEqual({ kind: "image", version: 3 });
  });

  test("accepts a custom glow with two or three colors", () => {
    expect(parseAvatar({ kind: "bot", shape: "egg", color: "glow:#ff5a8a:#7b5cff" })).toEqual({ kind: "bot", shape: "egg", color: "glow:#ff5a8a:#7b5cff" });
    expect(parseAvatar({ kind: "letters", text: "MP", color: "glow:#ff5a8a:#ffd83a:#7b5cff" })).toEqual({ kind: "letters", text: "MP", color: "glow:#ff5a8a:#ffd83a:#7b5cff" });
    for (const color of ["glow:#ff5a8a", "glow:#ff5a8a:#7b5cff:#000000:#ffffff", "glow:#FF5A8A:#7b5cff", "glow:ff5a8a:7b5cff", "glow:#ff5a8a:#7b5cff:"]) {
      expect(parseAvatar({ kind: "bot", shape: "egg", color })).toBeNull();
    }
  });

  test("builds and reads a custom glow's colors, with the middle color only when it has one", () => {
    expect(customGlow("#FF5A8A", "#7b5cff")).toBe("glow:#ff5a8a:#7b5cff");
    expect(customGlow("#ff5a8a", "#7b5cff", "#ffd83a")).toBe("glow:#ff5a8a:#ffd83a:#7b5cff");
    expect(customGlowColors("glow:#ff5a8a:#7b5cff")).toEqual({ top: "#ff5a8a", bottom: "#7b5cff" });
    expect(customGlowColors("glow:#ff5a8a:#ffd83a:#7b5cff")).toEqual({ top: "#ff5a8a", bottom: "#7b5cff", middle: "#ffd83a" });
    expect(customGlowColors("#ff5a8a")).toBeNull();
    expect(customGlowColors("lagoon")).toBeNull();
  });

  test("reads a glow that an older build offered as the palette that replaced it", () => {
    expect(parseAvatar({ kind: "bot", shape: "egg", color: "sunset" })).toEqual({ kind: "bot", shape: "egg", color: "bubblegum" });
    expect(parseAvatar({ kind: "bot", shape: "egg", color: "ember", style: "bubble" })).toEqual({ kind: "bot", shape: "egg", color: "marigold", style: "gummy" });
    expect(parseAvatar({ kind: "letters", text: "MP", color: "dusk" })).toEqual({ kind: "letters", text: "MP", color: "grape" });
  });

  test("offers every shared palette as a glow", () => {
    expect([...AVATAR_GLOWS]).toEqual([...PALETTES]);
  });

  test("keeps a bot's mouth only when it is on", () => {
    expect(parseAvatar({ kind: "bot", shape: "egg", color: "ink", mouth: true })).toEqual({ kind: "bot", shape: "egg", color: "ink", mouth: true });
    expect(parseAvatar({ kind: "bot", shape: "egg", color: "ink", mouth: false })).toEqual({ kind: "bot", shape: "egg", color: "ink" });
    expect(parseAvatar({ kind: "bot", shape: "egg", color: "ink", mouth: "yes" })).toBeNull();
  });

  test("reads legacy Bubble as Gummy and omits the Flat default", () => {
    const gummy = { kind: "bot", shape: "clover", color: "blue", style: "gummy", mouth: true };
    expect(parseAvatar(gummy)).toEqual(gummy);
    expect(parseAvatar({ kind: "bot", shape: "drop", color: "blue", style: "bubble", mouth: true })).toEqual({ kind: "bot", shape: "drop", color: "blue", style: "gummy", mouth: true });
    expect(parseAvatar({ kind: "bot", shape: "drop", color: "blue", style: "flat" })).toEqual({ kind: "bot", shape: "drop", color: "blue" });
    expect(parseAvatar({ kind: "bot", shape: "drop", color: "blue", style: "glass" })).toBeNull();
  });

  test("refuses unknown shapes, colors, and untidy letters", () => {
    expect(parseAvatar({ kind: "bot", shape: "star", color: "ink" })).toBeNull();
    expect(parseAvatar({ kind: "bot", shape: "egg", color: "red" })).toBeNull();
    expect(parseAvatar({ kind: "bot", shape: "egg", color: "#FFF" })).toBeNull();
    expect(parseAvatar({ kind: "letters", text: "ABC", color: "ink" })).toBeNull();
    expect(parseAvatar({ kind: "letters", text: " ", color: "ink" })).toBeNull();
    expect(parseAvatar({ kind: "image", version: -1 })).toBeNull();
    expect(parseAvatar("bot")).toBeNull();
  });
});

describe("letters", () => {
  test("keep at most two characters, counting an emoji as one", () => {
    expect(cleanLetters(" a b c ")).toBe("ab");
    expect(cleanLetters("🐻x")).toBe("🐻x");
    expect(defaultLetters("morning paper today")).toBe("MP");
    expect(defaultLetters("")).toBe("S");
  });
});

describe("randomAvatar", () => {
  test("gives each new agent a shape and a color that no other agent uses yet", () => {
    const taken: AgentAvatar[] = [];
    for (let i = 0; i < AVATAR_SHAPES.length; i++) taken.push(randomAvatar(taken));
    const shapes = new Set(taken.map((a) => (a.kind === "bot" ? a.shape : "")));
    const colors = new Set(taken.map((a) => (a.kind === "bot" ? a.color : "")));
    expect(shapes.size).toBe(AVATAR_SHAPES.length);
    expect(colors.size).toBe(AVATAR_SHAPES.length);
  });

  test("picks at random among the best choices", () => {
    expect(randomAvatar([], () => 0)).toEqual({ kind: "bot", shape: AVATAR_SHAPES[0], color: AVATAR_SOLIDS[0] });
    const last = randomAvatar([], () => 0.9999);
    expect(last).toEqual({ kind: "bot", shape: AVATAR_SHAPES.at(-1)!, color: AVATAR_GLOWS.at(-1)! });
  });

  test("never repeats a look while unused ones remain", () => {
    const taken: AgentAvatar[] = [];
    const total = AVATAR_SHAPES.length * (AVATAR_SOLIDS.length + AVATAR_GLOWS.length);
    for (let i = 0; i < total; i++) taken.push(randomAvatar(taken));
    const looks = new Set(taken.map((a) => JSON.stringify(a)));
    expect(looks.size).toBe(total);
  });
});

test("seededAvatar is stable for one seed", () => {
  expect(seededAvatar("default/paper")).toEqual(seededAvatar("default/paper"));
  expect(parseAvatar(seededAvatar("x"))).not.toBeNull();
});
