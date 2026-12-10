import type { FontPreference, ThemePreference, UserPreferences } from "./types.ts";

export const THEME_PREFERENCES: readonly ThemePreference[] = ["system", "light", "dark"];
export const FONT_PREFERENCES: readonly FontPreference[] = [
  "sans",
  "bricolage",
  "space-grotesk",
  "allo",
  "katagami-text",
  "paper-mono",
  "fraunces",
  "serif",
];
export const LOCAL_SPEECH_VOICES = {
  alba: "Alba",
  fantine: "Fantine",
  paul: "Paul",
} as const;
export type LocalSpeechVoice = keyof typeof LOCAL_SPEECH_VOICES;
export const DEFAULT_PREFERENCES: Readonly<UserPreferences> = {
  theme: "system",
  font: "sans",
  sidebarThreads: false,
  contextStats: false,
  localVoice: false,
  localSpeechVoice: "alba",
  confetti: false,
  confettiIntensity: 8,
};

/** The steps of the confetti intensity bar. */
export const CONFETTI_INTENSITY = { min: 1, max: 20 } as const;

export function isConfettiIntensity(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value)
    && value >= CONFETTI_INTENSITY.min && value <= CONFETTI_INTENSITY.max;
}

const THEME_SET = new Set<string>(THEME_PREFERENCES);
const FONT_SET = new Set<string>(FONT_PREFERENCES);

export function isThemePreference(value: unknown): value is ThemePreference {
  return typeof value === "string" && THEME_SET.has(value);
}

export function isFontPreference(value: unknown): value is FontPreference {
  return typeof value === "string" && FONT_SET.has(value);
}

export function isLocalSpeechVoice(value: unknown): value is LocalSpeechVoice {
  return typeof value === "string" && Object.hasOwn(LOCAL_SPEECH_VOICES, value);
}

/**
 * Reads a saved font. Staf used to save `heroFont`, which set only the new-chat heading.
 * Its default, Bricolage Grotesque, maps to the new default, and any other choice carries over.
 */
export function readFontPreference(font: unknown, heroFont: unknown): FontPreference {
  if (isFontPreference(font)) return font;
  if (heroFont !== "bricolage" && isFontPreference(heroFont)) return heroFont;
  return DEFAULT_PREFERENCES.font;
}
