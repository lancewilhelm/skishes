/**
 * Where avatars look while they rest: the person's choice in Settings → Appearance. Bots read
 * it on each frame, and Little Skishes read it from CSS variables on the page.
 */
import type { AvatarGaze } from "@skishes/protocol";

let rest: AvatarGaze = { x: 0, y: 0 };

export function restGaze(): AvatarGaze {
  return rest;
}

/** Turns every resting avatar on the page toward `gaze`. */
export function setRestGaze(gaze: AvatarGaze): void {
  rest = gaze;
  const style = document.documentElement.style;
  style.setProperty("--rest-x", String(gaze.x));
  style.setProperty("--rest-y", String(gaze.y));
}

/**
 * Where an avatar looks when a nearby pointer pulls it by `pull`, from -1 to 1 on each axis.
 * The pointer wins as it comes closer, and the resting direction shows for the rest.
 */
export function lookWith(pull: AvatarGaze, gaze: AvatarGaze): AvatarGaze {
  const weight = restWeight(pull);
  return { x: pull.x + gaze.x * weight, y: pull.y + gaze.y * weight };
}

/** How much of the resting direction still shows under a pointer's pull: all of it with no pull, and none with a full one. */
export function restWeight(pull: AvatarGaze): number {
  return Math.max(0, 1 - Math.hypot(pull.x, pull.y));
}

/** A direction in words, for screen readers, such as "30% left and 20% up". */
export function describeGaze(gaze: AvatarGaze): string {
  const parts = [
    gaze.x ? `${Math.round(Math.abs(gaze.x) * 100)}% ${gaze.x < 0 ? "left" : "right"}` : "",
    gaze.y ? `${Math.round(Math.abs(gaze.y) * 100)}% ${gaze.y < 0 ? "up" : "down"}` : "",
  ].filter(Boolean);
  return parts.length ? parts.join(" and ") : "Straight ahead";
}
