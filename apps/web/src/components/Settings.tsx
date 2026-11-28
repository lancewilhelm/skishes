import type { HarnessInfo, HeroFont, SecretSummary, SidebarMode, ThemePreference } from "@staf/protocol";
import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  closeSettings,
  connectGmail,
  deleteSecret,
  disconnectGmail,
  loadIntegrations,
  loadSecrets,
  openSettings,
  saveAgentTools,
  saveGmailCredentials,
  saveSecret,
  type SettingsView,
  signIn,
  updatePreferences,
  useHarnesses,
  useIntegrations,
  useSecrets,
  useStore,
} from "../store.ts";
import { Icon } from "./Icon.tsx";

/** The global settings window: providers, integrations, secrets, and appearance. */
export function Settings({ view }: { view: SettingsView }) {
  const dialog = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeSettings();
    };
    document.addEventListener("keydown", onKey);
    dialog.current?.focus();
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  return (
    <div className="modal-scrim" onPointerDown={(event) => event.target === event.currentTarget && closeSettings()}>
      <div className="modal" role="dialog" aria-modal="true" aria-label="Settings" tabIndex={-1} ref={dialog}>
        <header className="modal-head">
          <h2>Settings</h2>
          <button type="button" className="icon-button" onClick={closeSettings} aria-label="Close settings">
            <Icon name="close" />
          </button>
        </header>
        <div className="modal-body">
          <nav className="settings-nav" aria-label="Settings sections">
            <button
              type="button"
              className={view.section === "providers" ? "active" : ""}
              onClick={() => openSettings({ section: "providers" })}
            >
              <Icon name="plug" size={16} />
              Providers
            </button>
            <button
              type="button"
              className={view.section === "integrations" ? "active" : ""}
              onClick={() => openSettings({ section: "integrations" })}
            >
              <Icon name="mail" size={16} />
              Integrations
            </button>
            <button
              type="button"
              className={view.section === "secrets" ? "active" : ""}
              onClick={() => openSettings({ section: "secrets" })}
            >
              <Icon name="lock" size={16} />
              Secrets
            </button>
            <button
              type="button"
              className={view.section === "appearance" ? "active" : ""}
              onClick={() => openSettings({ section: "appearance" })}
            >
              <Icon name="appearance" size={16} />
              Appearance
            </button>
          </nav>
          <div className="settings-pane">
            {view.section === "providers" && <ProvidersPane />}
            {view.section === "integrations" && <IntegrationsPane />}
            {view.section === "secrets" && <SecretsPane />}
            {view.section === "appearance" && <AppearancePane />}
          </div>
        </div>
      </div>
    </div>
  );
}

// Providers

function ProvidersPane() {
  const harnesses = useHarnesses();
  return (
    <div className="providers-pane">
      {harnesses.map((h) => (
        <ProviderCard key={h.id} harness={h} />
      ))}
    </div>
  );
}

function ProviderCard({ harness }: { harness: HarnessInfo }) {
  // Stoplight: green when ready, yellow when a sign-in would fix it, red otherwise.
  const status = harness.ready
    ? { label: "Ready", tone: "ok" }
    : harness.signedIn === false
      ? { label: "Not signed in", tone: "warn" }
      : { label: "Not ready", tone: "bad" };
  return (
    <section className="provider">
      <header>
        <div>
          <h3>
            {harness.label}
            {harness.experimental && <span className="tag">Experimental</span>}
          </h3>
          <p className="provider-sub">Runs through {harness.program}</p>
        </div>
        <span className={`status ${status.tone}`}>{status.label}</span>
      </header>
      {harness.note && <p>{harness.note}</p>}
      {!harness.ready && harness.detail && <p className="field-note error">{harness.detail}</p>}
      {harness.signIn === "staf" ? (
        <div className="provider-actions">
          {harness.account && <span className="account">Signed in as {harness.account}</span>}
          <button type="button" className="button" onClick={() => void signIn(harness.id)}>
            {harness.signedIn ? "Sign in again" : "Sign in"}
          </button>
        </div>
      ) : (
        <p className="field-note">
          Uses this computer's {harness.program} sign-in. To sign in or switch accounts, run{" "}
          <code>{harness.id === "claude" ? "claude" : "agy"}</code> once in a terminal.
        </p>
      )}
    </section>
  );
}

// Integrations

function IntegrationsPane() {
  const integrations = useIntegrations();
  const agents = useStore((s) => s.agents);
  const gmail = integrations?.gmail ?? null;
  const [editingCreds, setEditingCreds] = useState(false);
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    void loadIntegrations();
  }, []);

  const showCredForm = editingCreds || (gmail !== null && !gmail.configured);

  const status = !gmail
    ? { label: "Loading", tone: "warn" }
    : gmail.connected
      ? { label: "Connected", tone: "ok" }
      : gmail.configured
        ? { label: "Ready to connect", tone: "warn" }
        : { label: "Not set up", tone: "neutral" };

  const submitCreds = async (event: FormEvent) => {
    event.preventDefault();
    if (!clientId.trim() || !clientSecret.trim() || busy) return;
    setBusy(true);
    const ok = await saveGmailCredentials({
      clientId: clientId.trim(),
      clientSecret: clientSecret.trim(),
    });
    setBusy(false);
    if (ok) {
      setClientId("");
      setClientSecret("");
      setEditingCreds(false);
    }
  };

  const copyRedirect = async () => {
    if (!gmail?.redirectUri) return;
    try {
      await navigator.clipboard.writeText(gmail.redirectUri);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard may be unavailable on non-HTTPS origins.
    }
  };

  const handleConnect = async () => {
    setBusy(true);
    await connectGmail();
    setBusy(false);
  };

  const handleDisconnect = async (clearCredentials: boolean) => {
    const msg = clearCredentials
      ? "Disconnect Gmail and delete your saved Google OAuth Client ID and Secret?"
      : "Disconnect Gmail? Your OAuth Client ID and Secret will stay saved so you can reconnect easily.";
    if (!confirm(msg)) return;
    setBusy(true);
    await disconnectGmail(clearCredentials);
    setBusy(false);
  };

  return (
    <div className="integrations-pane">
      <div className="integrations-intro">
        <h3>Integrations</h3>
        <p className="field-note">
          Connect an integration once for your account, then grant read or write access to individual agents in each
          agent&apos;s <strong>Tools</strong> tab. You can also ask Staf in chat to guide you through Gmail setup.
        </p>
      </div>

      <section className="provider integration-card">
        <header>
          <div>
            <h3>Gmail</h3>
            <p className="provider-sub">Direct Google OAuth · No external CLI required</p>
          </div>
          <span className={`status ${status.tone}`}>{status.label}</span>
        </header>

        <p>
          Lets approved agents search and read mail, create drafts, update labels, and send emails (sending and label
          changes always ask for your approval in chat).
        </p>

        {gmail?.connected && (
          <>
            <div className="integration-connected-row">
              <span className="account">
                Connected{gmail.email ? ` as ${gmail.email}` : ""}
              </span>
              <div className="integration-actions">
                <button type="button" className="button" disabled={busy} onClick={() => void handleConnect()}>
                  Reconnect
                </button>
                <button type="button" className="button" disabled={busy} onClick={() => void handleDisconnect(false)}>
                  Disconnect
                </button>
              </div>
            </div>

            {agents.length > 0 && (
              <div className="integration-agents">
                <span className="secret-field-label">Agents with Gmail access</span>
                <div className="integration-agents-list">
                  {agents.map((agent) => {
                    const canRead = Boolean(agent.tools.gmail_read);
                    const canWrite = Boolean(agent.tools.gmail_write);
                    return (
                      <div key={agent.id} className="integration-agent-row">
                        <span className="integration-agent-name">{agent.name}</span>
                        <div className="integration-agent-toggles">
                          <label className="integration-check">
                            <input
                              type="checkbox"
                              checked={canRead}
                              disabled={busy}
                              onChange={(event) => void saveAgentTools(agent.id, { gmail_read: event.target.checked })}
                            />
                            <span>Read</span>
                          </label>
                          <label className="integration-check">
                            <input
                              type="checkbox"
                              checked={canWrite}
                              disabled={busy}
                              onChange={(event) => void saveAgentTools(agent.id, { gmail_write: event.target.checked })}
                            />
                            <span>Draft &amp; send</span>
                          </label>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </>
        )}

        {gmail && gmail.configured && !gmail.connected && (
          <div className="integration-connected-row">
            <span className="field-note">
              OAuth credentials saved ({gmail.clientIdHint}). Click below to authorize Gmail in your browser.
            </span>
            <div className="integration-actions">
              <button type="button" className="button primary" disabled={busy} onClick={() => void handleConnect()}>
                Connect Gmail
              </button>
            </div>
          </div>
        )}

        {gmail?.redirectUri && (
          <div className="integration-redirect">
            <span className="secret-field-label">OAuth redirect URI</span>
            <div className="integration-redirect-row">
              <code>{gmail.redirectUri}</code>
              <button type="button" className="button proposal-btn" onClick={() => void copyRedirect()}>
                {copied ? "Copied" : "Copy"}
              </button>
            </div>
          </div>
        )}

        <details className="integration-guide">
          <summary>How to create your Google Cloud OAuth credentials</summary>
          <ol>
            <li>
              Open{" "}
              <a
                href="https://console.cloud.google.com/apis/library/gmail.googleapis.com"
                target="_blank"
                rel="noopener noreferrer"
                className="link"
              >
                Google Cloud Console
              </a>
              , pick or create a personal project, and enable the <strong>Gmail API</strong>.
            </li>
            <li>
              Under <strong>Google Auth Platform → Audience</strong>, choose <strong>External</strong> (Testing mode)
              and add your own Gmail address under <strong>Test users</strong>.
            </li>
            <li>
              Under <strong>Clients → Create client</strong>, create a <strong>Web application</strong> client and add
              the redirect URI shown above under <strong>Authorized redirect URIs</strong> (or create a{" "}
              <strong>Desktop app</strong> client if connecting from <code>http://127.0.0.1:4280</code>).
            </li>
            <li>Paste the Client ID and Client Secret below — Staf stores them locally in <code>~/.staf/secrets.json</code>.</li>
          </ol>
        </details>

        {showCredForm ? (
          <form className="secret-add-form" onSubmit={(event) => void submitCreds(event)}>
            <label className="secret-field">
              <span className="secret-field-label">Google OAuth Client ID</span>
              <input
                type="text"
                value={clientId}
                placeholder="Paste your Google OAuth Client ID"
                autoComplete="off"
                spellCheck={false}
                disabled={busy}
                onChange={(event) => setClientId(event.target.value)}
              />
            </label>
            <label className="secret-field">
              <span className="secret-field-label">Google OAuth Client Secret</span>
              <input
                type="password"
                value={clientSecret}
                placeholder="Paste your Google OAuth Client Secret"
                autoComplete="off"
                spellCheck={false}
                disabled={busy}
                onChange={(event) => setClientSecret(event.target.value)}
              />
            </label>
            <div className="proposal-actions">
              <button
                type="submit"
                className="button primary"
                disabled={busy || !clientId.trim() || !clientSecret.trim()}
              >
                Save credentials
              </button>
              {gmail?.configured && (
                <button
                  type="button"
                  className="button"
                  disabled={busy}
                  onClick={() => {
                    setEditingCreds(false);
                    setClientId("");
                    setClientSecret("");
                  }}
                >
                  Cancel
                </button>
              )}
            </div>
          </form>
        ) : (
          gmail?.configured && (
            <div className="integration-footer-actions">
              <button type="button" className="link" disabled={busy} onClick={() => setEditingCreds(true)}>
                Update OAuth credentials
              </button>
              <button
                type="button"
                className="link danger-link"
                disabled={busy}
                onClick={() => void handleDisconnect(true)}
              >
                Remove credentials
              </button>
            </div>
          )
        )}
      </section>
    </div>
  );
}

// Secrets

const SECRET_SOURCE_LABEL: Record<SecretSummary["source"], string> = {
  settings: "Added in Settings",
  request_secret: "Saved via private card",
  oauth: "Connected via OAuth",
};

function SecretsPane() {
  const secrets = useSecrets();
  const [adding, setAdding] = useState(false);
  const [key, setKey] = useState("");
  const [label, setLabel] = useState("");
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void loadSecrets();
  }, []);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!key.trim() || !value.trim() || busy) return;
    setBusy(true);
    const ok = await saveSecret({
      key: key.trim(),
      ...(label.trim() ? { label: label.trim() } : {}),
      value,
    });
    setBusy(false);
    if (ok) {
      setKey("");
      setLabel("");
      setValue("");
      setAdding(false);
    }
  };

  const remove = async (item: SecretSummary) => {
    if (!confirm(`Delete saved secret "${item.label}" (${item.key})?`)) return;
    setBusy(true);
    await deleteSecret(item.key);
    setBusy(false);
  };

  return (
    <div className="secrets-pane">
      <div className="secrets-head">
        <div>
          <h3>Saved secrets</h3>
          <p className="field-note">
            Stored only on this Staf host (<code>~/.staf/secrets.json</code>, never in agent workspaces or chat
            transcripts). Integrations that you set up once can be shared across any of your agents.
          </p>
        </div>
        {!adding && (
          <button type="button" className="button" onClick={() => setAdding(true)}>
            <Icon name="plus" size={14} />
            Add secret
          </button>
        )}
      </div>

      {adding && (
        <form className="secret-add-form" onSubmit={(event) => void submit(event)}>
          <label className="secret-field">
            <span className="secret-field-label">Key</span>
            <input
              type="text"
              value={key}
              placeholder="e.g. gmail.client_secret"
              autoComplete="off"
              spellCheck={false}
              autoFocus
              disabled={busy}
              onChange={(event) => setKey(event.target.value)}
            />
          </label>
          <label className="secret-field">
            <span className="secret-field-label">Label (optional)</span>
            <input
              type="text"
              value={label}
              placeholder="e.g. Gmail OAuth Client Secret"
              autoComplete="off"
              disabled={busy}
              onChange={(event) => setLabel(event.target.value)}
            />
          </label>
          <label className="secret-field">
            <span className="secret-field-label">Secret value</span>
            <input
              type="password"
              value={value}
              placeholder="Paste value"
              autoComplete="off"
              spellCheck={false}
              disabled={busy}
              onChange={(event) => setValue(event.target.value)}
            />
          </label>
          <div className="proposal-actions">
            <button type="submit" className="button primary" disabled={busy || !key.trim() || !value.trim()}>
              Save secret
            </button>
            <button
              type="button"
              className="button"
              disabled={busy}
              onClick={() => {
                setAdding(false);
                setValue("");
              }}
            >
              Cancel
            </button>
          </div>
        </form>
      )}

      {secrets.length === 0 ? (
        <p className="secrets-empty">
          No secrets saved yet. Agents can request credentials privately in chat, or you can add them here.
        </p>
      ) : (
        <div className="secrets-list">
          {secrets.map((item) => (
            <div key={item.key} className="secret-row">
              <div className="secret-row-main">
                <div className="secret-row-title">
                  <span>{item.label}</span>
                  <code className="secret-row-key">{item.key}</code>
                </div>
                <div className="secret-row-meta">
                  <span className="secret-row-hint">{item.hint}</span>
                  <span>·</span>
                  <span>{SECRET_SOURCE_LABEL[item.source]}</span>
                  <span>·</span>
                  <span>Updated {new Date(item.updatedAt).toLocaleDateString()}</span>
                </div>
              </div>
              <button
                type="button"
                className="icon-button"
                aria-label={`Delete ${item.key}`}
                title="Delete secret"
                disabled={busy}
                onClick={() => void remove(item)}
              >
                <Icon name="trash" size={15} />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// Appearance

const THEMES: Array<{ id: ThemePreference; label: string; hint: string }> = [
  { id: "system", label: "System", hint: "Follows this device's light or dark setting" },
  { id: "light", label: "Light", hint: "Always light" },
  { id: "dark", label: "Dark", hint: "Always dark" },
];

const HERO_FONTS: Array<{ id: HeroFont; label: string; hint: string }> = [
  { id: "bricolage", label: "Bricolage Grotesque", hint: "Sans-serif · Expressive" },
  { id: "space-grotesk", label: "Space Grotesk", hint: "Sans-serif · Geometric" },
  { id: "sans", label: "System sans", hint: "Sans-serif · Neutral" },
  { id: "fraunces", label: "Fraunces Soft", hint: "Serif · Warm display" },
  { id: "serif", label: "System serif", hint: "Serif · Classic" },
];

const SIDEBAR_MODE_OPTIONS: Array<{ id: SidebarMode; label: string; hint: string }> = [
  {
    id: "inbox",
    label: "Inbox",
    hint: "Unaddressed threads stay up top in your Inbox; Working and Settled sit at the bottom",
  },
  {
    id: "list",
    label: "Thread list",
    hint: "All threads and scheduled runs together in one chronological list",
  },
];

function AppearancePane() {
  const setting = useStore((s) => s.preferences.theme);
  const font = useStore((s) => s.preferences.heroFont);
  const sidebarMode = useStore((s) => s.preferences.sidebarMode);
  const sample = useStore((s) => {
    const thread = s.threads.find((t) => t.id === s.threadId);
    return s.agents.find((a) => a.id === (thread?.agentId ?? s.agentId))?.name ?? "Staf";
  });

  return (
    <div className="appearance-pane">
      <h3>Theme</h3>
      <div className="theme-options" role="radiogroup" aria-label="Theme">
        {THEMES.map((theme) => (
          <button
            key={theme.id}
            type="button"
            role="radio"
            aria-checked={setting === theme.id}
            className={`theme-option${setting === theme.id ? " selected" : ""}`}
            onClick={() => void updatePreferences({ theme: theme.id })}
          >
            <span className="theme-swatch" aria-hidden="true">
              {theme.id === "system" ? (
                <>
                  <MiniScreen theme="light" />
                  <MiniScreen theme="dark" />
                </>
              ) : (
                <MiniScreen theme={theme.id} />
              )}
            </span>
            <span className="theme-label">{theme.label}</span>
            <span className="theme-hint">{theme.hint}</span>
          </button>
        ))}
      </div>

      <h3 className="appearance-heading">Heading font</h3>
      <div className="font-options" role="radiogroup" aria-label="Heading font">
        {HERO_FONTS.map((item) => (
          <button
            key={item.id}
            type="button"
            role="radio"
            aria-checked={font === item.id}
            className={`theme-option font-option${font === item.id ? " selected" : ""}`}
            onClick={() => void updatePreferences({ heroFont: item.id })}
          >
            <span className={`font-swatch font-sample-${item.id}`} aria-hidden="true">
              {sample}
            </span>
            <span className="theme-label">{item.label}</span>
            <span className="theme-hint">{item.hint}</span>
          </button>
        ))}
      </div>

      <h3 className="appearance-heading">Sidebar</h3>
      <div className="sidebar-mode-options" role="radiogroup" aria-label="Sidebar mode">
        {SIDEBAR_MODE_OPTIONS.map((option) => (
          <button
            key={option.id}
            type="button"
            role="radio"
            aria-checked={sidebarMode === option.id}
            className={`theme-option${sidebarMode === option.id ? " selected" : ""}`}
            onClick={() => void updatePreferences({ sidebarMode: option.id })}
          >
            <span className="mode-swatch" aria-hidden="true">
              <MiniSidebar mode={option.id} />
            </span>
            <span className="theme-label">{option.label}</span>
            <span className="theme-hint">{option.hint}</span>
          </button>
        ))}
      </div>

      <p className="field-note">
        Theme, heading font, and sidebar mode are saved on your Staf host and sync across your browsers and devices.
      </p>
    </div>
  );
}

/** A tiny diagram of the sidebar in Inbox mode vs. Thread list mode. */
function MiniSidebar({ mode }: { mode: SidebarMode }) {
  if (mode === "inbox") {
    return (
      <span className="mini-sidebar">
        <span className="mini-sidebar-head">Inbox</span>
        <span className="mini-sidebar-row">
          <span className="mini-sidebar-dot" />
          <span className="mini-sidebar-bar" />
          <span className="mini-sidebar-check" />
        </span>
        <span className="mini-sidebar-row">
          <span className="mini-sidebar-bar short" />
          <span className="mini-sidebar-check" />
        </span>
        <span className="mini-sidebar-foot">Settled</span>
      </span>
    );
  }
  return (
    <span className="mini-sidebar">
      <span className="mini-sidebar-head">Threads</span>
      <span className="mini-sidebar-row">
        <span className="mini-sidebar-dot" />
        <span className="mini-sidebar-bar" />
      </span>
      <span className="mini-sidebar-row">
        <span className="mini-sidebar-bar short" />
      </span>
      <span className="mini-sidebar-row">
        <span className="mini-sidebar-bar" />
      </span>
    </span>
  );
}

/** A tiny picture of the Staf screen in one theme. */
function MiniScreen({ theme }: { theme: "light" | "dark" }) {
  return (
    <span className={`mini ${theme}`}>
      <span className="mini-side" />
      <span className="mini-main">
        <span className="mini-line" />
        <span className="mini-line short" />
        <span className="mini-box" />
      </span>
    </span>
  );
}
