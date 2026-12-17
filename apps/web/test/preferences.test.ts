import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  DEFAULT_PREFERENCES,
  FONT_PREFERENCES,
  isPinnedAgents,
  MAX_PINNED_AGENTS,
  PALETTES,
  readFontPreference,
  readPinnedAgents,
  type UserPreferences,
} from "@skishes/protocol";
import { legacyPreferencesToMigrate, parseThemePreference } from "../src/theme.ts";

const DEFAULTS: UserPreferences = { ...DEFAULT_PREFERENCES };

describe("preferences helpers", () => {
  test("readPinnedAgents keeps agent IDs once each and drops anything else", () => {
    expect(readPinnedAgents(["chef", "chef", 3, "Not An ID", "atlas"])).toEqual(["chef", "atlas"]);
    expect(readPinnedAgents("chef")).toEqual([]);
    expect(readPinnedAgents(undefined)).toEqual([]);
  });

  test("isPinnedAgents accepts only short lists of different agent IDs", () => {
    expect(isPinnedAgents([])).toBe(true);
    expect(isPinnedAgents(["chef", "atlas"])).toBe(true);
    expect(isPinnedAgents(["chef", "chef"])).toBe(false);
    expect(isPinnedAgents(["Chef"])).toBe(false);
    expect(isPinnedAgents(Array.from({ length: MAX_PINNED_AGENTS + 1 }, (_, i) => `a${i}`))).toBe(false);
  });

  test("parseThemePreference accepts known themes and falls back to system", () => {
    expect(parseThemePreference("system")).toBe("system");
    expect(parseThemePreference("light")).toBe("light");
    expect(parseThemePreference("dark")).toBe("dark");
    expect(parseThemePreference("sepia")).toBe("system");
    expect(parseThemePreference(null)).toBe("system");
  });

  test("readFontPreference accepts known fonts and falls back to System sans", () => {
    expect(readFontPreference("allo", null)).toBe("allo");
    expect(readFontPreference("katagami-text", "allo")).toBe("katagami-text");
    expect(readFontPreference("unknown", null)).toBe("sans");
    expect(readFontPreference(null, null)).toBe("sans");
  });

  test("readFontPreference carries over a heading font that an older Skishes saved", () => {
    expect(readFontPreference(null, "allo")).toBe("allo");
    expect(readFontPreference(undefined, "paper-mono")).toBe("paper-mono");
    // Bricolage Grotesque was the heading default, so it becomes the new default.
    expect(readFontPreference(undefined, "bricolage")).toBe("sans");
    expect(readFontPreference(null, "unknown")).toBe("sans");
  });

  test("readFontPreference maps a font that Skishes no longer ships to System sans", () => {
    for (const removed of ["bricolage", "space-grotesk", "fraunces"]) {
      expect(readFontPreference(removed, null)).toBe("sans");
      expect(readFontPreference(null, removed)).toBe("sans");
    }
  });

  test("the pre-paint script in index.html knows every font", () => {
    const html = readFileSync(join(import.meta.dir, "../index.html"), "utf8");
    const list = html.match(/var fonts = (\[[^\]]*\]);/)?.[1];
    expect(list && JSON.parse(list)).toEqual([...FONT_PREFERENCES]);
  });

  test("the pre-paint script in index.html knows every palette", () => {
    const html = readFileSync(join(import.meta.dir, "../index.html"), "utf8");
    const list = html.match(/var palettes = (\[[^\]]*\]);/)?.[1];
    expect(list && JSON.parse(list)).toEqual([...PALETTES]);
  });

  test("legacyPreferencesToMigrate migrates unsynced non-default browser settings once", () => {
    expect(
      legacyPreferencesToMigrate(DEFAULTS, {
        theme: "dark",
        font: "sans",
        synced: false,
      }),
    ).toEqual({ theme: "dark" });

    expect(
      legacyPreferencesToMigrate(DEFAULTS, {
        theme: "light",
        font: "allo",
        synced: false,
      }),
    ).toEqual({ theme: "light", font: "allo" });
  });

  test("legacyPreferencesToMigrate skips migration when already synced, host is customized, or browser has defaults", () => {
    expect(
      legacyPreferencesToMigrate(DEFAULTS, {
        theme: "dark",
        font: "allo",
        synced: true,
      }),
    ).toBeNull();

    expect(
      legacyPreferencesToMigrate(
        { theme: "light", font: "sans" },
        { theme: "dark", font: "allo", synced: false },
      ),
    ).toBeNull();

    expect(
      legacyPreferencesToMigrate(DEFAULTS, {
        theme: "system",
        font: "sans",
        synced: false,
      }),
    ).toBeNull();
  });
});
