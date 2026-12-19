import { type CSSProperties, Fragment, type KeyboardEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { useNow } from "../hooks.ts";
import { closeSearch, openSearch, useMessageSearch, useSearchOpen } from "../message-search.ts";
import { appTileHue } from "../mobile.ts";
import { hostMessageResults, loadedMessageResults, localSearchResults, matchParts, resultAuthor, type TextPart } from "../search.ts";
import { GroupMark } from "./ThreadMark.tsx";
import { formatThreadAge, membersOf, sidebarModel, threadTimeLabel } from "../sidebar.ts";
import { loadAllApps, openAgent, openMessage, openThread, requestComposerFocus, useStore } from "../store.ts";
import { AgentAvatar } from "./AgentAvatar.tsx";
import { Icon } from "./Icon.tsx";

/** Whether a key press is ⌘K on a Mac or Ctrl+K elsewhere. */
function isSearchShortcut(event: globalThis.KeyboardEvent): boolean {
  return (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "k";
}

/**
 * The search window on a desktop. The search button at the top of the sidebar opens it, and
 * so does ⌘K (Ctrl+K), which also closes it.
 */
export function SearchDialog() {
  const open = useSearchOpen();

  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (!isSearchShortcut(event)) return;
      // Another window, such as Settings, keeps its own keys.
      if (!open && document.querySelector("dialog[open]")) return;
      event.preventDefault();
      if (open) closeSearch();
      else openSearch();
    };
    // The capture phase sees the shortcut before the search window stops its keys from spreading.
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [open]);

  return open ? <SearchWindow /> : null;
}

interface Item {
  key: string;
  section: string;
  lead: ReactNode;
  title: ReactNode;
  meta: ReactNode;
  quote?: boolean;
  /** Whether the result opens a conversation, where the person can start typing at once. */
  conversation?: boolean;
  open: () => void;
}

const SECTIONS = ["Skishes", "Pages", "Threads", "Messages"] as const;

function SearchWindow() {
  const dialog = useRef<HTMLDialogElement>(null);
  const activeRow = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const threads = useStore((s) => s.threads);
  const agents = useStore((s) => s.agents);
  const messages = useStore((s) => s.messages);
  const apps = useStore((s) => s.apps);
  const currentAgentId = useStore((s) => s.view.agentId);
  const pinnedAgents = useStore((s) => s.preferences.pinnedAgents);
  const now = useNow(30_000);
  const host = useMessageSearch(query);
  const needle = query.trim();

  useEffect(() => {
    dialog.current?.showModal();
    void loadAllApps();
  }, []);

  useEffect(() => {
    activeRow.current?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const rows = sidebarModel(threads, agents, currentAgentId, pinnedAgents).agents;
  const agentsById = new Map(agents.map((agent) => [agent.id, agent]));
  const local = localSearchResults({ query, rows, threads, messages, apps });
  const messageResults = host.hits ? hostMessageResults(host.hits) : loadedMessageResults(local.messages, needle);

  const items: Item[] = [
    ...local.agents.map(
      (row): Item => ({
        key: `agent:${row.agent.id}`,
        section: "Skishes",
        lead: <AgentAvatar agent={row.agent} size={28} />,
        title: <Highlight parts={matchParts(row.agent.name, needle)} />,
        meta: <Highlight parts={matchParts(row.preview, needle)} />,
        conversation: true,
        open: () => openAgent(row.agent.id),
      }),
    ),
    ...local.apps.map(
      ({ app, agent }): Item => ({
        key: `app:${app.agentId}/${app.slug}`,
        section: "Pages",
        lead: <PageIcon slug={app.slug} />,
        title: <Highlight parts={matchParts(app.name, needle)} />,
        meta: `${agent.name} · ${formatThreadAge(app.updatedAt, now)}`,
        open: () => openAgent(app.agentId, { kind: "app", slug: app.slug }),
      }),
    ),
    ...local.threads.map((thread): Item => {
      const agent = agentsById.get(thread.agentId);
      const state = thread.settledAt !== null ? "Settled" : threadTimeLabel(thread, now);
      return {
        key: `thread:${thread.id}`,
        section: "Threads",
        lead: thread.source === "group" ? <GroupMark members={membersOf(thread, agents)} size={24} /> : agent && <AgentAvatar agent={agent} size={22} />,
        title: <Highlight parts={matchParts(thread.title, needle)} />,
        meta: thread.source === "group" ? `Group · ${state}` : agent ? `${agent.name} · ${state}` : state,
        conversation: true,
        open: () => openThread(thread.id),
      };
    }),
    ...messageResults.map((result): Item => {
      const { agent, author } = resultAuthor(result, agentsById);
      return {
        key: `message:${result.messageId}`,
        section: "Messages",
        lead: agent && <AgentAvatar agent={agent} size={22} />,
        title: <Highlight parts={result.snippet} />,
        meta: `${author} · ${result.where} · ${formatThreadAge(result.createdAt, now)}`,
        quote: true,
        conversation: true,
        open: () => openMessage(result),
      };
    }),
  ];
  const activeIndex = Math.min(active, Math.max(items.length - 1, 0));

  const choose = (item: Item | undefined) => {
    if (!item) return;
    closeSearch();
    item.open();
    if (item.conversation) requestComposerFocus();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    // A search field would spend the first Escape on clearing its text.
    if (event.key === "Escape") {
      event.preventDefault();
      closeSearch();
      return;
    }
    if (items.length === 0) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      setActive((activeIndex + step + items.length) % items.length);
    } else if (event.key === "Enter" && !event.nativeEvent.isComposing) {
      event.preventDefault();
      choose(items[activeIndex]);
    }
  };

  return (
    <dialog
      ref={dialog}
      className="search-dialog"
      aria-label="Search"
      onCancel={(event) => {
        event.preventDefault();
        closeSearch();
      }}
      // Keep these keys from reaching Settings or a conversation behind the window.
      onKeyDown={(event) => event.stopPropagation()}
      onClick={(event) => {
        if (event.target === event.currentTarget) closeSearch();
      }}
    >
      <div className="search-box">
        <Icon name="search" size={17} />
        <input
          type="search"
          role="combobox"
          aria-label="Search"
          aria-expanded={items.length > 0}
          aria-controls="search-results"
          aria-activedescendant={items.length > 0 ? `search-item-${activeIndex}` : undefined}
          aria-autocomplete="list"
          placeholder="Search Skishes, pages, threads, and messages"
          autoComplete="off"
          spellCheck={false}
          autoFocus
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setActive(0);
          }}
          onKeyDown={onKeyDown}
        />
        <kbd className="search-key" aria-hidden="true">esc</kbd>
      </div>
      <div className="search-results" id="search-results" role="listbox" aria-label="Results">
        {!needle ? (
          <p className="search-empty">Find a Skish, a page, a thread, or any message that you or a Skish wrote.</p>
        ) : items.length === 0 ? (
          <p className="search-empty">{host.settled ? `Nothing matches “${needle}”.` : "Searching…"}</p>
        ) : (
          SECTIONS.map((section) => {
            const inSection = items.flatMap((item, index) => (item.section === section ? [{ item, index }] : []));
            if (inSection.length === 0) return null;
            return (
              <div className="search-section" role="group" aria-labelledby={`search-section-${section}`} key={section}>
                <h2 id={`search-section-${section}`} role="presentation">{section}</h2>
                {inSection.map(({ item, index }) => (
                  <div
                    key={item.key}
                    id={`search-item-${index}`}
                    ref={index === activeIndex ? activeRow : undefined}
                    role="option"
                    aria-selected={index === activeIndex}
                    className={`search-row${item.quote ? " quote" : ""}${index === activeIndex ? " active" : ""}`}
                    onPointerMove={() => {
                      if (index !== activeIndex) setActive(index);
                    }}
                    onClick={() => choose(item)}
                  >
                    <span className="search-row-lead">{item.lead}</span>
                    <span className="search-row-body">
                      <span className="search-row-title">{item.title}</span>
                      <span className="search-row-meta">{item.meta}</span>
                    </span>
                  </div>
                ))}
              </div>
            );
          })
        )}
      </div>
      <div className="search-foot" aria-hidden="true">
        <span><kbd>↑</kbd><kbd>↓</kbd> to move</span>
        <span><kbd>↵</kbd> to open</span>
        <span><kbd>{navigator.platform.startsWith("Mac") ? "⌘" : "Ctrl"}</kbd><kbd>K</kbd> to close</span>
      </div>
    </dialog>
  );
}

function PageIcon({ slug }: { slug: string }) {
  const style = { "--tile-hue": appTileHue(slug) } as CSSProperties;
  return (
    <span className="page-search-icon" style={style} aria-hidden="true">
      <Icon name="app" size={13} />
    </span>
  );
}

function Highlight({ parts }: { parts: TextPart[] }) {
  return (
    <>
      {parts.map((part, index) =>
        part.match ? <mark key={index}>{part.text}</mark> : <Fragment key={index}>{part.text}</Fragment>,
      )}
    </>
  );
}
