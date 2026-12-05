import { useState } from "react";
import { dismissError, loadAuthStatus, openSettings, startChat, useAuth, useStore } from "../store.ts";
import { AgentPanel } from "./AgentPanel.tsx";
import { AuthScreen } from "./AuthScreen.tsx";
import { ChatView } from "./ChatView.tsx";
import { ConfirmDialog } from "./ConfirmDialog.tsx";
import { Icon } from "./Icon.tsx";
import { Settings } from "./Settings.tsx";
import { Sidebar } from "./Sidebar.tsx";

export function App() {
  const [menuOpen, setMenuOpen] = useState(false);
  const auth = useAuth();
  const bootError = useStore((s) => s.bootError);
  const inviteToken = useStore((s) => s.inviteToken);
  const title = useStore((s) => s.threads.find((t) => t.id === s.threadId)?.title ?? null);
  const settings = useStore((s) => s.settings);
  const agentPanel = useStore((s) => s.agentPanel);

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

  return (
    <div className="app">
      <Sidebar open={menuOpen} onClose={() => setMenuOpen(false)} />
      {menuOpen && <div className="scrim" onClick={() => setMenuOpen(false)} />}
      <div className="main">
        <header className="topbar">
          <button type="button" className="icon-button" onClick={() => setMenuOpen(true)} aria-label="Open menu">
            <Icon name="menu" />
          </button>
          <span className="topbar-title">{title ?? "Staf"}</span>
          <button type="button" className="icon-button" onClick={() => startChat()} aria-label="New chat">
            <Icon name="plus" />
          </button>
        </header>
        <Notices />
        <ChatView />
      </div>
      {settings && <Settings view={settings} />}
      {agentPanel && <AgentPanel view={agentPanel} />}
      <ConfirmDialog />
    </div>
  );
}

function Notices() {
  const auth = useAuth();
  const isOwner = auth?.person?.role !== "member";
  const connection = useStore((s) => s.connection);
  const error = useStore((s) => s.error);
  // Only the harness that the next answer uses matters here; the others show in Settings.
  const blocked = useStore((s) => {
    const thread = s.threads.find((t) => t.id === s.threadId);
    const agent = s.agents.find((a) => a.id === (thread?.agentId ?? s.agentId));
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
