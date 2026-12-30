import type { ThreadSummary } from "@skishes/protocol";
import { type CSSProperties, Fragment, type HTMLAttributes, type KeyboardEvent, type PointerEvent, type ReactNode, useRef, useState } from "react";
import { useFoldedAgents } from "../folded-agents.ts";
import { useDismiss, useLongPress, useNow } from "../hooks.ts";
import { personInitial } from "../person.ts";
import {
  activeTimeLabel,
  type ChatRow,
  isAgentRow,
  movePinned,
  pinDropIndex,
  rowName,
  sidebarModel,
  threadDot,
  threadTimeLabel,
  withoutHidden,
} from "../sidebar.ts";
import {
  SIDEBAR_COLLAPSED_WIDTH,
  SIDEBAR_DEFAULT_WIDTH,
  SIDEBAR_MAX_WIDTH,
  SIDEBAR_MIN_WIDTH,
  type SidebarLayout,
  dragSidebar,
  readSidebarLayout,
  saveSidebarLayout,
  stepSidebar,
} from "../sidebar-width.ts";
import { AgentAvatar } from "./AgentAvatar.tsx";
import {
  checkForUpdates,
  installAvailableUpdate,
  openAgent,
  openGroup,
  openSettings,
  openThread,
  openYou,
  reorderPinnedAgents,
  useAuth,
  useStore,
} from "../store.ts";
import { sidebarUpdateControl } from "../updates.ts";
import { openSearch } from "../message-search.ts";
import { DOT_LABELS, Icon, RowTime, StatusDotMark } from "./Icon.tsx";
import { GroupMark, ThreadMark, useThreadTitle } from "./ThreadMark.tsx";
import { FoldThreads } from "./FoldThreads.tsx";
import { ThreadActions } from "./ThreadActions.tsx";
import { AgentActions } from "./AgentActions.tsx";
import { NewChatMenu } from "./NewChatMenu.tsx";
import { LeaveButton, PrivateSpaceButton, usePrivateSpaceOpen, useShownAgents } from "./PrivateSpace.tsx";
import { SpaceLockSettings } from "./SpaceLockSettings.tsx";

export function Sidebar() {
  const [layout, setLayout] = useState(readSidebarLayout);
  const [resizing, setResizing] = useState(false);
  const { collapsed } = layout;
  const threads = useStore((s) => s.threads);
  const { agents, shown, inside } = useShownAgents();
  const view = useStore((s) => s.view);
  // Off by default: the Threads tab in the header lists an agent's threads.
  const showThreads = useStore((s) => s.preferences.sidebarThreads);
  const pinnedAgents = useStore((s) => s.preferences.pinnedAgents);

  const [folded, toggleFolded] = useFoldedAgents();

  const reorder = usePinnedReorder();
  const model = sidebarModel(withoutHidden(threads, agents, shown), shown, view.agentId, reorder.preview ?? pinnedAgents);
  const pinnedIds = model.agents.filter((row) => row.pinned).map((row) => row.agent.id);
  const pinnedCount = pinnedIds.length;
  const openThreadId = view.page.kind === "thread" ? view.page.threadId : null;
  const groupOpen = model.groups.some((row) => row.thread.id === openThreadId);
  const anyRunning = threads.some((thread) => thread.status === "running");
  const now = useNow(anyRunning ? 1000 : 30_000);

  const changeLayout = (next: SidebarLayout) => {
    setLayout(next);
    saveSidebarLayout(next);
  };
  const toggleSidebar = () => changeLayout({ ...layout, collapsed: !collapsed });

  const go = (action: () => void) => () => action();

  const toggleLabel = collapsed ? "Expand sidebar" : "Collapse sidebar";

  return (
    <aside
      id="agent-sidebar"
      className={`sidebar${collapsed ? " collapsed" : ""}${resizing ? " resizing" : ""}`}
      style={{ "--sidebar-width": `${layout.width}px` } as CSSProperties}
    >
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
            <button
              type="button"
              className="sidebar-action"
              onClick={openSearch}
              aria-label="Search"
              aria-keyshortcuts="Meta+K Control+K"
              title={`Search (${navigator.platform.startsWith("Mac") ? "⌘K" : "Ctrl+K"})`}
            >
              <Icon name="search" size={18} />
            </button>
            <NewChatMenu className="sidebar-action" iconSize={18} />
          </>
        )}
      </div>

      <nav className="sidebar-chats" aria-label={inside ? "Private Skishes" : "Skishes"}>
        {model.agents.map((row, index) => {
          // A conversation that has its own row is open there, not under an agent.
          const isCurrent = !groupOpen && row.agent.id === view.agentId;
          // The person's pinned threads show under every agent, and the other open ones only here.
          const listsOpen = isCurrent && showThreads;
          const hasThreads = listsOpen || row.pinnedThreads.length > 0;
          const isFolded = folded.has(row.agent.id);
          const listed = listsOpen ? [...row.pinnedThreads, ...model.openThreads] : row.pinnedThreads;
          return (
            <Fragment key={row.agent.id}>
              {index === pinnedCount && pinnedCount > 0 && <div className="sidebar-divider" role="separator" />}
              <ChatRowItem
                row={row}
                collapsed={collapsed}
                current={isCurrent}
                active={isCurrent && view.page.kind === "feed"}
                now={now}
                pinnedIds={pinnedIds}
                dragging={reorder.draggingId === row.agent.id}
                dragHandlers={row.pinned ? reorder.handlers(row.agent.id, pinnedIds) : undefined}
                fold={hasThreads ? (
                  <FoldThreads
                    name={row.agent.name}
                    count={row.pinnedThreads.length}
                    folded={isFolded}
                    onToggle={() => toggleFolded(row.agent.id)}
                  />
                ) : undefined}
                onOpen={go(() => openAgent(row.agent.id))}
              />
              {!collapsed && hasThreads && !isFolded && (
                <div className="agent-threads" role="group" aria-label={`${row.agent.name}'s ${listsOpen ? "open" : "pinned"} threads`}>
                  {listed.map((thread) => (
                    <ThreadRow
                      key={thread.id}
                      thread={thread}
                      active={thread.id === openThreadId}
                      now={now}
                      onOpen={go(() => openThread(thread.id))}
                    />
                  ))}
                  {listsOpen && (
                    <button
                      type="button"
                      className={`all-threads${view.page.kind === "threads" ? " active" : ""}`}
                      aria-current={view.page.kind === "threads" ? "page" : undefined}
                      onClick={go(() => openAgent(row.agent.id, { kind: "threads" }))}
                    >
                      <Icon name="list" size={14} />
                      <span>All threads · {model.threadCount}</span>
                    </button>
                  )}
                </div>
              )}
            </Fragment>
          );
        })}
        {model.groups.length > 0 && <div className="sidebar-divider" role="separator" />}
        {model.groups.map((row) => (
          <ChatRowItem
            key={row.thread.id}
            row={row}
            collapsed={collapsed}
            current={row.thread.id === openThreadId}
            active={row.thread.id === openThreadId}
            now={now}
            onOpen={go(() => openGroup(row.thread))}
          />
        ))}
      </nav>

      {!collapsed ? (
        <div className="sidebar-foot">
          <AccountMenu />
          <SidebarUpdateButton />
        </div>
      ) : inside && (
        <div className="sidebar-foot"><LeaveButton /></div>
      )}
      <SidebarResizer layout={layout} onResizing={setResizing} onPreview={setLayout} onChange={changeLayout} />
    </aside>
  );
}

/**
 * The sidebar's right edge. Dragging it resizes the sidebar, and dragging it far enough in or
 * out collapses or expands it. Arrow keys do the same, and a double click restores the default
 * width.
 */
function SidebarResizer({
  layout,
  onResizing,
  onPreview,
  onChange,
}: {
  layout: SidebarLayout;
  onResizing: (resizing: boolean) => void;
  /** Shows a layout while dragging, without saving it. */
  onPreview: (layout: SidebarLayout) => void;
  onChange: (layout: SidebarLayout) => void;
}) {
  const drag = useRef<{ x: number; rendered: number; width: number; last: SidebarLayout } | null>(null);

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    const rendered = layout.collapsed ? SIDEBAR_COLLAPSED_WIDTH : layout.width;
    drag.current = { x: event.clientX, rendered, width: layout.width, last: layout };
    onResizing(true);
    document.documentElement.classList.add("sidebar-resizing");
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const start = drag.current;
    if (!start) return;
    const next = dragSidebar(start.rendered + event.clientX - start.x, start.width);
    if (next.collapsed === start.last.collapsed && next.width === start.last.width) return;
    start.last = next;
    onPreview(next);
  };

  const endDrag = () => {
    const start = drag.current;
    if (!start) return;
    drag.current = null;
    onResizing(false);
    document.documentElement.classList.remove("sidebar-resizing");
    onChange(start.last);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      event.preventDefault();
      onChange(stepSidebar(layout, event.key === "ArrowLeft" ? -1 : 1));
    } else if (event.key === "Enter") {
      event.preventDefault();
      onChange({ ...layout, collapsed: !layout.collapsed });
    }
  };

  return (
    <div
      className="sidebar-resizer"
      role="separator"
      aria-orientation="vertical"
      aria-controls="agent-sidebar"
      aria-label="Resize sidebar"
      aria-valuemin={SIDEBAR_MIN_WIDTH}
      aria-valuemax={SIDEBAR_MAX_WIDTH}
      aria-valuenow={layout.collapsed ? SIDEBAR_MIN_WIDTH : layout.width}
      aria-valuetext={layout.collapsed ? "Collapsed" : `${layout.width} pixels`}
      tabIndex={0}
      title="Drag to resize. Double-click to reset."
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onLostPointerCapture={endDrag}
      onKeyDown={onKeyDown}
      onDoubleClick={() => onChange({ collapsed: false, width: SIDEBAR_DEFAULT_WIDTH })}
    />
  );
}

/** Pointer handlers that let a pinned agent row be dragged up or down among the pinned rows. */
type DragHandlers = Pick<HTMLAttributes<HTMLDivElement>, "onPointerDown" | "onClickCapture">;

/** How far the pointer moves before a press on a pinned row becomes a drag. */
const PIN_DRAG_THRESHOLD = 4;

/**
 * Dragging a pinned agent row with the mouse reorders the pinned agents. While the row moves,
 * `preview` holds the order that it would save, and dropping saves it. The click that ends a
 * drag does not open the agent. The drag follows the pointer on the window, because React moves
 * the row's element while it reorders the list, which would release a pointer capture.
 */
function usePinnedReorder() {
  const [preview, setPreview] = useState<string[] | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const swallowClick = useRef(false);

  const start = (agentId: string, pinnedIds: string[], startY: number) => {
    let moved = false;
    let order = pinnedIds;

    const move = (event: globalThis.PointerEvent) => {
      if (!moved) {
        if (Math.abs(event.clientY - startY) < PIN_DRAG_THRESHOLD) return;
        moved = true;
        document.documentElement.classList.add("pin-dragging");
        setDraggingId(agentId);
      }
      const middles = [...document.querySelectorAll<HTMLElement>("#agent-sidebar [data-pinned-id]")]
        .filter((element) => element.dataset.pinnedId !== agentId)
        .map((element) => {
          const box = element.getBoundingClientRect();
          return box.top + box.height / 2;
        });
      const next = movePinned(order, agentId, pinDropIndex(middles, event.clientY));
      if (next.join() === order.join()) return;
      order = next;
      setPreview(next);
    };

    const end = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      if (!moved) return;
      swallowClick.current = true;
      document.documentElement.classList.remove("pin-dragging");
      if (order.join() !== pinnedIds.join()) void reorderPinnedAgents(order);
      setPreview(null);
      setDraggingId(null);
    };

    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
  };

  const handlers = (agentId: string, pinnedIds: string[]): DragHandlers => ({
    onPointerDown: (event) => {
      swallowClick.current = false;
      if (event.button !== 0 || event.pointerType !== "mouse") return;
      if (event.target instanceof Element && event.target.closest(".thread-actions, .fold-threads")) return;
      start(agentId, pinnedIds, event.clientY);
    },
    onClickCapture: (event) => {
      if (!swallowClick.current) return;
      swallowClick.current = false;
      event.preventDefault();
      event.stopPropagation();
    },
  });

  return { preview, draggingId, handlers };
}

function ChatRowItem({
  row,
  collapsed,
  current,
  active,
  now,
  pinnedIds = [],
  dragging = false,
  dragHandlers,
  fold,
  onOpen,
}: {
  row: ChatRow;
  collapsed: boolean;
  current: boolean;
  active: boolean;
  now: number;
  pinnedIds?: string[];
  dragging?: boolean;
  dragHandlers?: DragHandlers;
  /** The arrow that folds the threads under the row, when it has any. */
  fold?: ReactNode;
  onOpen: () => void;
}) {
  const { latest } = row;
  const name = rowName(row);
  const label = collapsed ? [name, row.dot && DOT_LABELS[row.dot].toLowerCase()].filter(Boolean).join(", ") : undefined;
  const [menuOpen, setMenuOpen] = useState(false);
  const className = `agent-row${current ? " current" : ""}${active ? " active" : ""}${menuOpen ? " menu-open" : ""}${dragging ? " dragging" : ""}${fold ? " has-threads" : ""}`;
  return (
    <div className={className} data-pinned-id={isAgentRow(row) && row.pinned ? row.agent.id : undefined} {...dragHandlers}>
      <button
        type="button"
        className="agent-link"
        aria-current={active ? "page" : (collapsed && current) || undefined}
        aria-label={label}
        title={label}
        onClick={onOpen}
      >
        <span className="agent-row-avatar">
          {isAgentRow(row) ? (
            <AgentAvatar agent={row.agent} size={37} className="agent-avatar" />
          ) : (
            <GroupMark members={row.members} size={37} />
          )}
          {collapsed && <StatusDotMark dot={row.dot} />}
        </span>
        {!collapsed && (
          <span className="agent-row-body">
            <span className="agent-row-line">
              <span className="agent-row-name">{name}</span>
              {latest && (
                <RowTime thread={latest} working={latest.status === "running"}>{activeTimeLabel(latest, now)}</RowTime>
              )}
            </span>
            <span className={`agent-row-line agent-row-news${row.dot ? " unread" : ""}`}>
              <span className="agent-row-preview">{row.preview}</span>
              <StatusDotMark dot={row.dot} />
            </span>
          </span>
        )}
      </button>
      {!collapsed && fold}
      {!collapsed && (isAgentRow(row) ? (
        <AgentActions agent={row.agent} pinnedIds={pinnedIds} open={menuOpen} onOpenChange={setMenuOpen} />
      ) : (
        <ThreadActions thread={row.thread} open={menuOpen} onOpenChange={setMenuOpen} />
      ))}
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
  const title = useThreadTitle(thread);
  const [menuOpen, setMenuOpen] = useState(false);
  const longPress = useLongPress(() => setMenuOpen(true));
  return (
    <div className={`thread-row${active ? " active" : ""}${menuOpen ? " menu-open" : ""}`}>
      <button
        type="button"
        className="thread-link"
        aria-current={active ? "page" : undefined}
        onClick={onOpen}
        {...longPress}
      >
        <span className="thread-title">{title}</span>
        <ThreadMark thread={thread} size={13} avatarSize={16} />
        <StatusDotMark dot={threadDot(thread)} />
        <RowTime thread={thread} working={thread.status === "running"}>{threadTimeLabel(thread, now)}</RowTime>
      </button>
      <ThreadActions thread={thread} open={menuOpen} onOpenChange={setMenuOpen} />
    </div>
  );
}

/** The signed-in person. Their name opens the You page, and the gear beside it opens Settings. */
function AccountMenu() {
  const auth = useAuth();
  const name = auth?.person?.name ?? "Skishes";
  const onYouPage = useStore((s) => s.view.page.kind === "you");

  return (
    <div className="account-menu">
      <button
        type="button"
        className={`sidebar-button account-button${onYouPage ? " active" : ""}`}
        aria-current={onYouPage ? "page" : undefined}
        onClick={() => openYou()}
      >
        <span className="person-avatar small" aria-hidden="true">{personInitial(name)}</span>
        <span className="sidebar-person-name">{name}</span>
      </button>
      <PrivateSpaceButton />
      <SettingsButton />
    </div>
  );
}

/** The gear. In the open private space it opens a menu, which also has the space's lock settings. */
function SettingsButton() {
  const spaceOpen = usePrivateSpaceOpen();
  const [open, setOpen] = useState(false);
  const [lockSettings, setLockSettings] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menuOpen = open && spaceOpen;
  useDismiss(menuOpen, root, () => setOpen(false));

  const choose = (action: () => void) => () => {
    setOpen(false);
    action();
  };

  return (
    <div
      className="account-settings"
      ref={root}
      onKeyDown={(event) => {
        if (menuOpen && event.key === "Escape") button.current?.focus();
      }}
    >
      <button
        type="button"
        ref={button}
        className="icon-button"
        aria-label="Settings"
        title="Settings"
        {...(spaceOpen ? { "aria-haspopup": "menu" as const, "aria-expanded": menuOpen } : {})}
        onClick={() => (spaceOpen ? setOpen(!menuOpen) : openSettings())}
      >
        <Icon name="settings" size={18} />
      </button>
      {menuOpen && (
        <div className="menu up account-settings-menu" role="menu" aria-label="Settings">
          <button type="button" role="menuitem" className="menu-item" autoFocus onClick={choose(() => setLockSettings(true))}>
            <Icon name="lock" size={16} />
            <span className="menu-label">Lock settings</span>
          </button>
          <button type="button" role="menuitem" className="menu-item" onClick={choose(() => openSettings())}>
            <Icon name="settings" size={16} />
            <span className="menu-label">Settings</span>
          </button>
        </div>
      )}
      {lockSettings && <SpaceLockSettings onClose={() => setLockSettings(false)} />}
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
