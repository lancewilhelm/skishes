import type { MessageSearchHit } from "@skishes/protocol";
import { useEffect, useState, useSyncExternalStore } from "react";
import { MESSAGE_SEARCH_LIMIT } from "./search.ts";
import { api } from "./store.ts";

/** How long typing must pause before the host is asked, so that each key press does not send a search. */
const SEARCH_DELAY_MS = 150;

interface MessageSearch {
  /**
   * Messages in all of the person's threads that match, from the host. It is null until the
   * host answers for the first time, or if every search fails, so that the caller can show the
   * loaded messages that match instead. While a newer query waits, it keeps the last answer, so
   * that results do not flicker between key presses.
   */
  hits: MessageSearchHit[] | null;
  /** Whether the host has answered (or failed) for this exact query. */
  settled: boolean;
}

/** Searches the person's messages on the host as they type. Failures are quiet, because the person is still typing. */
export function useMessageSearch(query: string): MessageSearch {
  const [answer, setAnswer] = useState<{ hits: MessageSearchHit[] | null; query: string | null }>({ hits: null, query: null });
  const empty = !query.trim();

  useEffect(() => {
    if (empty) {
      setAnswer({ hits: null, query: null });
      return;
    }
    let current = true;
    const timer = setTimeout(() => {
      api.searchMessages(query, { limit: MESSAGE_SEARCH_LIMIT }).then(
        (result) => {
          if (current) setAnswer({ hits: result.hits, query });
        },
        () => {
          if (current) setAnswer((previous) => ({ hits: previous.hits, query }));
        },
      );
    }, SEARCH_DELAY_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [query, empty]);

  return empty ? { hits: null, settled: true } : { hits: answer.hits, settled: answer.query === query };
}

// Whether the desktop search window is open.
let searchOpen = false;
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function setSearchOpen(open: boolean): void {
  if (searchOpen === open) return;
  searchOpen = open;
  for (const listener of listeners) listener();
}

/** Opens the search window on a desktop. */
export function openSearch(): void {
  setSearchOpen(true);
}

export function closeSearch(): void {
  setSearchOpen(false);
}

export function useSearchOpen(): boolean {
  return useSyncExternalStore(subscribe, () => searchOpen);
}
