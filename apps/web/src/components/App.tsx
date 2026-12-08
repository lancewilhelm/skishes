import { useState } from "react";
import {
  dismissError,
  loadAuthStatus,
  openAgent,
  openAgentPanel,
  openConversation,
  openSettings,
  showAppSource,
  toggleAppPanel,
  useAuth,
  useStore,
} from "../store.ts";
import { AgentAvatar } from "./AgentAvatar.tsx";
import { AgentPanel } from "./AgentPanel.tsx";
import { AppView } from "./AppView.tsx";
import { AppsView } from "./AppsView.tsx";
import { AuthScreen } from "./AuthScreen.tsx";
import { ChatView } from "./ChatView.tsx";
import { ConfirmDialog } from "./ConfirmDialog.tsx";
import { Icon, ThreadOrigin } from "./Icon.tsx";
import { Settings } from "./Settings.tsx";
import { Sidebar } from "./Sidebar.tsx";
import { Onboarding } from "./Onboarding.tsx";
import { ThreadsView } from "./ThreadsView.tsx";

export function App() {
  const [menuOpen, setMenuOpen] = useState(false);
  const auth = useAuth();
  const bootError = useStore((s) => s.bootError);
  const inviteToken = useStore((s) => s.inviteToken);
  const page = useStore((s) => s.view.page);
  const agentId = useStore((s) => s.view.agentId);
  const settings = useStore((s) => s.settings);
  const agentPanel = useStore((s) => s.agentPanel);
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
            <div className="auth-brand">Staf</div>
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
        <Onboarding />
        {settings && <Settings view={settings} />}
        <ConfirmDialog />
      </>
    );
  }

  return (
    <div className="app">
      <Sidebar open={menuOpen} onClose={() => setMenuOpen(false)} />
      {menuOpen && <div className="scrim" onClick={() => setMenuOpen(false)} />}
      <div className="main">
        <ViewHeader menuOpen={menuOpen} onMenu={() => setMenuOpen(true)} />
        <div className="main-body">
          <Notices />
          {page.kind === "threads" ? (
            <ThreadsView key={agentId} />
          ) : page.kind === "apps" ? (
            <AppsView key={agentId} />
          ) : page.kind === "app" ? (
            <AppView key={`${agentId}/${page.slug}`} agentId={agentId} slug={page.slug} />
          ) : (
            <ChatView />
          )}
        </div>
      </div>
      {settings && <Settings view={settings} />}
      {agentPanel && <AgentPanel view={agentPanel} />}
      <ConfirmDialog />
    </div>
  );
}

const AGENT_TABS = [
  { kind: "feed", label: "Feed" },
  { kind: "threads", label: "Threads" },
  { kind: "apps", label: "Apps" },
] as const;

/**
 * The bar above the open page. The feed, the Threads tab, and the Apps tab show the agent
 * with its Feed, Threads, and Apps tabs. A thread shows its title and a way back to the
 * agent. An open app shows its name, a way back to the Apps tab, and its Chat, Source, and
 * History buttons.
 */
function ViewHeader({ menuOpen, onMenu }: { menuOpen: boolean; onMenu: () => void }) {
  const view = useStore((s) => s.view);
  const agent = useStore((s) => s.agents.find((item) => item.id === s.view.agentId) ?? null);
  const name = agent?.name ?? "Staf";
  const thread = useStore((s) => {
    const id = s.view.page.kind === "thread" ? s.view.page.threadId : null;
    return s.threads.find((t) => t.id === id) ?? null;
  });
  const appName = useStore((s) => {
    const slug = s.view.page.kind === "app" ? s.view.page.slug : null;
    return s.apps[s.view.agentId]?.find((app) => app.slug === slug)?.name ?? null;
  });
  const appPanel = useStore((s) => s.appPanel);
  const sourceOpen = useStore((s) => s.appSource);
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

  const menu = (
    <button
      type="button"
      className="icon-button view-head-menu"
      onClick={onMenu}
      aria-controls="agent-sidebar"
      aria-expanded={menuOpen}
      aria-label="Open menu"
    >
      <Icon name="menu" />
    </button>
  );

  if (page.kind === "feed" || page.kind === "threads" || page.kind === "apps") {
    return (
      <header className="view-head">
        <div className="column view-head-agent">
          {menu}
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
        </div>
      </header>
    );
  }

  return (
    <header className="view-head view-head-detail">
      {menu}
      {page.kind === "thread" ? (
        <>
          {back}
          {thread && <ThreadOrigin source={thread.source} size={14} />}
          <h1 className="view-head-title">{thread?.title ?? "Thread"}</h1>
          {thread?.settledAt != null && <span className="settled-tag">Settled</span>}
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
            aria-label="Back to apps"
            title="Back to apps"
          >
            <Icon name="back" size={16} />
            <span className="view-head-back-label">Apps</span>
          </button>
          <h1 className="view-head-title">{appName ?? "App"}</h1>
          <div className="app-head-actions">
            <button
              type="button"
              className="icon-button"
              onClick={() => toggleAppPanel("chat")}
              aria-pressed={appPanel === "chat"}
              aria-label="Chat"
              title="Chat"
            >
              <Icon name="chat" size={16} />
            </button>
            <button
              type="button"
              className="icon-button"
              onClick={() => showAppSource(true)}
              aria-pressed={sourceOpen}
              aria-label="Source"
              title="Source"
            >
              <Icon name="code" size={16} />
            </button>
            <button
              type="button"
              className="icon-button"
              onClick={() => toggleAppPanel("history")}
              aria-pressed={appPanel === "history"}
              aria-label="History"
              title="History"
            >
              <Icon name="history" size={16} />
            </button>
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
  // Only the harness that the next answer uses matters here; the others show in Settings.
  const blocked = useStore((s) => {
    const thread = s.threads.find((t) => t.id === openConversation(s));
    const agent = s.agents.find((a) => a.id === s.view.agentId);
    const id = thread?.harness ?? s.draft.harness ?? agent?.harness;
    return s.harnesses?.find((h) => h.id === id && !h.ready) ?? null;
  });

  return (
    <div className="notices">
      {connection === "offline" && <div className="pill">Reconnecting to Staf…</div>}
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
