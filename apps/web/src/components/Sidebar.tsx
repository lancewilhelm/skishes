import { MAX_THREAD_TITLE_LENGTH, type ThreadSummary } from "@staf/protocol";
import { useEffect, useRef, useState } from "react";
import {
  activeAgentId,
  agentInitial,
  groupThreads,
  partitionThreads,
  runningAgents,
  threadTimeLabel,
  visibleThreads,
} from "../sidebar.ts";
import {
  deleteThread,
  logoutAccount,
  openAgentPanel,
  openSettings,
  openThread,
  renameThread,
  settleThread,
  startChat,
  useAuth,
  useStore,
} from "../store.ts";
import { Icon, ThreadOrigin } from "./Icon.tsx";
import { confirmAction } from "../confirm.ts";

export function Sidebar({ open, onClose }: { open: boolean; onClose: () => void }) {
  const threads = useStore((s) => s.threads);
  const current = useStore((s) => s.threadId);
  const agents = useStore((s) => s.agents);
  const selectedAgent = useStore((s) => s.agentId);
  const updateReady = useStore((s) => s.updateReady);
  const sidebarMode = useStore((s) => s.preferences.sidebarMode);
  const [showAll, setShowAll] = useState(false);
  const [settledOpen, setSettledOpen] = useState(false);
  const [renaming, setRenaming] = useState<ThreadSummary | null>(null);

  const currentAgentId = activeAgentId(threads, current, selectedAgent);
  const currentAgent = agents.find((agent) => agent.id === currentAgentId) ?? null;
  const showingAll = showAll && agents.length > 1;
  const shownThreads = visibleThreads(threads, currentAgentId, showingAll);
  const { working, main, settled } = partitionThreads(shownThreads, sidebarMode);
  const running = runningAgents(threads);
  const agentNames = new Map(agents.map((agent) => [agent.id, agent.name]));
  const isInboxMode = sidebarMode === "inbox";
  const now = useNow(shownThreads.some((thread) => thread.status === "running") ? 1000 : 30_000);

  const go = (id: string) => {
    openThread(id);
    onClose();
  };

  const newChat = () => {
    startChat();
    onClose();
  };

  const pickAgent = (agentId: string) => {
    startChat(agentId);
    setShowAll(false);
    onClose();
  };

  const emptyMainText = (() => {
    if (isInboxMode && (settled.length > 0 || working.length > 0)) {
      return !showingAll && currentAgent && agents.length > 1
        ? `Inbox is clear for ${currentAgent.name}.`
        : "Inbox is clear.";
    }
    return !showingAll && currentAgent && agents.length > 1
      ? `No threads with ${currentAgent.name} yet.`
      : "No threads yet.";
  })();

  return (
    <aside className={`sidebar${open ? " open" : ""}`}>
      <section className="sidebar-agents" aria-label="Agents">
        <div className="sidebar-top-actions">
          <button type="button" className="sidebar-action large" disabled aria-label="Search" title="Search is coming soon">
            <Icon name="search" size={18} />
          </button>
          <button
            type="button"
            className="sidebar-action large"
            onClick={() => {
              onClose();
              openAgentPanel({ mode: "create" });
            }}
            aria-label="New agent"
            title="New agent"
          >
            <Icon name="plus" size={20} />
          </button>
        </div>
        <div className="agent-nav">
          {agents.map((agent) => {
            const isCurrent = agent.id === currentAgentId;
            return (
              <div key={agent.id} className={`agent-row${isCurrent ? " active" : ""}`}>
                <button
                  type="button"
                  className="agent-link"
                  aria-current={isCurrent ? "true" : undefined}
                  onClick={() => pickAgent(agent.id)}
                >
                  <span className="agent-badge" aria-hidden="true">
                    {agentInitial(agent.name)}
                  </span>
                  <span className="agent-row-name">{agent.name}</span>
                  {running.has(agent.id) && <span className="live-dot" aria-label="Answering" />}
                </button>
                <button
                  type="button"
                  className="agent-edit"
                  aria-label={`Edit ${agent.name}`}
                  title={`Edit ${agent.name}`}
                  onClick={() => {
                    onClose();
                    openAgentPanel({ mode: "edit", agentId: agent.id, section: "profile" });
                  }}
                >
                  <Icon name="edit" size={14} />
                </button>
              </div>
            );
          })}
        </div>
      </section>

      <nav className="thread-list" aria-label={isInboxMode ? "Inbox" : "Threads"}>
        <div className="thread-list-main">
          <div className="sidebar-section-head">
            <h2>
              {isInboxMode ? "Inbox" : "Threads"}
              {isInboxMode && main.length > 0 && <span className="sidebar-count">{main.length}</span>}
            </h2>
            <div className="sidebar-section-tools">
              {agents.length > 1 && (
                <button
                  type="button"
                  className={`sidebar-filter${showingAll ? " active" : ""}`}
                  aria-pressed={showingAll}
                  onClick={() => setShowAll((value) => !value)}
                  title={
                    showingAll
                      ? `Show only ${currentAgent?.name ?? "this agent"}'s threads`
                      : "Show threads from all agents"
                  }
                >
                  All agents
                </button>
              )}
              <button type="button" className="sidebar-action" onClick={newChat} aria-label="New chat" title="New chat">
                <Icon name="compose" size={16} />
              </button>
            </div>
          </div>

          {main.length === 0 ? (
            <p className="thread-empty">{emptyMainText}</p>
          ) : isInboxMode ? (
            main.map((thread) => (
              <ThreadRow
                key={thread.id}
                thread={thread}
                active={thread.id === current}
                owner={showingAll ? agentNames.get(thread.agentId) : undefined}
                showSettle
                now={now}
                onOpen={go}
                onRename={setRenaming}
              />
            ))
          ) : (
            groupThreads(main, now).map(([label, items]) => (
              <section key={label}>
                <h3>{label}</h3>
                {items.map((thread) => (
                  <ThreadRow
                    key={thread.id}
                    thread={thread}
                    active={thread.id === current}
                    owner={showingAll ? agentNames.get(thread.agentId) : undefined}
                    showSettle={false}
                    now={now}
                    onOpen={go}
                    onRename={setRenaming}
                  />
                ))}
              </section>
            ))
          )}
        </div>

        {isInboxMode && (working.length > 0 || settled.length > 0) && (
          <div className="sidebar-bottom-dock">
            {working.length > 0 && (
              <section className="sidebar-working-block" aria-label="Working">
                <div className="sidebar-section-head">
                  <h2>
                    Working <span className="sidebar-count">{working.length}</span>
                  </h2>
                </div>
                {working.map((thread) => (
                  <ThreadRow
                    key={thread.id}
                    thread={thread}
                    active={thread.id === current}
                    owner={showingAll ? agentNames.get(thread.agentId) : undefined}
                    showSettle={false}
                    now={now}
                    onOpen={go}
                    onRename={setRenaming}
                  />
                ))}
              </section>
            )}

            {settled.length > 0 && (
              <section className="settled-group">
                <button
                  type="button"
                  className={`settled-toggle${settledOpen ? " open" : ""}`}
                  aria-expanded={settledOpen}
                  onClick={() => setSettledOpen((value) => !value)}
                >
                  <span className="chevron" aria-hidden="true">
                    <Icon name="chevron" size={13} />
                  </span>
                  <span>Settled</span>
                  <span className="sidebar-count">{settled.length}</span>
                </button>
                {settledOpen && (
                  <div className="settled-list">
                    {settled.map((thread) => (
                      <ThreadRow
                        key={thread.id}
                        thread={thread}
                        active={thread.id === current}
                        owner={showingAll ? agentNames.get(thread.agentId) : undefined}
                        showSettle
                        muted
                        now={now}
                        onOpen={go}
                        onRename={setRenaming}
                      />
                    ))}
                  </div>
                )}
              </section>
            )}
          </div>
        )}
      </nav>

      {renaming && (
        <RenameThreadDialog key={renaming.id} thread={renaming} onClose={() => setRenaming(null)} />
      )}

      <div className="sidebar-foot">
        {updateReady && (
          <button
            type="button"
            className="sidebar-button sidebar-update"
            title={`Staf ${updateReady.version} is ready to install`}
            onClick={() => {
              onClose();
              openSettings({ section: "updates" });
            }}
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

/** The signed-in person, with a menu that opens Settings or signs out. */
function AccountMenu({ onClose }: { onClose: () => void }) {
  const auth = useAuth();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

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

function ThreadRow({
  thread,
  active,
  owner,
  showSettle,
  muted,
  now,
  onOpen,
  onRename,
}: {
  thread: ThreadSummary;
  active: boolean;
  owner?: string;
  showSettle: boolean;
  muted?: boolean;
  now: number;
  onOpen: (id: string) => void;
  onRename: (thread: ThreadSummary) => void;
}) {
  const isSettled = thread.settledAt !== null;
  const isRunning = thread.status === "running";
  return (
    <div className={`thread-row${active ? " active" : ""}${muted ? " settled" : ""}`}>
      <button type="button" className="thread-link" onClick={() => onOpen(thread.id)}>
        {isRunning && <span className="live-dot" aria-label="Answering" />}
        <ThreadOrigin source={thread.source} size={13} />
        <span className="thread-meta">
          <span className="thread-title">{thread.title}</span>
          {owner && <span className="thread-agent">{owner}</span>}
        </span>
        {(thread.pendingRequests ?? 0) > 0 && (
          <span
            className="thread-proposal-badge thread-request-badge"
            title={`${thread.pendingRequests} request${thread.pendingRequests === 1 ? "" : "s"} waiting for your input`}
            aria-label={`${thread.pendingRequests} request${thread.pendingRequests === 1 ? "" : "s"} waiting for your input`}
          >
            <Icon name="lock" size={11} />
            {thread.pendingRequests}
          </span>
        )}
        {(thread.pendingProposals ?? 0) > 0 && (
          <span
            className="thread-proposal-badge"
            title={`${thread.pendingProposals} memory proposal${thread.pendingProposals === 1 ? "" : "s"} waiting`}
            aria-label={`${thread.pendingProposals} memory proposal${thread.pendingProposals === 1 ? "" : "s"} waiting`}
          >
            <Icon name="bookmark" size={11} />
            {thread.pendingProposals}
          </span>
        )}
        <span
          className={`thread-time${isRunning ? " working" : ""}`}
          title={isRunning ? "Working for" : "Last activity"}
        >
          {threadTimeLabel(thread, now)}
        </span>
      </button>
      <span className="thread-actions">
        {showSettle && (
          <button
            type="button"
            className="thread-action"
            aria-label={isSettled ? `Move "${thread.title}" to Inbox` : `Settle "${thread.title}"`}
            title={isSettled ? "Move to Inbox" : "Settle"}
            onClick={() => void settleThread(thread.id, !isSettled)}
          >
            <Icon name={isSettled ? "inbox" : "check"} size={14} />
          </button>
        )}
        <button
          type="button"
          className="thread-action"
          aria-label={`Rename "${thread.title}"`}
          title="Rename"
          onClick={() => onRename(thread)}
        >
          <Icon name="edit" size={14} />
        </button>
        <button
          type="button"
          className="thread-delete"
          aria-label={`Delete "${thread.title}"`}
          title="Delete"
          onClick={async () => {
            const ok = await confirmAction({
              title: `Delete "${thread.title}"?`,
              body: "Staf deletes the conversation and its attachments.",
              confirmLabel: "Delete",
              danger: true,
            });
            if (ok) void deleteThread(thread.id);
          }}
        >
          <Icon name="trash" size={15} />
        </button>
      </span>
    </div>
  );
}

function RenameThreadDialog({ thread, onClose }: { thread: ThreadSummary; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const [title, setTitle] = useState(thread.title);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();

  useEffect(() => {
    dialog.current?.showModal();
    field.current?.select();
  }, []);

  return (
    <dialog
      ref={dialog}
      className="confirm-dialog"
      aria-labelledby="rename-thread-title"
      onClose={onClose}
      onCancel={(event) => { if (saving) event.preventDefault(); }}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <form className="confirm-content rename-thread-form" onSubmit={async (event) => {
        event.preventDefault();
        if (saving || !title.trim()) return;
        setSaving(true);
        setError(undefined);
        try {
          await renameThread(thread.id, title);
          dialog.current?.close();
        } catch (failure) {
          setError(failure instanceof Error ? failure.message : "Staf could not rename the thread.");
          setSaving(false);
        }
      }}>
        <h2 id="rename-thread-title">Rename thread</h2>
        <label className="field">
          <span>Thread title</span>
          <input
            ref={field}
            value={title}
            maxLength={MAX_THREAD_TITLE_LENGTH}
            onChange={(event) => setTitle(event.target.value)}
            disabled={saving}
            required
          />
        </label>
        {error && <p className="field-note error" role="alert">{error}</p>}
        <div className="confirm-actions">
          <button type="button" className="button" onClick={() => dialog.current?.close()} disabled={saving}>Cancel</button>
          <button type="submit" className="button primary" disabled={saving || !title.trim()}>Save</button>
        </div>
      </form>
    </dialog>
  );
}

/** The current time, refreshed on an interval so that relative labels stay current. */
function useNow(intervalMs: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(id);
  }, [intervalMs]);
  return now;
}
