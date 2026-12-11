import { CONFETTI_INTENSITY, type UserPreferences } from "@skishes/protocol";
import { createConfetti, type Confetti } from "./confetti.ts";

/** The tray's kick when it throws: a spring that lands a little past and comes back. */
export const POP_MS = 520;
export const POP_CURVE = "cubic-bezier(.34, 1.56, .64, 1)";
/** How fast a letter of the level's name grows in. */
export const SNAP_MS = 280;
export const SNAP_CURVE = "cubic-bezier(.22, 1, .36, 1)";

const TICKS = CONFETTI_INTENSITY.max;
const UP = -Math.PI / 2;
const mix = (from: number, to: number, amount: number) => from + (to - from) * amount;

/** Thanks this near the start of a message count however long the rest of it is. */
const NEAR_START = 80;
/** Thanks later in a message count only when the message is this short. Otherwise it is a request that ends politely. */
const LONGEST_THANKS = 160;
const GRATITUDE = new RegExp(
  "\\b(" + [
    "thanks?", "thank\\s*(you|u|ya|yo)", "thx", "thnx", "tnx", "ty", "tysm", "tyvm", "thankee",
    "(much|greatly|really) appreciated", "appreciate (it|that|this|you|ya|u)",
    "you('| a)?re (the best|awesome|amazing|a star|a legend|a lifesaver|a genius)", "ur the best",
    "you rock", "(great|nice|good|amazing|awesome) (job|work|one)", "well done", "nailed it", "cheers",
    "merci", "gracias", "danke", "grazie", "obrigad[oa]", "arigato",
  ].join("|") + ")\\b",
  "gi",
);
/**
 * A word of praise that opens a message on its own, such as "Cool!" or "Perfect, now…". The word must end its own
 * phrase, so "Cool down the room" and "Great Britain" do not count.
 */
const PRAISE_OPENER = new RegExp(
  "^\\W*((oh|ok|okay|wow|yes|yeah|ah)[\\s,!.]+)?(" + [
    "cool", "nice", "perfect", "awesome", "great", "sweet", "amazing", "excellent", "brilliant", "fantastic",
    "wonderful", "beautiful", "lovely", "neat", "rad", "superb", "splendid", "outstanding", "incredible",
    "bravo", "yay", "woo+(hoo+)?", "(hell|heck) yeah", "let'?s go+", "love (it|this|that)", "so good",
    "very nice", "very cool", "super cool", "looks (great|good|perfect|awesome|amazing)",
  ].join("|") + ")\\s*([!.,;:\u2014\u2013-]|$)",
  "i",
);
/** Thanks that turn something down, or that come before the work is done. */
const NOT_THANKS = /\b(no|nope|nah)[\s,!.]+thank|\bthanks? in advance\b|\bthank you in advance\b/i;

/**
 * True when a message reads as a thank-you or praise, such as "thanks!", "Cool! Next, …", or "perfect, you're the
 * best". Praise that opens the message counts at any length. Thanks later on counts only in a short message.
 */
export function isThanks(text: string): boolean {
  const message = text.trim().replace(/[\u2018\u2019]/g, "'");
  if (!message || NOT_THANKS.test(message)) return false;
  if (PRAISE_OPENER.test(message)) return true;
  for (const match of message.matchAll(GRATITUDE)) {
    if (match.index < NEAR_START || message.length <= LONGEST_THANKS) return true;
  }
  return false;
}

/** One full-window sheet for every throw, in front of everything and never in the way of a click. */
let sheet: { canvas: HTMLCanvasElement; confetti: Confetti } | null = null;
function confettiSheet() {
  if (!sheet || !sheet.canvas.isConnected) {
    const canvas = document.createElement("canvas");
    canvas.className = "confetti-sheet";
    canvas.setAttribute("aria-hidden", "true");
    document.body.append(canvas);
    sheet = { canvas, confetti: createConfetti(canvas) };
  }
  return sheet;
}

/** A point of an element, in window pixels. */
function place(el: Element, fx = 0.5, fy = 0.5) {
  const box = el.getBoundingClientRect();
  return { x: box.left + box.width * fx, y: box.top + box.height * fy };
}

/** A few pieces that pop out of one tick of the intensity bar as the bar reaches it. */
export function popTick(slot: Element, index: number): void {
  confettiSheet().confetti.fire({
    ...place(slot, 0.5, 0.35), angle: UP, spread: 1.2, speed: 200 + index * 15,
    pieces: 1 + Math.round(index / 5), scale: 0.8, over: 0,
  });
}

/**
 * Throws confetti from an element, as much as the intensity says. A little throws a handful from the element; more
 * adds cannons from the sides of the window, and the top of the bar a shower from above. `kick` is the element that
 * takes the kick of the throw and springs back.
 */
export function celebrate(from: Element, intensity: number, kick?: Element | null): void {
  const made = confettiSheet().confetti;
  const t = (Math.min(TICKS, Math.max(1, intensity)) - 1) / (TICKS - 1);
  const wide = window.innerWidth, high = window.innerHeight;
  made.fire({
    ...place(from, 0.5, 0.25), angle: UP, spread: mix(0.95, 2.2, t), speed: mix(640, Math.max(1800, high * 2.1), t),
    pieces: Math.round(14 * Math.pow(46, t)), scale: mix(0.9, 1.2, t),
  });
  if (t > 0.42) {
    // Cannons at the sides of the window, two thirds of the way down, aimed at the top of it: the confetti opens in
    // the upper half and falls through the rest.
    const more = (t - 0.42) / 0.58, shots = Math.round(mix(26, 380, more * more));
    const volley = (after: number, lift: number, share: number) => {
      const y = high * 0.66, dx = wide * (0.4 - lift * 0.5) + 12, dy = high * (0.2 - lift * 0.5) - y, angle = Math.atan2(dy, dx);
      // A piece thrown at full strength comes to rest about a quarter of its speed away, so the throw is sized to the window.
      const speed = Math.min(4400, Math.hypot(dx, dy) * 3.9 * mix(0.75, 1, more));
      const cannon = { y, spread: 0.8, speed, pieces: Math.round(shots * share), over: 0.14, after, loose: true, scale: mix(1, 1.15, more) };
      made.fire({ ...cannon, x: -12, angle });
      made.fire({ ...cannon, x: wide + 12, angle: Math.PI - angle });
    };
    volley(0, 0, 1);
    // At the top of the bar the cannons go off twice more, each volley aimed higher and nearer its own side.
    if (t > 0.78) { volley(0.28, 0.16, 0.7); volley(0.56, 0.3, 0.55); }
  }
  if (t > 0.78) {
    // And it rains: thickest at the very top of the bar, and for a couple of seconds.
    const most = (t - 0.78) / 0.22;
    made.fire({
      x: wide / 2, y: -24, along: wide * 1.05, angle: -UP, spread: 1.3, speed: 300,
      pieces: Math.round(mix(90, 760, most * most)), over: mix(1.2, 2.3, most), scale: mix(1, 1.2, most),
    });
  }
  if (kick && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
    kick.animate(
      [{ transform: `translateY(${mix(1.5, 7, t)}px) scale(${mix(0.996, 0.982, t)})` }, { transform: "none" }],
      { duration: POP_MS, easing: POP_CURVE },
    );
  }
}

/** Throws confetti from the message box when the person sends a thank-you and has the lab on. */
export function celebrateThanks(
  text: string,
  preferences: Pick<UserPreferences, "confetti" | "confettiIntensity">,
  composer: HTMLElement | null,
): void {
  if (!preferences.confetti || !composer || !isThanks(text)) return;
  const send = composer.querySelector(".composer-button") ?? composer;
  celebrate(send, preferences.confettiIntensity, composer);
}
