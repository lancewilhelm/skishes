import { describe, expect, test } from "bun:test";
import {
  AVATAR_GLOWS,
  AVATAR_SHAPES,
  AVATAR_SOLIDS,
  cleanLetters,
  customGlow,
  customGlowColors,
  defaultLetters,
  LITTLE_FACES,
  LITTLE_SHAPES,
  littleAvatar,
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

  test("reads what a bot wears, one piece in each place and in a fixed order", () => {
    const bot = { kind: "bot", shape: "egg", color: "coral" };
    const wear = { neck: { item: "bow-tie", color: "ember" }, head: { item: "top-hat" }, eyes: { item: "monocle", color: "#112233" } };
    const read = parseAvatar({ ...bot, wear });
    expect(read).toEqual({ ...bot, wear: { head: { item: "top-hat" }, eyes: { item: "monocle", color: "#112233" }, neck: { item: "bow-tie", color: "marigold" } } } as never);
    expect(JSON.stringify(read)).toBe(JSON.stringify(parseAvatar(JSON.parse(JSON.stringify(read)))));
    expect(parseAvatar({ ...bot, wear: {} })).toEqual(bot as never);
    for (const bad of [null, [], "top-hat", { hat: { item: "top-hat" } }, { head: "top-hat" }, { head: { item: "scarf" } }, { head: { item: "top-hat", color: "plaid" } }]) {
      expect(parseAvatar({ ...bot, wear: bad })).toBeNull();
    }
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

describe("bubble letters", () => {
  test("keep every setting that differs from its default, in a fixed shape", () => {
    const avatar = {
      kind: "letters",
      text: "SK",
      color: "bubblegum",
      style: "bubble",
      color2: "glow:#00b4ff:#00e8cc",
      finish: { shine: false, shadow: false, border: 4, rim: 30, angle: 90 },
      layout: { spacing: -20, rotate: -12, firstOnTop: true, oneSticker: true, letters: [{ size: 120, tilt: -8, raise: 6 }, { tilt: 10 }] },
    };
    expect(parseAvatar(avatar)).toEqual(avatar as AgentAvatar);
  });

  test("leave out defaults and settings that the letters cannot use", () => {
    expect(
      parseAvatar({
        kind: "letters",
        text: "S",
        color: "lagoon",
        style: "bubble",
        color2: "coral",
        finish: { shine: true, shadow: true, border: 6.5, rim: 60, angle: 150 },
        layout: { spacing: -20, firstOnTop: true, oneSticker: true, rotate: 0, letters: [{}, { tilt: 4 }] },
      }),
    ).toEqual({ kind: "letters", text: "S", color: "lagoon", style: "bubble" });
    // Plain letters have no second color, finish, or single sticker, but keep their layout.
    expect(
      parseAvatar({ kind: "letters", text: "MP", color: "coral", style: "plain", color2: "blue", finish: { rim: 10 }, layout: { spacing: -8, oneSticker: true } }),
    ).toEqual({ kind: "letters", text: "MP", color: "coral", layout: { spacing: -8 } });
    expect(parseAvatar({ kind: "letters", text: "MP", color: "coral", style: "bubble", color2: "coral" })).toEqual({
      kind: "letters",
      text: "MP",
      color: "coral",
      style: "bubble",
    });
  });

  test("clamp numbers to their range and step, and turn angles all the way around", () => {
    expect(
      parseAvatar({
        kind: "letters",
        text: "AB",
        color: "ink",
        style: "bubble",
        finish: { border: 30, rim: -5, angle: -30 },
        layout: { spacing: -500, rotate: 12.4, letters: [{ size: 10, tilt: 90, raise: 3.6 }] },
      }),
    ).toEqual({
      kind: "letters",
      text: "AB",
      color: "ink",
      style: "bubble",
      finish: { border: 12, rim: 0, angle: 330 },
      layout: { spacing: -60, rotate: 12, letters: [{ size: 60, tilt: 45, raise: 4 }] },
    });
    expect(parseAvatar({ kind: "letters", text: "AB", color: "ink", style: "bubble", finish: { border: 4.3 } })).toMatchObject({ finish: { border: 4.5 } });
  });

  test("use capitals only", () => {
    expect(parseAvatar({ kind: "letters", text: "mp", color: "ink", style: "bubble" })).toMatchObject({ text: "MP" });
    expect(parseAvatar({ kind: "letters", text: "ß🐻", color: "ink", style: "bubble" })).toMatchObject({ text: "ß🐻" });
    expect(parseAvatar({ kind: "letters", text: "mp", color: "ink" })).toMatchObject({ text: "mp" });
  });

  test("refuse settings of the wrong type", () => {
    const base = { kind: "letters", text: "AB", color: "ink", style: "bubble" };
    for (const extra of [
      { style: "comic" },
      { color2: "red" },
      { finish: "glossy" },
      { finish: { shine: "no" } },
      { finish: { rim: "60" } },
      { layout: [] },
      { layout: { spacing: Number.NaN } },
      { layout: { firstOnTop: 1 } },
      { layout: { letters: [{}, {}, {}] } },
      { layout: { letters: ["big"] } },
    ]) {
      expect(parseAvatar({ ...base, ...extra })).toBeNull();
    }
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

describe("Little Skishes", () => {
  test("accepts every shape and face, and leaves out the defaults", () => {
    expect(parseAvatar({ kind: "little", color: "coral" })).toEqual({ kind: "little", color: "coral" });
    expect(parseAvatar({ kind: "little", color: "coral", shape: "squircle", face: "pills" })).toEqual({ kind: "little", color: "coral" });
    for (const shape of LITTLE_SHAPES) {
      for (const face of LITTLE_FACES) {
        expect(parseAvatar({ kind: "little", color: "glow:#ff5a8a:#7b5cff", shape, face })).toEqual(littleAvatar("glow:#ff5a8a:#7b5cff", shape, face));
      }
    }
    expect(parseAvatar({ kind: "little", color: "#3f7cf0", shape: "mochi", face: "smile" })).toEqual({ kind: "little", color: "#3f7cf0", shape: "mochi", face: "smile" });
  });

  test("rejects an unknown shape, face, or color", () => {
    expect(parseAvatar({ kind: "little", color: "coral", shape: "block" })).toBeNull();
    expect(parseAvatar({ kind: "little", color: "coral", face: "frown" })).toBeNull();
    expect(parseAvatar({ kind: "little", color: "plaid" })).toBeNull();
    expect(parseAvatar({ kind: "little" })).toBeNull();
  });

  test("reads an older glow name as the palette that replaced it", () => {
    expect(parseAvatar({ kind: "little", color: "sunset", face: "dots" })).toEqual({ kind: "little", color: "bubblegum", face: "dots" });
  });

  test("drops fields that belong to other kinds", () => {
    expect(parseAvatar({ kind: "little", color: "mint", mouth: true, style: "gummy", text: "MP" })).toEqual({ kind: "little", color: "mint" });
  });
});
