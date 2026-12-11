/**
 * The shared color palettes. Each one colors the app icon (the bubble "S"), the accent of
 * the interface, and an avatar glow of the same name. Bubblegum is the default.
 * The colors themselves live in the web app (`apps/web/src/brand.ts` and `styles.css`).
 */
export const PALETTES = ["bubblegum", "lagoon", "marigold", "grape", "lime", "aurora", "mono"] as const;
export type Palette = (typeof PALETTES)[number];

export const DEFAULT_PALETTE: Palette = "bubblegum";

/**
 * Glows that older builds offered, and the palette that replaced each one. Saved avatars
 * that use an old name read as the new one.
 */
export const LEGACY_GLOWS: Readonly<Record<string, Palette>> = {
  sunset: "bubblegum",
  ember: "marigold",
  dusk: "grape",
};

export function isPalette(value: unknown): value is Palette {
  return typeof value === "string" && (PALETTES as readonly string[]).includes(value);
}
