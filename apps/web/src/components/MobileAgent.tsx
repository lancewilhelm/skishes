import type { AgentSummary, ThreadSummary } from "@skishes/protocol";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { accentScope } from "../accent.ts";
import { readMobileHistoryState } from "../mobile.ts";
import { hasOwnRow, type StatusDot, threadGroups, threadsTabDot } from "../sidebar.ts";
import {
  effortName,
  modelName,
  openAgent,
  closeTaskEditor,
  inPrivateSpace,
  inTemporaryChat,
  openAgentSettings,
  useStore,
} from "../store.ts";
import { type AgentSettingsSection, agentSettingsTitle, type Page, type View } from "../view.ts";
import { AgentAvatar } from "./AgentAvatar.tsx";
import { Icon, type IconName, StatusDotMark } from "./Icon.tsx";
import { ThreadMark, useThreadTitle } from "./ThreadMark.tsx";
import { ThreadActions } from "./ThreadActions.tsx";
import { HeaderCallSlot } from "./HeaderCallSlot.ts";
import { AppPanelButtons } from "./AppView.tsx";
import { LeaveButton, usePrivateSpaceOpen } from "./PrivateSpace.tsx";

/** The way back from an app that All pages or Search opened. */
export interface AppReturn {
  label: string;
  go: () => void;
}

/**
 * An agent's pages on a phone: a floating header over the page, and the agent sheet that
 * the header opens. The sheet closes when the page changes.
 */
export function MobileAgentSurface({
  notices,
  page,
  attention,
  onRoster,
  appReturn,
}: {
  notices: ReactNode;
  page: ReactNode;
  /** How many other roster rows have something new, shown on the back button. */
  attention: number;
  onRoster: () => void;
  appReturn: AppReturn | null;
}) {
  const view = useStore((s) => s.view);
  const agent = useStore((s) => s.agents.find((item) => item.id === s.view.agentId) ?? null);
  const callInHeader = useStore((s) => s.preferences.localVoice && (s.view.page.kind === "feed" || s.view.page.kind === "thread"));
  const [callSlot, setCallSlot] = useState<HTMLDivElement | null>(null);
  const [sheetView, setSheetView] = useState<View | null>(null);
  const sheetOpener = useRef<HTMLElement | null>(null);

  const openSheet = () => {
    sheetOpener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setSheetView(view);
  };

  const closeSheet = (restoreFocus: boolean) => {
    setSheetView(null);
    const opener = sheetOpener.current;
    sheetOpener.current = null;
    if (restoreFocus && opener?.isConnected) {
      requestAnimationFrame(() => opener.focus());
    }
  };

  return (
    <div className={`main mobile-agent page-${view.page.kind}`}>
      <MobileAgentHeader
        view={view}
        agent={agent}
        attention={attention}
        onRoster={onRoster}
        appReturn={appReturn}
        onSheet={openSheet}
        callSlot={callInHeader ? setCallSlot : undefined}
      />
      <div className="main-body">
        {notices}
        <HeaderCallSlot.Provider value={callInHeader ? { element: callSlot } : null}>
          {page}
        </HeaderCallSlot.Provider>
      </div>
      {agent && sheetView === view && (
        <AgentSheet
          agent={agent}
          page={view.page.kind}
          onDismiss={() => closeSheet(true)}
          onNavigate={() => closeSheet(false)}
        />
      )}
    </div>
  );
}

/** The right end of a phone's header: the page's own buttons, after the lock in the open private space. */
function MobileHeadEnd({ children }: { children?: ReactNode }) {
  const spaceOpen = usePrivateSpaceOpen();
  return (
    <div className="mobile-head-end">
      {spaceOpen && <LeaveButton phone />}
      {children || (!spaceOpen && <span className="mobile-head-spacer" />)}
    </div>
  );
}

function MobileAgentHeader({
  view,
  agent,
  attention,
  onRoster,
  appReturn,
  onSheet,
  callSlot,
}: {
  view: View;
  agent: AgentSummary | null;
  attention: number;
  onRoster: () => void;
  appReturn: AppReturn | null;
  onSheet: () => void;
  callSlot?: (element: HTMLDivElement | null) => void;
}) {
  const { agentId, page } = view;
  const name = agent?.name ?? "Skishes";
  const thread = useStore((s) => {
    const id = page.kind === "thread" ? page.threadId : null;
    return s.threads.find((t) => t.id === id) ?? null;
  });
  const threadTitle = useThreadTitle(thread);
  const temporary = useStore(inTemporaryChat);
  const appName = useStore((s) => {
    const slug = page.kind === "app" ? page.slug : null;
    return s.apps[agentId]?.find((app) => app.slug === slug)?.name ?? null;
  });
  const attentionId = useId();
  const inside = useStore(inPrivateSpace);
  const spaceOpen = usePrivateSpaceOpen();

  // The lock screen and the empty space belong to no Skish, so their header names none.
  if (inside && (!spaceOpen || !agent?.locked)) {
    return (
      <header className="mobile-head">
        <button type="button" className="icon-button mobile-icon-button" aria-label="Back to Skishes" onClick={onRoster}>
          <Icon name="back" size={22} />
        </button>
        <div className="mobile-title"><h1>Private space</h1></div>
        <MobileHeadEnd />
      </header>
    );
  }

  if (page.kind === "feed" || page.kind === "threads" || page.kind === "apps") {
    const title = page.kind === "feed" ? name : `${name} · ${page.kind === "threads" ? "Threads" : "Pages"}`;
    return (
      <header className="mobile-head">
        <button
          type="button"
          className="icon-button mobile-back"
          aria-label="Back to Skishes"
          aria-describedby={attention > 0 ? attentionId : undefined}
          onClick={onRoster}
        >
          <Icon name="back" size={22} />
          {attention > 0 && <span className="mobile-count">{attention}</span>}
        </button>
        {attention > 0 && (
          <span id={attentionId} hidden>
            {attention === 1 ? "1 other chat has activity" : `${attention} other chats have activity`}
          </span>
        )}
        <button type="button" className="mobile-agent-name" aria-haspopup="dialog" onClick={onSheet}>
          {agent && <AgentAvatar agent={agent} size={44} className="mobile-agent-avatar" />}
          <span className="mobile-name-label">
            <span className="mobile-name-text">{title}</span>
            <Icon name="down" size={14} />
          </span>
        </button>
        <MobileHeadEnd>
          {callSlot ? <div className="mobile-head-spacer" ref={callSlot} /> : (
            <button
              type="button"
              className="icon-button mobile-icon-button"
              aria-label="Skish menu"
              aria-haspopup="dialog"
              onClick={onSheet}
            >
              <Icon name="more" size={20} />
            </button>
          )}
        </MobileHeadEnd>
      </header>
    );
  }

  if (page.kind === "thread" || page.kind === "new-thread") {
    // A conversation that was opened from its row on the roster goes back there.
    const onRosterRow = thread !== null && (hasOwnRow(thread) || thread.pinnedAt !== undefined);
    const fromRoster = onRosterRow && readMobileHistoryState(history.state).skishesFromRoot === true;
    return (
      <header
        className={temporary ? "mobile-head temporary-head" : "mobile-head"}
        {...(temporary && agent ? accentScope(agent.avatar) : {})}
      >
        <button
          type="button"
          className="icon-button mobile-icon-button"
          aria-label={fromRoster ? "Back to Skishes" : "Back to threads"}
          onClick={fromRoster ? onRoster : () => openAgent(agentId, { kind: "threads" })}
        >
          <Icon name="back" size={22} />
        </button>
        <div className="mobile-title">
          {agent && thread?.source !== "group" && <AgentAvatar agent={agent} size={26} />}
          {thread && <ThreadMark thread={thread} size={13} avatarSize={26} />}
          <h1>{page.kind === "new-thread" ? (temporary ? "Temporary chat" : "New thread") : (threadTitle ?? "Thread")}</h1>
          {thread?.settledAt != null && <span className="settled-tag">Settled</span>}
        </div>
        <MobileHeadEnd>
          {thread && (
            <div className="thread-header-actions">
              {callSlot && <div ref={callSlot} />}
              <ThreadMenu thread={thread} />
            </div>
          )}
        </MobileHeadEnd>
      </header>
    );
  }

  if (page.kind === "settings") {
    return (
      <header className="mobile-head">
        <button
          type="button"
          className="icon-button mobile-icon-button"
          aria-label={page.task ? "Back to scheduled tasks" : page.section ? `Back to ${name} settings` : `Back to ${name}`}
          onClick={() =>
            page.task ? closeTaskEditor(agentId) : page.section ? openAgentSettings(agentId) : openAgent(agentId)}
        >
          <Icon name="back" size={22} />
        </button>
        <div className="mobile-title">
          {agent && <AgentAvatar agent={agent} size={26} />}
          <h1>{agentSettingsTitle(page, "Settings")}</h1>
        </div>
        <MobileHeadEnd />
      </header>
    );
  }

  return (
    <header className="mobile-head">
      <button
        type="button"
        className="icon-button mobile-icon-button"
        aria-label={appReturn?.label ?? "Back to pages"}
        onClick={appReturn?.go ?? (() => openAgent(agentId, { kind: "apps" }))}
      >
        <Icon name="back" size={22} />
      </button>
      <div className="mobile-title">
        <h1>{appName ?? "Page"}</h1>
      </div>
      <MobileHeadEnd>
        <div className="mobile-actions">
          <AppPanelButtons iconSize={18} />
        </div>
      </MobileHeadEnd>
    </header>
  );
}

function ThreadMenu({ thread }: { thread: ThreadSummary }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="mobile-thread-menu">
      <ThreadActions thread={thread} open={open} onOpenChange={setOpen} />
    </div>
  );
}

/** The sheet's shortcuts into the agent's settings page. A null section opens the page itself. */
const SHEET_TILES: Array<{ section: AgentSettingsSection | null; label: string; icon: IconName; hint: string }> = [
  { section: null, label: "Settings", icon: "settings", hint: "" },
  { section: "memory", label: "Memory", icon: "bookmark", hint: "What it remembers" },
  { section: "tasks", label: "Schedules", icon: "clock", hint: "Recurring runs" },
  { section: "artifacts", label: "Artifacts", icon: "file", hint: "Files it made" },
];

/** The agent's pages and settings, in a sheet from the bottom of the screen. */
function AgentSheet({
  agent,
  page,
  onDismiss,
  onNavigate,
}: {
  agent: AgentSummary;
  page: Page["kind"];
  onDismiss: () => void;
  onNavigate: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const openThreads = useStore((s) => {
    const { pinned, open } = threadGroups(s.threads, agent.id);
    return pinned.length + open.length;
  });
  const threadsDot = useStore((s) => threadsTabDot(s.threads, agent.id));
  const appCount = useStore((s) => s.apps[agent.id]?.length ?? null);
  const model = useStore((s) => modelName(s.models, agent.harness, agent.model)) ?? agent.model;
  const toolsOn = Object.values(agent.tools).filter(Boolean).length;
  const details = [agent.harnessLabel, model, agent.effort ? effortName(agent.effort) : null].filter(Boolean).join(" · ");

  useEffect(() => {
    const element = dialog.current;
    if (element && !element.open) element.showModal();
    return () => {
      if (element?.open) element.close();
    };
  }, []);

  const dismiss = () => {
    dialog.current?.close();
    onDismiss();
  };

  const go = (action: () => void) => () => {
    dialog.current?.close();
    onNavigate();
    action();
  };

  return (
    <dialog
      ref={dialog}
      className="agent-sheet"
      aria-label={agent.name}
      onCancel={(event) => {
        event.preventDefault();
        dismiss();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) dismiss();
      }}
    >
      <div className="agent-sheet-body">
        <div className="agent-sheet-grab" aria-hidden="true" />
        <button type="button" className="agent-sheet-close" aria-label="Close" onClick={dismiss}>
          <Icon name="close" size={16} />
        </button>
        <div className="agent-sheet-head">
          <AgentAvatar agent={agent} size={60} />
          <h2>{agent.name}</h2>
          {details && <p>{details}</p>}
        </div>
        <nav className="agent-sheet-nav" aria-label={`${agent.name}'s pages`}>
          <SheetRow icon="chat" label="Feed" active={page === "feed"} onClick={go(() => openAgent(agent.id))} />
          <SheetRow
            icon="list"
            label="Threads"
            value={`${openThreads} open`}
            dot={threadsDot}
            active={page === "threads"}
            onClick={go(() => openAgent(agent.id, { kind: "threads" }))}
          />
          <SheetRow
            icon="app"
            label="Pages"
            value={appCount === null ? undefined : String(appCount)}
            active={page === "apps"}
            onClick={go(() => openAgent(agent.id, { kind: "apps" }))}
          />
        </nav>
        <div className="agent-sheet-tiles">
          {SHEET_TILES.map((tile) => (
            <button
              key={tile.label}
              type="button"
              className="agent-sheet-tile"
              onClick={go(() => openAgentSettings(agent.id, tile.section))}
            >
              <Icon name={tile.icon} size={18} />
              <span className="agent-sheet-tile-label">{tile.label}</span>
              <span className="agent-sheet-tile-hint">{tile.section === null ? `Model, ${toolsOn} tools on` : tile.hint}</span>
            </button>
          ))}
        </div>
      </div>
    </dialog>
  );
}

function SheetRow({
  icon,
  label,
  value,
  dot = null,
  active,
  onClick,
}: {
  icon: IconName;
  label: string;
  value?: string;
  dot?: StatusDot;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button type="button" className="agent-sheet-row" aria-current={active ? "page" : undefined} onClick={onClick}>
      <Icon name={icon} size={19} />
      <span className="agent-sheet-row-label">{label}</span>
      <StatusDotMark dot={dot} />
      {value !== undefined && <span className="agent-sheet-row-value">{value}</span>}
      <Icon name={active ? "check" : "chevron"} size={16} />
    </button>
  );
}
