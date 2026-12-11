import type { MessagePage } from "@skishes/protocol";

/**
 * Joins a conversation's newest page from the host onto the messages that this tab has loaded.
 * When the page starts inside the loaded messages, the older pages that the reader scrolled
 * back to stay in front of it. Otherwise, such as after the feed was cleared, the page replaces them.
 */
export function mergeNewest(loaded: MessagePage | undefined, page: MessagePage): MessagePage {
  const first = page.messages[0];
  const index = first && loaded ? loaded.messages.findIndex((message) => message.id === first.id) : -1;
  if (!loaded || index < 0) return page;
  return { messages: [...loaded.messages.slice(0, index), ...page.messages], hasEarlier: loaded.hasEarlier };
}
