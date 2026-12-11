import type { UsageWindow } from "@skishes/protocol";

/** How a window's use compares with steady use over the same window. */
export type Pace = "ahead" | "on" | "under";

/** How much of the window has passed, from 0 to 1, or null when Skishes cannot tell. */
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

/** Whether the bars show how much is used or how much is left. Each device keeps its own choice. */
export type UsageView = "used" | "remaining";

const VIEW_KEY = "skishes.usageView";
const viewListeners = new Set<() => void>();

export function readUsageView(): UsageView {
  try {
    return localStorage.getItem(VIEW_KEY) === "remaining" ? "remaining" : "used";
  } catch {
    return "used";
  }
}

export function setUsageView(view: UsageView): void {
  try {
    if (view === "used") localStorage.removeItem(VIEW_KEY);
    else localStorage.setItem(VIEW_KEY, view);
  } catch {
    // Without storage the choice lasts until the page reloads.
    fallbackView = view;
  }
  for (const listener of viewListeners) listener();
}

let fallbackView: UsageView | null = null;

/** Calls the listener when this page or another tab changes the view. */
export function subscribeUsageView(listener: () => void): () => void {
  viewListeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key === VIEW_KEY) listener();
  };
  addEventListener("storage", onStorage);
  return () => {
    viewListeners.delete(listener);
    removeEventListener("storage", onStorage);
  };
}

export function currentUsageView(): UsageView {
  return fallbackView ?? readUsageView();
}

/**
 * What a bar shows in a view: the filled share, and where the even-pace mark goes. Used
 * fills with use and marks the time that has passed. Remaining fills with what is left and
 * marks the time that is left. Use is ahead of pace when a used fill passes its mark, or
 * when a remaining fill stops short of it.
 */
export function barShares(window: UsageWindow, now: number, view: UsageView): { fill: number; mark: number | null } {
  const used = Math.max(0, Math.min(100, window.usedPercent));
  const elapsed = elapsedShare(window, now);
  if (view === "used") return { fill: used, mark: elapsed === null ? null : elapsed * 100 };
  return { fill: 100 - used, mark: elapsed === null ? null : (1 - elapsed) * 100 };
}
