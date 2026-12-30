import type { ThreadSummary } from "@skishes/protocol";
import { useLayoutEffect, useRef, useState } from "react";
import { accentScope } from "../accent.ts";
import { usePhoneLayout } from "../hooks.ts";
import {
  activateRestoredCopy,
  dismissError,
  loadAuthStatus,
  openAgent,
  closeTaskEditor,
  openAgentSettings,
  openConversation,
  inTemporaryChat,
  isClosed,
  openSettings,
  pinThread,
  useAuth,
  useStore,
  inPrivateSpace,
} from "../store.ts";
import { BrokenVault, LockScreen } from "./LockScreen.tsx";
import { EmptyPrivateSpace, usePrivateSpaceOpen } from "./PrivateSpace.tsx";
import { AgentAvatar } from "./AgentAvatar.tsx";
import { AppPanelButtons, AppView } from "./AppView.tsx";
import { PagesView } from "./PagesView.tsx";
import { AuthScreen } from "./AuthScreen.tsx";
import { ChatView } from "./ChatView.tsx";
import { ConfirmDialog } from "./ConfirmDialog.tsx";
import { Icon, StatusDotMark } from "./Icon.tsx";
import { MemberStack, ThreadMark, useThreadTitle } from "./ThreadMark.tsx";
import { ThreadActions } from "./ThreadActions.tsx";
import { canPinThread, membersOf, threadsTabDot } from "../sidebar.ts";
import { MobileApp } from "./MobileRoster.tsx";
import { Sidebar } from "./Sidebar.tsx";
import { SearchDialog } from "./SearchDialog.tsx";
import { ThreadsView } from "./ThreadsView.tsx";
import { HeaderCallSlot } from "./HeaderCallSlot.ts";
import { Deferred, lazyView } from "./Deferred.tsx";
import { AGENT_SETTINGS_TITLES, agentSettingsTitle } from "../view.ts";
import { YouHeaderActions } from "./YouHeaderActions.tsx";
import { formatDayTime } from "../dates.ts";

// The first screen needs none of these, so each loads the first time it opens.
const Settings = lazyView(() => import("./Settings.tsx").then((module) => module.Settings));
const AgentPanel = lazyView(() => import("./AgentPanel.tsx").then((module) => module.AgentPanel));
const Onboarding = lazyView(() => import("./Onboarding.tsx").then((module) => module.Onboarding));
const AgentSettingsPage = lazyView(() => import("./AgentSettingsPage.tsx").then((module) => module.AgentSettingsPage));
const YouPage = lazyView(() => import("./YouPage.tsx").then((module) => module.YouPage));

export function App() {
  const isPhone = usePhoneLayout();
  const auth = useAuth();
  const bootError = useStore((s) => s.bootError);
  const inviteToken = useStore((s) => s.inviteToken);
  const page = useStore((s) => s.view.page);
  const agentId = useStore((s) => s.view.agentId);
  const settings = useStore((s) => s.settings);
  const agentPanel = useStore((s) => s.agentPanel);
  const inside = useStore(inPrivateSpace);
  const spaceOpen = useStore((s) => s.privateSpace?.open === true);
  const agentInside = useStore((s) => s.agents.some((item) => item.locked && item.id === s.view.agentId));
  // A vault that the host could not open, while the rest of the space is open.
  const closedAgent = useStore((s) => {
    const agent = s.agents.find((item) => item.id === s.view.agentId);
    return isClosed(agent) ? agent! : null;
  });
  const [callSlot, setCallSlot] = useState<HTMLDivElement | null>(null);
  // The walkthrough shows while the person has no agents, and through its last step.
  const onboarding = useStore((s) => s.onboarding !== null || (s.agentsLoaded && s.agents.length === 0));

  if (inviteToken) {
    return <AuthScreen inviteToken={inviteToken} />;
  }

  if (auth === null) {
    return (
      <div className="auth-shell">
        {bootError && (
          <div className="auth-card">
            <div className="auth-brand">Skishes</div>
            <h1 className="auth-title">Cannot connect</h1>
            <p className="field-note error">{bootError}</p>
            <button type="button" className="primary" onClick={() => void loadAuthStatus()}>
              Try again
            </button>
          </div>
        )}
      </div>
    );
  }

  if (auth.authRequired && !auth.authenticated) {
    return <AuthScreen />;
  }

  if (onboarding) {
    return (
      <>
        <Deferred>
          <Onboarding />
          {settings && <Settings view={settings} />}
        </Deferred>
        <ConfirmDialog />
      </>
    );
  }

  const pageView =
    inside && !spaceOpen && page.kind !== "you" ? (
      <LockScreen />
    ) : closedAgent && page.kind !== "you" ? (
      <BrokenVault agent={closedAgent} />
    ) : inside && !agentInside && page.kind !== "you" ? (
      <EmptyPrivateSpace />
    ) : page.kind === "threads" ? (
      <ThreadsView key={agentId} />
    ) : page.kind === "apps" ? (
      <PagesView key={agentId} />
    ) : page.kind === "app" ? (
      <AppView key={`${agentId}/${page.slug}`} agentId={agentId} slug={page.slug} />
    ) : page.kind === "settings" ? (
      <Deferred><AgentSettingsPage agentId={agentId} section={page.section} taskId={page.task} /></Deferred>
    ) : page.kind === "you" ? (
      <Deferred><YouPage /></Deferred>
    ) : (
      <ChatView />
    );

  return (
    <div className={isPhone ? "app phone" : "app"}>
      {isPhone ? (
        <MobileApp notices={<Notices />} page={pageView} />
      ) : (
        <>
          <Sidebar />
          <SearchDialog />
          <div className="main">
            <ViewHeader callSlot={setCallSlot} />
            <div className="main-body">
              <Notices />
              <HeaderCallSlot.Provider value={{ element: callSlot }}>
                {pageView}
              </HeaderCallSlot.Provider>
            </div>
          </div>
        </>
      )}
      <Deferred>
        {settings && <Settings view={settings} />}
        {agentPanel && <AgentPanel view={agentPanel} />}
      </Deferred>
      <ConfirmDialog />
    </div>
  );
}

const AGENT_TABS = [
  { kind: "feed", label: "Feed" },
  { kind: "threads", label: "Threads" },
  { kind: "apps", label: "Pages" },
] as const;

/**
 * The agent's Feed, Threads, and Pages tabs. The highlight is one layer that holds the
 * accent pill and a second copy of the labels in the selected color. A clip-path cut to
 * the selected tab shows only that part of the layer, so when the clip-path slides to
 * another tab, the pill and the label color move together. The highlight jumps instead
 * of sliding on the first render and when the bar or a tab changes size.
 */
function ViewTabs({ label, agentId, selected }: {
  label: string;
  agentId: string;
  selected: (typeof AGENT_TABS)[number]["kind"];
}) {
  const barRef = useRef<HTMLDivElement>(null);
  const highlightRef = useRef<HTMLDivElement>(null);
  const placedRef = useRef(false);
  const threadsDot = useStore((s) => threadsTabDot(s.threads, agentId));

  useLayoutEffect(() => {
    const bar = barRef.current;
    const highlight = highlightRef.current;
    if (!bar || !highlight) return;
    let placed = "";
    const place = (slide: boolean) => {
      const tab = bar.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
      if (!tab) return;
      // The layer covers the whole bar, so its box is the frame for the clip. Bounding
      // boxes keep fractions of a pixel, which offsetLeft and offsetWidth round away.
      const frame = highlight.getBoundingClientRect();
      const box = tab.getBoundingClientRect();
      const top = box.top - frame.top;
      const left = box.left - frame.left;
      const right = frame.right - box.right;
      const bottom = frame.bottom - box.bottom;
      // The radius is exactly half the tab's height, so the browser never has to scale
      // down an oversized radius, which can leave the two ends of the pill unequal.
      const clip = `inset(${top}px ${right}px ${bottom}px ${left}px round ${box.height / 2}px)`;
      if (clip === placed) return;
      placed = clip;
      if (!slide) highlight.style.transition = "none";
      highlight.style.clipPath = clip;
      if (!slide) {
        void highlight.offsetWidth; // Apply the jump before the transition comes back.
        highlight.style.transition = "";
      }
    };
    place(placedRef.current);
    placedRef.current = true;
    // The observer reports every tab's starting size once, and later changes, such as a
    // font that finishes loading. place() skips a report when the clip would not change,
    // so the starting report leaves a slide alone, and a change that came before it
    // still moves the highlight.
    const observer = new ResizeObserver(() => place(false));
    observer.observe(bar);
    for (const tab of bar.querySelectorAll('[role="tab"]')) observer.observe(tab);
    return () => observer.disconnect();
  }, [selected]);

  return (
    <div className="view-tabs" role="tablist" aria-label={label} ref={barRef}>
      {AGENT_TABS.map((tab) => (
        <button
          key={tab.kind}
          type="button"
          role="tab"
          aria-selected={selected === tab.kind}
          onClick={() => openAgent(agentId, { kind: tab.kind })}
        >
          {tab.label}
          {tab.kind === "threads" && selected !== "threads" && <StatusDotMark dot={threadsDot} />}
        </button>
      ))}
      <div className="view-tabs-highlight" aria-hidden="true" ref={highlightRef}>
        {AGENT_TABS.map((tab) => <span key={tab.kind}>{tab.label}</span>)}
      </div>
    </div>
  );
}

/**
 * The bar above the open page. The feed, the Threads tab, and the Pages tab show the agent
 * with its Feed, Threads, and Pages tabs. A thread shows its title and a way back to the
 * agent. An open app shows its name, a way back to the Pages tab, and its Chat, Source, and
 * History buttons.
 */
function ViewHeader({ callSlot }: { callSlot: (element: HTMLDivElement | null) => void }) {
  const view = useStore((s) => s.view);
  const agent = useStore((s) => s.agents.find((item) => item.id === s.view.agentId) ?? null);
  const name = agent?.name ?? "Skishes";
  const thread = useStore((s) => {
    const id = s.view.page.kind === "thread" ? s.view.page.threadId : null;
    return s.threads.find((t) => t.id === id) ?? null;
  });
  const threadTitle = useThreadTitle(thread);
  const agents = useStore((s) => s.agents);
  const temporary = useStore(inTemporaryChat);
  // A group belongs to all of its agents, so its header shows them and leads back to none.
  const group = thread?.source === "group" ? thread : null;
  const [menuOpen, setMenuOpen] = useState(false);
  const appName = useStore((s) => {
    const slug = s.view.page.kind === "app" ? s.view.page.slug : null;
    return s.apps[s.view.agentId]?.find((app) => app.slug === slug)?.name ?? null;
  });
  const localVoice = useStore((s) => s.preferences.localVoice);
  const { page } = view;
  const inside = useStore(inPrivateSpace);
  const spaceOpen = usePrivateSpaceOpen();
  // The lock screen and the empty space belong to no Skish, so their header names none.
  if (inside && (!spaceOpen || !agent?.locked) && page.kind !== "you") {
    return (
      <header className="view-head">
        <div className="column view-head-agent">
          <h1 className="view-head-title view-head-space">Private space</h1>
        </div>
      </header>
    );
  }
  const back = (
    <button
      type="button"
      className="view-head-back"
      onClick={() => openAgent(view.agentId)}
      aria-label={`Back to ${name}`}
      title={`Back to ${name}`}
    >
      <Icon name="back" size={16} />
      {agent && <AgentAvatar agent={agent} size={24} className="agent-avatar" />}
    </button>
  );

  if (page.kind === "feed" || page.kind === "threads" || page.kind === "apps") {
    return (
      <header className="view-head">
        <div className="column view-head-agent">
          <h1 className="view-head-title view-head-agent-title" aria-label={name}>
            {agent ? (
              <button
                type="button"
                className="view-head-edit"
                aria-label={`${name} settings`}
                onClick={() => openAgentSettings(agent.id)}
              >
                <AgentAvatar agent={agent} size={30} className="agent-avatar view-head-avatar" />
                <span className="view-head-name">{name}</span>
              </button>
            ) : name}
          </h1>
          <ViewTabs label={name} agentId={view.agentId} selected={page.kind} />
          {localVoice && <div className="view-head-call" ref={page.kind === "feed" ? callSlot : undefined} />}
        </div>
      </header>
    );
  }

  return (
    <header
      className={temporary ? "view-head view-head-detail temporary-head" : "view-head view-head-detail"}
      {...(temporary && agent ? accentScope(agent.avatar) : {})}
    >
      {page.kind === "thread" ? (
        <>
          {group ? <MemberStack members={membersOf(group, agents)} size={26} /> : back}
          {thread && !group && <ThreadMark thread={thread} size={14} avatarSize={24} />}
          <h1 className="view-head-title">{threadTitle ?? "Thread"}</h1>
          {thread?.settledAt != null && <span className="settled-tag">Settled</span>}
          {temporary && <span className="temporary-head-detail">Deleted when you leave · nothing is saved</span>}
          {thread && canPinThread(thread) && <PinThreadButton thread={thread} />}
          {localVoice && !group && <div className="view-head-call" ref={callSlot} />}
          {group && <div className="group-head-menu"><ThreadActions thread={group} open={menuOpen} onOpenChange={setMenuOpen} /></div>}
        </>
      ) : page.kind === "new-thread" ? (
        <>
          {back}
          <h1 className="view-head-title">{temporary ? `Temporary chat with ${name}` : `New thread with ${name}`}</h1>
          {temporary && <span className="temporary-head-detail">Nothing is saved</span>}
        </>
      ) : page.kind === "settings" ? (
        <>
          {page.task ? (
            <button
              type="button"
              className="view-head-back"
              onClick={() => closeTaskEditor(view.agentId)}
              aria-label="Back to scheduled tasks"
              title="Back to scheduled tasks"
            >
              <Icon name="back" size={16} />
              <span className="view-head-back-label">{AGENT_SETTINGS_TITLES.tasks}</span>
            </button>
          ) : page.section ? (
            <button
              type="button"
              className="view-head-back"
              onClick={() => openAgentSettings(view.agentId)}
              aria-label={`Back to ${name} settings`}
              title={`Back to ${name} settings`}
            >
              <Icon name="back" size={16} />
              <span className="view-head-back-label">{name} settings</span>
            </button>
          ) : back}
          <h1 className="view-head-title">{agentSettingsTitle(page, `${name} settings`)}</h1>
        </>
      ) : page.kind === "you" ? (
        <>
          {back}
          <h1 className="view-head-title">You</h1>
          <YouHeaderActions />
        </>
      ) : (
        <>
          <button
            type="button"
            className="view-head-back"
            onClick={() => openAgent(view.agentId, { kind: "apps" })}
            aria-label="Back to pages"
            title="Back to pages"
          >
            <Icon name="back" size={16} />
            <span className="view-head-back-label">Pages</span>
          </button>
          <h1 className="view-head-title">{appName ?? "Page"}</h1>
          <div className="app-head-actions">
            <AppPanelButtons iconSize={16} titles />
          </div>
        </>
      )}
    </header>
  );
}

/** Pins the open thread under its agent in the sidebar, or unpins it. */
function PinThreadButton({ thread }: { thread: ThreadSummary }) {
  const pinned = thread.pinnedAt !== undefined;
  const label = pinned ? "Unpin thread" : "Pin thread";
  return (
    <button
      type="button"
      className={`icon-button pin-thread${pinned ? " pinned" : ""}`}
      aria-label={label}
      title={label}
      onClick={() => void pinThread(thread.id, !pinned)}
    >
      <Icon name="pin" size={17} />
    </button>
  );
}

function Notices() {
  const auth = useAuth();
  const isOwner = auth?.person?.role !== "member";
  const connection = useStore((s) => s.connection);
  const error = useStore((s) => s.error);
  const restoredCopy = useStore((s) => s.hostState?.restoredCopy ?? null);
  // Only the harness that the next answer uses matters here; the others show in Settings.
  const blocked = useStore((s) => {
    const thread = s.threads.find((t) => t.id === openConversation(s));
    const agent = s.agents.find((a) => a.id === s.view.agentId);
    const id = thread?.harness ?? s.draft.harness ?? agent?.harness;
    return s.harnesses?.find((h) => h.id === id && !h.ready) ?? null;
  });

  return (
    <div className="notices">
      {connection === "offline" && <div className="pill">Reconnecting to Skishes…</div>}
      {restoredCopy && (
        <div className="notice warn restored-copy" role="status">
          <div className="restored-copy-text">
            <Icon name="alert" size={16} />
            <span>
              This is a restored copy
              {restoredCopy.backupCreatedAt !== null && ` of a backup made ${formatDayTime(restoredCopy.backupCreatedAt, { inSentence: true })}`}.
              Scheduled tasks, bots, and notifications are off until{" "}
              {isOwner ? "you activate it." : "the host owner activates it."}
            </span>
          </div>
          {isOwner && (
            <button type="button" className="button primary" onClick={() => void activateRestoredCopy()}>
              Activate
            </button>
          )}
        </div>
      )}
      {blocked && (
        <details className="notice warn">
          <summary>
            <Icon name="alert" size={16} />
            <span>{blocked.label} isn't connected yet.</span>
          </summary>
          <p>
            {blocked.detail}{" "}
            {isOwner ? (
              <button type="button" className="link" onClick={() => openSettings({ section: "providers" })}>
                Open settings
              </button>
            ) : (
              <span>Ask the host owner to connect {blocked.label} in Settings.</span>
            )}
          </p>
        </details>
      )}
      {error && (
        <div className="notice error">
          <Icon name="alert" size={16} />
          <span>{error}</span>
          <button type="button" className="icon-button small" onClick={dismissError} aria-label="Dismiss">
            <Icon name="close" size={14} />
          </button>
        </div>
      )}
    </div>
  );
}
