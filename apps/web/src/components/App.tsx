import { useState } from "react";
import { usePhoneLayout } from "../hooks.ts";
import {
  activateRestoredCopy,
  dismissError,
  loadAuthStatus,
  openAgent,
  openAgentPanel,
  openConversation,
  openSettings,
  useAuth,
  useStore,
} from "../store.ts";
import { AgentAvatar } from "./AgentAvatar.tsx";
import { AppPanelButtons, AppView } from "./AppView.tsx";
import { PagesView } from "./PagesView.tsx";
import { AuthScreen } from "./AuthScreen.tsx";
import { ChatView } from "./ChatView.tsx";
import { ConfirmDialog } from "./ConfirmDialog.tsx";
import { Icon } from "./Icon.tsx";
import { ThreadMark, useThreadTitle } from "./ThreadMark.tsx";
import { MobileApp } from "./MobileRoster.tsx";
import { Sidebar } from "./Sidebar.tsx";
import { ThreadsView } from "./ThreadsView.tsx";
import { HeaderCallSlot } from "./HeaderCallSlot.ts";
import { Deferred, lazyView } from "./Deferred.tsx";

// The first screen needs none of these, so each loads the first time it opens.
const Settings = lazyView(() => import("./Settings.tsx").then((module) => module.Settings));
const AgentPanel = lazyView(() => import("./AgentPanel.tsx").then((module) => module.AgentPanel));
const Onboarding = lazyView(() => import("./Onboarding.tsx").then((module) => module.Onboarding));

export function App() {
  const isPhone = usePhoneLayout();
  const auth = useAuth();
  const bootError = useStore((s) => s.bootError);
  const inviteToken = useStore((s) => s.inviteToken);
  const page = useStore((s) => s.view.page);
  const agentId = useStore((s) => s.view.agentId);
  const settings = useStore((s) => s.settings);
  const agentPanel = useStore((s) => s.agentPanel);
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
            <p className="auth-error">{bootError}</p>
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
    page.kind === "threads" ? (
      <ThreadsView key={agentId} />
    ) : page.kind === "apps" ? (
      <PagesView key={agentId} />
    ) : page.kind === "app" ? (
      <AppView key={`${agentId}/${page.slug}`} agentId={agentId} slug={page.slug} />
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
  const appName = useStore((s) => {
    const slug = s.view.page.kind === "app" ? s.view.page.slug : null;
    return s.apps[s.view.agentId]?.find((app) => app.slug === slug)?.name ?? null;
  });
  const localVoice = useStore((s) => s.preferences.localVoice);
  const { page } = view;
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
                aria-haspopup="dialog"
                aria-label={`Edit ${name}`}
                onClick={() => openAgentPanel({ mode: "edit", agentId: agent.id, section: "profile" })}
              >
                <AgentAvatar agent={agent} size={30} className="agent-avatar view-head-avatar" />
                <span className="view-head-name">{name}</span>
              </button>
            ) : name}
          </h1>
          <div className="view-tabs" role="tablist" aria-label={name}>
            {AGENT_TABS.map((tab) => (
              <button
                key={tab.kind}
                type="button"
                role="tab"
                aria-selected={page.kind === tab.kind}
                className={page.kind === tab.kind ? "selected" : undefined}
                onClick={() => openAgent(view.agentId, { kind: tab.kind })}
              >
                {tab.label}
              </button>
            ))}
          </div>
          {localVoice && <div className="view-head-call" ref={page.kind === "feed" ? callSlot : undefined} />}
        </div>
      </header>
    );
  }

  return (
    <header className="view-head view-head-detail">
      {page.kind === "thread" ? (
        <>
          {back}
          {thread && <ThreadMark thread={thread} size={14} avatarSize={24} />}
          <h1 className="view-head-title">{threadTitle ?? "Thread"}</h1>
          {thread?.settledAt != null && <span className="settled-tag">Settled</span>}
          {localVoice && <div className="view-head-call" ref={callSlot} />}
        </>
      ) : page.kind === "new-thread" ? (
        <>
          {back}
          <h1 className="view-head-title">New thread with {name}</h1>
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
              {restoredCopy.backupCreatedAt !== null && ` of a backup from ${new Date(restoredCopy.backupCreatedAt).toLocaleString()}`}.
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
