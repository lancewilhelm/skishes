import {
  GOOGLE_SERVICES,
  SKISHES_TOOL_CATALOG,
  type FontPreference,
  type GoogleServiceId,
  type HarnessInfo,
  type LoginStart,
  type SecretSummary,
  type SpeechDevice,
  type SpeechSetup,
  type SkishesToolId,
  type ThemePreference,
  type VoiceInterruption,
} from "@skishes/protocol";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { newAgentChoice, providerChoices } from "../providers.ts";
import {
  api,
  closeSettings,
  connectGoogle,
  createHouseholdPerson,
  createInviteForPerson,
  deleteSecret,
  disconnectGoogle,
  loadHarnesses,
  loadIntegrations,
  loadPeople,
  loadPushStatus,
  loadSecrets,
  logoutAccount,
  openSettings,
  removeHouseholdPerson,
  saveAgentTools,
  saveGoogleCredentials,
  saveMcpPersonAccess,
  saveSecret,
  sendTestPush,
  type SettingsView,
  signIn,
  subscribePushDevice,
  unsubscribePushDevice,
  updateMyAccount,
  updatePreferences,
  updatePushPreferences,
  useAuth,
  useHarnesses,
  useIntegrations,
  usePeople,
  usePush,
  useSecrets,
  useStore,
} from "../store.ts";
import { Icon } from "./Icon.tsx";
import { Switch } from "./ConnectionsPane.tsx";
import { ConversationsPane } from "./ConversationsPane.tsx";
import { ComputersLabSettings } from "./ComputersLabSettings.tsx";
import { ConfettiLab } from "./ConfettiLab.tsx";
import { UpdatesPane } from "./UpdatesPane.tsx";
import { LogsPane } from "./LogsPane.tsx";
import { SkillsPane } from "./SkillsPane.tsx";
import { PlanUsage, USAGE_PROVIDERS, UsageViewSetting } from "./PlanUsage.tsx";
import { McpConnectionSettings } from "./McpConnectionSettings.tsx";
import { ModelPickerField } from "./ModelPicker.tsx";
import { confirmAction } from "../confirm.ts";
import { APP_TOP_PADDING_MAX, readAppTopPadding, writeAppTopPadding } from "../theme.ts";
import { PALETTE_LABELS, PALETTES } from "../brand.ts";
import { SkishIcon } from "./SkishIcon.tsx";

/** The global settings window: providers, integrations, secrets, agent defaults, appearance, people, and account. */
export function Settings({ view }: { view: SettingsView }) {
  const dialog = useRef<HTMLDivElement>(null);
  const auth = useAuth();
  const isOwner = auth?.person?.role !== "member";
  const localVoice = useStore((s) => s.preferences.localVoice);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeSettings();
    };
    document.addEventListener("keydown", onKey);
    dialog.current?.focus();
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  const activeSection =
    !isOwner &&
    (view.section === "providers" ||
      view.section === "people" ||
      view.section === "updates" ||
      view.section === "conversations" ||
      view.section === "logs")
      ? "integrations"
      : view.section;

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
            {isOwner && (
              <button
                type="button"
                className={activeSection === "providers" ? "active" : ""}
                onClick={() => openSettings({ section: "providers" })}
              >
                <Icon name="plug" size={16} />
                Providers
              </button>
            )}
            <button
              type="button"
              className={activeSection === "integrations" ? "active" : ""}
              onClick={() => openSettings({ section: "integrations" })}
            >
              <Icon name="mail" size={16} />
              Integrations
            </button>
            <button
              type="button"
              className={activeSection === "notifications" ? "active" : ""}
              onClick={() => openSettings({ section: "notifications" })}
            >
              <Icon name="bell" size={16} />
              Notifications
            </button>
            <button
              type="button"
              className={activeSection === "secrets" ? "active" : ""}
              onClick={() => openSettings({ section: "secrets" })}
            >
              <Icon name="lock" size={16} />
              Secrets
            </button>
            <button
              type="button"
              className={activeSection === "skills" ? "active" : ""}
              onClick={() => openSettings({ section: "skills" })}
            >
              <Icon name="note" size={16} />
              Skills
            </button>
            <button
              type="button"
              className={activeSection === "agents" ? "active" : ""}
              onClick={() => openSettings({ section: "agents" })}
            >
              <Icon name="spark" size={16} />
              Skishes
            </button>
            <button
              type="button"
              className={activeSection === "appearance" ? "active" : ""}
              onClick={() => openSettings({ section: "appearance" })}
            >
              <Icon name="appearance" size={16} />
              Appearance
            </button>
            {localVoice && (
              <button
                type="button"
                className={activeSection === "voice" ? "active" : ""}
                onClick={() => openSettings({ section: "voice" })}
              >
                <Icon name="audio" size={16} />
                Voice
              </button>
            )}
            <button
              type="button"
              className={activeSection === "labs" ? "active" : ""}
              onClick={() => openSettings({ section: "labs" })}
            >
              <Icon name="flask" size={16} />
              Labs
            </button>
            {isOwner && (
              <button
                type="button"
                className={activeSection === "conversations" ? "active" : ""}
                onClick={() => openSettings({ section: "conversations" })}
              >
                <Icon name="chat" size={16} />
                Conversations
              </button>
            )}
            {isOwner && (
              <button
                type="button"
                className={activeSection === "people" ? "active" : ""}
                onClick={() => openSettings({ section: "people" })}
              >
                <Icon name="users" size={16} />
                People
              </button>
            )}
            {isOwner && (
              <button
                type="button"
                className={activeSection === "updates" ? "active" : ""}
                onClick={() => openSettings({ section: "updates" })}
              >
                <Icon name="download" size={16} />
                Updates
              </button>
            )}
            {isOwner && (
              <button
                type="button"
                className={activeSection === "logs" ? "active" : ""}
                onClick={() => openSettings({ section: "logs" })}
              >
                <Icon name="logs" size={16} />
                Logs
              </button>
            )}
            <button
              type="button"
              className={activeSection === "account" ? "active" : ""}
              onClick={() => openSettings({ section: "account" })}
            >
              <Icon name="user" size={16} />
              Account
            </button>
          </nav>
          <div className="settings-pane">
            {activeSection === "providers" && isOwner && <ProvidersPane />}
            {activeSection === "integrations" && <IntegrationsPane isOwner={isOwner} />}
            {activeSection === "notifications" && <NotificationsPane />}
            {activeSection === "secrets" && <SecretsPane />}
            {activeSection === "skills" && <SkillsPane />}
            {activeSection === "agents" && <AgentsPane />}
            {activeSection === "appearance" && <AppearancePane />}
            {activeSection === "voice" && localVoice && <VoicePane isOwner={isOwner} />}
            {activeSection === "labs" && <LabsPane isOwner={isOwner} />}
            {activeSection === "people" && isOwner && <PeoplePane />}
            {activeSection === "updates" && isOwner && <UpdatesPane />}
            {activeSection === "logs" && isOwner && <LogsPane />}
            {activeSection === "conversations" && isOwner && <ConversationsPane />}
            {activeSection === "account" && <AccountPane />}
          </div>
        </div>
      </div>
    </div>
  );
}

// Providers

function ProvidersPane() {
  const harnesses = useHarnesses();
  // Ready providers and the two sign-ins come first. API providers that need a key wait below.
  const primary = new Set(providerChoices(harnesses).map((harness) => harness.id));
  primary.add("chatgpt").add("claude-subscription");
  const other = harnesses.filter((harness) => !primary.has(harness.id));
  return (
    <div className="providers-pane">
      {harnesses.filter((harness) => primary.has(harness.id)).map((h) => (
        <ProviderCard key={h.id} harness={h} />
      ))}
      {other.length > 0 && (
        <details className="access other-providers">
          <summary>Other providers</summary>
          {other.map((harness) => <ProviderCard key={harness.id} harness={harness} />)}
        </details>
      )}
    </div>
  );
}

function ProviderCard({ harness }: { harness: HarnessInfo }) {
  // A device-code sign-in in progress. The card shows its code until the sign-in changes.
  const [login, setLogin] = useState<LoginStart | null>(null);
  useEffect(() => setLogin(null), [harness.signedIn, harness.account]);
  const pendingCode = login?.code ? login : null;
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
          <h3>{harness.label}</h3>
          <p className="provider-sub">Runs through {harness.program}</p>
        </div>
        <span className={`status ${status.tone}`}>{status.label}</span>
      </header>
      {harness.note && <p>{harness.note}</p>}
      {!harness.ready && harness.detail && <p className="field-note error">{harness.detail}</p>}
      {harness.signIn === "api" ? (
        <ModelProviderFields harness={harness} />
      ) : harness.signIn === "skishes" ? (
        <div className="provider-actions">
          {harness.account && <span className="account">Signed in as {harness.account}</span>}
          <button type="button" className="button" onClick={() => void signIn(harness.id).then(setLogin)}>
            {harness.signedIn ? "Sign in again" : "Sign in"}
          </button>
        </div>
      ) : (
        !harness.ready && <div className="provider-actions">
          <button type="button" className="button" onClick={() => void loadHarnesses()}>Refresh status</button>
        </div>
      )}
      {harness.ready && USAGE_PROVIDERS.has(harness.id) && <PlanUsage harness={harness.id} refresh />}
      {pendingCode && (
        <p className="field-note">
          In the page that opened (<a href={pendingCode.url} target="_blank" rel="noreferrer">{pendingCode.url}</a>), enter
          the code <code>{pendingCode.code}</code>. This card updates when you finish.
        </p>
      )}
    </section>
  );
}

function ModelProviderFields({ harness }: { harness: HarnessInfo }) {
  const auth = useAuth();
  const configuration = harness.configuration;
  const local = harness.id === "local";
  const [open, setOpen] = useState(false);
  const [apiKey, setApiKey] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [model, setModel] = useState("");
  const [tools, setTools] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  if (!configuration) return null;
  if (!auth?.authRequired) return (
    <p className="field-note">
      Set a password in{" "}
      <button type="button" className="link" onClick={() => openSettings({ section: "account" })}>Account settings</button>
      {" "}to configure providers.
    </p>
  );

  const close = () => {
    setOpen(false);
    setApiKey("");
    setError(undefined);
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(undefined);
    try {
      await api.configureModelProvider(harness.id, {
        ...(apiKey ? { apiKey } : {}),
        ...(local ? { baseUrl, tools } : {}),
        model,
      });
      await loadHarnesses();
      close();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Skishes could not save the provider.");
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    setBusy(true);
    setError(undefined);
    try {
      await api.clearModelProvider(harness.id);
      await loadHarnesses();
      close();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Skishes could not remove the provider settings.");
    } finally {
      setBusy(false);
    }
  };

  if (!open) return (
    <div className="provider-actions">
      <button type="button" className="button" onClick={() => {
        setBaseUrl(configuration.baseUrl ?? "");
        setModel(configuration.model ?? "");
        setTools(configuration.tools ?? false);
        setOpen(true);
      }}>{harness.ready ? "Edit configuration" : "Set up"}</button>
    </div>
  );

  return (
    <form className="fields" onSubmit={submit}>
      {local && <label className="field">
        <span>Server URL</span>
        <input required type="url" placeholder="http://127.0.0.1:11434/v1" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} />
      </label>}
      <label className="field">
        <span>{local ? "API key (optional)" : "API key"}</span>
        <input
          type="password" autoComplete="off" spellCheck={false} required={!local && !configuration.hasKey}
          placeholder={configuration.hasKey ? "Key saved" : undefined} value={apiKey}
          onChange={(e) => setApiKey(e.target.value)}
        />
      </label>
      <label className="field">
        <span>Default model ID (optional)</span>
        <input spellCheck={false} value={model} onChange={(e) => setModel(e.target.value)} />
      </label>
      {local && <label className="push-toggle-row">
        <input type="checkbox" checked={tools} onChange={(e) => setTools(e.target.checked)} />
        <span>Local models support tool calls</span>
      </label>}
      {error && <p className="field-note error" role="alert">{error}</p>}
      <div className="provider-actions">
        <button type="submit" className="button primary" disabled={busy}>Save provider</button>
        <button type="button" className="button" onClick={close} disabled={busy}>Cancel</button>
        {harness.ready && <button type="button" className="button danger" onClick={() => void remove()} disabled={busy}>Remove configuration</button>}
      </div>
    </form>
  );
}

// Integrations

/** What each Google tool lets an agent do: a short label for the checkbox and a phrase for its accessible name. */
const GOOGLE_ACCESS: Partial<Record<SkishesToolId, { label: string; allows: string }>> = {
  gmail_read: { label: "Read", allows: "read Gmail" },
  gmail_write: { label: "Draft & send", allows: "draft and send Gmail" },
  calendar_read: { label: "Read", allows: "read Google Calendar" },
  calendar_write: { label: "Propose changes", allows: "propose Google Calendar changes" },
};

function IntegrationsPane({ isOwner }: { isOwner: boolean }) {
  const integrations = useIntegrations();
  const agents = useStore((s) => s.agents);
  const google = integrations?.google ?? null;
  const [editingCreds, setEditingCreds] = useState(false);
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    void loadIntegrations();
  }, []);

  const showCredForm = editingCreds || (google !== null && !google.configured);

  const status = !google
    ? { label: "Loading", tone: "warn" }
    : google.connected
      ? { label: "Connected", tone: "ok" }
      : google.configured
        ? { label: "Ready to connect", tone: "warn" }
        : { label: "Not set up", tone: "neutral" };

  const submitCreds = async (event: FormEvent) => {
    event.preventDefault();
    if (!clientId.trim() || !clientSecret.trim() || busy) return;
    setBusy(true);
    const ok = await saveGoogleCredentials({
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
    if (!google?.redirectUri) return;
    try {
      await navigator.clipboard.writeText(google.redirectUri);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard may be unavailable on non-HTTPS origins.
    }
  };

  const handleConnect = async (services: GoogleServiceId[]) => {
    setBusy(true);
    await connectGoogle(services);
    setBusy(false);
  };

  const handleDisconnect = async (clearCredentials: boolean) => {
    const ok = await confirmAction({
      title: clearCredentials ? "Disconnect Google and delete your OAuth client?" : "Disconnect Google?",
      body: clearCredentials
        ? "Your Skishes lose access to Gmail and Google Calendar, and Skishes deletes your saved Google OAuth Client ID and Secret."
        : "Your Skishes lose access to Gmail and Google Calendar. Your OAuth Client ID and Secret stay saved so that you can reconnect.",
      confirmLabel: "Disconnect",
      danger: true,
    });
    if (!ok) return;
    setBusy(true);
    await disconnectGoogle(clearCredentials);
    setBusy(false);
  };

  return (
    <div className="integrations-pane">
      <div className="integrations-intro">
        <h3>Integrations</h3>
        <p className="field-note">
          Connect an integration once for your account, then choose which Skishes may use it, here or in each
          Skish&apos;s <strong>Tools</strong> tab. You can also ask Skishes in chat to guide you through Google setup.
        </p>
      </div>

      <section className="provider integration-card">
        <header>
          <div>
            <h3>Google</h3>
            <p className="provider-sub">Gmail and Google Calendar · Direct Google OAuth</p>
          </div>
          <span className={`status ${status.tone}`}>{status.label}</span>
        </header>

        <p>
          One Google connection for your account. Grant Gmail, Google Calendar, or both. Sending mail, changing labels,
          and every calendar change ask for your approval in chat.
        </p>

        {google?.connected && (
          <div className="integration-connected-row">
            <span className="account">Connected{google.email ? ` as ${google.email}` : ""}</span>
            <div className="integration-actions">
              <button
                type="button"
                className="button"
                disabled={busy}
                onClick={() => void handleConnect(google.services.length > 0 ? google.services : ["gmail"])}
              >
                Reconnect
              </button>
              <button type="button" className="button" disabled={busy} onClick={() => void handleDisconnect(false)}>
                Disconnect
              </button>
            </div>
          </div>
        )}

        {google?.configured && !google.connected && (
          <p className="field-note">
            {google.usingSharedClient
              ? "Using your household's Google OAuth app. Connect a service below to sign in with your own Google account."
              : `OAuth credentials saved (${google.clientIdHint}). Connect a service below to sign in with Google in your browser.`}
          </p>
        )}

        {google?.configured && (
          <div className="integration-services">
            {GOOGLE_SERVICES.map((service) => {
              const granted = google.services.includes(service.id);
              const tools = SKISHES_TOOL_CATALOG.filter((tool) => tool.integration === service.id);
              return (
                <div key={service.id} className="integration-service">
                  <div className="integration-service-head">
                    <span className="integration-service-name">{service.name}</span>
                    {granted ? (
                      <span className="status ok">Granted</span>
                    ) : (
                      <button
                        type="button"
                        className={google.connected ? "button" : "button primary"}
                        disabled={busy}
                        onClick={() => void handleConnect([service.id])}
                      >
                        {google.connected ? `Add ${service.name}` : `Connect ${service.name}`}
                      </button>
                    )}
                  </div>
                  {granted && agents.length > 0 && (
                    <div className="integration-agents">
                      <span className="secret-field-label">Skishes with {service.name} access</span>
                      <div className="integration-agents-list">
                        {agents.map((agent) => (
                          <div key={agent.id} className="integration-agent-row">
                            <span className="integration-agent-name">{agent.name}</span>
                            <div className="integration-agent-toggles">
                              {tools.map((tool) => (
                                <label key={tool.id} className="integration-check">
                                  <input
                                    type="checkbox"
                                    checked={Boolean(agent.tools[tool.id])}
                                    disabled={busy}
                                    aria-label={`Allow ${agent.name} to ${GOOGLE_ACCESS[tool.id]?.allows ?? tool.name}`}
                                    onChange={(event) => void saveAgentTools(agent.id, { [tool.id]: event.target.checked })}
                                  />
                                  <span>{GOOGLE_ACCESS[tool.id]?.label ?? tool.name}</span>
                                </label>
                              ))}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {google?.redirectUri && (
          <div className="integration-redirect">
            <span className="secret-field-label">OAuth redirect URI</span>
            <div className="integration-redirect-row">
              <code>{google.redirectUri}</code>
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
                href="https://console.cloud.google.com/apis/library"
                target="_blank"
                rel="noopener noreferrer"
                className="link"
              >
                Google Cloud Console
              </a>
              , pick or create a personal project, and enable the <strong>Gmail API</strong> and the{" "}
              <strong>Google Calendar API</strong> for the services that you want.
            </li>
            <li>
              Under <strong>Google Auth Platform → Audience</strong>, choose <strong>External</strong> (Testing mode)
              and add your own Google address under <strong>Test users</strong>.
            </li>
            <li>
              Under <strong>Clients → Create client</strong>, create a <strong>Web application</strong> client and add
              the redirect URI shown above under <strong>Authorized redirect URIs</strong> (or create a{" "}
              <strong>Desktop app</strong> client if connecting from <code>http://127.0.0.1:4280</code>).
            </li>
            <li>Paste the Client ID and Client Secret below — Skishes stores them locally in <code>~/.skishes/secrets.json</code>.</li>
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
              {google?.configured && (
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
          google?.configured && (
            <div className="integration-footer-actions">
              <button type="button" className="link" disabled={busy} onClick={() => setEditingCreds(true)}>
                {google.usingSharedClient ? "Use my own Google OAuth client instead" : "Update OAuth credentials"}
              </button>
              {google.hasOwnCredentials !== false && (
                <button
                  type="button"
                  className="link danger-link"
                  disabled={busy}
                  onClick={() => void handleDisconnect(true)}
                >
                  Remove credentials
                </button>
              )}
            </div>
          )
        )}
      </section>
      <McpConnectionSettings isOwner={isOwner} />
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
    const ok = await confirmAction({
      title: `Delete the secret "${item.label}"?`,
      body: `Skishes deletes the saved value for ${item.key}.`,
      confirmLabel: "Delete",
      danger: true,
    });
    if (!ok) return;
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
            Stored only on this Skishes host (<code>~/.skishes/secrets.json</code>, never in Skish workspaces or chat
            transcripts). Integrations that you set up once can be shared across any of your Skishes.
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
          No secrets saved yet. Skishes can request credentials privately in chat, or you can add them here.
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

function LabsPane({ isOwner }: { isOwner: boolean }) {
  const contextStats = useStore((s) => s.preferences.contextStats);
  const localVoice = useStore((s) => s.preferences.localVoice);
  return (
    <div className="appearance-pane labs-pane">
      <h3>Labs</h3>
      <div className="lab-settings">
        <Switch
          label="Local voice calls"
          on={localVoice}
          disabled={false}
          onChange={(on) => void updatePreferences({ localVoice: on })}
        >
          <strong>Local voice calls</strong>
          <span className="field-note">Start a hands-free call in a thread. Speech runs on this host.</span>
        </Switch>
        {localVoice && (
          <div className="provider-actions">
            <button type="button" className="button" onClick={() => openSettings({ section: "voice" })}>
              Open voice settings
            </button>
          </div>
        )}
      </div>
      <Switch
        label="Chat context stats"
        on={contextStats}
        disabled={false}
        onChange={(on) => void updatePreferences({ contextStats: on })}
      >
        <strong>Chat context stats</strong>
        <span className="field-note">
          Show a Context button below the message box. Open it to see token use, cache hits, and the size of the request.
        </span>
      </Switch>
      <ConfettiLab />
      {isOwner && <ComputersLabSettings />}
    </div>
  );
}

/** Settings for local voice calls. Labs shows this section once a person turns calls on. */
function VoicePane({ isOwner }: { isOwner: boolean }) {
  const voiceInterruption = useStore((s) => s.preferences.voiceInterruption);
  const voiceProgress = useStore((s) => s.preferences.voiceProgress);
  return (
    <div className="appearance-pane labs-pane">
      <h3>Voice</h3>
      <LocalSpeechSetup isOwner={isOwner} />
      <p className="field-note">Each Skish has its own voice. Choose it under Voice in the Skish&apos;s settings.</p>

      <h3 className="appearance-heading">During a call</h3>
      <div className="theme-options voice-interruptions" role="radiogroup" aria-label="Interrupting the Skish">
        {INTERRUPTIONS.map((option) => (
          <button
            key={option.id}
            type="button"
            role="radio"
            aria-checked={voiceInterruption === option.id}
            className={`theme-option${voiceInterruption === option.id ? " selected" : ""}`}
            onClick={() => void updatePreferences({ voiceInterruption: option.id })}
          >
            <span className="theme-label">{option.label}</span>
            <span className="theme-hint">{option.hint}</span>
          </button>
        ))}
      </div>
      <Switch
        label="Progress updates"
        on={voiceProgress}
        disabled={false}
        onChange={(on) => void updatePreferences({ voiceProgress: on })}
      >
        <strong>Progress updates</strong>
        <span className="field-note">
          While the Skish works without speaking, say that it is still working and what it is doing.
        </span>
      </Switch>
      <p className="field-note">
        Skishes always tells you out loud when the Skish needs your approval. These choices sync across your devices.
      </p>
    </div>
  );
}

const INTERRUPTIONS: { id: VoiceInterruption; label: string; hint: string }[] = [
  {
    id: "speech",
    label: "Speak to interrupt",
    hint: "Talk over the Skish to stop it. Skishes checks that it heard you and not the Skish's voice from your speaker.",
  },
  {
    id: "tap",
    label: "Tap to interrupt",
    hint: "Skishes stops listening while the Skish speaks. Use Stop to cut it off. Good on speakerphone or in a noisy room.",
  },
];

function LocalSpeechSetup({ isOwner }: { isOwner: boolean }) {
  const [setup, setSetup] = useState<SpeechSetup | null>(null);
  const [choice, setChoice] = useState<SpeechDevice | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const state = setup?.state;
  const requested = setup?.state === "installing" || setup?.state === "failed" ? setup.target : null;
  const device = setup?.cudaAvailable ? choice ?? requested ?? (setup.activeDevice === "cuda" ? "cuda" : "cpu") : "cpu";
  const retry = state === "failed" && requested === device;
  const ready = !!setup?.activeDevice && state !== "unavailable" && (state !== "failed" || setup.activeDevice !== requested);
  const canInstall = isOwner && setup && state !== "installing" && state !== "unavailable"
    && setup.activeDevice !== "external" && (setup.activeDevice !== device || retry);

  useEffect(() => {
    if (state && state !== "installing") return;
    let disposed = false;
    const check = async () => {
      try {
        const status = await api.speechSetup();
        if (disposed) return;
        setError("");
        setSetup(status);
      } catch (cause) {
        if (!disposed) setError(cause instanceof Error ? cause.message : "Could not check speech setup.");
      }
    };
    void check();
    const poll = setInterval(() => void check(), 1500);
    return () => { disposed = true; clearInterval(poll); };
  }, [state]);

  async function install() {
    setError("");
    setBusy(true);
    try {
      setSetup(await api.installSpeech(device));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not start speech setup.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="lab-settings">
      {error && <p className="field-note" role="alert">{error}</p>}
      {!setup && !error && <p className="field-note" role="status">Checking speech setup…</p>}
      {setup?.state === "installing" && (
        <p className="field-note" role="status">
          {setup.step === "download" ? "Downloading speech models, voices, and Python packages…" : "Checking transcription and playback…"}
        </p>
      )}
      {(setup?.state === "failed" || setup?.state === "unavailable") && (
        <p className="field-note" role={isOwner ? "alert" : "status"}>
          {isOwner ? setup.reason : "Ask the host owner to check local speech setup."}
        </p>
      )}
      {setup?.state === "missing" && (
        <p className="field-note">
          {isOwner
            ? "Skishes downloads the speech models, voices, and Python packages to this host. After an update adds voices, run setup again."
            : "Ask the host owner to set up local speech in Settings → Voice."}
        </p>
      )}
      {isOwner && (setup?.cudaAvailable || setup?.activeDevice === "cuda") && (
        <div className="lab-settings">
          <label className="field">
            <span>Playback device</span>
            <select value={device} disabled={busy || state === "installing" || state === "unavailable"}
              onChange={(event) => setChoice(event.target.value === "cuda" ? "cuda" : "cpu")}>
              <option value="cpu">CPU</option>
              <option value="cuda" disabled={!setup.cudaAvailable}>NVIDIA GPU (CUDA)</option>
            </select>
          </label>
          <p className="field-note">CUDA downloads extra packages to run Pocket TTS on the GPU. Transcription uses the CPU.</p>
        </div>
      )}
      {canInstall && (
        <div className="provider-actions">
          <button type="button" className="button" disabled={busy} onClick={() => void install()}>
            {retry ? "Retry speech setup" : setup.activeDevice ? (device === "cuda" ? "Use NVIDIA GPU" : "Use CPU") : "Install speech on this host"}
          </button>
        </div>
      )}
      {ready && (
        <p className="field-note" role="status">
          {setup.activeDevice === "cuda" ? "Local speech is ready. Playback uses NVIDIA CUDA." : "Local speech is ready."}
        </p>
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

const FONTS: Array<{ id: FontPreference; label: string; hint: string }> = [
  { id: "sans", label: "System sans", hint: "Sans-serif · Neutral" },
  { id: "bricolage", label: "Bricolage Grotesque", hint: "Sans-serif · Expressive" },
  { id: "space-grotesk", label: "Space Grotesk", hint: "Sans-serif · Geometric" },
  { id: "allo", label: "Allo", hint: "Sans-serif · Rounded" },
  { id: "katagami-text", label: "Katagami Text", hint: "Sans-serif · Low x-height" },
  { id: "paper-mono", label: "Paper Mono", hint: "Monospace · Quiet" },
  { id: "fraunces", label: "Fraunces Soft", hint: "Serif · Warm display" },
  { id: "serif", label: "System serif", hint: "Serif · Classic" },
];

// Agents

/** The model that the New agent window starts with. Saved per person, like appearance. */
function AgentsPane() {
  const harnesses = useHarnesses();
  const saved = useStore((s) => s.preferences.newAgentModel);
  const fallback = newAgentChoice(harnesses, null);
  const value = saved ?? fallback;
  const savedReady = saved === null || harnesses.some((h) => h.id === saved.harness && h.ready);
  const fallbackLabel = harnesses.find((h) => h.id === fallback.harness)?.label ?? fallback.harness;

  return (
    <div className="appearance-pane agents-pane">
      <h3>New Skishes</h3>
      <div className="field">
        <span>Default model</span>
        <ModelPickerField
          value={value}
          onChange={(change) => void updatePreferences({ newAgentModel: { ...value, ...change } })}
          note={
            saved === null
              ? "Skishes picks the first ready provider, preferring ChatGPT, with its default model. Pick one to start every new Skish with it."
              : savedReady
                ? "New Skishes start with this model. You can still change it in the New Skish window, and Skishes that you already made keep their own."
                : `This provider is not ready, so new Skishes start on ${fallbackLabel} until it is.`
          }
        />
      </div>
      {saved !== null && (
        <button type="button" className="button agents-pane-reset" onClick={() => void updatePreferences({ newAgentModel: null })}>
          Let Skishes choose
        </button>
      )}
    </div>
  );
}

function AppearancePane() {
  const setting = useStore((s) => s.preferences.theme);
  const palette = useStore((s) => s.preferences.palette);
  const avatarAccent = useStore((s) => s.preferences.avatarAccent);
  const font = useStore((s) => s.preferences.font);
  const sidebarThreads = useStore((s) => s.preferences.sidebarThreads);
  const sample = useStore((s) => s.agents.find((a) => a.id === s.view.agentId)?.name ?? "Skishes");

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

      <h3 className="appearance-heading">Color</h3>
      <div className="palette-options" role="radiogroup" aria-label="Color">
        {PALETTES.map((item) => (
          <button
            key={item}
            type="button"
            role="radio"
            aria-checked={palette === item}
            className={`theme-option palette-option${palette === item ? " selected" : ""}`}
            onClick={() => void updatePreferences({ palette: item })}
          >
            <SkishIcon palette={item} size={44} />
            <span className="theme-label">{PALETTE_LABELS[item]}</span>
          </button>
        ))}
      </div>
      <p className="field-note palette-note">
        Colors the app icon, buttons, and other highlights. Avatars can use the same colors as glows.
      </p>
      <Switch
        label="Match the Skish's avatar"
        on={avatarAccent}
        disabled={false}
        onChange={(on) => void updatePreferences({ avatarAccent: on })}
      >
        <strong>Match the Skish's avatar</strong>
        <span className="field-note">
          Buttons and other highlights take the color of the open Skish's avatar. The color above still colors the app
          icon, and it colors highlights when no Skish is open or the avatar is a picture.
        </span>
      </Switch>

      <h3 className="appearance-heading">Font</h3>
      <div className="font-options" role="radiogroup" aria-label="Font">
        {FONTS.map((item) => (
          <button
            key={item.id}
            type="button"
            role="radio"
            aria-checked={font === item.id}
            className={`theme-option font-option${font === item.id ? " selected" : ""}`}
            onClick={() => void updatePreferences({ font: item.id })}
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
      <Switch
        label="Show open threads in the sidebar"
        on={sidebarThreads}
        disabled={false}
        onChange={(on) => void updatePreferences({ sidebarThreads: on })}
      >
        <strong>Show open threads in the sidebar</strong>
        <span className="field-note">
          Lists the current Skish's open threads under it. The Threads tab at the top of each Skish always lists them.
        </span>
      </Switch>

      <p className="field-note">
        Theme, color, font, and sidebar choices are saved on your Skishes host and sync across your browsers and devices.
      </p>

      <h3 className="appearance-heading">Plan usage</h3>
      <UsageViewSetting />

      <h3 className="appearance-heading">Installed app</h3>
      <AppTopPadding />
    </div>
  );
}

/**
 * Extra space above the top bars of the installed app, for iOS versions that blur a band
 * below the status bar. Saved on this device only, because it depends on the phone.
 */
function AppTopPadding() {
  const [padding, setPadding] = useState(readAppTopPadding);
  const change = (px: number) => {
    setPadding(px);
    writeAppTopPadding(px);
  };

  return (
    <div className="top-padding-setting">
      <label className="top-padding-row">
        <strong>Extra top padding</strong>
        <input
          type="range"
          aria-label="Extra top padding"
          min={0}
          max={APP_TOP_PADDING_MAX}
          step={2}
          value={padding}
          onChange={(event) => change(Number(event.target.value))}
        />
        <span className="top-padding-value">{padding} px</span>
      </label>
      <span className="field-note">
        Moves the top bar down when Skishes runs from the Home Screen. Recent iOS versions blur a band
        below the status bar, so raise this until the top bar is sharp. It is saved on this device
        only and has no effect in a browser tab.
      </span>
    </div>
  );
}

/** A tiny picture of the Skishes screen in one theme. */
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

// People (host owner only)

function PeoplePane() {
  const auth = useAuth();
  const people = usePeople();
  const [name, setName] = useState("");
  const [username, setUsername] = useState("");
  const [busy, setBusy] = useState(false);
  const [mcpFailure, setMcpFailure] = useState<{ personId: string; message: string } | null>(null);
  const [latestInvite, setLatestInvite] = useState<{
    name: string;
    username: string;
    url: string;
    kind: "invite" | "reset";
  } | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    void loadPeople();
  }, []);

  const ownerHasPassword = auth?.ownerHasPassword ?? false;

  const copyLink = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard may be unavailable on non-HTTPS origins.
    }
  };

  const handleAdd = async (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim() || !username.trim() || busy) return;
    setBusy(true);
    const created = await createHouseholdPerson({ name: name.trim(), username: username.trim().toLowerCase() });
    setBusy(false);
    if (created) {
      setName("");
      setUsername("");
      if (created.inviteUrl) {
        setLatestInvite({
          name: created.person.name,
          username: created.person.username,
          url: created.inviteUrl,
          kind: "invite",
        });
      }
    }
  };

  const handleResetLink = async (personId: string, personName: string, personUsername: string) => {
    setBusy(true);
    const invite = await createInviteForPerson(personId);
    setBusy(false);
    if (invite) {
      setLatestInvite({
        name: personName,
        username: personUsername,
        url: invite.inviteUrl,
        kind: invite.kind,
      });
    }
  };

  const handleRemove = async (personId: string, personName: string) => {
    const ok = await confirmAction({
      title: `Remove ${personName} from Skishes?`,
      body: "This deletes their conversations, Skishes, scheduled tasks, memories, and saved secrets.",
      confirmLabel: "Remove",
      danger: true,
    });
    if (!ok) return;
    setBusy(true);
    await removeHouseholdPerson(personId);
    setBusy(false);
  };

  async function changeMcpAccess(personId: string, enabled: boolean) {
    setBusy(true);
    setMcpFailure(null);
    const message = await saveMcpPersonAccess(personId, enabled);
    if (message) setMcpFailure({ personId, message });
    setBusy(false);
  }

  return (
    <div className="secrets-pane">
      <div className="secrets-intro">
        <h3>Household people</h3>
        <p className="field-note">
          Each person gets their own private Skishes, conversations, scheduled tasks, memory, secrets, and Gmail
          connection while sharing the host&apos;s AI providers. Only the host owner&apos;s Skishes may allow harness
          apps.
        </p>
      </div>

      {!ownerHasPassword && (
        <div className="notice warn people-notice">
          <Icon name="alert" size={16} />
          <span>
            Set your own password before adding another household member so your account stays protected.{" "}
            <button type="button" className="link" onClick={() => openSettings({ section: "account" })}>
              Open Account settings
            </button>
          </span>
        </div>
      )}

      {latestInvite && (
        <div className="provider invite-result-card">
          <div className="secret-field-label">
            {latestInvite.kind === "reset"
              ? `One-time password reset link for ${latestInvite.name}`
              : `One-time invite link for ${latestInvite.name} (@${latestInvite.username})`}
          </div>
          <div className="integration-redirect-row">
            <code>{latestInvite.url}</code>
            <button type="button" className="button proposal-btn" onClick={() => void copyLink(latestInvite.url)}>
              {copied ? "Copied" : "Copy link"}
            </button>
          </div>
          <p className="field-note">
            Share this link with {latestInvite.name}. It expires in 7 days and can only be used once.
          </p>
        </div>
      )}

      {ownerHasPassword && (
        <form className="secret-add-form" onSubmit={(e) => void handleAdd(e)}>
          <div className="secret-add-row">
            <label className="secret-field">
              <span className="secret-field-label">Display name</span>
              <input
                type="text"
                value={name}
                placeholder="For example, Alex"
                maxLength={60}
                disabled={busy}
                onChange={(e) => setName(e.target.value)}
                required
              />
            </label>
            <label className="secret-field">
              <span className="secret-field-label">Username</span>
              <input
                type="text"
                value={username}
                placeholder="alex"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                maxLength={32}
                disabled={busy}
                onChange={(e) => setUsername(e.target.value)}
                required
              />
            </label>
          </div>
          <div className="proposal-actions">
            <button type="submit" className="button primary" disabled={busy || !name.trim() || !username.trim()}>
              Add person &amp; create invite link
            </button>
          </div>
        </form>
      )}

      <div className="secret-list">
        {people.map((person) => (
          <div key={person.id} className="secret-row people-row">
            <div className="secret-row-main">
              <div className="secret-row-top">
                <span className="secret-label">{person.name}</span>
                <code className="secret-key">@{person.username}</code>
                {person.role === "owner" && <span className="tag">Owner</span>}
              </div>
              <div className="secret-row-meta">
                <span>
                  {person.agentCount ?? 1} {(person.agentCount ?? 1) === 1 ? "Skish" : "Skishes"}
                </span>
                <span>
                  {person.hasPassword
                    ? "Password set"
                    : person.activeInviteExpiresAt
                      ? "Invite pending"
                      : "No password yet"}
                </span>
              </div>
              {mcpFailure?.personId === person.id && (
                <p className="field-note error" role="alert">{mcpFailure.message}</p>
              )}
            </div>
            <div className="people-row-actions">
              <Switch
                label={`MCP access for ${person.name}`}
                on={person.mcpEnabled ?? false}
                disabled={busy}
                onChange={(enabled) => void changeMcpAccess(person.id, enabled)}
              >
                <span>MCP access</span>
              </Switch>
              {person.role !== "owner" && (
                <>
                  <button
                    type="button"
                    className="button proposal-btn"
                    disabled={busy}
                    onClick={() => void handleResetLink(person.id, person.name, person.username)}
                  >
                    {person.hasPassword ? "Reset link" : "New invite"}
                  </button>
                  <button
                    type="button"
                    className="icon-button small"
                    aria-label={`Remove ${person.name}`}
                    title={`Remove ${person.name}`}
                    disabled={busy}
                    onClick={() => void handleRemove(person.id, person.name)}
                  >
                    <Icon name="trash" size={14} />
                  </button>
                </>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

// Account (everyone)

function AccountPane() {
  const auth = useAuth();
  const person = auth?.person ?? null;
  const [name, setName] = useState(person?.name ?? "");
  const [username, setUsername] = useState(person?.username ?? "");
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [statusMessage, setStatusMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  useEffect(() => {
    if (!person) return;
    setName(person.name);
    setUsername(person.username);
  }, [person?.id, person?.name, person?.username]);

  if (!person) return null;

  const saveProfile = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setStatusMessage(null);
    const res = await updateMyAccount({ name: name.trim(), username: username.trim().toLowerCase() });
    setBusy(false);
    setStatusMessage(res.ok ? { kind: "ok", text: "Account details saved." } : { kind: "error", text: res.error });
  };

  const savePassword = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    if (newPassword.length < 8) {
      setStatusMessage({ kind: "error", text: "Choose a password that is at least 8 characters long." });
      return;
    }
    if (newPassword !== confirmPassword) {
      setStatusMessage({ kind: "error", text: "The two new passwords do not match." });
      return;
    }
    setBusy(true);
    setStatusMessage(null);
    const res = await updateMyAccount({
      ...(person.hasPassword ? { currentPassword } : {}),
      newPassword,
    });
    setBusy(false);
    if (res.ok) {
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      setStatusMessage({
        kind: "ok",
        text: person.hasPassword
          ? "Password updated."
          : "Password saved. Sign-in is now active on Skishes and you stay signed in on this browser.",
      });
    } else {
      setStatusMessage({ kind: "error", text: res.error });
    }
  };

  return (
    <div className="secrets-pane">
      <div className="secrets-intro">
        <h3>Your account</h3>
        <p className="field-note">
          Signed in as <strong>{person.name}</strong> (<code>@{person.username}</code>
          {person.role === "owner" ? ", host owner" : ""}).
        </p>
      </div>

      {statusMessage && (
        <div className={`notice ${statusMessage.kind === "error" ? "error" : "account-ok"}`}>
          <Icon name={statusMessage.kind === "error" ? "alert" : "check"} size={16} />
          <span>{statusMessage.text}</span>
        </div>
      )}

      <form className="secret-add-form" onSubmit={(e) => void saveProfile(e)}>
        <div className="secret-add-row">
          <label className="secret-field">
            <span className="secret-field-label">Display name</span>
            <input
              type="text"
              value={name}
              maxLength={60}
              disabled={busy}
              onChange={(e) => setName(e.target.value)}
              required
            />
          </label>
          <label className="secret-field">
            <span className="secret-field-label">Username</span>
            <input
              type="text"
              value={username}
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              maxLength={32}
              disabled={busy}
              onChange={(e) => setUsername(e.target.value)}
              required
            />
          </label>
        </div>
        <div className="proposal-actions">
          <button
            type="submit"
            className="button"
            disabled={busy || (name.trim() === person.name && username.trim().toLowerCase() === person.username)}
          >
            Save profile
          </button>
        </div>
      </form>

      <form className="secret-add-form" onSubmit={(e) => void savePassword(e)}>
        <div className="secret-field-label">{person.hasPassword ? "Change password" : "Set your password"}</div>
        {!person.hasPassword && (
          <p className="field-note">
            Setting a password turns on sign-in for the web app, keeps commands that Skishes run on this computer out of the user API,
            and lets you add other household members.
          </p>
        )}
        {person.hasPassword && (
          <label className="secret-field">
            <span className="secret-field-label">Current password</span>
            <input
              type="password"
              autoComplete="current-password"
              value={currentPassword}
              disabled={busy}
              onChange={(e) => setCurrentPassword(e.target.value)}
              required
            />
          </label>
        )}
        <div className="secret-add-row">
          <label className="secret-field">
            <span className="secret-field-label">New password</span>
            <input
              type="password"
              autoComplete="new-password"
              value={newPassword}
              placeholder="At least 8 characters"
              minLength={8}
              disabled={busy}
              onChange={(e) => setNewPassword(e.target.value)}
              required
            />
          </label>
          <label className="secret-field">
            <span className="secret-field-label">Confirm new password</span>
            <input
              type="password"
              autoComplete="new-password"
              value={confirmPassword}
              minLength={8}
              disabled={busy}
              onChange={(e) => setConfirmPassword(e.target.value)}
              required
            />
          </label>
        </div>
        <div className="proposal-actions">
          <button
            type="submit"
            className="button primary"
            disabled={busy || !newPassword || !confirmPassword || (person.hasPassword && !currentPassword)}
          >
            {person.hasPassword ? "Update password" : "Set password"}
          </button>
        </div>
      </form>

      {auth?.authRequired && (
        <div className="account-signout-row">
          <button type="button" className="button" onClick={() => void logoutAccount()}>
            <Icon name="logout" size={15} />
            Sign out
          </button>
        </div>
      )}
    </div>
  );
}

function base64UrlToUint8Array(base64Url: string): Uint8Array<ArrayBuffer> {
  const padding = "=".repeat((4 - (base64Url.length % 4)) % 4);
  const base64 = (base64Url + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(base64);
  const buffer = new ArrayBuffer(raw.length);
  const out = new Uint8Array(buffer);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

function detectDeviceLabel(): string {
  const ua = navigator.userAgent;
  const platform = /iPhone/i.test(ua)
    ? "iPhone"
    : /iPad/i.test(ua)
      ? "iPad"
      : /Android/i.test(ua)
        ? "Android"
        : /Macintosh|Mac OS/i.test(ua)
          ? "Mac"
          : /Windows/i.test(ua)
            ? "Windows"
            : /Linux/i.test(ua)
              ? "Linux"
              : "Device";
  const browser = /Edg\//i.test(ua)
    ? "Edge"
    : /Firefox\//i.test(ua)
      ? "Firefox"
      : /Chrome\/|CriOS\//i.test(ua)
        ? "Chrome"
        : /Safari\//i.test(ua)
          ? "Safari"
          : "Browser";
  return `${platform} · ${browser}`;
}

function endpointHost(endpoint: string): string {
  try {
    return new URL(endpoint).hostname;
  } catch {
    return "Push endpoint";
  }
}

function NotificationsPane() {
  const push = usePush();
  const [currentEndpoint, setCurrentEndpoint] = useState<string | null>(null);
  const [permission, setPermission] = useState<NotificationPermission | "unsupported">(() =>
    typeof Notification === "undefined" ? "unsupported" : Notification.permission,
  );
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const supportsPush =
    typeof window !== "undefined" &&
    window.isSecureContext &&
    "serviceWorker" in navigator &&
    "PushManager" in window &&
    typeof Notification !== "undefined";
  const isIosNotStandalone =
    typeof navigator !== "undefined" &&
    /iPhone|iPad|iPod/i.test(navigator.userAgent) &&
    !window.matchMedia("(display-mode: standalone)").matches;

  useEffect(() => {
    void loadPushStatus();
    if (!supportsPush) return;
    let active = true;
    void navigator.serviceWorker.ready
      .then((reg) => reg.pushManager.getSubscription())
      .then((sub) => {
        if (active) setCurrentEndpoint(sub?.endpoint ?? null);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [supportsPush]);

  const currentRegistered =
    Boolean(currentEndpoint) && Boolean(push?.subscriptions.some((sub) => sub.endpoint === currentEndpoint));

  async function enableThisDevice() {
    if (!push || !supportsPush) return;
    setBusy(true);
    setFeedback(null);
    setError(null);
    try {
      const nextPermission = await Notification.requestPermission();
      setPermission(nextPermission);
      if (nextPermission !== "granted") {
        setError("Notification permission was not granted.");
        return;
      }
      const reg = await navigator.serviceWorker.register("/sw.js", { scope: "/" });
      await navigator.serviceWorker.ready;
      let sub = await reg.pushManager.getSubscription();
      if (!sub) {
        sub = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: base64UrlToUint8Array(push.vapidPublicKey),
        });
      }
      const json = sub.toJSON();
      if (!json.endpoint || !json.keys?.p256dh || !json.keys?.auth) {
        throw new Error("This browser did not return valid push subscription keys.");
      }
      const ok = await subscribePushDevice({
        endpoint: json.endpoint,
        keys: { p256dh: json.keys.p256dh, auth: json.keys.auth },
        label: detectDeviceLabel(),
      });
      if (ok) {
        setCurrentEndpoint(json.endpoint);
        setFeedback("Notifications are enabled on this device.");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not enable push notifications.");
    } finally {
      setBusy(false);
    }
  }

  async function disableThisDevice() {
    setBusy(true);
    setFeedback(null);
    setError(null);
    try {
      const reg = await navigator.serviceWorker.getRegistration("/");
      const sub = await reg?.pushManager?.getSubscription();
      const endpoint = sub?.endpoint ?? currentEndpoint;
      if (sub) await sub.unsubscribe().catch(() => {});
      if (endpoint) await unsubscribePushDevice({ endpoint });
      setCurrentEndpoint(null);
      setFeedback("Notifications were turned off for this device.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not turn off push notifications.");
    } finally {
      setBusy(false);
    }
  }

  async function removeDevice(id: string, endpoint: string) {
    setBusy(true);
    setFeedback(null);
    setError(null);
    try {
      if (endpoint === currentEndpoint && "serviceWorker" in navigator) {
        const reg = await navigator.serviceWorker.getRegistration("/");
        const sub = await reg?.pushManager?.getSubscription();
        if (sub && sub.endpoint === endpoint) await sub.unsubscribe().catch(() => {});
        setCurrentEndpoint(null);
      }
      await unsubscribePushDevice({ id });
    } finally {
      setBusy(false);
    }
  }

  async function sendTest() {
    setBusy(true);
    setFeedback(null);
    setError(null);
    try {
      const result = await sendTestPush();
      if (!result) return;
      const parts: string[] = [];
      if (result.sent > 0) parts.push(`Sent to ${result.sent} ${result.sent === 1 ? "device" : "devices"}.`);
      if (result.removed > 0) parts.push(`Removed ${result.removed} expired subscription.`);
      if (result.failed > 0) parts.push(`${result.failed} failed to deliver.`);
      if (parts.length === 0) parts.push("No devices are subscribed yet.");
      setFeedback(parts.join(" "));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="secrets-pane">
      <div className="secrets-intro">
        <h3>Notifications</h3>
        <p className="field-note">
          Skishes sends encrypted Web Push notifications directly from this host using a local keypair. No third-party push
          service is used.
        </p>
      </div>

      {error && <p className="secret-error">{error}</p>}
      {feedback && <p className="field-note">{feedback}</p>}

      <div className="push-device-box">
        <div className="push-device-head">
          <div>
            <strong>This device</strong>
            <div className="field-note">
              {!window.isSecureContext
                ? "Open Skishes over HTTPS (such as Tailscale Serve) or localhost to enable push notifications."
                : isIosNotStandalone && !supportsPush
                  ? "On iPhone and iPad, tap Share -> Add to Home Screen, open Skishes from your Home Screen, and then enable notifications here."
                  : !supportsPush
                    ? "This browser does not support Web Push notifications."
                    : permission === "denied"
                      ? "Notifications are blocked in this browser. Allow them in your browser or system settings, then try again."
                      : currentRegistered
                        ? "This device is subscribed and ready to receive alerts."
                        : "Turn on alerts on this phone or computer."}
            </div>
          </div>
          {supportsPush && permission !== "denied" && (
            <button
              type="button"
              className={currentRegistered ? "button" : "button primary"}
              disabled={busy || !push}
              onClick={() => void (currentRegistered ? disableThisDevice() : enableThisDevice())}
            >
              {currentRegistered ? "Turn off" : "Enable on this device"}
            </button>
          )}
        </div>
      </div>

      {push && (
        <>
          <div className="push-toggle-list">
            <label className="push-toggle-row">
              <input
                type="checkbox"
                checked={push.preferences.approvals}
                onChange={(e) => void updatePushPreferences({ approvals: e.target.checked })}
              />
              <div>
                <strong>Approvals and secret requests</strong>
                <div className="field-note">Notify when a Skish pauses and needs your approval or a private credential.</div>
              </div>
            </label>
            <label className="push-toggle-row">
              <input
                type="checkbox"
                checked={push.preferences.scheduled}
                onChange={(e) => void updatePushPreferences({ scheduled: e.target.checked })}
              />
              <div>
                <strong>Scheduled runs</strong>
                <div className="field-note">Notify when a scheduled task finishes and posts a report to a Skish's feed.</div>
              </div>
            </label>
            <label className="push-toggle-row">
              <input
                type="checkbox"
                checked={push.preferences.replies}
                onChange={(e) => void updatePushPreferences({ replies: e.target.checked })}
              />
              <div>
                <strong>Completed replies</strong>
                <div className="field-note">Notify whenever a normal chat answer finishes while you are away from the thread.</div>
              </div>
            </label>
          </div>

          <div className="push-devices-section">
            <div className="push-devices-head">
              <div className="secret-field-label">Subscribed devices ({push.subscriptions.length})</div>
              {push.subscriptions.length > 0 && (
                <button type="button" className="button" disabled={busy} onClick={() => void sendTest()}>
                  Send test notification
                </button>
              )}
            </div>
            {push.subscriptions.length === 0 ? (
              <p className="field-note">No devices are subscribed for your account yet.</p>
            ) : (
              <div className="secret-list">
                {push.subscriptions.map((sub) => (
                  <div key={sub.id} className="secret-item">
                    <div className="secret-item-main">
                      <div className="secret-item-title">
                        <span>{sub.label ?? endpointHost(sub.endpoint)}</span>
                        {sub.endpoint === currentEndpoint && <span className="pill-tag">This device</span>}
                      </div>
                      <div className="secret-item-meta">{endpointHost(sub.endpoint)}</div>
                    </div>
                    <button
                      type="button"
                      className="button small"
                      disabled={busy}
                      onClick={() => void removeDevice(sub.id, sub.endpoint)}
                    >
                      Remove
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
