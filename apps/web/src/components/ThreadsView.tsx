import type { ThreadSummary } from "@skishes/protocol";
import { useEffect, useMemo, useState } from "react";
import { useLongPress, useNow, usePhoneLayout } from "../hooks.ts";
import {
  type CollapsedGroup,
  threadDot,
  threadGroups,
  threadGroupsCount,
  threadOriginLabel,
  threadTimeLabel,
  membersOf,
} from "../sidebar.ts";
import { loadAgentTasks, openThread, sendMessage, startThread, useAgentTasks, useStore } from "../store.ts";
import { ChatPill } from "./ChatPill.tsx";
import { ComposerMeta } from "./ComposerMeta.tsx";
import { Composer } from "./Composer.tsx";
import { Icon, RowTime, StatusDotMark } from "./Icon.tsx";
import { ThreadMark, useThreadTitle } from "./ThreadMark.tsx";
import { ThreadActions } from "./ThreadActions.tsx";
import { EmptyState } from "./EmptyState.tsx";

/**
 * The agent's Threads tab, with a search box: the pinned threads, then the person's other open
 * conversations, then scheduled runs grouped by task, then messages from other agents, then
 * settled threads.
 */
export function ThreadsView() {
  const agentId = useStore((s) => s.view.agentId);
  const name = useStore((s) => s.agents.find((agent) => agent.id === s.view.agentId)?.name ?? "Skishes");
  const threads = useStore((s) => s.threads);
  const tasks = useAgentTasks(agentId);
  const tasksLoaded = useStore((s) => agentId in s.tasks);
  useEffect(() => {
    if (!tasksLoaded) void loadAgentTasks(agentId);
  }, [agentId, tasksLoaded]);
  const taskNames = useMemo(() => new Map(tasks.map((task) => [task.id, task.name])), [tasks]);
  const agents = useStore((s) => s.agents);
  const agentNames = useMemo(() => new Map(agents.map((agent) => [agent.id, agent.name])), [agents]);
  const [query, setQuery] = useState("");
  const searching = query.trim().length > 0;
  const all = threadGroups(threads, agentId, "", taskNames, agentNames);
  const shown = searching ? threadGroups(threads, agentId, query, taskNames, agentNames) : all;
  const total = threadGroupsCount(all);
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
            <EmptyState size="page" icon="chat" title="No threads yet">
              A message below starts a thread with {name}.
            </EmptyState>
          ) : threadGroupsCount(shown) === 0 ? (
            <EmptyState size="inline">No threads match “{query.trim()}”.</EmptyState>
          ) : (
            <>
              <ThreadGroup label="Pinned" threads={shown.pinned} now={now} />
              <ThreadGroup label="Open" threads={shown.open} now={now} />
              {shown.scheduled.length > 0 && (
                <section className="threads-group" aria-labelledby="threads-scheduled">
                  <h2 id="threads-scheduled">Scheduled runs</h2>
                  {shown.scheduled.map((group) => (
                    <CollapsibleThreads key={group.key} group={group} now={now} expanded={searching} />
                  ))}
                </section>
              )}
              {shown.withAgents.length > 0 && (
                <section className="threads-group" aria-labelledby="threads-agents">
                  <h2 id="threads-agents">Other Skishes</h2>
                  {shown.withAgents.map((thread) => (
                    <ThreadsRow key={thread.id} thread={thread} now={now} />
                  ))}
                </section>
              )}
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

/**
 * A task's runs, collapsed to a row with the run count and the newest run's time. A search opens it, and closing the search returns it to the person's
 * own choice.
 */
function CollapsibleThreads({ group, now, expanded }: { group: CollapsedGroup; now: number; expanded: boolean }) {
  const { name: label, threads } = group;
  const [open, setOpen] = useState(false);
  const newest = threads[0];
  const dot = threads.map(threadDot).find((value) => value !== null) ?? null;
  return (
    <details
      className="threads-collapsible"
      open={expanded || open}
      onToggle={(event) => {
        if (!expanded) setOpen(event.currentTarget.open);
      }}
    >
      <summary className="thread-link">
        <span className="thread-origin-slot threads-collapsible-chevron">
          <Icon name="chevron" size={14} />
        </span>
        <span className="thread-meta">
          <span className="thread-title">{label}</span>
          <span className="thread-origin-line">
            {threads.length} {threads.length === 1 ? "thread" : "threads"}
          </span>
        </span>
        <StatusDotMark dot={dot} />
        {newest && <RowTime working={newest.status === "running"}>{threadTimeLabel(newest, now)}</RowTime>}
      </summary>
      <div className="threads-collapsible-rows">
        {threads.map((thread) => (
          <ThreadsRow key={thread.id} thread={thread} now={now} />
        ))}
      </div>
    </details>
  );
}

function ThreadsRow({ thread, now }: { thread: ThreadSummary; now: number }) {
  const title = useThreadTitle(thread, true);
  const agents = useStore((s) => s.agents);
  const viewAgentId = useStore((s) => s.view.agentId);
  const others = membersOf(thread, agents).filter((agent) => agent.id !== viewAgentId);
  const groupLine = others.length ? `Group with ${others.map((agent) => agent.name).join(", ")}` : "Group";
  const [menuOpen, setMenuOpen] = useState(false);
  const longPress = useLongPress(() => setMenuOpen(true));
  return (
    <div className={`thread-row threads-row${menuOpen ? " menu-open" : ""}`}>
      <button type="button" className="thread-link" onClick={() => openThread(thread.id)} {...longPress}>
        <span className="thread-origin-slot">
          <ThreadMark thread={thread} size={15} avatarSize={20} />
        </span>
        <span className="thread-meta">
          <span className="thread-title">{title}</span>
          <span className="thread-origin-line">
            {thread.source === "group" ? groupLine : thread.memberIds ? "Messages between Skishes" : threadOriginLabel(thread.source)}
          </span>
        </span>
        <StatusDotMark dot={threadDot(thread)} />
        <RowTime working={thread.status === "running"}>{threadTimeLabel(thread, now)}</RowTime>
      </button>
      <ThreadActions thread={thread} open={menuOpen} onOpenChange={setMenuOpen} />
    </div>
  );
}
