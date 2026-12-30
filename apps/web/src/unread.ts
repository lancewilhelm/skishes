import type { Message, ThreadSummary } from "@skishes/protocol";
import { formatDayTime, formatTime, sameDay, type DateOptions } from "./dates.ts";

/** Where the person left off when they opened a conversation that had new messages. */
export interface NewLine {
  threadId: string;
  /** Unix time in milliseconds up to which they had read, or undefined when they had never read it. */
  readAt: number | undefined;
  /** How many messages were new when the conversation opened. */
  count: number;
}

/**
 * Whether a message is news from an agent: a finished or failed answer that shows something, a
 * scheduled report, or a task notice. `UNREAD_MESSAGES` in the host's store.ts counts the same ones.
 */
function isNews(message: Message): boolean {
  if (message.role === "card") return message.card?.kind === "report" || message.card?.kind === "task-notice";
  if (message.role !== "assistant") return false;
  return message.status === "failed" || (message.status === "complete" && (message.text !== "" || message.attachments.length > 0));
}

/** The ID of the first message that arrived after the person left off, or null when none is loaded. */
export function firstNewMessage(messages: readonly Message[], line: NewLine | null): string | null {
  if (!line) return null;
  const after = line.readAt ?? 0;
  return messages.find((message) => isNews(message) && (message.completedAt ?? message.createdAt) > after)?.id ?? null;
}

/** What the line above the new messages says: "2 new since 8:02 AM", with the day when it was not today. */
export function newLineLabel({ count, readAt }: NewLine, { now = Date.now(), locale }: DateOptions = {}): string {
  if (readAt === undefined) return `${count} new`;
  return `${count} new since ${sameDay(readAt, now) ? formatTime(readAt, { locale }) : formatDayTime(readAt, { now, locale, inSentence: true })}`;
}
/**
 * A thread as it arrived from the host, unless this tab already knows that the person read further.
 * A response that the host wrote before the read can arrive after it, and would bring the old
 * messages back as new.
 */
export function withLatestRead(known: ThreadSummary | undefined, arrived: ThreadSummary): ThreadSummary {
  if (!known || (known.readAt ?? 0) <= (arrived.readAt ?? 0)) return arrived;
  return { ...arrived, readAt: known.readAt, unread: known.unread, unseenProposals: known.unseenProposals };
}