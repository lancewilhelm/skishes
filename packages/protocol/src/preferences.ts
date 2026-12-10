import type { FontPreference, NewAgentModel, ThemePreference, UserPreferences } from "./types.ts";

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
  newAgentModel: null,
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

/**
 * Reads a saved model choice for new agents. Returns null for anything that is not one,
 * so that a damaged value falls back to Staf's own choice.
 */
export function readNewAgentModel(value: unknown): NewAgentModel | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const data = value as Record<string, unknown>;
  if (typeof data.harness !== "string" || !data.harness.trim()) return null;
  return {
    harness: data.harness.trim(),
    model: typeof data.model === "string" && data.model.trim() ? data.model.trim() : null,
    effort: typeof data.effort === "string" && /^[a-z]{1,16}$/.test(data.effort) ? data.effort : null,
    fast: data.fast === true,
  };
}
