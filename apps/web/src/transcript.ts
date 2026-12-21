import type { Message, MessagePage } from "@skishes/protocol";

/**
 * Joins a conversation's newest page from the host onto the messages that this tab has loaded.
 * When the page starts inside the loaded messages, the older pages that the reader scrolled
 * back to stay in front of it. Otherwise, such as after the feed was cleared, the page replaces them.
 *
 * `before` holds the messages that were loaded when the tab asked for the page. Messages that
 * arrived after that can be newer than the page, so the ones that it lacks stay at the end.
 */
export function mergeNewest(loaded: MessagePage | undefined, page: MessagePage, before?: readonly Message[]): MessagePage {
  if (loaded && before) {
    const known = new Set([...before, ...page.messages].map((message) => message.id));
    const arrived = loaded.messages.slice(loaded.messages.findLastIndex((message) => known.has(message.id)) + 1);
    if (arrived.length > 0) page = { ...page, messages: [...page.messages, ...arrived] };
  }
  const first = page.messages[0];
  const index = first && loaded ? loaded.messages.findIndex((message) => message.id === first.id) : -1;
  if (!loaded || index < 0) return page;
  return { messages: [...loaded.messages.slice(0, index), ...page.messages], hasEarlier: loaded.hasEarlier };
}

/**
 * The loaded messages without the feed notices that link to a deleted thread, as the host
 * deletes them with the thread.
 */
export function withoutThreadNotices(messages: Record<string, Message[]>, threadId: string): Record<string, Message[]> {
  const links = (message: Message) =>
    (message.card?.kind === "agent-message" || message.card?.kind === "thread-started") && message.card.threadId === threadId;
  const result: Record<string, Message[]> = {};
  for (const [id, list] of Object.entries(messages)) result[id] = list.some(links) ? list.filter((message) => !links(message)) : list;
  return result;
}

/**
 * The part of a conversation's loaded messages that is drawn, by the IDs of its first and last
 * message. Null stands for the first and the last loaded message, so an open end grows with the
 * conversation.
 */
export interface Stretch {
  from: string | null;
  to: string | null;
}

/** How many messages a stretch grows by when the reader comes near its edge. */
export const STRETCH_STEP = 50;
/** How far a search result may be from the newest message before only a stretch around it is drawn. */
const WHOLE_UP_TO = 150;

/** Where the stretch starts and ends in `messages`, as for `slice`. A message that is gone opens its end. */
export function stretchBounds(messages: readonly Message[], stretch: Stretch): [start: number, end: number] {
  const start = stretch.from === null ? 0 : Math.max(0, messages.findIndex((message) => message.id === stretch.from));
  const last = stretch.to === null ? -1 : messages.findIndex((message) => message.id === stretch.to);
  return [start, last < start ? messages.length : last + 1];
}

/** The stretch to draw when a conversation opens at its end: all of it, unless it is long. */
export function newestStretch(messages: readonly Message[]): Stretch {
  return { from: messages.length > WHOLE_UP_TO ? messages[messages.length - STRETCH_STEP]!.id : null, to: null };
}

/**
 * The stretch to draw when a search result opens the message at `index`: the current one if it
 * holds the message without drawing much more, or else the messages around it.
 */
export function stretchAround(messages: readonly Message[], stretch: Stretch, index: number): Stretch {
  const [start, end] = stretchBounds(messages, stretch);
  if (index >= start && index < end && end - start <= WHOLE_UP_TO) return stretch;
  return edges(messages, index - STRETCH_STEP / 2, index + STRETCH_STEP);
}

/** The stretch with one more step of messages before or after it. */
export function grownStretch(messages: readonly Message[], stretch: Stretch, side: "before" | "after"): Stretch {
  const [start, end] = stretchBounds(messages, stretch);
  return side === "before" ? { ...stretch, from: edges(messages, start - STRETCH_STEP, end).from } : { ...stretch, to: edges(messages, start, end + STRETCH_STEP).to };
}

function edges(messages: readonly Message[], start: number, end: number): Stretch {
  return { from: start <= 0 ? null : messages[start]!.id, to: end >= messages.length ? null : messages[end - 1]!.id };
}
