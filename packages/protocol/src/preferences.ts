import { DEFAULT_PALETTE } from "./palette.ts";
import { SKILL_PERMISSIONS, WEB_PERMISSIONS } from "./types.ts";
import type { AvatarGaze, FollowUpMode, FontPreference, NewAgentModel, SkillPermission, ThemePreference, UserPreferences, WebPermission } from "./types.ts";

export const THEME_PREFERENCES: readonly ThemePreference[] = ["system", "light", "dark"];
export const FONT_PREFERENCES: readonly FontPreference[] = [
  "sans",
  "allo",
  "katagami-text",
  "paper-mono",
  "serif",
];
/** The voice models that a host can install. A host can have more than one. */
export const SPEECH_ENGINES = { pocket: "Pocket TTS", caramel: "Caramel-2" } as const;
export type SpeechEngine = keyof typeof SPEECH_ENGINES;
/** Each engine's voices, in the order that Settings lists them. The first is the engine's default. */
export const SPEECH_VOICES = {
  pocket: {
    alba: "Alba",
    anna: "Anna",
    azelma: "Azelma",
    bill_boerst: "Bill",
    caro_davy: "Caro",
    charles: "Charles",
    cosette: "Cosette",
    eponine: "Eponine",
    eve: "Eve",
    fantine: "Fantine",
    george: "George",
    jane: "Jane",
    javert: "Javert",
    jean: "Jean",
    marius: "Marius",
    mary: "Mary",
    michael: "Michael",
    paul: "Paul",
    peter_yearsley: "Peter",
    stuart_bell: "Stuart",
    vera: "Vera",
  },
  caramel: {
    caramel_female_normal: "Female",
    caramel_female_thinking: "Female, thoughtful",
    caramel_female_happy: "Female, happy",
    caramel_female_excited: "Female, excited",
    caramel_female_serious: "Female, serious",
    caramel_male_normal: "Male",
    caramel_male_thinking: "Male, thoughtful",
    caramel_male_happy: "Male, happy",
    caramel_male_excited: "Male, excited",
    caramel_male_serious: "Male, serious",
  },
} as const;
export type LocalSpeechVoice = { [E in SpeechEngine]: keyof (typeof SPEECH_VOICES)[E] }[SpeechEngine];
/** The voice of an agent that has none chosen. */
export const DEFAULT_SPEECH_VOICE: LocalSpeechVoice = "alba";
/** How a person stops the agent while it speaks: by talking over it, or by tapping Stop. */
export const VOICE_INTERRUPTIONS = ["speech", "tap"] as const;
export type VoiceInterruption = (typeof VOICE_INTERRUPTIONS)[number];
export const DEFAULT_PREFERENCES: Readonly<UserPreferences> = {
  theme: "system",
  palette: DEFAULT_PALETTE,
  avatarAccent: true,
  accentCursor: true,
  avatarGaze: { x: 0, y: 0 },
  avatarSleep: true,
  font: "sans",
  sidebarThreads: false,
  siteIcons: true,
  contextStats: false,
  localVoice: false,
  voiceInterruption: "speech",
  voiceProgress: true,
  confetti: false,
  confettiIntensity: 8,
  followUp: "steer",
  newAgentModel: null,
  skillPermission: "ask",
  webPermission: "ask",
  pinnedAgents: [],
};

export function isSkillPermission(value: unknown): value is SkillPermission {
  return SKILL_PERMISSIONS.includes(value as SkillPermission);
}

export function isWebPermission(value: unknown): value is WebPermission {
  return WEB_PERMISSIONS.includes(value as WebPermission);
}

/**
 * Reads a saved skill permission. An older "allow" covered only turning skills on, so it becomes
 * "own", which does not add the right to change other agents' skills.
 */
export function readSkillPermission(value: unknown): SkillPermission | null {
  if (value === "allow") return "own";
  return isSkillPermission(value) ? value : null;
}

/** The shape of an agent ID: lowercase letters, digits, and dashes, at most 63 characters. */
export const AGENT_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,62}$/;
/** The most agents that a person can pin. */
export const MAX_PINNED_AGENTS = 100;

/** Whether a value is a list of pinned agent IDs: well formed, without repeats, and not too long. */
export function isPinnedAgents(value: unknown): value is string[] {
  return Array.isArray(value)
    && value.length <= MAX_PINNED_AGENTS
    && value.every((id) => typeof id === "string" && AGENT_ID_PATTERN.test(id))
    && new Set(value).size === value.length;
}

/** Reads saved pinned agents, dropping anything that is not an agent ID and any repeats. */
export function readPinnedAgents(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const ids = value.filter((id): id is string => typeof id === "string" && AGENT_ID_PATTERN.test(id));
  return [...new Set(ids)].slice(0, MAX_PINNED_AGENTS);
}

export function isFollowUpMode(value: unknown): value is FollowUpMode {
  return value === "steer" || value === "queue";
}

/** Whether a value is a direction to look: two numbers on the disk of radius 1. */
export function isAvatarGaze(value: unknown): value is AvatarGaze {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const { x, y } = value as Record<string, unknown>;
  return typeof x === "number" && typeof y === "number" && Number.isFinite(x) && Number.isFinite(y)
    && x * x + y * y <= 1;
}

/** Reads a saved direction to look. Anything else looks straight ahead. */
export function readAvatarGaze(value: unknown): AvatarGaze {
  return isAvatarGaze(value) ? { x: value.x, y: value.y } : { ...DEFAULT_PREFERENCES.avatarGaze };
}

/**
 * The direction toward a point, pulled in to the edge of the disk when it lies outside, and
 * cut to two decimals. Cutting toward zero keeps the point on the disk.
 */
export function avatarGazeToward(x: number, y: number): AvatarGaze {
  const length = Math.hypot(x, y);
  const scale = length > 1 ? 1 / length : 1;
  const cut = (value: number) => Math.trunc(value * scale * 100) / 100 || 0;
  return { x: cut(x), y: cut(y) };
}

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
  return typeof value === "string" && Object.values(SPEECH_VOICES).some((voices) => Object.hasOwn(voices, value));
}

export function isSpeechEngine(value: unknown): value is SpeechEngine {
  return typeof value === "string" && Object.hasOwn(SPEECH_ENGINES, value);
}

export function speechVoices(engine: SpeechEngine): [LocalSpeechVoice, string][] {
  return Object.entries(SPEECH_VOICES[engine]) as [LocalSpeechVoice, string][];
}

export function speechEngine(voice: LocalSpeechVoice): SpeechEngine {
  return Object.hasOwn(SPEECH_VOICES.caramel, voice) ? "caramel" : "pocket";
}

export function isVoiceInterruption(value: unknown): value is VoiceInterruption {
  return typeof value === "string" && (VOICE_INTERRUPTIONS as readonly string[]).includes(value);
}

/**
 * Reads a saved font. Skishes used to save `heroFont`, which set only the new-chat heading.
 * Its default, Bricolage Grotesque, maps to the new default, and any other choice carries over.
 * A font that Skishes no longer ships (Bricolage Grotesque, Space Grotesk, or Fraunces Soft,
 * removed on 2026-12-15) also maps to the default.
 */
export function readFontPreference(font: unknown, heroFont: unknown): FontPreference {
  if (isFontPreference(font)) return font;
  if (heroFont !== "bricolage" && isFontPreference(heroFont)) return heroFont;
  return DEFAULT_PREFERENCES.font;
}

/**
 * The default model that shows and applies: the person's saved one, or else the first ready
 * provider, preferring ChatGPT, with its default model.
 */
export function defaultModelChoice(
  providers: readonly { id: string; ready: boolean }[],
  saved: NewAgentModel | null,
): NewAgentModel {
  if (saved) return saved;
  const ready = providers.filter((provider) => provider.ready);
  const harness = ready.find((provider) => provider.id === "chatgpt")?.id ?? ready[0]?.id ?? "chatgpt";
  return { harness, model: null, effort: null, fast: false };
}

/**
 * Reads a saved default model. Returns null for anything that is not one,
 * so that a damaged value falls back to Skishes' own choice.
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
