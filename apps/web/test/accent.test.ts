import { describe, expect, test } from "bun:test";
import { AVATAR_GLOWS, AVATAR_SOLIDS, type AvatarColor } from "@skishes/protocol";
import { ACTIVITY_BACKGROUNDS, accentScope, activityColors, activityScope, avatarAccent, contrast, mentionColors, PALETTE_ACCENTS, solidAccent } from "../src/accent.ts";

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

  test("a name is readable in every avatar color on every background that it can sit on", async () => {
    const css = await Bun.file(new URL("../src/styles.css", import.meta.url)).text();
    for (const [palette, { light, dark }] of Object.entries(PALETTE_ACCENTS)) {
      expect(css).toContain(`[data-palette="${palette}"] { --accent-light: ${light}; --accent-dark: ${dark}; }`);
    }
    // The person's bubble has its own gray on a phone, so the file sets --user twice per theme.
    const values = (name: string) => [...css.matchAll(new RegExp(`--${name}: (#[0-9a-f]{6});`, "g"))].map((match) => match[1]!);
    const backgrounds = [...values("user"), ...values("bg")];
    const isLight = (color: string) => contrast(color, "#000000") > contrast(color, "#ffffff");
    expect(values("user")).toHaveLength(4);
    const colors: AvatarColor[] = [...AVATAR_SOLIDS, ...AVATAR_GLOWS, "#000000", "#ffffff", "#ffff00", "#63d9b4", "glow:#3f7cf0:#ff5a8a"];
    for (const color of colors) {
      const name = mentionColors(bot(color))!;
      for (const background of backgrounds) {
        expect(contrast(isLight(background) ? name.light : name.dark, background)).toBeGreaterThanOrEqual(4.5);
      }
    }
    expect(mentionColors({ kind: "image", version: 1 })).toBeNull();
  });

  test("the mark of a working agent is readable in every accent, and the cursor stands out in the message box", async () => {
    const css = await Bun.file(new URL("../src/styles.css", import.meta.url)).text();
    const values = (name: string) => [...css.matchAll(new RegExp(`--${name}: (#[0-9a-f]{6});`, "g"))].map((match) => match[1]!);
    const isLight = (color: string) => contrast(color, "#000000") > contrast(color, "#ffffff");
    const rows = [...values("sidebar"), ...values("bg"), ...values("surface"), ...Object.values(ACTIVITY_BACKGROUNDS)];
    const steps = [0, 51, 102, 153, 204, 255].map((value) => value.toString(16).padStart(2, "0"));
    const solids = steps.flatMap((r) => steps.flatMap((g) => steps.map((b) => solidAccent(`#${r}${g}${b}`))));
    const palettes = Object.keys(PALETTE_ACCENTS).map((palette) => ({ palette: palette as keyof typeof PALETTE_ACCENTS }));
    for (const accent of [...solids, ...palettes]) {
      const text = activityColors(accent);
      for (const row of rows) expect(contrast(isLight(row) ? text.light : text.dark, row)).toBeGreaterThanOrEqual(4.5);
      const plain = "palette" in accent ? PALETTE_ACCENTS[accent.palette] : accent;
      for (const box of values("surface")) expect(contrast(isLight(box) ? plain.light : plain.dark, box)).toBeGreaterThanOrEqual(3);
    }
  });

  test("a working mark takes the working agent's own activity tones, and a picture keeps the page's", () => {
    const lagoon = activityColors({ palette: "lagoon" });
    expect(activityScope(bot("lagoon"))).toEqual({
      className: "agent-activity",
      style: { "--activity-light": lagoon.light, "--activity-dark": lagoon.dark },
    });
    expect(activityScope({ kind: "image", version: 1 })).toEqual({});
    expect(activityScope(undefined)).toEqual({});
  });

  test("a color that is already readable keeps its value", () => {
    expect(solidAccent("#1a2b6d").light).toBe("#1a2b6d");
    expect(solidAccent("#ffd83a").dark).toBe("#ffd83a");
  });
});
