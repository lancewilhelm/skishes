import { useState } from "react";
import { agentInitial } from "../sidebar.ts";
import { dismissError, loadAuthStatus, openAgent, openConversation, openSettings, startThread, useAuth, useStore } from "../store.ts";
import { AgentPanel } from "./AgentPanel.tsx";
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
  const page = useStore((s) => s.view.page.kind);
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
        <ViewHeader onMenu={() => setMenuOpen(true)} />
        <div className="main-body">
          <Notices />
          {page === "threads" ? <ThreadsView key={agentId} /> : <ChatView />}
        </div>
      </div>
      {settings && <Settings view={settings} />}
      {agentPanel && <AgentPanel view={agentPanel} />}
      <ConfirmDialog />
    </div>
  );
}

/**
 * The bar above the open page. The feed and the Threads tab show the agent with Feed and
 * Threads tabs. A thread shows its title and a way back to the agent.
 */
function ViewHeader({ onMenu }: { onMenu: () => void }) {
  const view = useStore((s) => s.view);
  const name = useStore((s) => s.agents.find((agent) => agent.id === s.view.agentId)?.name ?? "Staf");
  const thread = useStore((s) => {
    const id = s.view.page.kind === "thread" ? s.view.page.threadId : null;
    return s.threads.find((t) => t.id === id) ?? null;
  });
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
      <span className="agent-badge" aria-hidden="true">
        {agentInitial(name)}
      </span>
    </button>
  );

  return (
    <header className="view-head">
      <button type="button" className="icon-button view-head-menu" onClick={onMenu} aria-label="Open menu">
        <Icon name="menu" />
      </button>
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
          <span className="agent-badge view-head-avatar" aria-hidden="true">
            {agentInitial(name)}
          </span>
          <h1 className="view-head-title">{name}</h1>
          <div className="view-tabs" role="tablist" aria-label={name}>
            <button
              type="button"
              role="tab"
              aria-selected={page.kind === "feed"}
              className={page.kind === "feed" ? "selected" : undefined}
              onClick={() => openAgent(view.agentId)}
            >
              Feed
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={page.kind === "threads"}
              className={page.kind === "threads" ? "selected" : undefined}
              onClick={() => openAgent(view.agentId, { kind: "threads" })}
            >
              Threads
            </button>
          </div>
          <div className="view-head-actions">
            {page.kind === "threads" && (
              <button
                type="button"
                className="icon-button view-head-new-thread"
                onClick={() => startThread(view.agentId)}
                aria-label="New thread"
                title="New thread"
              >
                <Icon name="compose" size={16} />
                <span>New thread</span>
              </button>
            )}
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
