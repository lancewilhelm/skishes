import type { UsageWindow } from "@staf/protocol";

/** How a window's use compares with steady use over the same window. */
export type Pace = "ahead" | "on" | "under";

/** How much of the window has passed, from 0 to 1, or null when Staf cannot tell. */
export function elapsedShare(window: UsageWindow, now: number): number | null {
  if (window.resetsAt === undefined || !window.windowMinutes) return null;
  const length = window.windowMinutes * 60_000;
  return Math.max(0, Math.min(1, (length - (window.resetsAt - now)) / length));
}

/** Ahead when use is more than five points past steady use, under when it is more than five points behind. */
export function paceOf(window: UsageWindow, now: number): Pace | null {
  const elapsed = elapsedShare(window, now);
  if (elapsed === null) return null;
  const gap = window.usedPercent - elapsed * 100;
  return gap > 5 ? "ahead" : gap < -5 ? "under" : "on";
}

/** A short time until the window resets, such as "2h 14m" or "3d 4h". */
export function formatResetsIn(window: UsageWindow, now: number): string | null {
  if (window.resetsAt === undefined) return null;
  const minutes = Math.ceil((window.resetsAt - now) / 60_000);
  if (minutes <= 0) return "now";
  const days = Math.floor(minutes / (24 * 60));
  const hours = Math.floor((minutes % (24 * 60)) / 60);
  const rest = minutes % 60;
  if (days > 0) return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
  if (hours > 0) return rest > 0 ? `${hours}h ${rest}m` : `${hours}h`;
  return `${rest}m`;
}
