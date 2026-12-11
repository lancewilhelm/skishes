// Applies the color theme and the app font, and maintains a localStorage pre-paint
// cache so index.html can draw the right colors and typeface before React mounts.
// The host database is the source of truth; store.ts syncs preferences over HTTP and SSE.

import {
  DEFAULT_PREFERENCES,
  isThemePreference,
  readFontPreference,
  type FontPreference,
  type ThemePreference,
  type UpdatePreferencesRequest,
  type UserPreferences,
} from "@skishes/protocol";
import { applyFavicon, parsePalette, type Palette } from "./brand.ts";
import { PHONE_LAYOUT } from "./hooks.ts";

export type ThemeSetting = ThemePreference;
export type Theme = "light" | "dark";
export type { FontPreference, ThemePreference };

const THEME_KEY = "skishes.theme";
const FONT_KEY = "skishes.font";
const PALETTE_KEY = "skishes.palette";
/** Older builds cached the new-chat heading font here. */
const LEGACY_FONT_KEY = "skishes.heroFont";
const SYNCED_KEY = "skishes.prefsSynced";
const dark = typeof window !== "undefined" ? window.matchMedia("(prefers-color-scheme: dark)") : null;
const phone = typeof window !== "undefined" ? window.matchMedia(PHONE_LAYOUT) : null;
/** The browser bar color of each theme, the same as `--bg`, which is deeper on a phone. */
const BAR_COLORS: Record<Theme, string> = { light: "#f7f7f5", dark: "#101010" };
const PHONE_BAR_COLORS: Record<Theme, string> = { light: "#ffffff", dark: "#000000" };

let currentTheme: ThemePreference = "system";

export interface CachedPreferences {
  theme: ThemePreference;
  palette: Palette;
  font: FontPreference;
  synced: boolean;
}

export function parseThemePreference(value: string | null): ThemePreference {
  return isThemePreference(value) ? value : DEFAULT_PREFERENCES.theme;
}

export function readCachedPreferences(): CachedPreferences {
  try {
    return {
      theme: parseThemePreference(localStorage.getItem(THEME_KEY)),
      palette: parsePalette(localStorage.getItem(PALETTE_KEY)),
      font: readFontPreference(localStorage.getItem(FONT_KEY), localStorage.getItem(LEGACY_FONT_KEY)),
      synced: localStorage.getItem(SYNCED_KEY) === "1",
    };
  } catch {
    return {
      theme: DEFAULT_PREFERENCES.theme,
      palette: DEFAULT_PREFERENCES.palette,
      font: DEFAULT_PREFERENCES.font,
      synced: false,
    };
  }
}

export function writeCachedPreferences(preferences: Pick<UserPreferences, "theme" | "palette" | "font">): void {
  try {
    if (preferences.theme === DEFAULT_PREFERENCES.theme) localStorage.removeItem(THEME_KEY);
    else localStorage.setItem(THEME_KEY, preferences.theme);
    if (preferences.palette === DEFAULT_PREFERENCES.palette) localStorage.removeItem(PALETTE_KEY);
    else localStorage.setItem(PALETTE_KEY, preferences.palette);
    if (preferences.font === DEFAULT_PREFERENCES.font) localStorage.removeItem(FONT_KEY);
    else localStorage.setItem(FONT_KEY, preferences.font);
    localStorage.removeItem(LEGACY_FONT_KEY);
    localStorage.setItem(SYNCED_KEY, "1");
  } catch {
    // Preferences still apply for this session even if localStorage is unavailable.
  }
}

export function markPreferencesSynced(): void {
  try {
    localStorage.setItem(SYNCED_KEY, "1");
  } catch {
    // Handled in memory by store.ts.
  }
}

/**
 * Migrates browser-local settings saved before host-synced preferences existed.
 * Runs at most once per browser, and only while the host still holds default preferences.
 */
export function legacyPreferencesToMigrate(
  server: UserPreferences,
  cached: CachedPreferences,
): UpdatePreferencesRequest | null {
  if (cached.synced) return null;
  const serverIsDefault =
    server.theme === DEFAULT_PREFERENCES.theme &&
    server.font === DEFAULT_PREFERENCES.font;
  if (!serverIsDefault) return null;

  const patch: UpdatePreferencesRequest = {};
  if (cached.theme !== DEFAULT_PREFERENCES.theme) patch.theme = cached.theme;
  if (cached.font !== DEFAULT_PREFERENCES.font) patch.font = cached.font;
  return Object.keys(patch).length > 0 ? patch : null;
}

function resolve(setting: ThemePreference): Theme {
  return setting === "system" ? (dark?.matches ? "dark" : "light") : setting;
}

export function applyTheme(setting: ThemePreference = readCachedPreferences().theme): void {
  currentTheme = setting;
  if (typeof document === "undefined") return;
  const theme = resolve(setting);
  document.documentElement.dataset.theme = theme;
  document.documentElement.style.colorScheme = theme;
  let bar = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (!bar) {
    bar = document.createElement("meta");
    bar.name = "theme-color";
    document.head.append(bar);
  }
  bar.content = (phone?.matches ? PHONE_BAR_COLORS : BAR_COLORS)[theme];
}

export function applyFont(font: FontPreference = readCachedPreferences().font): void {
  if (typeof document === "undefined") return;
  document.documentElement.dataset.font = font;
}

/** Sets the accent (styles.css reads `data-palette`) and the browser tab's icon. */
export function applyPalette(palette: Palette = readCachedPreferences().palette): void {
  if (typeof document === "undefined") return;
  document.documentElement.dataset.palette = palette;
  applyFavicon(palette);
}

export function applyPreferences(preferences: Pick<UserPreferences, "theme" | "palette" | "font">): void {
  applyTheme(preferences.theme);
  applyPalette(preferences.palette);
  applyFont(preferences.font);
}

/**
 * Extra space above the top bars of the installed app, in pixels. Recent iOS versions blur
 * a band below the status bar in Home Screen web apps, and this moves controls out of it.
 * It depends on the phone, so each device keeps its own value instead of syncing it.
 */
const TOP_PADDING_KEY = "skishes.appTopPadding";
export const APP_TOP_PADDING_MAX = 48;

export function readAppTopPadding(): number {
  try {
    const value = Number(localStorage.getItem(TOP_PADDING_KEY));
    return Number.isFinite(value) ? Math.min(Math.max(Math.round(value), 0), APP_TOP_PADDING_MAX) : 0;
  } catch {
    return 0;
  }
}

/** Sets the extra top padding, which styles.css uses only in the installed app. */
export function applyAppTopPadding(px: number = readAppTopPadding()): void {
  if (typeof document === "undefined") return;
  document.documentElement.style.setProperty("--app-top-padding", `${px}px`);
}

export function writeAppTopPadding(px: number): void {
  applyAppTopPadding(px);
  try {
    if (px === 0) localStorage.removeItem(TOP_PADDING_KEY);
    else localStorage.setItem(TOP_PADDING_KEY, String(px));
  } catch {
    // The padding still applies for this session.
  }
}

if (typeof window !== "undefined") {
  // Follow the system while the theme setting is "system".
  dark?.addEventListener("change", () => {
    if (currentTheme === "system") applyTheme("system");
  });
  phone?.addEventListener("change", () => applyTheme(currentTheme));
}
