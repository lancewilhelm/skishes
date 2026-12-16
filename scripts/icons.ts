// Redraws the fixed app icons in apps/web/public/icons from the Bubblegum palette.
// The browser tab's icon follows each person's palette at run time (see apps/web/src/brand.ts),
// but these files cannot: the installed app, the Home Screen, and notifications use them.
//
//   bun scripts/icons.ts
//
// It renders the PNGs with headless Chrome, because the icon uses SVG filters. Set CHROME to
// the browser's path if it is not in the default macOS location.

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_PALETTE, faviconSvg, iconSvg } from "../apps/web/src/brand.ts";

const chrome = process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const out = join(import.meta.dir, "../apps/web/public/icons");
// icon.svg is the installed app's icon at any size. favicon.svg is the flat copy that
// index.html gives the browser tab before theme.ts picks the person's palette.
writeFileSync(join(out, "icon.svg"), `${iconSvg(DEFAULT_PALETTE)}\n`);
writeFileSync(join(out, "favicon.svg"), `${faviconSvg(DEFAULT_PALETTE)}\n`);

/**
 * `scale` is the icon's share of the image. A background makes the image opaque: iOS fills a
 * transparent Home Screen icon with black, and a maskable icon must fill its whole square.
 * A maskable icon keeps the letter inside the middle circle that every mask shows.
 */
const PNGS = [
  { file: "icon-192.png", size: 192, scale: 1, background: null },
  { file: "icon-512.png", size: 512, scale: 1, background: null },
  { file: "apple-touch-icon.png", size: 180, scale: 0.8, background: "#101010" },
  { file: "icon-maskable-512.png", size: 512, scale: 0.66, background: "#101010" },
];

const work = mkdtempSync(join(tmpdir(), "skishes-icons-"));
try {
  for (const png of PNGS) {
    const icon = Math.round(png.size * png.scale);
    const page = join(work, `${png.file}.html`);
    writeFileSync(
      page,
      `<!doctype html><style>html,body{margin:0;width:${png.size}px;height:${png.size}px;overflow:hidden;` +
        `background:${png.background ?? "transparent"};display:grid;place-items:center}</style>` +
        iconSvg(DEFAULT_PALETTE, "skish", icon),
    );
    const run = Bun.spawnSync([
      chrome,
      "--headless=new",
      "--disable-gpu",
      "--hide-scrollbars",
      "--force-device-scale-factor=1",
      "--default-background-color=00000000",
      `--window-size=${png.size},${png.size}`,
      `--screenshot=${join(out, png.file)}`,
      `file://${page}`,
    ]);
    if (run.exitCode !== 0) throw new Error(`Chrome could not draw ${png.file}: ${run.stderr.toString()}`);
    console.log(`wrote ${png.file}`);
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}
