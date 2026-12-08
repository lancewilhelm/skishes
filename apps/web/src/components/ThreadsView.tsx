import type { ThreadSummary } from "@staf/protocol";
import { useState } from "react";
import { useLongPress, useNow, usePhoneLayout } from "../hooks.ts";
import { threadDot, threadGroups, threadOriginLabel, threadTimeLabel } from "../sidebar.ts";
import { openThread, sendMessage, startThread, useStore } from "../store.ts";
import { ChatPill } from "./ChatPill.tsx";
import { ComposerMeta } from "./ComposerMeta.tsx";
import { Composer } from "./Composer.tsx";
import { Icon, StatusDotMark, ThreadOrigin } from "./Icon.tsx";
import { ThreadActions } from "./ThreadActions.tsx";

/** The agent's Threads tab: every thread, open and settled, with a search box. */
export function ThreadsView() {
  const agentId = useStore((s) => s.view.agentId);
  const name = useStore((s) => s.agents.find((agent) => agent.id === s.view.agentId)?.name ?? "Staf");
  const threads = useStore((s) => s.threads);
  const [query, setQuery] = useState("");
  const all = threadGroups(threads, agentId);
  const shown = query.trim() ? threadGroups(threads, agentId, query) : all;
  const total = all.open.length + all.settled.length;
  const now = useNow(threads.some((thread) => thread.status === "running") ? 1000 : 30_000);
  const isPhone = usePhoneLayout();

  return (
    <main className="chat threads-view">
      <div className="column threads-toolbar">
        {total > 0 && (
          <label className="threads-search">
            <Icon name="search" size={16} />
            <input
              type="search"
              value={query}
              placeholder={`Search ${name}'s threads`}
              aria-label={`Search ${name}'s threads`}
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
        )}
        <button type="button" className="button threads-new" onClick={() => startThread(agentId)}>
          <Icon name="compose" size={16} />
          New thread
        </button>
      </div>
      <div className="messages">
        <div className="column">
          {total === 0 ? (
            <p className="threads-empty">No threads with {name} yet. A message below starts one.</p>
          ) : shown.open.length + shown.settled.length === 0 ? (
            <p className="threads-empty">No threads match “{query.trim()}”.</p>
          ) : (
            <>
              <ThreadGroup label="Open" threads={shown.open} now={now} />
              <ThreadGroup label="Settled" threads={shown.settled} now={now} />
            </>
          )}
        </div>
      </div>
      <div className="dock">
        <div className="column">
          <Composer
            agentId={agentId}
            running={false}
            placeholder={`Start a new thread with ${name}`}
            onSend={(text, files) => void sendMessage(text, files)}
            onStop={() => {}}
            accessory={isPhone ? <ChatPill direction="up" /> : undefined}
          />
          <ComposerMeta direction="up" threadId={null} modelPicker={!isPhone} />
        </div>
      </div>
    </main>
  );
}

function ThreadGroup({ label, threads, now }: { label: string; threads: ThreadSummary[]; now: number }) {
  if (threads.length === 0) return null;
  const id = `threads-${label.toLowerCase()}`;
  return (
    <section className="threads-group" aria-labelledby={id}>
      <h2 id={id}>
        {label} · {threads.length}
      </h2>
      {threads.map((thread) => (
        <ThreadsRow key={thread.id} thread={thread} now={now} />
      ))}
    </section>
  );
}

function ThreadsRow({ thread, now }: { thread: ThreadSummary; now: number }) {
  const [menuOpen, setMenuOpen] = useState(false);
  const longPress = useLongPress(() => setMenuOpen(true));
  const isRunning = thread.status === "running";
  return (
    <div className={`thread-row threads-row${menuOpen ? " menu-open" : ""}`}>
      <button type="button" className="thread-link" onClick={() => openThread(thread.id)} {...longPress}>
        <span className="thread-origin-slot">
          <ThreadOrigin source={thread.source} size={15} />
        </span>
        <span className="thread-meta">
          <span className="thread-title">{thread.title}</span>
          <span className="thread-origin-line">{threadOriginLabel(thread.source)}</span>
        </span>
        <StatusDotMark dot={threadDot(thread)} />
        <span className={`thread-time${isRunning ? " working" : ""}`}>{threadTimeLabel(thread, now)}</span>
      </button>
      <ThreadActions thread={thread} open={menuOpen} onOpenChange={setMenuOpen} />
    </div>
  );
}
