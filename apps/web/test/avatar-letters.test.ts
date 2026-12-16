import { describe, expect, test } from "bun:test";
import type { LettersAvatar } from "@skishes/protocol";
import { LETTER_GLYPHS } from "../src/avatar/letter-glyphs.ts";
import { lettersLook, lettersSvg, outerContours } from "../src/avatar/letters.ts";

const measure = (char: string, px: number) => px * 0.6 * Array.from(char).length;
const bubble = (extra: Partial<LettersAvatar> = {}): LettersAvatar => ({ kind: "letters", text: "SK", color: "bubblegum", style: "bubble", ...extra });
const svg = (avatar: LettersAvatar, size = 96) => lettersSvg(avatar, size, "t", measure);

describe("letter glyphs", () => {
  test("cover every capital and digit, each about one cap height tall", () => {
    for (const char of "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789") {
      const glyph = LETTER_GLYPHS[char];
      expect(glyph, char).toBeDefined();
      expect(glyph!.d.startsWith("M")).toBe(true);
      expect(glyph!.h).toBeGreaterThan(95);
      expect(glyph!.h).toBeLessThan(110);
      expect(glyph!.w).toBeGreaterThan(40);
    }
  });

  test("keep each point near the letter's box (curve handles may reach a little past it)", () => {
    for (const [char, glyph] of Object.entries(LETTER_GLYPHS)) {
      const numbers = (glyph.d + glyph.g).match(/-?\d*\.?\d+/g)!.map(Number);
      for (let i = 0; i + 1 < numbers.length; i += 2) {
        expect(numbers[i]!, char).toBeGreaterThan(-10);
        expect(numbers[i]!, char).toBeLessThan(glyph.w + 10);
        expect(numbers[i + 1]!, char).toBeGreaterThan(-10);
        expect(numbers[i + 1]!, char).toBeLessThan(glyph.h + 10);
      }
    }
  });

  test("lose their counters in the sticker's outline, so the border fills them", () => {
    const parts = (d: string) => d.match(/M/g)!.length;
    expect(parts(LETTER_GLYPHS.O!.d)).toBe(2);
    expect(parts(outerContours(LETTER_GLYPHS.O!.d))).toBe(1);
    expect(parts(LETTER_GLYPHS.B!.d)).toBe(3);
    expect(parts(outerContours(LETTER_GLYPHS.B!.d))).toBe(1);
    expect(outerContours(LETTER_GLYPHS.L!.d)).toBe(LETTER_GLYPHS.L!.d);
  });
});

describe("lettersSvg", () => {
  test("fills in the defaults", () => {
    expect(lettersLook(bubble())).toMatchObject({
      bubble: true,
      colors: ["bubblegum", "bubblegum"],
      shine: true,
      shadow: true,
      border: 6.5,
      rim: 60,
      angle: 150,
      spacing: 0,
      firstOnTop: false,
      letters: [{ size: 100, tilt: 0, raise: 0 }, { size: 100, tilt: 0, raise: 0 }],
    });
  });

  test("paints each bubble letter with its own gradient and clip, under the prefix", () => {
    const out = svg(bubble({ color2: "lagoon" }));
    expect(out).toContain('id="t-0g"');
    expect(out).toContain('id="t-1g"');
    expect(out).toContain('id="t-0c"');
    // Lagoon's icon colors color the second letter.
    expect(out).toContain("#00b4ff");
    expect(out).toContain("var(--letters-shadow)");
    expect(out).toContain('fill="#ffffff" opacity="0.9"');
  });

  test("leaves out the shine and the rim's bands on small avatars", () => {
    const small = svg(bubble(), 24);
    expect(small).not.toContain('opacity="0.9"');
    expect(small).not.toContain('opacity="0.2"');
  });

  test("follows the finish", () => {
    const out = svg(bubble({ finish: { shine: false, shadow: false, border: 0, rim: 0 } }));
    expect(out).not.toContain('opacity="0.9"');
    expect(out).not.toContain("var(--letters-shadow)");
    expect(out).not.toContain("#ffffff");
  });

  test("draws the second letter last unless the first is on top", () => {
    const order = (out: string) => [out.indexOf('url(#t-0c)'), out.indexOf('url(#t-1c)')];
    const [first, second] = order(svg(bubble()));
    expect(first).toBeLessThan(second!);
    const [firstOnTop, secondUnder] = order(svg(bubble({ layout: { firstOnTop: true } })));
    expect(firstOnTop).toBeGreaterThan(secondUnder!);
  });

  test("keeps the app font, escaped, for characters without a glyph", () => {
    const out = svg(bubble({ text: "<🐻" }));
    expect(out).toContain("&lt;");
    expect(out).toContain("🐻");
    expect(out).not.toContain("<🐻");
  });

  test("draws plain letters as text, with the tile left to the element", () => {
    const out = svg({ kind: "letters", text: "MP", color: "coral", layout: { rotate: 10 } });
    expect(out).toContain(">M</text>");
    expect(out).toContain(">P</text>");
    expect(out).toContain("rotate(10 50 50)");
    expect(out).not.toContain("linearGradient");
  });
});
