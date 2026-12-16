// The app icon: a glossy bubble "S" in a white sticker border, drawn from a shared palette.
// Each palette also sets the accent in styles.css and an avatar glow in avatar/palette.ts.

import { DEFAULT_PALETTE, isPalette, PALETTES, type Palette } from "@skishes/protocol";

interface IconColors {
  /** The body's top-left color. */
  a: string;
  /** The body's bottom-right color. */
  b: string;
  /** A deeper tone for the shaded edge. */
  shade: string;
}

export const PALETTE_COLORS: Record<Palette, IconColors> = {
  bubblegum: { a: "#ff2fc0", b: "#ff7a36", shade: "#e3106a" },
  lagoon: { a: "#00b4ff", b: "#00e8cc", shade: "#0072d4" },
  marigold: { a: "#ffd83a", b: "#ff7410", shade: "#ff6400" },
  grape: { a: "#9a2bff", b: "#ff3fae", shade: "#7015e0" },
  lime: { a: "#33d94c", b: "#d8f20e", shade: "#16a83a" },
  aurora: { a: "#3b3cf2", b: "#16d8c6", shade: "#2a17cc" },
  mono: { a: "#ececea", b: "#8e8e8c", shade: "#5f5f5d" },
};

export const PALETTE_LABELS: Record<Palette, string> = {
  bubblegum: "Bubblegum",
  lagoon: "Lagoon",
  marigold: "Marigold",
  grape: "Grape",
  lime: "Lime",
  aurora: "Aurora",
  mono: "Mono",
};

export { DEFAULT_PALETTE, PALETTES, type Palette };

export function parsePalette(value: string | null): Palette {
  return isPalette(value) ? value : DEFAULT_PALETTE;
}

// The letter's outline, fitted from the approved artwork. It spans about 20–426 by 20–574.
const S_PATH =
  "M230.1 19.9C298.7 19.9 383.4 49.4 401.6 123.6C406.8 145.1 405 167.7 395.5 187.8C376.7 227.4 319.8 245 282.6 220.1C266.3 209.1 260.9 188.5 245.7 178.9C233.4 171.1 211.8 174.9 211.7 192.6C211.6 211.3 236.8 221.6 250.9 227.8C294.7 247.2 342.1 260.1 377.9 293.6C444.1 355.3 438.9 465.3 370.8 523.8C327.2 561.3 268.8 574.8 212.5 573.8C131.6 572.5 30.9 529.4 21.1 438.4C18.8 417.5 21.1 395 31 376.2C54.1 332.4 114.9 315 156.3 344.3C173.8 356.7 180 377.7 195.7 391.4C209.4 403.2 237.7 405.1 242 382.7C245.5 364.1 225.9 352.5 212 345.5C172 325.1 128.4 313.8 93.6 284.3C28.5 229.2 30.9 125.3 92.1 68.3C129.2 33.9 180.5 19.8 230.1 19.9Z";

// White gloss streaks: [path, stroke width, opacity]. They are white, so they suit every palette.
const GLOSS: [string, number, number][] = [
  ["M80 200C74 140 108 86 170 68", 24, 0.62],
  ["M202 54C216 50 232 50 246 54", 20, 0.62],
  ["M368 112C378 132 374 156 356 172", 12, 0.55],
  ["M58 410C58 386 76 368 104 364", 20, 0.62],
  ["M226 440C246 436 266 424 276 404", 12, 0.5],
  ["M392 360C406 410 392 462 350 498", 18, 0.5],
  ["M286 521L300 518", 14, 0.7],
];

/**
 * The icon as SVG markup. `id` prefixes the ids of its gradient, clip, and filters, so
 * that several icons can share one page.
 */
export function iconSvg(palette: Palette, id = "skish", size?: number): string {
  const c = PALETTE_COLORS[palette];
  const gloss = GLOSS.map(([d, w, o]) => `<path d="${d}" stroke-width="${w}" stroke-opacity="${o}"/>`).join("");
  const dims = size ? ` width="${size}" height="${size}"` : "";
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-97 -23 640 640"${dims}>` +
    `<defs>` +
    `<path id="${id}-s" d="${S_PATH}"/>` +
    `<clipPath id="${id}-clip"><use href="#${id}-s"/></clipPath>` +
    `<linearGradient id="${id}-body" gradientUnits="userSpaceOnUse" x1="70" y1="40" x2="380" y2="560">` +
    `<stop offset="0" stop-color="${c.a}"/><stop offset="1" stop-color="${c.b}"/></linearGradient>` +
    // A soft light in the middle of each stroke.
    `<filter id="${id}-tube" x="-10%" y="-10%" width="120%" height="120%">` +
    `<feMorphology in="SourceAlpha" operator="erode" radius="40"/><feGaussianBlur stdDeviation="22"/>` +
    `<feOffset dx="-8" dy="-10" result="core"/><feFlood flood-color="#fff" flood-opacity=".14"/>` +
    `<feComposite operator="in" in2="core"/></filter>` +
    // A band of the shade color along every edge, which gives the letter its depth.
    `<filter id="${id}-edge" x="-10%" y="-10%" width="120%" height="120%">` +
    `<feGaussianBlur in="SourceAlpha" stdDeviation="24" result="blur"/>` +
    `<feComposite in="blur" in2="SourceAlpha" operator="arithmetic" k2="-1" k3="1" result="band"/>` +
    `<feFlood flood-color="${c.shade}"/><feComposite operator="in" in2="band"/></filter>` +
    `</defs>` +
    `<use href="#${id}-s" fill="#fff" stroke="#fff" stroke-width="64" stroke-linejoin="round"/>` +
    `<use href="#${id}-s" fill="url(#${id}-body)"/>` +
    `<g clip-path="url(#${id}-clip)">` +
    `<use href="#${id}-s" filter="url(#${id}-tube)"/>` +
    `<use href="#${id}-s" filter="url(#${id}-edge)"/>` +
    `</g>` +
    `<g fill="none" stroke="#fff" stroke-linecap="round">${gloss}</g>` +
    `</svg>`
  );
}

/**
 * A flat copy of the icon for the browser tab. Some browsers, such as Ardia, draw a tab's SVG
 * icon only when it is plain paths and gradients, and show a letter for anything with `use`,
 * `clipPath`, `filter`, or `mask`. So this copy repeats the outline instead of using `use`,
 * and a shade-colored stroke under the body stands in for the edge filter. The soft light
 * from the tube filter is left out, because it can't be seen at tab size.
 */
export function faviconSvg(palette: Palette): string {
  const c = PALETTE_COLORS[palette];
  const gloss = GLOSS.map(([d, w, o]) => `<path d="${d}" stroke-width="${w}" stroke-opacity="${o}"/>`).join("");
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-97 -23 640 640">` +
    `<defs><linearGradient id="body" gradientUnits="userSpaceOnUse" x1="70" y1="40" x2="380" y2="560">` +
    `<stop offset="0" stop-color="${c.a}"/><stop offset="1" stop-color="${c.b}"/></linearGradient></defs>` +
    `<path d="${S_PATH}" fill="#fff" stroke="#fff" stroke-width="64" stroke-linejoin="round"/>` +
    `<path d="${S_PATH}" fill="none" stroke="${c.shade}" stroke-width="28" stroke-linejoin="round"/>` +
    `<path d="${S_PATH}" fill="url(#body)"/>` +
    `<g fill="none" stroke="#fff" stroke-linecap="round">${gloss}</g>` +
    `</svg>`
  );
}

/** Points the browser tab's icon at the palette's icon. */
export function applyFavicon(palette: Palette): void {
  if (typeof document === "undefined") return;
  let link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
  if (!link) {
    link = document.createElement("link");
    link.rel = "icon";
    document.head.append(link);
  }
  link.type = "image/svg+xml";
  link.href = `data:image/svg+xml,${encodeURIComponent(faviconSvg(palette))}`;
}
