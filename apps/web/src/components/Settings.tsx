import {
  SETTINGS_SECTIONS,
  SPEECH_ENGINES,
  GOOGLE_SERVICES,
  SKISHES_TOOL_CATALOG,
  type FontPreference,
  type GoogleServiceId,
  type HarnessInfo,
  type LoginStart,
  type SecretSummary,
  type SettingsSection,
  type SpeechDevice,
  type SpeechEngine,
  type SpeechEngineSetup,
  type SpeechSetup,
  type AgentSummary,
  type ThemePreference,
  type VoiceInterruption,
} from "@skishes/protocol";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { usePhoneLayout } from "../hooks.ts";
import { providerChoices } from "../providers.ts";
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
  loadSecrets,
  openAgentSettings,
  openSettings,
  openYou,
  removeHouseholdPerson,
  saveGoogleCredentials,
  saveMcpPersonAccess,
  saveSecret,
  setPasswordForPerson,
  type SettingsView,
  signIn,
  updatePreferences,
  useAuth,
  useHarnesses,
  useIntegrations,
  usePeople,
  useSecrets,
  useStore,
} from "../store.ts";
import { Icon, type IconName } from "./Icon.tsx";
import { SearchField } from "./SearchField.tsx";
import { Switch } from "./Switch.tsx";
import { ConversationsPane } from "./ConversationsPane.tsx";
import { ModelsPane } from "./ModelsPane.tsx";
import { ComputersLabSettings } from "./ComputersLabSettings.tsx";
import { ConfettiLab } from "./ConfettiLab.tsx";
import { UpdatesPane } from "./UpdatesPane.tsx";
import { HostAccessPane } from "./HostAccessPane.tsx";
import { SystemPromptPane } from "./SystemPromptPane.tsx";
import { LogsPane } from "./LogsPane.tsx";
import { Deferred, lazyView } from "./Deferred.tsx";
import { SkillsPane } from "./SkillsPane.tsx";
import { EmojiPane } from "./EmojiPane.tsx";
import { PlanUsage, USAGE_PROVIDERS, UsageViewSetting } from "./PlanUsage.tsx";
import { McpConnectionSettings, McpHostSettings } from "./McpConnectionSettings.tsx";
import { personInitial } from "../person.ts";
import { confirmAction } from "../confirm.ts";
import { APP_TOP_PADDING_MAX, readAppTopPadding, writeAppTopPadding } from "../theme.ts";
import { PALETTE_LABELS, PALETTES } from "../brand.ts";
import { SkishIcon } from "./SkishIcon.tsx";
import { AvatarGazeSetting } from "./AvatarGazeSetting.tsx";
import { errorMessage } from "../errors.ts";
import { copyText } from "../clipboard.ts";
import { Field } from "./Field.tsx";
import { PhoneSettings } from "./PhoneSettings.tsx";
import { formatDate } from "../dates.ts";
import { SectionActions, SettingsHead } from "./SettingsHead.tsx";
import { EmptyState, Loading } from "./EmptyState.tsx";

const UsagePane = lazyView(() => import("./UsagePane.tsx").then((module) => module.UsagePane));

interface SectionItem {
  id: SettingsSection;
  icon: IconName;
  /** Other words that find this section in the search box. */
  keywords: string;
}

export interface SectionGroup {
  label: string;
  owner?: boolean;
  items: SectionItem[];
}

/**
 * The nav, in groups. A member sees the first three groups. The host owner also sees Host.
 * Account, Notifications, and About you are on the You page, which the row above the groups opens.
 */
const GROUPS: SectionGroup[] = [
  {
    label: "App",
    items: [
      { id: "appearance", icon: "appearance", keywords: "theme dark light color palette font sidebar links website icons favicon plan usage padding" },
      { id: "voice", icon: "audio", keywords: "call speech interrupt progress" },
    ],
  },
  {
    label: "Your Skishes",
    items: [
      { id: "models", icon: "spark", keywords: "default model all skishes provider reasoning effort fast claude chatgpt" },
      { id: "defaults", icon: "chat", keywords: "conversations steer queue follow-up web addresses links approval always allow compact feeds thread titles" },
      { id: "skills", icon: "note", keywords: "install search clawhub skills.sh" },
      { id: "emoji", icon: "reaction", keywords: "custom reactions react slackmojis picture upload meaning" },
      { id: "labs", icon: "flask", keywords: "experimental context stats voice calls confetti" },
    ],
  },
  {
    label: "Connections",
    items: [
      { id: "google", icon: "mail", keywords: "gmail calendar oauth integrations" },
      { id: "mcp", icon: "plug", keywords: "mcp tools servers integrations" },
      { id: "secrets", icon: "lock", keywords: "keys tokens credentials" },
    ],
  },
  {
    label: "Host",
    owner: true,
    items: [
      { id: "providers", icon: "plug", keywords: "chatgpt claude openai api key local models sign in" },
      { id: "people", icon: "users", keywords: "household members invite reset mcp access" },
      { id: "access", icon: "shield", keywords: "host access commands mcp local command servers" },
      { id: "systemPrompt", icon: "edit", keywords: "instructions prompt guidance model behavior" },
      { id: "hostFeatures", icon: "tool", keywords: "skish computers browser speech install cuda gpu" },
      { id: "updates", icon: "download", keywords: "version channel stable dev install backups" },
      { id: "usage", icon: "chart", keywords: "tokens turns storage" },
      { id: "logs", icon: "logs", keywords: "errors log" },
    ],
  },
];

const OWNER_SECTIONS = new Set<SettingsSection>(GROUPS.filter((group) => group.owner).flatMap((group) => group.items.map((item) => item.id)));

/**
 * The global settings, with the sections in four groups and a search box above them. A wide
 * screen shows them in a window beside the open section. A phone shows `PhoneSettings`.
 */
export function Settings({ view }: { view: SettingsView }) {
  const dialog = useRef<HTMLDivElement>(null);
  const auth = useAuth();
  const person = auth?.person ?? null;
  const isOwner = person?.role !== "member";
  const localVoice = useStore((s) => s.preferences.localVoice);
  const isPhone = usePhoneLayout();
  const [query, setQuery] = useState("");

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeSettings();
    };
    document.addEventListener("keydown", onKey);
    dialog.current?.focus();
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  const wanted = view.section ?? (isOwner ? "providers" : "appearance");
  const activeSection: SettingsSection = !isOwner && OWNER_SECTIONS.has(wanted) ? "appearance" : wanted;
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const groups = GROUPS.filter((group) => isOwner || !group.owner)
    .map((group) => ({
      ...group,
      items: group.items.filter((item) => {
        if (item.id === "voice" && !localVoice) return false;
        const text = `${SETTINGS_SECTIONS[item.id]} ${item.keywords} ${group.label}`.toLowerCase();
        return words.every((word) => text.includes(word));
      }),
    }))
    .filter((group) => group.items.length > 0);

  // Voice has nothing to show, not even its head, until local voice calls are on in Labs.
  const pane = !(activeSection === "voice" && !localVoice) && (
    <SettingsHead section={activeSection} title={!isPhone}>
      {activeSection === "appearance" && <AppearancePane />}
      {activeSection === "voice" && localVoice && <VoicePane isOwner={isOwner} />}
      {activeSection === "models" && <ModelsPane />}
      {activeSection === "defaults" && <ConversationsPane isOwner={isOwner} />}
      {activeSection === "skills" && <SkillsPane />}
      {activeSection === "emoji" && <EmojiPane />}
      {activeSection === "labs" && <LabsPane />}
      {activeSection === "google" && <GooglePane />}
      {activeSection === "mcp" && <div className="integrations-pane"><McpConnectionSettings isOwner={isOwner} /></div>}
      {activeSection === "secrets" && <SecretsPane />}
      {activeSection === "providers" && isOwner && <ProvidersPane />}
      {activeSection === "people" && isOwner && <PeoplePane />}
      {activeSection === "access" && isOwner && <AccessPane />}
      {activeSection === "systemPrompt" && isOwner && <SystemPromptPane />}
      {activeSection === "hostFeatures" && isOwner && <HostFeaturesPane />}
      {activeSection === "updates" && isOwner && <UpdatesPane />}
      {activeSection === "usage" && isOwner && <Deferred><UsagePane /></Deferred>}
      {activeSection === "logs" && isOwner && <LogsPane />}
    </SettingsHead>
  );

  if (isPhone) {
    return (
      <PhoneSettings
        dialog={dialog}
        section={view.section === null ? null : activeSection}
        groups={groups}
        query={query}
        onQuery={setQuery}
      >
        {pane}
      </PhoneSettings>
    );
  }

  return (
    <div className="modal-scrim" onPointerDown={(event) => event.target === event.currentTarget && closeSettings()}>
      <div className="modal settings-modal" role="dialog" aria-modal="true" aria-label="Settings" tabIndex={-1} ref={dialog}>
        <header className="modal-head">
          <h2>Settings</h2>
          <button type="button" className="icon-button" onClick={closeSettings} aria-label="Close settings">
            <Icon name="close" />
          </button>
        </header>
        <div className="modal-body">
          <nav className="settings-nav grouped" aria-label="Settings sections">
            <SearchField
              size="compact"
              placeholder="Search settings"
              aria-label="Search settings"
              value={query}
              onChange={setQuery}
              onKeyDown={(event) => {
                const first = groups[0]?.items[0];
                if (event.key === "Enter" && first) openSettings({ section: first.id });
              }}
            />
            {person && (
              <button type="button" className="settings-profile-row" onClick={() => openYou()}>
                <span className="person-avatar" aria-hidden="true">{personInitial(person.name)}</span>
                <span className="settings-profile-text">
                  <span className="settings-profile-name">{person.name}</span>
                  <span className="settings-profile-hint">Your profile</span>
                </span>
                <Icon name="chevron" size={14} />
              </button>
            )}
            {groups.map((group) => (
              <div key={group.label} className="settings-nav-group" role="group" aria-label={group.label}>
                <div className="settings-nav-label" aria-hidden="true">{group.label}</div>
                {group.items.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    className={activeSection === item.id ? "active" : ""}
                    aria-current={activeSection === item.id ? "page" : undefined}
                    onClick={() => openSettings({ section: item.id })}
                  >
                    <Icon name={item.icon} size={16} />
                    {SETTINGS_SECTIONS[item.id]}
                  </button>
                ))}
              </div>
            ))}
            {groups.length === 0 && <EmptyState size="inline">No settings match.</EmptyState>}
          </nav>
          <div className="settings-pane">{pane}</div>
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
  const fixed = harnesses.filter((harness) => !harness.endpoint);
  const endpoints = harnesses.filter((harness) => harness.endpoint);
  const other = fixed.filter((harness) => !primary.has(harness.id));
  return (
    <div className="providers-pane">
      {fixed.filter((harness) => primary.has(harness.id)).map((h) => (
        <ProviderCard key={h.id} harness={h} />
      ))}
      <div className="endpoints-heading">
        <h4 className="settings-group-heading">OpenAI-compatible endpoints</h4>
        <p className="field-note">
          Model servers such as llama-swap, vLLM, Ollama, or LM Studio, and services such as Groq or Together.
          Each endpoint is its own provider in the model pickers.
        </p>
      </div>
      {endpoints.map((harness) => <ProviderCard key={harness.id} harness={harness} />)}
      <AddEndpoint first={endpoints.length === 0} />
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
  const startSignIn = () => void signIn(harness.id).then(setLogin);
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
          <p className="provider-sub">
            {harness.endpoint ? harness.configuration?.baseUrl : `Runs through ${harness.program}`}
          </p>
        </div>
        <span className={`status ${status.tone}`}>{status.label}</span>
      </header>
      {harness.note && <p>{harness.note}</p>}
      {!harness.ready && harness.detail && !login?.pasteCode && <p className="field-note error">{harness.detail}</p>}
      {harness.signIn === "api" ? (
        <ModelProviderFields harness={harness} />
      ) : harness.signIn === "skishes" ? (
        <div className="provider-actions">
          {harness.account && <span className="account">Signed in as {harness.account}</span>}
          <button type="button" className="button" onClick={startSignIn}>
            {harness.signedIn ? "Sign in again" : "Sign in"}
          </button>
        </div>
      ) : (
        !harness.ready && !login?.pasteCode && <div className="provider-actions">
          <button type="button" className="button" onClick={() => void loadHarnesses()}>Refresh status</button>
          {harness.signedIn === false && (
            <button type="button" className="button primary" onClick={startSignIn}>Sign in</button>
          )}
        </div>
      )}
      {login?.pasteCode && (
        <PasteCodeForm harness={harness} login={login} onRestart={startSignIn} onCancel={() => setLogin(null)} />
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

/** Takes the code that a provider's sign-in page shows. A refused code ends the sign-in, so the form offers a new one. */
function PasteCodeForm({ harness, login, onRestart, onCancel }: {
  harness: HarnessInfo;
  login: LoginStart;
  onRestart: () => void;
  onCancel: () => void;
}) {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  // The old code and error do not belong to a new sign-in.
  useEffect(() => {
    setCode("");
    setError(undefined);
  }, [login]);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    try {
      await api.finishLogin(harness.id, code);
      await loadHarnesses();
      onCancel();
    } catch (failure) {
      setError(errorMessage(failure, "Skishes could not finish the sign-in."));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="fields provider-code" onSubmit={submit}>
      {error ? <p className="field-note error" role="alert">{error}</p> : <>
        <p className="field-note">
          Sign in on <a href={login.url} target="_blank" rel="noreferrer">the page that opened</a>, then paste the code that it shows.
        </p>
        <label className="field">
          <span>Sign-in code</span>
          <input required autoComplete="off" autoCapitalize="off" spellCheck={false} value={code} onChange={(e) => setCode(e.target.value)} />
        </label>
      </>}
      <div className="provider-actions">
        <button type="button" className="button" onClick={onCancel} disabled={busy}>Cancel</button>
        {error
          ? <button type="button" className="button primary" onClick={onRestart}>Sign in again</button>
          : <button type="submit" className="button primary" disabled={busy}>{busy ? "Checking…" : "Finish sign-in"}</button>}
      </div>
    </form>
  );
}

/** The note that stands in for provider settings until the host owner has a password. */
function ProviderPasswordNote() {
  return (
    <p className="field-note">
      Set a password on{" "}
      <button type="button" className="link" onClick={() => openYou()}>your profile</button>
      {" "}to configure providers.
    </p>
  );
}

function ModelProviderFields({ harness }: { harness: HarnessInfo }) {
  const auth = useAuth();
  const configuration = harness.configuration;
  const [open, setOpen] = useState(false);
  const [apiKey, setApiKey] = useState("");
  const [model, setModel] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  if (!configuration) return null;
  if (!auth?.authRequired) return <ProviderPasswordNote />;

  const openForm = () => {
    setModel(configuration.model ?? "");
    setOpen(true);
  };
  if (harness.endpoint) return open
    ? <EndpointForm harness={harness} onDone={() => setOpen(false)} />
    : <div className="provider-actions">
      <button type="button" className="button" onClick={openForm}>Edit endpoint</button>
    </div>;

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
      await api.configureModelProvider(harness.id, { ...(apiKey ? { apiKey } : {}), model });
      await loadHarnesses();
      close();
    } catch (failure) {
      setError(errorMessage(failure, "Skishes could not save the provider."));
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
      setError(errorMessage(failure, "Skishes could not remove the provider settings."));
    } finally {
      setBusy(false);
    }
  };

  if (!open) return (
    <div className="provider-actions">
      <button type="button" className="button" onClick={openForm}>{harness.ready ? "Edit configuration" : "Set up"}</button>
    </div>
  );

  return (
    <form className="fields" onSubmit={submit}>
      <label className="field">
        <span>API key</span>
        <input
          type="password" autoComplete="off" spellCheck={false} required={!configuration.hasKey}
          placeholder={configuration.hasKey ? "Key saved" : undefined} value={apiKey}
          onChange={(e) => setApiKey(e.target.value)}
        />
      </label>
      <label className="field">
        <span>Default model ID (optional)</span>
        <input spellCheck={false} value={model} onChange={(e) => setModel(e.target.value)} />
      </label>
      {error && <p className="field-note error" role="alert">{error}</p>}
      <div className="provider-actions">
        <button type="submit" className="button primary" disabled={busy}>Save provider</button>
        <button type="button" className="button" onClick={close} disabled={busy}>Cancel</button>
        {harness.ready && <button type="button" className="button danger" onClick={() => void remove()} disabled={busy}>Remove configuration</button>}
      </div>
    </form>
  );
}

/** The button that opens a form for a new endpoint, in its own card while the form is open. */
function AddEndpoint({ first }: { first: boolean }) {
  const auth = useAuth();
  const [open, setOpen] = useState(false);
  if (!auth?.authRequired) return first ? <ProviderPasswordNote /> : null;
  if (!open) return (
    <div className="provider-actions">
      <button type="button" className="button" onClick={() => setOpen(true)}>
        <Icon name="plus" size={14} />
        Add endpoint
      </button>
    </div>
  );
  return (
    <section className="provider">
      <header><h3>New endpoint</h3></header>
      <EndpointForm onDone={() => setOpen(false)} />
    </section>
  );
}

/**
 * Adds an endpoint, or edits `harness` when it is given. Removing an endpoint moves the Skishes
 * that use it to the default provider, so the confirmation names them first.
 */
function EndpointForm({ harness, onDone }: { harness?: HarnessInfo; onDone: () => void }) {
  const configuration = harness?.configuration;
  const agents = useStore((s) => s.agents);
  const [name, setName] = useState(configuration?.name ?? "");
  const [baseUrl, setBaseUrl] = useState(configuration?.baseUrl ?? "");
  const [apiKey, setApiKey] = useState("");
  const [model, setModel] = useState(configuration?.model ?? "");
  const [tools, setTools] = useState(configuration?.tools ?? false);
  const [contextWindow, setContextWindow] = useState(configuration?.contextWindow?.toString() ?? "");
  const [parameters, setParameters] = useState(configuration?.parameters ? JSON.stringify(configuration.parameters, null, 2) : "");
  // Saved advanced settings show at once, so nobody misses that they change the answers.
  const [advanced] = useState(Boolean(contextWindow || parameters));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(undefined);
    try {
      const input = {
        name, baseUrl, model, tools, ...(apiKey ? { apiKey } : {}),
        contextWindow: readContextWindow(contextWindow), parameters: readParameters(parameters),
      };
      if (harness) await api.configureModelProvider(harness.id, input);
      else await api.addModelEndpoint(input);
      await loadHarnesses();
      onDone();
    } catch (failure) {
      setError(errorMessage(failure, "Skishes could not save the endpoint."));
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    if (!harness) return;
    const users = agents.filter((agent) => agent.harness === harness.id).map((agent) => agent.name);
    const ok = await confirmAction({
      title: `Remove ${harness.label}?`,
      body: users.length
        ? `${listNames(users)} ${users.length === 1 ? "uses this endpoint. Skishes moves it, with its" : "use this endpoint. Skishes moves them, with their"} conversations and scheduled tasks, to the default provider and its default model.`
        : "Conversations and scheduled tasks that use this endpoint move to the default provider and its default model.",
      confirmLabel: "Remove endpoint",
      danger: true,
    });
    if (!ok) return;
    setBusy(true);
    setError(undefined);
    try {
      await api.removeModelEndpoint(harness.id);
      await loadHarnesses();
      onDone();
    } catch (failure) {
      setError(errorMessage(failure, "Skishes could not remove the endpoint."));
      setBusy(false);
    }
  };

  return (
    <form className="fields" onSubmit={submit}>
      <label className="field">
        <span>Name</span>
        <input required maxLength={60} placeholder="Workstation" value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      <label className="field">
        <span>Base URL</span>
        <input required type="url" spellCheck={false} placeholder="http://127.0.0.1:11434/v1" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} />
      </label>
      <label className="field">
        <span>API key (optional)</span>
        <input
          type="password" autoComplete="off" spellCheck={false}
          placeholder={configuration?.hasKey ? "Key saved" : undefined} value={apiKey}
          onChange={(e) => setApiKey(e.target.value)}
        />
      </label>
      <label className="field">
        <span>Default model ID (optional)</span>
        <input spellCheck={false} value={model} onChange={(e) => setModel(e.target.value)} />
      </label>
      <Switch label="Supports tool calls" on={tools} onChange={setTools}>
        <strong>Supports tool calls</strong>
        <span className="field-note">Turn this on when the server&apos;s models accept tools. Without it, Skishes only chats.</span>
      </Switch>
      <details className="access endpoint-advanced" open={advanced}>
        <summary>Advanced</summary>
        <div className="fields">
          <label className="field">
            <span>Context window in tokens (optional)</span>
            <input inputMode="numeric" autoComplete="off" placeholder="32768" value={contextWindow} onChange={(e) => setContextWindow(e.target.value)} />
            <span className="field-note">
              How much the server&apos;s models can hold. Skishes uses it to decide when to summarize a long
              conversation. Leave it empty to use the size that the server reports.
            </span>
          </label>
          <label className="field">
            <span>Extra request parameters (optional)</span>
            <textarea
              rows={5} spellCheck={false} autoCapitalize="off" autoComplete="off"
              placeholder={'{\n  "temperature": 0.6,\n  "top_p": 0.95\n}'}
              value={parameters} onChange={(e) => setParameters(e.target.value)}
            />
            <span className="field-note">
              A JSON object that Skishes adds to every request to this endpoint. The server decides which
              parameters it accepts.
            </span>
          </label>
        </div>
      </details>
      {error && <p className="field-note error" role="alert">{error}</p>}
      <div className="provider-actions">
        <button type="submit" className="button primary" disabled={busy}>{harness ? "Save" : "Add endpoint"}</button>
        <button type="button" className="button" onClick={onDone} disabled={busy}>Cancel</button>
        {harness && <button type="button" className="button danger" onClick={() => void remove()} disabled={busy}>Remove</button>}
      </div>
    </form>
  );
}

/** Reads "32768" or "32,768". Empty is null, which goes back to the size that the server reports. */
function readContextWindow(text: string): number | null {
  const digits = text.replace(/[\s,]/g, "");
  if (!digits) return null;
  if (!/^\d+$/.test(digits)) throw new Error("Enter the context window as a number of tokens, such as 32768.");
  return Number(digits);
}

/** Reads the extra request parameters. The host checks which fields they may set. */
function readParameters(text: string): Record<string, unknown> | null {
  if (!text.trim()) return null;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error("The extra request parameters are not valid JSON. Check the quotes and commas.");
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error('Extra request parameters must be a JSON object, such as {"temperature": 0.6}.');
  }
  return value as Record<string, unknown>;
}

/** "Ada", "Ada and Bo", or "Ada, Bo, and Cy". */
function listNames(names: string[]): string {
  if (names.length < 3) return names.join(" and ");
  return `${names.slice(0, -1).join(", ")}, and ${names.at(-1)}`;
}

// Google

/** Which Skishes use a Google service. Each Skish turns it on or off under Tools in its own settings. */
function GoogleServiceUsers({ agents, service }: { agents: AgentSummary[]; service: string }) {
  return (
    <p className="field-note integration-users">
      {agents.length === 0 ? `No Skish uses ${service} yet.` : <>Used by{" "}
        {agents.map((agent, index) => (
          <span key={agent.id}>
            {index > 0 && ", "}
            <button type="button" className="link" onClick={() => openAgentSettings(agent.id)}>{agent.name}</button>
          </span>
        ))}.</>}
      {" "}Turn it on or off under Tools in a Skish&apos;s settings.
    </p>
  );
}

/** Settings → Google: one Google connection for the person, for Gmail, Google Calendar, or both. */
function GooglePane() {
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
      if (!(await copyText(google.redirectUri))) return;
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // The browser refused, and the text stays on screen to select.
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
                    <GoogleServiceUsers agents={agents.filter((agent) => tools.some((tool) => agent.tools[tool.id]))} service={service.name} />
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
            <Field
              label="Google OAuth Client ID"
              type="text"
              value={clientId}
              placeholder="Paste your Google OAuth Client ID"
              autoComplete="off"
              spellCheck={false}
              disabled={busy}
              onChange={(event) => setClientId(event.target.value)}
            />
            <Field
              label="Google OAuth Client Secret"
              type="password"
              value={clientSecret}
              placeholder="Paste your Google OAuth Client Secret"
              autoComplete="off"
              spellCheck={false}
              disabled={busy}
              onChange={(event) => setClientSecret(event.target.value)}
            />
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
      <p className="field-note">You can also ask a Skish in chat to guide you through Google setup.</p>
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
      {!adding && (
        <SectionActions>
          <button type="button" className="button" onClick={() => setAdding(true)}>
            <Icon name="plus" size={14} />
            Add secret
          </button>
        </SectionActions>
      )}

      {adding && (
        <form className="secret-add-form" onSubmit={(event) => void submit(event)}>
          <Field
            label="Key"
            type="text"
            value={key}
            placeholder="e.g. gmail.client_secret"
            autoComplete="off"
            spellCheck={false}
            autoFocus
            disabled={busy}
            onChange={(event) => setKey(event.target.value)}
          />
          <Field
            label="Label (optional)"
            type="text"
            value={label}
            placeholder="e.g. Gmail OAuth Client Secret"
            autoComplete="off"
            disabled={busy}
            onChange={(event) => setLabel(event.target.value)}
          />
          <Field
            label="Secret value"
            type="password"
            value={value}
            placeholder="Paste value"
            autoComplete="off"
            spellCheck={false}
            disabled={busy}
            onChange={(event) => setValue(event.target.value)}
          />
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
        <EmptyState size="inline">
          No secrets saved yet. Skishes can request credentials privately in chat, or you can add them here.
        </EmptyState>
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
                  <span>Updated {formatDate(item.updatedAt)}</span>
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
      <p className="field-note">
        Skishes keeps secrets in <code>~/.skishes/secrets.json</code>. An integration that you set up once can work with any
        of your Skishes.
      </p>
    </div>
  );
}

function LabsPane() {
  const contextStats = useStore((s) => s.preferences.contextStats);
  const localVoice = useStore((s) => s.preferences.localVoice);
  return (
    <div className="appearance-pane labs-pane">
      <div className="lab-settings">
        <Switch
          label="Local voice calls"
          on={localVoice}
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
        onChange={(on) => void updatePreferences({ contextStats: on })}
      >
        <strong>Chat context stats</strong>
        <span className="field-note">
          Show a Context button below the message box. Open it to see token use, cache hits, and the size of the request.
        </span>
      </Switch>
      <ConfettiLab />
    </div>
  );
}

/** Settings for local voice calls. Labs shows this section once a person turns calls on. */
function VoicePane({ isOwner }: { isOwner: boolean }) {
  const voiceInterruption = useStore((s) => s.preferences.voiceInterruption);
  const voiceProgress = useStore((s) => s.preferences.voiceProgress);
  return (
    <div className="appearance-pane labs-pane">
      {isOwner ? (
        <p className="field-note">
          Calls use speech that runs on this host. Set it up in{" "}
          <button type="button" className="link" onClick={() => openSettings({ section: "hostFeatures" })}>Host features</button>.
        </p>
      ) : (
        <SpeechStatus />
      )}
      <p className="field-note">Each Skish has its own voice. Choose it under Voice in the Skish&apos;s settings.</p>

      <h4 className="settings-group-heading">During a call</h4>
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

/** The speech setup of this host, kept current while an engine installs. */
function useSpeechSetup() {
  const [setup, setSetup] = useState<SpeechSetup | null>(null);
  const [error, setError] = useState("");
  const installing = !!setup && Object.values(setup.engines).some((engine) => engine.setup?.state === "installing");
  const settled = setup !== null && !installing;

  useEffect(() => {
    if (settled) return;
    let disposed = false;
    const check = async () => {
      try {
        const status = await api.speechSetup();
        if (disposed) return;
        setError("");
        setSetup(status);
      } catch (cause) {
        if (!disposed) setError(errorMessage(cause, "Could not check speech setup."));
      }
    };
    void check();
    const poll = setInterval(() => void check(), 1500);
    return () => { disposed = true; clearInterval(poll); };
  }, [settled]);

  return { setup, setSetup, installing, error, setError };
}

/** What a member sees: whether calls can work on this host. */
function SpeechStatus() {
  const { setup, error } = useSpeechSetup();
  if (!setup && !error) return <Loading>Checking speech setup…</Loading>;
  const ready = setup && !setup.unavailable && (setup.external || Object.values(setup.engines).some((engine) => engine.device));
  return (
    <p className="field-note" role={error ? "alert" : "status"}>
      {error || (ready ? "Local speech is ready." : "Ask the host owner to set up local speech in Settings → Host features.")}
    </p>
  );
}

const ENGINE_NOTES: Record<SpeechEngine, string> = {
  pocket: "21 English voices. Runs on any host and downloads about 3 GB.",
  caramel: "The most natural voices: one female and one male, each in five tones, in English. Downloads about 4 GB on a Mac, "
    + "or 7 GB on Linux, and uses up to 5 GB of GPU memory during calls. Made by Cloudy (cloudy.so).",
};
const DEVICE_NAMES: Record<SpeechDevice, string> = { cpu: "CPU", metal: "Apple GPU", cuda: "NVIDIA GPU (CUDA)" };

function LocalSpeechSetup() {
  const { setup, setSetup, installing, error, setError } = useSpeechSetup();
  const [busy, setBusy] = useState(false);

  async function change(request: () => Promise<SpeechSetup>) {
    setError("");
    setBusy(true);
    try {
      setSetup(await request());
    } catch (cause) {
      setError(errorMessage(cause, "Could not change speech setup."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="lab-settings">
      {error && <p className="field-note" role="alert">{error}</p>}
      {!setup && !error && <Loading>Checking speech setup…</Loading>}
      {setup?.unavailable && <p className="field-note" role="alert">{setup.unavailable}</p>}
      {setup?.external && !setup.unavailable && (
        <p className="field-note" role="status">Local speech is ready. The host owner runs it outside Skishes.</p>
      )}
      {setup && !setup.external && (Object.keys(SPEECH_ENGINES) as SpeechEngine[]).map((engine) => (
        <SpeechEngineCard
          key={engine}
          engine={engine}
          setup={setup.engines[engine]}
          canInstall={!setup.unavailable}
          disabled={busy || installing}
          change={change}
        />
      ))}
    </div>
  );
}

function SpeechEngineCard({ engine, setup: { device, devices, onDisk, setup }, canInstall, disabled, change }: {
  engine: SpeechEngine;
  setup: SpeechEngineSetup;
  canInstall: boolean;
  disabled: boolean;
  change: (request: () => Promise<SpeechSetup>) => Promise<void>;
}) {
  const [choice, setChoice] = useState<SpeechDevice | null>(null);
  const [removing, setRemoving] = useState(false);
  const name = SPEECH_ENGINES[engine];
  const target = choice ?? setup?.device ?? device ?? devices[0];
  const retry = setup?.state === "failed" && setup.device === target;

  async function uninstall() {
    const ok = await confirmAction({
      title: `Uninstall ${name}?`,
      body: `This deletes ${name} from this host and ends any call that uses it. `
        + "Skishes that use its voices switch to another installed voice. You can install it again later.",
      confirmLabel: "Uninstall",
      danger: true,
    });
    if (!ok) return;
    setRemoving(true);
    await change(() => api.uninstallSpeech(engine));
    setRemoving(false);
  }

  let status = "";
  if (removing) status = "Uninstalling…";
  else if (setup?.state === "installing") {
    status = setup.step === "download" ? "Downloading the models and Python packages…" : "Checking transcription and playback…";
  } else if (setup?.state === "failed") status = setup.reason;
  else if (device) status = `Ready. Playback uses the ${DEVICE_NAMES[device]}.`;
  else if (!devices.length) status = "This host cannot run it. It needs a Mac with Apple Silicon, or Linux on x86-64 with an NVIDIA GPU.";
  else if (onDisk) status = "Setup did not finish. Run setup again to use it.";

  return (
    <section className="speech-engine" aria-label={name}>
      <strong>{name}</strong>
      <p className="field-note">{ENGINE_NOTES[engine]}</p>
      {status && <p className="field-note" role={setup?.state === "failed" ? "alert" : "status"}>{status}</p>}
      {devices.length > 1 && (
        <label className="field">
          <span>Playback device</span>
          <select value={target} disabled={disabled || !canInstall} onChange={(event) => setChoice(event.target.value as SpeechDevice)}>
            {devices.map((id) => <option key={id} value={id}>{DEVICE_NAMES[id]}</option>)}
          </select>
        </label>
      )}
      <div className="provider-actions">
        {canInstall && target && (target !== device || retry) && setup?.state !== "installing" && (
          <button type="button" className="button" disabled={disabled} onClick={() => void change(() => api.installSpeech(engine, target))}>
            {retry ? "Retry setup" : device ? `Use ${DEVICE_NAMES[target]}` : onDisk ? "Run setup again" : "Install"}
          </button>
        )}
        {onDisk && setup?.state !== "installing" && (
          <button type="button" className="button danger" disabled={disabled} onClick={() => void uninstall()}>Uninstall</button>
        )}
      </div>
    </section>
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
  { id: "allo", label: "Allo", hint: "Sans-serif · Rounded" },
  { id: "katagami-text", label: "Katagami Text", hint: "Sans-serif · Low x-height" },
  { id: "paper-mono", label: "Paper Mono", hint: "Monospace · Quiet" },
  { id: "serif", label: "System serif", hint: "Serif · Classic" },
];

// Host

/** Settings → Access: which Skishes may run commands on the host, and the host's MCP switches. */
function AccessPane() {
  return (
    <>
      <HostAccessPane />
      <div className="integrations-pane">
        <McpHostSettings />
      </div>
    </>
  );
}

/** Settings → Host features: what the host owner installs for everyone, such as Skish computers and local speech. */
function HostFeaturesPane() {
  return (
    <div className="appearance-pane labs-pane">
      <h4 className="settings-group-heading">Skish computers</h4>
      <ComputersLabSettings />
      <h4 className="settings-group-heading">Local speech</h4>
      <p className="field-note">Voice calls use it. Each person turns calls on in Settings → Labs.</p>
      <LocalSpeechSetup />
    </div>
  );
}

function AppearancePane() {
  const setting = useStore((s) => s.preferences.theme);
  const palette = useStore((s) => s.preferences.palette);
  const avatarAccent = useStore((s) => s.preferences.avatarAccent);
  const accentCursor = useStore((s) => s.preferences.accentCursor);
  const font = useStore((s) => s.preferences.font);
  const sidebarThreads = useStore((s) => s.preferences.sidebarThreads);
  const siteIcons = useStore((s) => s.preferences.siteIcons);
  const avatarSleep = useStore((s) => s.preferences.avatarSleep);
  const sample = useStore((s) => s.agents.find((a) => a.id === s.view.agentId)?.name ?? "Skishes");

  return (
    <div className="appearance-pane">
      <h4 className="settings-group-heading">Theme</h4>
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

      <h4 className="settings-group-heading">Color</h4>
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
        {avatarAccent
          ? "Colors the app icon. Buttons and other highlights match the open Skish, unless you turn that off below."
          : "Colors the app icon, buttons, and other highlights."}{" "}
        Avatars can use the same colors as glows.
      </p>
      <Switch
        label="Match the Skish's avatar"
        on={avatarAccent}
        onChange={(on) => void updatePreferences({ avatarAccent: on })}
      >
        <strong>Match the Skish's avatar</strong>
        <span className="field-note">
          Buttons and other highlights take the color of the open Skish's avatar. The color above still colors the app
          icon, and it colors highlights when no Skish is open or the avatar is a picture.
        </span>
      </Switch>
      <Switch
        label="Color the cursor in the message box"
        on={accentCursor}
        onChange={(on) => void updatePreferences({ accentCursor: on })}
      >
        <strong>Color the cursor in the message box</strong>
        <span className="field-note">
          The cursor takes the same color as buttons and other highlights. When this is off, it has the color of the text.
        </span>
      </Switch>

      <h4 className="settings-group-heading">Font</h4>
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

      <h4 className="settings-group-heading">Avatars</h4>
      <AvatarGazeSetting />
      <Switch
        label="Sleep when unused"
        on={avatarSleep}
        onChange={(on) => void updatePreferences({ avatarSleep: on })}
      >
        <strong>Sleep when unused</strong>
        <span className="field-note">
          A Skish's avatar closes its eyes and dims after a day without activity. It's only a look: the Skish works the
          same either way.
        </span>
      </Switch>

      <h4 className="settings-group-heading">Sidebar</h4>
      <Switch
        label="Show open threads in the sidebar"
        on={sidebarThreads}
        onChange={(on) => void updatePreferences({ sidebarThreads: on })}
      >
        <strong>Show open threads in the sidebar</strong>
        <span className="field-note">
          Lists the current Skish's open threads under it. The Threads tab at the top of each Skish always lists them.
        </span>
      </Switch>

      <h4 className="settings-group-heading">Links</h4>
      <Switch
        label="Show website icons on links"
        on={siteIcons}
        onChange={(on) => void updatePreferences({ siteIcons: on })}
      >
        <strong>Show website icons on links</strong>
        <span className="field-note">
          Puts each website's icon in front of links to it. Your Skishes host asks the website for its icon and keeps a
          copy, so the website can see the host's network address, but not when you read a message.
          Links in a private Skish's chat show no icons.
        </span>
      </Switch>

      <p className="field-note">
        Theme, color, font, avatar, sidebar, and link choices are saved on your Skishes host and sync across your browsers and devices.
      </p>

      <h4 className="settings-group-heading">Plan usage</h4>
      <UsageViewSetting />

      <h4 className="settings-group-heading">Installed app</h4>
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
    <div className="connection-switch top-padding-setting">
      <div className="connection-switch-text">
        <strong>Extra top padding</strong>
        <span className="field-note">
          Moves the top bar down when Skishes runs from the Home Screen. Recent iOS versions blur a band
          below the status bar, so raise this until the top bar is sharp. It is saved on this device
          only and has no effect in a browser tab.
        </span>
      </div>
      <div className="top-padding-control">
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
      </div>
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

/** The host owner types a new password for another person, for example one who forgot theirs. */
function PersonPasswordForm({
  personId,
  personName,
  onCancel,
  onSaved,
}: {
  personId: string;
  personName: string;
  onCancel: () => void;
  onSaved: () => void;
}) {
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    if (password.length < 8) {
      setError("Choose a password that is at least 8 characters long.");
      return;
    }
    if (password !== confirm) {
      setError("The two passwords do not match.");
      return;
    }
    setBusy(true);
    setError(null);
    const message = await setPasswordForPerson(personId, password);
    setBusy(false);
    if (message) setError(message);
    else onSaved();
  };

  return (
    <form className="person-password-form" onSubmit={(e) => void submit(e)}>
      <div className="person-password-fields">
        <Field
          label={`New password for ${personName}`}
          type="password"
          autoComplete="new-password"
          value={password}
          minLength={8}
          maxLength={256}
          disabled={busy}
          autoFocus
          required
          onChange={(e) => setPassword(e.target.value)}
        />
        <Field
          label="Confirm new password"
          type="password"
          autoComplete="new-password"
          value={confirm}
          minLength={8}
          maxLength={256}
          disabled={busy}
          required
          onChange={(e) => setConfirm(e.target.value)}
        />
      </div>
      <p className="field-note">
        Saving signs {personName} out on every device and cancels any invite or reset link that has not been used.
        Tell them the new password yourself.
      </p>
      {error && <p className="field-note error" role="alert">{error}</p>}
      <div className="proposal-actions">
        <button type="button" className="button" disabled={busy} onClick={onCancel}>
          Cancel
        </button>
        <button type="submit" className="button primary" disabled={busy || !password || !confirm}>
          Save password
        </button>
      </div>
    </form>
  );
}

function PeoplePane() {
  const auth = useAuth();
  const people = usePeople();
  const [name, setName] = useState("");
  const [username, setUsername] = useState("");
  const [busy, setBusy] = useState(false);
  const [mcpFailure, setMcpFailure] = useState<{ personId: string; message: string } | null>(null);
  const [latestInvite, setLatestInvite] = useState<{
    personId: string;
    name: string;
    username: string;
    url: string;
    kind: "invite" | "reset";
  } | null>(null);
  const [copied, setCopied] = useState(false);
  const [passwordFor, setPasswordFor] = useState<string | null>(null);
  const [passwordSaved, setPasswordSaved] = useState<string | null>(null);

  useEffect(() => {
    void loadPeople();
  }, []);

  const ownerHasPassword = auth?.ownerHasPassword ?? false;

  const copyLink = async (url: string) => {
    try {
      if (!(await copyText(url))) return;
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // The browser refused, and the text stays on screen to select.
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
        setPasswordSaved(null);
        setLatestInvite({
          personId: created.person.id,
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
      setPasswordSaved(null);
      setLatestInvite({
        personId,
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
      {!ownerHasPassword && (
        <div className="notice warn people-notice">
          <Icon name="alert" size={16} />
          <span>
            Set your own password before adding another household member so your account stays protected.{" "}
            <button type="button" className="link" onClick={() => openYou()}>
              Open your profile
            </button>
          </span>
        </div>
      )}

      {passwordSaved && (
        <div className="notice account-ok people-notice" role="status">
          <Icon name="check" size={16} />
          <span>
            Password saved. {passwordSaved} is signed out on every device and now signs in with the new password.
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
            <Field
              label="Display name"
              type="text"
              value={name}
              placeholder="For example, Alex"
              maxLength={60}
              disabled={busy}
              onChange={(e) => setName(e.target.value)}
              required
            />
            <Field
              label="Username"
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
                    aria-expanded={passwordFor === person.id}
                    disabled={busy}
                    onClick={() => {
                      setPasswordSaved(null);
                      setPasswordFor(passwordFor === person.id ? null : person.id);
                    }}
                  >
                    Set password
                  </button>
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
            {passwordFor === person.id && (
              <PersonPasswordForm
                personId={person.id}
                personName={person.name}
                onCancel={() => setPasswordFor(null)}
                onSaved={() => {
                  setPasswordFor(null);
                  setPasswordSaved(person.name);
                  // Saving cancels the person's unused links, so the link shown above no longer works.
                  if (latestInvite?.personId === person.id) setLatestInvite(null);
                }}
              />
            )}
          </div>
        ))}
      </div>
      <p className="field-note">
        Each person gets their own Skishes, conversations, scheduled tasks, memory, secrets, and Gmail connection
        while sharing the host&apos;s AI providers. Only the host owner&apos;s Skishes may allow harness apps.
      </p>
    </div>
  );
}
