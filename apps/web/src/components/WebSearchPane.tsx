import { WEB_PROVIDER_LABELS, type LocalSearchAction, type WebProviderId, type WebProviderInfo, type WebSearchSettings } from "@skishes/protocol";
import { useEffect, useState, type FormEvent } from "react";
import { confirmAction } from "../confirm.ts";
import { errorMessage } from "../errors.ts";
import { api, useAuth } from "../store.ts";
import { Loading } from "./EmptyState.tsx";
import { ProviderPasswordNote } from "./ProviderPasswordNote.tsx";
import { Icon } from "./Icon.tsx";

const KEY_PAGES: Record<Exclude<WebProviderId, "local">, string> = {
  exa: "https://dashboard.exa.ai/api-keys",
  firecrawl: "https://www.firecrawl.dev/app/api-keys",
};

/** Settings → Web search: the services that search the web and read pages for every Skish. */
export function WebSearchPane() {
  const auth = useAuth();
  const [settings, setSettings] = useState<WebSearchSettings>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    api.webSearch().then(setSettings, (failure) => setError(errorMessage(failure, "Skishes could not load the web search settings.")));
  }, []);

  const changing = settings?.local.state === "downloading" || settings?.local.state === "starting";
  useEffect(() => {
    if (!changing) return;
    // A missed check is fine, because the next one follows.
    const poll = setInterval(() => void api.webSearch().then(setSettings, () => {}), 1500);
    return () => clearInterval(poll);
  }, [changing]);

  if (!settings) return error ? <p className="field-note error" role="alert">{error}</p> : <Loading />;

  const canEdit = Boolean(auth?.authRequired);
  const save = async (request: Promise<WebSearchSettings>, problem: string) => {
    setError(undefined);
    try {
      setSettings(await request);
    } catch (failure) {
      setError(errorMessage(failure, problem));
    }
  };

  return (
    <div className="providers-pane">
      {!canEdit && <ProviderPasswordNote />}
      {settings.providers.map((provider) => provider.id === "local"
        ? <LocalCard key="local" provider={provider} settings={settings} canEdit={canEdit} onSaved={setSettings} />
        : <WebProviderCard key={provider.id} provider={{ ...provider, id: provider.id }} canEdit={canEdit} onSaved={setSettings} />)}
      {settings.providers.filter((provider) => provider.ready).length > 1 && (
        <WebSearchOrder
          settings={settings} canEdit={canEdit}
          onChange={(order) => void save(api.setWebSearchOrder(order), "Skishes could not save the order.")}
          onCombine={(on) => void save(api.setCombineNews(on), "Skishes could not save the choice.")}
        />
      )}
      <BlockedSites settings={settings} canEdit={canEdit} onSaved={setSettings} />
      {error && <p className="field-note error" role="alert">{error}</p>}
    </div>
  );
}

/** The providers in the order that Skishes asks them. Skishes never contacts one that is off. */
function WebSearchOrder({ settings, canEdit, onChange, onCombine }: {
  settings: WebSearchSettings;
  canEdit: boolean;
  onChange: (order: WebProviderId[]) => void;
  onCombine: (on: boolean) => void;
}) {
  const { order, combineNews } = settings;
  const off = settings.providers.filter((provider) => provider.ready && !order.includes(provider.id)).map((provider) => provider.id);
  return (
    <section aria-labelledby="web-order-heading">
      <h4 id="web-order-heading" className="settings-group-heading">Ask in this order</h4>
      <ol className="web-order">
        {[...order, ...off].map((id, index) => {
          const on = order.includes(id);
          const label = WEB_PROVIDER_LABELS[id];
          return (
            <li key={id} className={on ? undefined : "off"}>
              <span className="web-order-name">{on ? `${index + 1}. ` : ""}{label}</span>
              {on && index > 0 && (
                <button
                  type="button" className="icon-button" aria-label={`Ask ${label} earlier`} disabled={!canEdit}
                  onClick={() => onChange(order.with(index - 1, id).with(index, order[index - 1]!))}
                >
                  <Icon name="arrow-up" size={16} />
                </button>
              )}
              <button
                type="button" role="switch" aria-checked={on} aria-label={`Use ${label}`} className="task-switch"
                disabled={!canEdit || (on && order.length === 1)}
                onClick={() => onChange(on ? order.filter((other) => other !== id) : [...order, id])}
              >
                <span className={`toggle${on ? " on" : ""}`} aria-hidden="true" />
              </button>
            </li>
          );
        })}
      </ol>
      {order.length > 1 && (
        <>
          <div className="web-order web-combine">
            <span className="web-order-name" id="web-combine-label">Ask all of them for recent news</span>
            <button
              type="button" role="switch" aria-checked={combineNews} aria-labelledby="web-combine-label"
              aria-describedby="web-combine-note" className="task-switch" disabled={!canEdit} onClick={() => onCombine(!combineNews)}
            >
              <span className={`toggle${combineNews ? " on" : ""}`} aria-hidden="true" />
            </button>
          </div>
          <p id="web-combine-note" className="field-note">
            Services find different news. When a Skish searches the past day, week, or month, each service gets the search,
            and Skishes joins the results. Each search counts against the limit of every service.
          </p>
        </>
      )}
    </section>
  );
}

/** SearXNG and the page reader on the Skishes host. */
function LocalCard({ provider, settings, canEdit, onSaved }: {
  provider: WebProviderInfo;
  settings: WebSearchSettings;
  canEdit: boolean;
  onSaved: (settings: WebSearchSettings) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const { local } = settings;
  const changing = local.state === "downloading" || local.state === "starting";
  const status = local.state === "downloading" ? { label: "Downloading", tone: "warn" }
    : local.state === "starting" ? { label: "Starting", tone: "warn" }
      : local.state === "failed" || provider.problem ? { label: "Not working", tone: "bad" }
        : provider.ready ? { label: "Ready", tone: "ok" } : { label: local.installed ? "Off" : "Not set up", tone: "warn" };
  const change = async (action: LocalSearchAction) => {
    setBusy(true);
    setError(undefined);
    try {
      onSaved(await api.changeLocalSearch(action));
    } catch (failure) {
      setError(errorMessage(failure, `Skishes could not ${action} it.`));
    }
    setBusy(false);
  };
  const leave = async (action: "stop" | "remove") => {
    const others = settings.order.filter((id) => id !== "local").map((id) => WEB_PROVIDER_LABELS[id]);
    const ok = await confirmAction({
      title: action === "stop" ? "Stop web search on this computer?" : "Remove web search from this computer?",
      body: `${provider.ready ? `Your Skishes search the web with ${others.join(" and ") || "Exa"} instead. ` : ""}${action === "remove" ? "Skishes deletes SearXNG." : ""}`.trim(),
      confirmLabel: action === "stop" ? "Stop" : "Remove",
      danger: action === "remove",
    });
    if (ok) await change(action);
  };
  return (
    <section className="provider" aria-label="This computer">
      <header>
        <h3>This computer</h3>
        <span className={`status ${status.tone}`} role="status">{status.label}</span>
      </header>
      <p className="field-note">
        Free, with no account. Searches with SearXNG, which takes about 300 MB, and reads pages itself. Search engines and
        websites see this computer's internet address, and some may block it.
      </p>
      {!local.hasBrowser && <p className="field-note">To read pages that need a browser, install Chromium and bubblewrap on the Skishes host.</p>}
      {local.unavailable && <p className="field-note error">{local.unavailable}</p>}
      {local.reason && <p className="field-note error">SearXNG could not start. {local.reason}</p>}
      {provider.problem && !changing && !local.reason && <p className="field-note error">{provider.problem.message}</p>}
      {error && <p className="field-note error" role="alert">{error}</p>}
      {canEdit && (
        <div className="provider-actions">
          {changing ? <button type="button" className="button" onClick={() => void change("cancel")} disabled={busy}>Cancel</button> : (
            <>
              {(local.state !== "running" || local.updateAvailable) && (
                <button type="button" className="button primary" onClick={() => void change("start")} disabled={busy || local.unavailable !== null}>
                  {!local.installed ? "Install" : local.updateAvailable ? "Update" : "Start"}
                </button>
              )}
              {provider.ready && <button type="button" className="button" onClick={() => void leave("stop")} disabled={busy}>Stop</button>}
              {local.installed && <button type="button" className="button danger" onClick={() => void leave("remove")} disabled={busy}>Remove</button>}
            </>
          )}
        </div>
      )}
    </section>
  );
}

/** The sites that Skishes leaves out of search results: the ones that it ships, and the owner's own. */
function BlockedSites({ settings, canEdit, onSaved }: {
  settings: WebSearchSettings;
  canEdit: boolean;
  onSaved: (settings: WebSearchSettings) => void;
}) {
  const saved = settings.blockedSites.own.join("\n");
  const [text, setText] = useState(saved);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  useEffect(() => setText(saved), [saved]);
  const { shipped, allowed } = settings.blockedSites;
  const allow = async (site: string, on: boolean) => {
    setBusy(true);
    setError(undefined);
    try {
      onSaved(await api.setAllowedSites(on ? [...allowed, site] : allowed.filter((other) => other !== site)));
    } catch (failure) {
      setError(errorMessage(failure, "Skishes could not save the sites."));
    }
    setBusy(false);
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(undefined);
    try {
      onSaved(await api.setBlockedSites(text.split(/[\s,]+/).filter(Boolean)));
    } catch (failure) {
      setError(errorMessage(failure, "Skishes could not save the sites."));
    }
    setBusy(false);
  };
  return (
    <section aria-labelledby="blocked-sites-heading">
      <h4 id="blocked-sites-heading" className="settings-group-heading">Sites to leave out</h4>
      <p className="field-note">
        Skishes leaves these sites and their subdomains out of every search. It already leaves out{" "}
        {shipped.length - allowed.length} sites that write news with AI or copy it from others.
      </p>
      <details className="field-note blocked-sites">
        <summary>Choose which of these sites to leave out</summary>
        {shipped.map((site) => (
          <label key={site}>
            <input
              type="checkbox" checked={!allowed.includes(site)} disabled={!canEdit || busy}
              onChange={(event) => void allow(site, !event.target.checked)}
            />
            {site}
          </label>
        ))}
      </details>
      <form className="fields" onSubmit={(event) => void submit(event)}>
        <label className="field">
          <span>Your own sites, one per line</span>
          <textarea
            rows={4} spellCheck={false} placeholder="example.com" disabled={!canEdit}
            value={text} onChange={(event) => setText(event.target.value)}
          />
        </label>
        {error && <p className="field-note error" role="alert">{error}</p>}
        {canEdit && (
          <div className="provider-actions">
            <button type="submit" className="button" disabled={busy || text === saved}>Save sites</button>
          </div>
        )}
      </form>
    </section>
  );
}

type KeyProvider = WebProviderInfo & { id: Exclude<WebProviderId, "local"> };

function WebProviderCard({ provider, canEdit, onSaved }: {
  provider: KeyProvider;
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
  provider: KeyProvider;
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
      body: selfHosts ? "Your Skishes search the web with the other providers instead." : "Skishes deletes the key and uses Exa's free service, which has a low limit.",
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
