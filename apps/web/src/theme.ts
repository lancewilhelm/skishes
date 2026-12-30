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
import { activityColors, PALETTE_ACCENTS, type AvatarAccent } from "./accent.ts";
import { applyFavicon, parsePalette, type Palette } from "./brand.ts";
import { PHONE_LAYOUT } from "./hooks.ts";
import { readStorage, writeStorage } from "./storage.ts";

type Theme = "light" | "dark";

const THEME_KEY = "skishes.theme";
const FONT_KEY = "skishes.font";
const PALETTE_KEY = "skishes.palette";
/** Set to "0" while the accent does not follow the open agent's avatar. */
const AVATAR_ACCENT_KEY = "skishes.avatarAccent";
/** Set to "0" while the cursor in the message box keeps the color of the text. */
const ACCENT_CURSOR_KEY = "skishes.accentCursor";
/** The avatar accent that applied last, as JSON, so index.html can draw it before React mounts. */
const ACCENT_KEY = "skishes.accent";
/** Older builds cached the new-chat heading font here. */
const LEGACY_FONT_KEY = "skishes.heroFont";
const SYNCED_KEY = "skishes.prefsSynced";
const dark = typeof window !== "undefined" ? window.matchMedia("(prefers-color-scheme: dark)") : null;
const phone = typeof window !== "undefined" ? window.matchMedia(PHONE_LAYOUT) : null;
/** The browser bar color of each theme, the same as `--bg`, which is deeper on a phone. */
const BAR_COLORS: Record<Theme, string> = { light: "#f7f7f5", dark: "#101010" };
const PHONE_BAR_COLORS: Record<Theme, string> = { light: "#ffffff", dark: "#000000" };

let currentTheme: ThemePreference = "system";
let currentPalette: Palette | null = null;
/** The open agent's avatar accent, or null to use the palette. */
let currentAccent: AvatarAccent | null = typeof window !== "undefined" ? readCachedAvatarAccent() : null;

interface CachedPreferences {
  theme: ThemePreference;
  palette: Palette;
  avatarAccent: boolean;
  accentCursor: boolean;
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
      avatarAccent: localStorage.getItem(AVATAR_ACCENT_KEY) !== "0",
      accentCursor: localStorage.getItem(ACCENT_CURSOR_KEY) !== "0",
      font: readFontPreference(localStorage.getItem(FONT_KEY), localStorage.getItem(LEGACY_FONT_KEY)),
      synced: localStorage.getItem(SYNCED_KEY) === "1",
    };
  } catch {
    const { theme, palette, avatarAccent, accentCursor, font } = DEFAULT_PREFERENCES;
    return { theme, palette, avatarAccent, accentCursor, font, synced: false };
  }
}

type AppliedPreferences = Pick<UserPreferences, "theme" | "palette" | "avatarAccent" | "accentCursor" | "font">;

export function writeCachedPreferences(preferences: AppliedPreferences): void {
  try {
    if (preferences.theme === DEFAULT_PREFERENCES.theme) localStorage.removeItem(THEME_KEY);
    else localStorage.setItem(THEME_KEY, preferences.theme);
    if (preferences.palette === DEFAULT_PREFERENCES.palette) localStorage.removeItem(PALETTE_KEY);
    else localStorage.setItem(PALETTE_KEY, preferences.palette);
    if (preferences.avatarAccent) localStorage.removeItem(AVATAR_ACCENT_KEY);
    else localStorage.setItem(AVATAR_ACCENT_KEY, "0");
    if (preferences.accentCursor) localStorage.removeItem(ACCENT_CURSOR_KEY);
    else localStorage.setItem(ACCENT_CURSOR_KEY, "0");
    if (preferences.font === DEFAULT_PREFERENCES.font) localStorage.removeItem(FONT_KEY);
    else localStorage.setItem(FONT_KEY, preferences.font);
    localStorage.removeItem(LEGACY_FONT_KEY);
    localStorage.setItem(SYNCED_KEY, "1");
  } catch {
    // Preferences still apply for this session even if localStorage is unavailable.
  }
}

export function markPreferencesSynced(): void {
  writeStorage("localStorage", SYNCED_KEY, "1");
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
  renderAccent();
}

export function applyFont(font: FontPreference = readCachedPreferences().font): void {
  if (typeof document === "undefined") return;
  document.documentElement.dataset.font = font;
}

/** Gives the cursor in the message box the accent, or the color of the text (see styles.css). */
export function applyAccentCursor(on: boolean = readCachedPreferences().accentCursor): void {
  if (typeof document === "undefined") return;
  document.documentElement.dataset.cursor = on ? "accent" : "text";
}

/** Sets the browser tab's icon, and the accent unless the open agent's avatar sets it. */
export function applyPalette(palette: Palette = readCachedPreferences().palette): void {
  currentPalette = palette;
  if (typeof document === "undefined") return;
  applyFavicon(palette);
  renderAccent();
}

/**
 * Sets the accent from the open agent's avatar, or gives it back to the palette with null.
 * It also caches the accent so that the next page load draws it before the agents load.
 */
export function applyAvatarAccent(accent: AvatarAccent | null): void {
  if (JSON.stringify(accent) === JSON.stringify(currentAccent)) return;
  currentAccent = accent;
  writeStorage("localStorage", ACCENT_KEY, accent ? JSON.stringify(accent) : null);
  renderAccent();
}

/** The cached avatar accent, while the setting is on. index.html reads the same keys. */
export function readCachedAvatarAccent(): AvatarAccent | null {
  try {
    if (localStorage.getItem(AVATAR_ACCENT_KEY) === "0") return null;
    const value = JSON.parse(localStorage.getItem(ACCENT_KEY) ?? "null") as unknown;
    if (typeof value !== "object" || value === null) return null;
    const v = value as Record<string, unknown>;
    if (typeof v.palette === "string") return { palette: parsePalette(v.palette) };
    const hex = /^#[0-9a-f]{6}$/i;
    if (typeof v.light === "string" && typeof v.dark === "string" && hex.test(v.light) && hex.test(v.dark)) {
      return { light: v.light, dark: v.dark };
    }
  } catch {
    // Fall back to the palette.
  }
  return null;
}

/**
 * Points the accent at a palette (styles.css reads `data-palette`), or at a solid avatar
 * color, which goes on the root element's style and so wins over every palette rule. The tone
 * for text that marks a working agent follows it.
 */
function renderAccent(): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  const theme: Theme = root.dataset.theme === "dark" ? "dark" : "light";
  const accent = currentAccent;
  const palette = accent && "palette" in accent ? accent.palette : (currentPalette ?? readCachedPreferences().palette);
  root.dataset.palette = palette;
  if (accent && "light" in accent) root.style.setProperty("--accent", accent[theme]);
  else root.style.removeProperty("--accent");
  root.style.setProperty("--private", PALETTE_ACCENTS[currentPalette ?? readCachedPreferences().palette][theme]);
  root.style.setProperty("--activity", activityColors(accent ?? { palette })[theme]);
}

export function applyPreferences(preferences: AppliedPreferences): void {
  applyTheme(preferences.theme);
  applyPalette(preferences.palette);
  applyAccentCursor(preferences.accentCursor);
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
  const value = Number(readStorage("localStorage", TOP_PADDING_KEY));
  return Number.isFinite(value) ? Math.min(Math.max(Math.round(value), 0), APP_TOP_PADDING_MAX) : 0;
}

/** Sets the extra top padding, which styles.css uses only in the installed app. */
function applyAppTopPadding(px: number = readAppTopPadding()): void {
  if (typeof document === "undefined") return;
  document.documentElement.style.setProperty("--app-top-padding", `${px}px`);
}

export function writeAppTopPadding(px: number): void {
  applyAppTopPadding(px);
  writeStorage("localStorage", TOP_PADDING_KEY, px === 0 ? null : String(px));
}

if (typeof window !== "undefined") {
  // Follow the system while the theme setting is "system".
  dark?.addEventListener("change", () => {
    if (currentTheme === "system") applyTheme("system");
  });
  phone?.addEventListener("change", () => applyTheme(currentTheme));
}
