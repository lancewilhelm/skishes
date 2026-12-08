import type { ThreadSummary } from "@staf/protocol";
import { Fragment, useRef, useState, useSyncExternalStore } from "react";
import { useDismiss, useLongPress, useNow } from "../hooks.ts";
import { type AgentRow, agentInitial, sidebarModel, threadDot, threadTimeLabel } from "../sidebar.ts";
import { AgentAvatar } from "./AgentAvatar.tsx";
import {
  logoutAccount,
  openAgent,
  openAgentPanel,
  openSettings,
  openThread,
  useAuth,
  useStore,
} from "../store.ts";
import { Icon, StatusDotMark, ThreadOrigin } from "./Icon.tsx";
import { ThreadActions } from "./ThreadActions.tsx";

const SIDEBAR_COLLAPSED_KEY = "staf.sidebarCollapsed";
// Match the drawer breakpoint in styles.css.
const PHONE_LAYOUT = "(max-width: 760px)";

function subscribeToPhoneLayout(onChange: () => void): () => void {
  const query = window.matchMedia(PHONE_LAYOUT);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

function readPhoneLayout(): boolean {
  return window.matchMedia(PHONE_LAYOUT).matches;
}

function readSidebarCollapsed(): boolean {
  try {
    return localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === "true";
  } catch {
    return false;
  }
}

export function Sidebar({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [desktopCollapsed, setDesktopCollapsed] = useState(readSidebarCollapsed);
  const isPhone = useSyncExternalStore(subscribeToPhoneLayout, readPhoneLayout);
  const collapsed = !isPhone && desktopCollapsed;
  const threads = useStore((s) => s.threads);
  const agents = useStore((s) => s.agents);
  const view = useStore((s) => s.view);
  const updateReady = useStore((s) => s.updateReady);
  // Off by default: the Threads tab in the header lists an agent's threads.
  const showThreads = useStore((s) => s.preferences.sidebarThreads);

  const model = sidebarModel(threads, agents, view.agentId);
  const openThreadId = view.page.kind === "thread" ? view.page.threadId : null;
  const anyRunning = threads.some((thread) => thread.status === "running");
  const now = useNow(anyRunning ? 1000 : 30_000);

  const toggleDesktopSidebar = () => {
    const next = !desktopCollapsed;
    setDesktopCollapsed(next);
    try {
      localStorage.setItem(SIDEBAR_COLLAPSED_KEY, String(next));
    } catch {
      return;
    }
  };

  const go = (action: () => void) => () => {
    action();
    onClose();
  };

  const toggleLabel = isPhone ? "Close sidebar" : collapsed ? "Expand sidebar" : "Collapse sidebar";

  return (
    <aside id="agent-sidebar" className={`sidebar${open ? " open" : ""}${collapsed ? " collapsed" : ""}`}>
      <div className="sidebar-top-actions">
        <button
          type="button"
          className="sidebar-action sidebar-toggle"
          onClick={isPhone ? onClose : toggleDesktopSidebar}
          aria-expanded={isPhone ? undefined : !collapsed}
          aria-label={toggleLabel}
          title={toggleLabel}
        >
          <Icon name={collapsed ? "panel-left-open" : "panel-left-close"} size={18} />
        </button>
        {!collapsed && (
          <>
            <button type="button" className="sidebar-action" disabled aria-label="Search" title="Search is coming soon">
              <Icon name="search" size={18} />
            </button>
            <button
              type="button"
              className="sidebar-action"
              onClick={go(() => openAgentPanel({ mode: "create" }))}
              aria-label="New agent"
              title="New agent"
            >
              <Icon name="plus" size={18} />
            </button>
          </>
        )}
      </div>

      <nav className="sidebar-chats" aria-label="Agents">
        {model.agents.map((row) => {
          const isCurrent = row.agent.id === view.agentId;
          return (
            <Fragment key={row.agent.id}>
              <AgentChatRow
                row={row}
                collapsed={collapsed}
                current={isCurrent}
                active={isCurrent && view.page.kind === "feed"}
                now={now}
                onOpen={go(() => openAgent(row.agent.id))}
                onEdit={go(() => openAgentPanel({ mode: "edit", agentId: row.agent.id, section: "profile" }))}
              />
              {!collapsed && isCurrent && showThreads && (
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

      {!collapsed && (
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
      )}
    </aside>
  );
}

function AgentChatRow({
  row,
  collapsed,
  current,
  active,
  now,
  onOpen,
  onEdit,
}: {
  row: AgentRow;
  collapsed: boolean;
  current: boolean;
  active: boolean;
  now: number;
  onOpen: () => void;
  onEdit: () => void;
}) {
  const { agent, latest } = row;
  const label = collapsed ? agent.name : undefined;
  return (
    <div className={`agent-row${current ? " current" : ""}${active ? " active" : ""}`}>
      <button
        type="button"
        className="agent-link"
        aria-current={active ? "page" : (collapsed && current) || undefined}
        aria-label={label}
        title={label}
        onClick={onOpen}
      >
        <AgentAvatar agent={agent} size={37} className="agent-avatar" />
        {!collapsed && (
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
        )}
      </button>
      {!collapsed && (
        <button
          type="button"
          className="agent-edit"
          aria-label={`Edit ${agent.name}`}
          title={`Edit ${agent.name}`}
          onClick={onEdit}
        >
          <Icon name="edit" size={14} />
        </button>
      )}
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
