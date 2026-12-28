// The places in the web app that have an address of their own. Agents link to them in their
// answers, so the host names them in the system prompt, and the web app opens them in the same tab.

/** The sections of the Settings window, by ID, with the names that the window shows. */
export const SETTINGS_SECTIONS = {
  appearance: "Appearance",
  voice: "Voice",
  models: "Models",
  defaults: "Defaults",
  skills: "Skills",
  emoji: "Emoji",
  labs: "Labs",
  google: "Google",
  mcp: "MCP servers",
  secrets: "Secrets",
  providers: "Providers",
  webSearch: "Web search",
  people: "People",
  access: "Access",
  systemPrompt: "System prompt",
  hostFeatures: "Host features",
  updates: "Updates",
  usage: "Usage",
  logs: "Logs",
} as const;

export type SettingsSection = keyof typeof SETTINGS_SECTIONS;

const SECTION_IDS = Object.keys(SETTINGS_SECTIONS) as SettingsSection[];

/** The address of a Settings section, such as `/settings/system-prompt`. */
export function settingsPath(section: SettingsSection): string {
  return `/settings/${section.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}`;
}

/** The address of every Settings section, in the order of the window. */
export const SETTINGS_PATHS: readonly string[] = SECTION_IDS.map(settingsPath);

export function settingsSectionFromPath(path: string): SettingsSection | null {
  return SECTION_IDS.find((section) => settingsPath(section) === path) ?? null;
}
