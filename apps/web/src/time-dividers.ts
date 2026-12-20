import type { Message } from "@skishes/protocol";

/** How long a conversation may go quiet, in milliseconds, before the next message shows the time again. */
export const TIME_GAP_MS = 60 * 60 * 1000;

/**
 * The messages that get a time line above them: the first one shown, and each message that
 * comes on another day than the message before it, or more than an hour after it.
 */
export function timeDividers(messages: readonly Pick<Message, "id" | "createdAt">[]): Set<string> {
  const ids = new Set<string>();
  let before: number | null = null;
  for (const message of messages) {
    if (before === null || message.createdAt - before > TIME_GAP_MS || !sameDay(before, message.createdAt)) {
      ids.add(message.id);
    }
    before = message.createdAt;
  }
  return ids;
}

/**
 * The time line's text: "Today 6:17 PM", "Yesterday 5:28 AM", or "Mon, Dec 7 8:31 AM", with the
 * year for a message from another year.
 */
export function timeDividerLabel(at: number, now = Date.now(), locale?: string): string {
  const date = new Date(at);
  const time = date.toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" });
  const days = Math.round((startOfDay(now) - startOfDay(at)) / 86_400_000);
  if (days === 0) return `Today ${time}`;
  if (days === 1) return `Yesterday ${time}`;
  const sameYear = date.getFullYear() === new Date(now).getFullYear();
  const day = date.toLocaleDateString(locale, {
    weekday: "short",
    month: "short",
    day: "numeric",
    ...(sameYear ? {} : { year: "numeric" }),
  });
  return `${day} ${time}`;
}

function sameDay(a: number, b: number): boolean {
  return startOfDay(a) === startOfDay(b);
}

/** Midnight at the start of a time's day, on this device's clock. */
function startOfDay(at: number): number {
  const date = new Date(at);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

/** The time of day for a card from today, and the date as well for an older one. */
export function cardTime(timestamp: number): string {
  const date = new Date(timestamp);
  const today = new Date().toDateString() === date.toDateString();
  return today
    ? date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })
    : date.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}
