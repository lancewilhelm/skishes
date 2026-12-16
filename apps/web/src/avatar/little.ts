/**
 * Little Skishes: a flat body in one avatar color with two small dark eyes. The drawing is
 * plain SVG in a 100 by 100 box, and the moods are CSS animations in styles.css, so many of
 * them cost little on one page. See docs/avatars.md.
 */
import type { AvatarColor, LittleAvatar, LittleFace, LittleShape } from "@skishes/protocol";
import type { AvatarState } from "./engine.ts";
import { flatFill, luminance } from "./palette.ts";

/** The six looks of a Little Skish. Every avatar state maps to one of them. */
export type LittleMood = "idle" | "think" | "work" | "wait" | "happy" | "sleep";

export const LITTLE_SHAPE_INFO: Record<LittleShape, { label: string; outline: string }> = {
  squircle: { label: "Squircle", outline: '<rect width="100" height="100" rx="32.4"/>' },
  circle: { label: "Circle", outline: '<circle cx="50" cy="50" r="50"/>' },
  puddle: { label: "Puddle", outline: '<path d="M2 46C9 17 34-4 63 3S103 37 97 64 72 100 42 98-5 76 2 46Z"/>' },
  pill: { label: "Pill", outline: '<rect y="13" width="100" height="74" rx="37"/>' },
  mochi: { label: "Mochi", outline: '<path d="M0 63C0 32 21 7 50 7S100 32 100 63Q100 93 70 93H30Q0 93 0 63"/>' },
};

export const LITTLE_FACE_LABELS: Record<LittleFace, string> = {
  pills: "Pills",
  dots: "Dots",
  wide: "Wide set",
  smile: "Smile",
  cheeks: "Cheeks",
};

export const LITTLE_MOOD_LABELS: Record<LittleMood, string> = {
  idle: "Idle",
  think: "Thinking",
  work: "Working",
  wait: "Your turn",
  happy: "Happy",
  sleep: "Sleeping",
};

/**
 * Which look an avatar state shows. A request that waits for the person is "your turn". The
 * gestures, such as a saved memory, play the happy hop while they last.
 */
export function littleMood(state: AvatarState): LittleMood {
  switch (state) {
    case "thinking":
      return "think";
    case "working":
    case "waiting":
    case "speaking":
      return "work";
    case "question":
    case "blocked":
      return "wait";
    case "done":
    case "sending":
    case "receiving":
    case "filed":
    case "scheduled":
      return "happy";
    case "asleep":
      return "sleep";
    default:
      return "idle";
  }
}

/** The body's fill and the eyes' color. Ink follows the theme, so its eyes use the page color. */
export function littleColors(color: AvatarColor): { fill: string; eye: string } {
  const fill = flatFill(color);
  if (!/^#[0-9a-f]{6}$/i.test(fill)) return { fill, eye: "var(--bg)" };
  const light = luminance(fill);
  // White eyes on dark bodies, near-black on middle tones, and soft black on light ones.
  return { fill, eye: light < 0.18 ? "#ffffff" : light < 0.32 ? "#131313" : "rgba(0,0,0,.72)" };
}

const round = (n: number) => Math.round(n * 10) / 10;

/**
 * The SVG inside a Little Skish: its body and its face, with groups that the mood classes in
 * styles.css animate. `.lsk-art` holds the whole avatar, `.lsk-look` moves the face, and
 * `.lsk-lids` holds the eyes, which blink.
 */
export function littleSvg(avatar: Pick<LittleAvatar, "shape" | "face">, mood: LittleMood): string {
  const shape = LITTLE_SHAPE_INFO[avatar.shape ?? "squircle"];
  const face = avatar.face ?? "pills";
  const gap = face === "wide" ? 14 : 7.6;
  const height = mood === "work" ? 10 : mood === "wait" ? 26 : face === "dots" ? 11 : 21;
  const closed = mood === "happy" || mood === "sleep";
  const eyes = [-gap, gap]
    .map((x) =>
      closed
        ? `<path d="M${round(x - 5)} 0q5 ${mood === "happy" ? -10 : 8} 10 0" stroke="currentColor" stroke-width="5" fill="none" stroke-linecap="round"/>`
        : `<rect x="${round(x - 5.4)}" y="${round(-height / 2)}" width="10.8" height="${height}" rx="5.4"/>`,
    )
    .join("");
  const extra =
    face === "smile"
      ? '<path d="M-6 16q6 7 12 0" stroke="currentColor" stroke-width="3.7" fill="none" stroke-linecap="round"/>'
      : face === "cheeks"
        ? '<path d="M-23 9h6M17 9h6" stroke="#ff5576" stroke-width="6" stroke-linecap="round"/>'
        : "";
  const x = 50 + (mood === "think" ? 9 : 0);
  const y = 50 + (face === "smile" ? -5 : 0) + MOOD_RAISE[mood];
  return `<g class="lsk-art">${shape.outline}<g transform="translate(${x} ${y})" fill="currentColor"><g class="lsk-look"><g class="lsk-lids">${eyes}</g>${extra}</g></g></g>`;
}

/** How far each mood moves the face: up to think, down to work. */
const MOOD_RAISE: Record<LittleMood, number> = { idle: 0, think: -10, work: 7, wait: -2, happy: 0, sleep: 5 };
