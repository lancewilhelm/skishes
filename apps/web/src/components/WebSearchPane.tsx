import { WEB_PROVIDER_LABELS, type WebProviderId, type WebProviderInfo, type WebSearchSettings } from "@skishes/protocol";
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
        <WebProviderCard key={provider.id} provider={provider} canEdit={canEdit} onSaved={setSettings} />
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

function WebProviderCard({ provider, canEdit, onSaved }: {
  provider: WebProviderInfo;
  canEdit: boolean;
  onSaved: (settings: WebSearchSettings) => void;
}) {
  const [open, setOpen] = useState(false);
  const label = WEB_PROVIDER_LABELS[provider.id];
  const configured = provider.hasKey || provider.baseUrl !== null;
  const status = provider.problem ? { label: "Not working", tone: "bad" }
    : configured ? { label: "Ready", tone: "ok" }
      : provider.ready ? { label: "Free limit", tone: "warn" } : { label: "Not set up", tone: "warn" };
  return (
    <section className="provider">
      <header>
        <div>
          <h3>{label}</h3>
          {provider.baseUrl && <p className="provider-sub">{provider.baseUrl}</p>}
        </div>
        <span className={`status ${status.tone}`}>{status.label}</span>
      </header>
      {provider.problem && (
        <p className="field-note error">
          {provider.problem.message} ({new Date(provider.problem.at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })})
        </p>
      )}
      {open ? (
        <WebProviderForm provider={provider} configured={configured} onSaved={onSaved} onDone={() => setOpen(false)} />
      ) : canEdit && (
        <div className="provider-actions">
          <button type="button" className="button" aria-label={`${configured ? "Edit" : provider.id === "exa" ? "Add key for" : "Set up"} ${label}`} onClick={() => setOpen(true)}>
            {configured ? "Edit" : provider.id === "exa" ? "Add key" : "Set up"}
          </button>
        </div>
      )}
    </section>
  );
}

function WebProviderForm({ provider, configured, onSaved, onDone }: {
  provider: WebProviderInfo;
  configured: boolean;
  onSaved: (settings: WebSearchSettings) => void;
  onDone: () => void;
}) {
  const label = WEB_PROVIDER_LABELS[provider.id];
  const selfHosts = provider.id === "firecrawl";
  const [apiKey, setApiKey] = useState("");
  const [baseUrl, setBaseUrl] = useState(provider.baseUrl ?? "");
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
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void run(() => api.configureWebProvider(provider.id, {
      ...(apiKey ? { apiKey } : {}),
      ...(selfHosts ? { baseUrl } : {}),
    }), `Skishes could not save ${label}.`);
  };
  const remove = async () => {
    const ok = await confirmAction({
      title: `Remove ${label}?`,
      body: selfHosts ? "Your Skishes search the web with Exa instead." : "Skishes deletes the key and uses Exa's free service, which has a low limit.",
      confirmLabel: "Remove",
      danger: true,
    });
    if (ok) await run(() => api.clearWebProvider(provider.id), `Skishes could not remove ${label}.`);
  };

  return (
    <form className="fields" onSubmit={submit}>
      <label className="field">
        <span>{selfHosts ? "API key (optional with your own server)" : "API key"}</span>
        <input
          type="password" autoComplete="off" spellCheck={false}
          required={!provider.hasKey && !(selfHosts && baseUrl.trim())}
          placeholder={provider.hasKey ? "Key saved" : undefined}
          value={apiKey} onChange={(event) => setApiKey(event.target.value)}
        />
      </label>
      <p className="field-note provider-key-link"><a href={KEY_PAGES[provider.id]} target="_blank" rel="noreferrer">Get a key from {label}</a></p>
      {selfHosts && (
        <label className="field">
          <span>Address of your own server (optional)</span>
          <input
            type="url" spellCheck={false} placeholder="http://127.0.0.1:3002"
            value={baseUrl} onChange={(event) => setBaseUrl(event.target.value)}
          />
        </label>
      )}
      {error && <p className="field-note error" role="alert">{error}</p>}
      <div className="provider-actions">
        <button type="submit" className="button primary" disabled={busy}>Save</button>
        <button type="button" className="button" onClick={onDone} disabled={busy}>Cancel</button>
        {configured && <button type="button" className="button danger" onClick={() => void remove()} disabled={busy}>Remove</button>}
      </div>
    </form>
  );
}
