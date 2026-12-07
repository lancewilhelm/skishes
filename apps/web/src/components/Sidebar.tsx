import type { ThreadSummary } from "@staf/protocol";
import { Fragment, useRef, useState } from "react";
import { useDismiss, useLongPress, useNow } from "../hooks.ts";
import { type AgentRow, agentInitial, sidebarModel, threadDot, threadTimeLabel } from "../sidebar.ts";
import { AgentAvatar } from "./AgentAvatar.tsx";
import {
  logoutAccount,
  openAgent,
  openAgentPanel,
  openSettings,
  openThread,
  startThread,
  useAuth,
  useStore,
} from "../store.ts";
import { Icon, StatusDotMark, ThreadOrigin } from "./Icon.tsx";
import { ThreadActions } from "./ThreadActions.tsx";

export function Sidebar({ open, onClose }: { open: boolean; onClose: () => void }) {
  const threads = useStore((s) => s.threads);
  const agents = useStore((s) => s.agents);
  const view = useStore((s) => s.view);
  const updateReady = useStore((s) => s.updateReady);
  // Off by default: the Threads tab in the header lists an agent's threads.
  const showThreads = useStore((s) => s.preferences.sidebarThreads);

  const model = sidebarModel(threads, agents, view.agentId);
  const currentName = agents.find((agent) => agent.id === view.agentId)?.name ?? "Staf";
  const openThreadId = view.page.kind === "thread" ? view.page.threadId : null;
  const anyRunning = threads.some((thread) => thread.status === "running");
  const now = useNow(anyRunning ? 1000 : 30_000);

  const go = (action: () => void) => () => {
    action();
    onClose();
  };

  return (
    <aside className={`sidebar${open ? " open" : ""}`}>
      <div className="sidebar-top-actions">
        <button type="button" className="sidebar-action large" disabled aria-label="Search" title="Search is coming soon">
          <Icon name="search" size={18} />
        </button>
        <button
          type="button"
          className="sidebar-action large"
          onClick={go(() => startThread())}
          aria-label={`New thread with ${currentName}`}
          title={`New thread with ${currentName}`}
        >
          <Icon name="compose" size={18} />
        </button>
      </div>

      <nav className="sidebar-chats" aria-label="Agents">
        <div className="sidebar-section-head">
          <h2>Agents</h2>
          <button
            type="button"
            className="sidebar-action"
            onClick={go(() => openAgentPanel({ mode: "create" }))}
            aria-label="New agent"
            title="New agent"
          >
            <Icon name="plus" size={16} />
          </button>
        </div>
        {model.agents.map((row) => {
          const isCurrent = row.agent.id === view.agentId;
          return (
            <Fragment key={row.agent.id}>
              <AgentChatRow
                row={row}
                current={isCurrent}
                active={isCurrent && view.page.kind === "feed"}
                now={now}
                onOpen={go(() => openAgent(row.agent.id))}
                onEdit={go(() => openAgentPanel({ mode: "edit", agentId: row.agent.id, section: "profile" }))}
              />
              {isCurrent && showThreads && (
                <div className="agent-threads" role="group" aria-label={`${row.agent.name}'s open threads`}>
                  {model.openThreads.map((thread) => (
                    <ThreadRow
                      key={thread.id}
                      thread={thread}
                      active={thread.id === openThreadId}
                      now={now}
                      onOpen={go(() => openThread(thread.id))}
                    />
                  ))}
                  <button
                    type="button"
                    className={`all-threads${view.page.kind === "threads" ? " active" : ""}`}
                    aria-current={view.page.kind === "threads" ? "page" : undefined}
                    onClick={go(() => openAgent(row.agent.id, { kind: "threads" }))}
                  >
                    <Icon name="list" size={14} />
                    <span>All threads · {model.threadCount}</span>
                  </button>
                </div>
              )}
            </Fragment>
          );
        })}
      </nav>

      <div className="sidebar-foot">
        {updateReady && (
          <button
            type="button"
            className="sidebar-button sidebar-update"
            title={`Staf ${updateReady.version} is ready to install`}
            onClick={go(() => openSettings({ section: "updates" }))}
          >
            <span className="sidebar-update-dot" aria-hidden="true" />
            <span className="sidebar-update-text">
              Update ready
              <span className="sidebar-update-version">{updateReady.version}</span>
            </span>
          </button>
        )}
        <AccountMenu onClose={onClose} />
      </div>
    </aside>
  );
}

/** An agent as a chat: its name, its latest thread, the time, and one status dot. */
function AgentChatRow({
  row,
  current,
  active,
  now,
  onOpen,
  onEdit,
}: {
  row: AgentRow;
  current: boolean;
  active: boolean;
  now: number;
  onOpen: () => void;
  onEdit: () => void;
}) {
  const { agent, latest } = row;
  return (
    <div className={`agent-row${current ? " current" : ""}${active ? " active" : ""}`}>
      <button type="button" className="agent-link" aria-current={active ? "page" : undefined} onClick={onOpen}>
        <AgentAvatar agent={agent} size={32} className="agent-avatar" />
        <span className="agent-row-body">
          <span className="agent-row-line">
            <span className="agent-row-name">{agent.name}</span>
            <StatusDotMark dot={row.dot} />
            {latest && (
              <span className={`thread-time${latest.status === "running" ? " working" : ""}`}>
                {threadTimeLabel(latest, now)}
              </span>
            )}
          </span>
          <span className="agent-row-preview">{row.preview}</span>
        </span>
      </button>
      <button
        type="button"
        className="agent-edit"
        aria-label={`Edit ${agent.name}`}
        title={`Edit ${agent.name}`}
        onClick={onEdit}
      >
        <Icon name="edit" size={14} />
      </button>
    </div>
  );
}

function ThreadRow({
  thread,
  active,
  now,
  onOpen,
}: {
  thread: ThreadSummary;
  active: boolean;
  now: number;
  onOpen: () => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const longPress = useLongPress(() => setMenuOpen(true));
  const isRunning = thread.status === "running";
  return (
    <div className={`thread-row${active ? " active" : ""}${menuOpen ? " menu-open" : ""}`}>
      <button
        type="button"
        className="thread-link"
        aria-current={active ? "page" : undefined}
        onClick={onOpen}
        {...longPress}
      >
        <span className="thread-origin-slot">
          <ThreadOrigin source={thread.source} size={13} />
        </span>
        <span className="thread-title">{thread.title}</span>
        <StatusDotMark dot={threadDot(thread)} />
        <span className={`thread-time${isRunning ? " working" : ""}`} title={isRunning ? "Working for" : "Last activity"}>
          {threadTimeLabel(thread, now)}
        </span>
      </button>
      <ThreadActions thread={thread} open={menuOpen} onOpenChange={setMenuOpen} />
    </div>
  );
}

/** The signed-in person, with a menu that opens Settings or signs out. */
function AccountMenu({ onClose }: { onClose: () => void }) {
  const auth = useAuth();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useDismiss(open, root, () => setOpen(false));

  const choose = (action: () => void) => {
    setOpen(false);
    onClose();
    action();
  };
  const name = auth?.person?.name ?? "Staf";

  return (
    <div className="account-menu" ref={root}>
      <button
        type="button"
        className="sidebar-button account-button"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="account-avatar" aria-hidden="true">
          {agentInitial(name)}
        </span>
        <span className="sidebar-person-name">{name}</span>
      </button>
      {open && (
        <div className="menu up account-menu-list" role="menu">
          <button type="button" role="menuitem" className="menu-item" onClick={() => choose(() => openSettings())}>
            <Icon name="settings" size={16} />
            <span className="menu-label">Settings</span>
          </button>
          {auth?.authRequired && (
            <button type="button" role="menuitem" className="menu-item" onClick={() => choose(() => void logoutAccount())}>
              <Icon name="logout" size={16} />
              <span className="menu-label">Sign out</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
}
