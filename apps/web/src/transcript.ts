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
