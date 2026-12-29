import { WEB_PROVIDER_LABELS, type LocalFirecrawl, type LocalFirecrawlAction, type WebProviderId, type WebProviderInfo, type WebSearchSettings } from "@skishes/protocol";
import { useEffect, useState, type FormEvent } from "react";
import { confirmAction } from "../confirm.ts";
import { errorMessage } from "../errors.ts";
import { api, useAuth } from "../store.ts";
import { Loading } from "./EmptyState.tsx";
import { ProviderPasswordNote } from "./ProviderPasswordNote.tsx";
import { Segments } from "./Segments.tsx";

const KEY_PAGES: Record<WebProviderId, string> = {
  exa: "https://dashboard.exa.ai/api-keys",
  firecrawl: "https://www.firecrawl.dev/app/api-keys",
};

const ORDERS = [
  { id: "exa,firecrawl", label: "Exa, then Firecrawl" },
  { id: "firecrawl,exa", label: "Firecrawl, then Exa" },
  { id: "firecrawl", label: "Only Firecrawl" },
  { id: "exa", label: "Only Exa" },
] as const;

/** Settings → Web search: the services that search the web and read pages for every Skish. */
export function WebSearchPane() {
  const auth = useAuth();
  const [settings, setSettings] = useState<WebSearchSettings>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    api.webSearch().then(setSettings, (failure) => setError(errorMessage(failure, "Skishes could not load the web search settings.")));
  }, []);

  const local = settings?.localFirecrawl.state;
  const changing = local === "downloading" || local === "starting";
  useEffect(() => {
    if (!changing) return;
    // A missed check is fine, because the next one follows.
    const poll = setInterval(() => void api.webSearch().then(setSettings, () => {}), 1500);
    return () => clearInterval(poll);
  }, [changing]);

  if (!settings) return error ? <p className="field-note error" role="alert">{error}</p> : <Loading />;

  const canEdit = Boolean(auth?.authRequired);
  const choose = async (order: string) => {
    setError(undefined);
    try {
      setSettings(await api.setWebSearchOrder(order.split(",") as WebProviderId[]));
    } catch (failure) {
      setError(errorMessage(failure, "Skishes could not save the order."));
    }
  };

  return (
    <div className="providers-pane">
      {!canEdit && <ProviderPasswordNote />}
      {settings.providers.map((provider) => (
        <WebProviderCard key={provider.id} provider={provider} settings={settings} canEdit={canEdit} onSaved={setSettings} />
      ))}
      {settings.providers.every((provider) => provider.ready) && (
        <section aria-labelledby="web-order-heading">
          <h4 id="web-order-heading" className="settings-group-heading">Search with</h4>
          <Segments
            className="skill-permission-choices"
            label="Search with"
            options={ORDERS}
            value={settings.order.join(",") as (typeof ORDERS)[number]["id"]}
            disabled={!canEdit}
            onChange={(order) => void choose(order)}
          />
        </section>
      )}
      {error && <p className="field-note error" role="alert">{error}</p>}
    </div>
  );
}

function WebProviderCard({ provider, settings, canEdit, onSaved }: {
  provider: WebProviderInfo;
  settings: WebSearchSettings;
  canEdit: boolean;
  onSaved: (settings: WebSearchSettings) => void;
}) {
  const [open, setOpen] = useState(false);
  const label = WEB_PROVIDER_LABELS[provider.id];
  const local = provider.id === "firecrawl" ? settings.localFirecrawl : null;
  const usesLocal = local !== null && settings.usesLocalFirecrawl;
  const configured = provider.hasKey || provider.baseUrl !== null || usesLocal;
  const status = local?.state === "downloading" ? { label: `Downloading ${local.done + 1} of ${local.total}`, tone: "warn" }
    : local?.state === "starting" ? { label: "Starting", tone: "warn" }
      : provider.problem || (usesLocal && local.state !== "running") ? { label: "Not working", tone: "bad" }
        : configured ? { label: "Ready", tone: "ok" }
          : provider.ready ? { label: "Free limit", tone: "warn" } : { label: "Not set up", tone: "warn" };
  const editable = configured || (local !== null && (local.installed || local.state !== "stopped"));
  const Form = provider.id === "firecrawl" ? FirecrawlForm : ExaForm;
  return (
    <section className="provider" aria-label={label}>
      <header>
        <div>
          <h3>{label}</h3>
          {(usesLocal || provider.baseUrl) && <p className="provider-sub">{usesLocal ? "On this computer" : provider.baseUrl}</p>}
        </div>
        <span className={`status ${status.tone}`} role="status">{status.label}</span>
      </header>
      {local?.state === "failed" && <p className="field-note error">Firecrawl could not start on this computer. {local.reason}</p>}
      {provider.problem && (
        <p className="field-note error">
          {provider.problem.message} ({new Date(provider.problem.at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })})
        </p>
      )}
      {open ? (
        <Form provider={provider} settings={settings} configured={configured} onSaved={onSaved} onDone={() => setOpen(false)} />
      ) : canEdit && (
        <div className="provider-actions">
          <button type="button" className="button" aria-label={`${editable ? "Edit" : provider.id === "exa" ? "Add key for" : "Set up"} ${label}`} onClick={() => setOpen(true)}>
            {editable ? "Edit" : provider.id === "exa" ? "Add key" : "Set up"}
          </button>
        </div>
      )}
    </section>
  );
}

interface FormProps {
  provider: WebProviderInfo;
  settings: WebSearchSettings;
  configured: boolean;
  onSaved: (settings: WebSearchSettings) => void;
  onDone: () => void;
}

/** Sends a change, and closes the form when it worked. */
function useChange({ onSaved, onDone }: Pick<FormProps, "onSaved" | "onDone">) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const run = async (request: () => Promise<WebSearchSettings>, problem: string) => {
    setBusy(true);
    setError(undefined);
    try {
      onSaved(await request());
      onDone();
    } catch (failure) {
      setError(errorMessage(failure, problem));
      setBusy(false);
    }
  };
  return { busy, error, run };
}

function ExaForm(props: FormProps) {
  return <KeyForm {...props} own={false} removeNote="Skishes deletes the key and uses Exa's free service, which has a low limit." />;
}

const FIRECRAWL_PLACES = [
  { id: "service", label: "Firecrawl's service" },
  { id: "local", label: "This computer" },
  { id: "server", label: "Another server" },
] as const;

function FirecrawlForm(props: FormProps) {
  const { provider, settings } = props;
  const [place, setPlace] = useState<(typeof FIRECRAWL_PLACES)[number]["id"]>(
    settings.usesLocalFirecrawl || settings.localFirecrawl.state !== "stopped" ? "local"
      : provider.baseUrl ? "server" : provider.hasKey || !settings.localFirecrawl.installed ? "service" : "local",
  );
  return (
    <>
      <Segments className="skill-permission-choices firecrawl-places" label="Where Firecrawl runs" options={FIRECRAWL_PLACES} value={place} onChange={setPlace} />
      {place === "local"
        ? <LocalFirecrawlPanel {...props} local={settings.localFirecrawl} />
        : <KeyForm key={place} {...props} own={place === "server"} removeNote="Your Skishes search the web with Exa instead." />}
    </>
  );
}

function LocalFirecrawlPanel({ provider, settings, local, onSaved, onDone }: FormProps & { local: LocalFirecrawl }) {
  const { busy, error, run } = useChange({ onSaved, onDone });
  const change = (action: LocalFirecrawlAction) =>
    void run(() => api.changeLocalFirecrawl(action), `Skishes could not ${action} Firecrawl.`);
  const instead = provider.baseUrl ? "your other Firecrawl server" : provider.hasKey ? "Firecrawl's service" : "Exa";
  const leave = async (action: "stop" | "remove") => {
    const inUse = settings.usesLocalFirecrawl;
    const ok = await confirmAction({
      title: action === "stop" ? "Stop Firecrawl on this computer?" : "Remove Firecrawl from this computer?",
      body: [
        inUse ? `Your Skishes search the web with ${instead} instead.` : "",
        action === "remove" ? "Skishes deletes the downloaded files, about 3.5 GB." : "",
      ].filter(Boolean).join(" "),
      confirmLabel: action === "stop" ? "Stop" : "Remove",
      danger: action === "remove",
    });
    if (ok) change(action);
  };
  const changing = local.state === "downloading" || local.state === "starting";
  return (
    <div className="fields">
      <p className="field-note">
        Free, with no account. Skishes installs Firecrawl, and SearXNG for its searches. This downloads about 1.3 GB, takes 3.5 GB of disk space, and uses about 1.2 GB of memory while Skishes runs.
        Search engines and websites see this computer's internet address, and some may block it.
      </p>
      {local.unavailable && <p className="field-note error">{local.unavailable}</p>}
      {error && <p className="field-note error" role="alert">{error}</p>}
      <div className="provider-actions">
        {changing
          ? <button type="button" className="button" onClick={() => change("cancel")} disabled={busy}>Cancel {local.state === "downloading" ? "download" : "start"}</button>
          : (
            <>
              {(local.state !== "running" || local.updateAvailable) && (
                <button type="button" className="button primary" onClick={() => change("start")} disabled={busy || local.unavailable !== null}>
                  {!local.installed ? "Install" : local.updateAvailable ? "Update" : "Start"}
                </button>
              )}
              {settings.usesLocalFirecrawl && <button type="button" className="button" onClick={() => void leave("stop")} disabled={busy}>Stop</button>}
            </>
          )}
        <button type="button" className="button" onClick={onDone} disabled={busy}>Close</button>
        {local.installed && !changing && <button type="button" className="button danger" onClick={() => void leave("remove")} disabled={busy}>Remove</button>}
      </div>
    </div>
  );
}

/** A provider's key, and for the owner's own Firecrawl server its address. */
function KeyForm({ provider, settings, configured, own, removeNote, onSaved, onDone }: FormProps & { own: boolean; removeNote: string }) {
  const label = WEB_PROVIDER_LABELS[provider.id];
  const [apiKey, setApiKey] = useState("");
  const [baseUrl, setBaseUrl] = useState(provider.baseUrl ?? "");
  const { busy, error, run } = useChange({ onSaved, onDone });
  // A key belongs to the place that it was saved for.
  const hasKey = provider.hasKey && own === (provider.baseUrl !== null);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void run(() => api.configureWebProvider(provider.id, {
      ...(apiKey ? { apiKey } : {}),
      ...(provider.id === "firecrawl" ? { baseUrl: own ? baseUrl : "" } : {}),
    }), `Skishes could not save ${label}.`);
  };
  const remove = async () => {
    const ok = await confirmAction({ title: `Remove ${label}?`, body: removeNote, confirmLabel: "Remove", danger: true });
    if (ok) await run(() => api.clearWebProvider(provider.id), `Skishes could not remove ${label}.`);
  };

  return (
    <form className="fields" onSubmit={submit}>
      {own && (
        <label className="field">
          <span>Server address</span>
          <input
            type="url" required spellCheck={false} placeholder="http://192.168.1.20:3002"
            value={baseUrl} onChange={(event) => setBaseUrl(event.target.value)}
          />
        </label>
      )}
      <label className="field">
        <span>{own ? "API key (optional)" : "API key"}</span>
        <input
          type="password" autoComplete="off" spellCheck={false} required={!hasKey && !own}
          placeholder={hasKey ? "Key saved" : undefined}
          value={apiKey} onChange={(event) => setApiKey(event.target.value)}
        />
      </label>
      <p className="field-note provider-key-link">
        {own
          ? <>To search, the server also needs SearXNG. See <a href="https://docs.firecrawl.dev/contributing/self-host" target="_blank" rel="noreferrer">Firecrawl's guide</a>.</>
          : <a href={KEY_PAGES[provider.id]} target="_blank" rel="noreferrer">Get a key from {label}</a>}
      </p>
      {error && <p className="field-note error" role="alert">{error}</p>}
      <div className="provider-actions">
        <button type="submit" className="button primary" disabled={busy}>Save</button>
        <button type="button" className="button" onClick={onDone} disabled={busy}>Cancel</button>
        {configured && !(provider.id === "firecrawl" && settings.usesLocalFirecrawl) && <button type="button" className="button danger" onClick={() => void remove()} disabled={busy}>Remove</button>}
      </div>
    </form>
  );
}
