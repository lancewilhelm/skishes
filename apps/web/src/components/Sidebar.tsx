import type { ThreadSummary } from "@skishes/protocol";
import { Fragment, useRef, useState } from "react";
import { useDismiss, useLongPress, useNow } from "../hooks.ts";
import { type AgentRow, agentInitial, sidebarModel, threadDot, threadTimeLabel } from "../sidebar.ts";
import { AgentAvatar } from "./AgentAvatar.tsx";
import {
  checkForUpdates,
  installAvailableUpdate,
  logoutAccount,
  openAgent,
  openAgentPanel,
  openSettings,
  openThread,
  useAuth,
  useStore,
} from "../store.ts";
import { sidebarUpdateControl } from "../updates.ts";
import { Icon, StatusDotMark } from "./Icon.tsx";
import { ThreadMark } from "./ThreadMark.tsx";
import { ThreadActions } from "./ThreadActions.tsx";

const SIDEBAR_COLLAPSED_KEY = "skishes.sidebarCollapsed";

function readSidebarCollapsed(): boolean {
  try {
    return localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === "true";
  } catch {
    return false;
  }
}

export function Sidebar() {
  const [collapsed, setCollapsed] = useState(readSidebarCollapsed);
  const threads = useStore((s) => s.threads);
  const agents = useStore((s) => s.agents);
  const view = useStore((s) => s.view);
  // Off by default: the Threads tab in the header lists an agent's threads.
  const showThreads = useStore((s) => s.preferences.sidebarThreads);

  const model = sidebarModel(threads, agents, view.agentId);
  const openThreadId = view.page.kind === "thread" ? view.page.threadId : null;
  const anyRunning = threads.some((thread) => thread.status === "running");
  const now = useNow(anyRunning ? 1000 : 30_000);

  const toggleSidebar = () => {
    const next = !collapsed;
    setCollapsed(next);
    try {
      localStorage.setItem(SIDEBAR_COLLAPSED_KEY, String(next));
    } catch {
      return;
    }
  };

  const go = (action: () => void) => () => action();

  const toggleLabel = collapsed ? "Expand sidebar" : "Collapse sidebar";

  return (
    <aside id="agent-sidebar" className={`sidebar${collapsed ? " collapsed" : ""}`}>
      <div className="sidebar-top-actions">
        <button
          type="button"
          className="sidebar-action sidebar-toggle"
          onClick={toggleSidebar}
          aria-expanded={!collapsed}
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
              aria-label="New Skish"
              title="New Skish"
            >
              <Icon name="plus" size={18} />
            </button>
          </>
        )}
      </div>

      <nav className="sidebar-chats" aria-label="Skishes">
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
          <AccountMenu />
          <SidebarUpdateButton />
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
}: {
  row: AgentRow;
  collapsed: boolean;
  current: boolean;
  active: boolean;
  now: number;
  onOpen: () => void;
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
          <ThreadMark thread={thread} size={13} avatarSize={16} />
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
function AccountMenu() {
  const auth = useAuth();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useDismiss(open, root, () => setOpen(false));

  const choose = (action: () => void) => {
    setOpen(false);
    action();
  };
  const name = auth?.person?.name ?? "Skishes";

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

function SidebarUpdateButton() {
  const updateStatus = useStore((s) => s.updateStatus);
  const updateChecking = useStore((s) => s.updateChecking);
  const updateInstall = useStore((s) => s.updateInstall);
  const updateError = useStore((s) => s.updateError);
  const control = sidebarUpdateControl(updateStatus, updateChecking, updateInstall, updateError);
  if (control.kind === "hidden") return null;

  const isBusy = control.kind === "checking" || control.kind === "installing";
  const className = `sidebar-update-button${control.kind === "ready" ? " ready" : ""}${isBusy ? " busy" : ""}`;

  const handleClick = () => {
    if (isBusy) return;
    if (control.kind === "check") {
      void checkForUpdates();
      return;
    }
    if (control.canInstall) {
      void installAvailableUpdate();
    } else {
      openSettings({ section: "updates" });
    }
  };

  return (
    <button
      type="button"
      className={className}
      aria-label={control.label}
      title={control.tooltip}
      aria-disabled={isBusy || undefined}
      onClick={handleClick}
    >
      <Icon name={control.icon} size={16} />
    </button>
  );
}
