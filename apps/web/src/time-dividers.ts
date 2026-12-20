import type { Message } from "@skishes/protocol";
import { formatDayTime, formatTime, sameDay } from "./dates.ts";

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

/** The time of day for a card from today, and the day as well for an older one. */
export function cardTime(at: number, now = Date.now()): string {
  return sameDay(at, now) ? formatTime(at) : formatDayTime(at, { now });
}
