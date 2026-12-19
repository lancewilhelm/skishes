import { describe, expect, test } from "bun:test";
import { AVATAR_GLOWS, AVATAR_SOLIDS, type AvatarColor } from "@skishes/protocol";
import { accentScope, avatarAccent, contrast, solidAccent } from "../src/accent.ts";

const bot = (color: AvatarColor) => ({ kind: "bot" as const, shape: "block" as const, color });

describe("avatar accent", () => {
  test("a glow uses the accent of its palette", () => {
    for (const glow of AVATAR_GLOWS) expect(avatarAccent(bot(glow))).toEqual({ palette: glow });
    expect(avatarAccent({ kind: "letters", text: "MP", color: "lagoon" })).toEqual({ palette: "lagoon" });
  });

  test("a custom glow follows its top-left color", () => {
    expect(avatarAccent(bot("glow:#3f7cf0:#ff5a8a"))).toEqual(solidAccent("#3f7cf0"));
  });

  test("ink uses Mono, and a picture or a missing agent leaves the accent to the palette", () => {
    expect(avatarAccent(bot("ink"))).toEqual({ palette: "mono" });
    expect(avatarAccent({ kind: "image", version: 1 })).toBeNull();
    expect(avatarAccent(undefined)).toBeNull();
  });

  test("an element can take an avatar's accent, and a picture leaves it alone", () => {
    expect(accentScope(bot("lagoon"))).toEqual({ "data-palette": "lagoon" });
    const { light, dark } = solidAccent("#63d9b4");
    expect(accentScope(bot("#63d9b4"))).toEqual({ "data-palette": "custom", style: { "--accent-light": light, "--accent-dark": dark } as object });
    expect(accentScope({ kind: "image", version: 1 })).toEqual({});
  });

  test("every solid and custom color stays readable under its text in both themes", () => {
    const colors: AvatarColor[] = [...AVATAR_SOLIDS.filter((c) => c !== "ink"), "#000000", "#ffffff", "#ffff00", "#63d9b4", "#1a2b6d"];
    for (const color of colors) {
      const accent = avatarAccent(bot(color));
      if (!accent || !("light" in accent)) throw new Error(`${color} has no solid accent`);
      expect(contrast(accent.light, "#ffffff")).toBeGreaterThanOrEqual(4.5);
      expect(contrast(accent.dark, "#101010")).toBeGreaterThanOrEqual(4.5);
    }
  });

  test("a color that is already readable keeps its value", () => {
    expect(solidAccent("#1a2b6d").light).toBe("#1a2b6d");
    expect(solidAccent("#ffd83a").dark).toBe("#ffd83a");
  });
});
