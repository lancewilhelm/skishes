import type { McpConnectionSummary } from "@skishes/protocol";
import { useEffect, useState, type FormEvent } from "react";
import { confirmAction } from "../confirm.ts";
import {
  connectMcp,
  disconnectMcp,
  loadMcpSettings,
  openSettings,
  refreshMcpConnection,
  saveMcpHostAccess,
  saveMcpHostSettings,
  signInToMcp,
  useMcpSettings,
  useStore,
} from "../store.ts";
import { Switch } from "./Switch.tsx";
import { Segments } from "./Segments.tsx";
import { Loading } from "./EmptyState.tsx";

const SERVER_MODES = [{ id: "url", label: "URL" }, { id: "command", label: "Command" }] as const;

/** Settings → MCP servers: the person's own MCP connections. The host-wide switches are in `McpHostSettings`. */
export function McpConnectionSettings({ isOwner }: { isOwner: boolean }) {
  const settings = useMcpSettings();
  const loadingError = useStore((state) => state.mcpSettingsError);
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [signInLinks, setSignInLinks] = useState<Record<string, string>>({});

  useEffect(() => {
    void loadMcpSettings();
  }, []);

  // A finished sign-in changes the connection list, and its link works only once.
  const connections = settings?.connections;
  useEffect(() => {
    setSignInLinks({});
  }, [connections]);

  if (!settings) {
    return (
      <section className="provider integration-card">
        {loadingError ? (
          <>
            <p className="field-note error" role="alert">{loadingError}</p>
            <button type="button" className="button" onClick={() => void loadMcpSettings()}>Retry</button>
          </>
        ) : <Loading>Loading MCP settings…</Loading>}
      </section>
    );
  }

  const canConnect = !settings.held && settings.hostEnabled && settings.personEnabled;

  async function change(action: () => Promise<string | null>): Promise<boolean> {
    setBusy(true);
    setError(null);
    try {
      const failure = await action();
      setError(failure);
      return failure === null;
    } finally {
      setBusy(false);
    }
  }

  async function signInAgain(connection: McpConnectionSummary) {
    setBusy(true);
    setError(null);
    try {
      const result = await signInToMcp(connection.id);
      setError(result.error);
      if (result.url) setSignInLinks((links) => ({ ...links, [connection.id]: result.url! }));
    } finally {
      setBusy(false);
    }
  }

  async function remove(connection: McpConnectionSummary) {
    const confirmed = await confirmAction({
      title: `Disconnect ${connection.name}?`,
      body: "Skishes removes the saved connection and its tool grants.",
      confirmLabel: "Disconnect",
      danger: true,
    });
    if (confirmed) await change(() => disconnectMcp(connection.id));
  }

  return (
    <section className="provider integration-card">
      {settings.held && (
        <p className="field-note">This is a restored copy, so it contacts no MCP server until the host owner activates it.</p>
      )}
      {!settings.hostEnabled && (
        <p className="field-note">
          MCP connections are paused for this host.{" "}
          {isOwner ? (
            <button type="button" className="link" onClick={() => openSettings({ section: "access" })}>
              Turn MCP on in Access
            </button>
          ) : "Ask the host owner to turn it on."}
        </p>
      )}
      {settings.hostEnabled && !settings.personEnabled && (
        <p className="field-note">
          MCP access is off for your account. {isOwner ? (
            <button type="button" className="link" onClick={() => openSettings({ section: "people" })}>
              Open People settings
            </button>
          ) : "Ask the host owner to enable it."}
        </p>
      )}

      {(error ?? loadingError) && <p className="field-note error" role="alert">{error ?? loadingError}</p>}

      {settings.connections.length > 0 && (
        <div className="integration-services">
          {settings.connections.map((connection) => (
            <div key={connection.id} className="integration-service">
              <div className="integration-service-head">
                <span className="integration-service-name mcp-wrap">{connection.name}</span>
                {connection.signInRequired ? (
                  <span className="status warn">Sign-in needed</span>
                ) : (
                  <span className="status neutral">
                    {connection.tools.length} {connection.tools.length === 1 ? "tool" : "tools"}
                  </span>
                )}
              </div>
              <p className="field-note mcp-wrap">
                {connection.endpoint}
                {connection.auth === "oauth" ? " · Signed in with OAuth" : connection.auth === "bearer" ? " · Bearer token" : ""}
                {connection.headerNames.length > 0 && ` · Headers: ${connection.headerNames.join(", ")}`}
                {connection.transport === "sse" && " · Older SSE transport"}
                {connection.transport === "stdio" && " · Runs as a command"}
                {connection.envNames.length > 0 && ` · Environment: ${connection.envNames.join(", ")}`}
              </p>
              {connection.readableFolders.length > 0 && (
                <p className="field-note mcp-wrap">Can read, but not change: {connection.readableFolders.join(", ")}</p>
              )}
              {connection.errorOutput && (
                <details className="integration-guide">
                  <summary>Error output</summary>
                  <pre className="mcp-error-output">{connection.errorOutput}</pre>
                </details>
              )}
              {signInLinks[connection.id] && (
                <p className="field-note">
                  <a className="link" href={signInLinks[connection.id]} target="_blank" rel="noopener noreferrer">
                    Open the sign-in page for {connection.name}
                  </a>. The link expires in 10 minutes.
                </p>
              )}
              <div className="integration-actions">
                {connection.auth === "oauth" && (
                  <button
                    type="button"
                    className="button proposal-btn"
                    disabled={!canConnect || busy}
                    aria-label={`Sign in to ${connection.name} again`}
                    onClick={() => void signInAgain(connection)}
                  >
                    Sign in again
                  </button>
                )}
                <button
                  type="button"
                  className="button proposal-btn"
                  disabled={!canConnect || busy}
                  aria-label={`Refresh tools for ${connection.name}`}
                  onClick={() => void change(() => refreshMcpConnection(connection.id))}
                >
                  Refresh tools
                </button>
                <button
                  type="button"
                  className="button proposal-btn"
                  disabled={busy}
                  aria-label={`Disconnect ${connection.name}`}
                  onClick={() => void remove(connection)}
                >
                  Disconnect
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {canConnect && (adding ? (
        <McpConnectionForm
          isOwner={isOwner}
          localAllowed={settings.localAllowed}
          commandsAllowed={settings.commandsAllowed}
          busy={busy}
          setBusy={setBusy}
          setError={setError}
          connections={settings.connections}
          onDone={() => { setAdding(false); setError(null); }}
        />
      ) : (
        <div className="integration-actions">
          <button type="button" className="button" disabled={busy} onClick={() => setAdding(true)}>
            Add MCP server
          </button>
        </div>
      ))}
    </section>
  );
}

function McpConnectionForm({ isOwner, localAllowed, commandsAllowed, busy, setBusy, setError, connections, onDone }: {
  isOwner: boolean;
  localAllowed: boolean;
  commandsAllowed: boolean;
  busy: boolean;
  setBusy: (busy: boolean) => void;
  setError: (error: string | null) => void;
  connections: McpConnectionSummary[];
  onDone: () => void;
}) {
  const [mode, setMode] = useState<"url" | "command">("url");
  const [name, setName] = useState("");
  const [endpoint, setEndpoint] = useState("");
  const [token, setToken] = useState("");
  const [showClient, setShowClient] = useState(false);
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [signIn, setSignIn] = useState<{ connectionId: string; url: string } | null>(null);
  const [headers, setHeaders] = useState<Pair[]>([]);
  const [command, setCommand] = useState("");
  const [args, setArgs] = useState("");
  const [folders, setFolders] = useState("");
  const [env, setEnv] = useState<Pair[]>([]);
  const byCommand = commandsAllowed && mode === "command";
  const ready = name.trim() !== "" && (byCommand ? command.trim() !== "" : endpoint.trim() !== "");

  // Skishes saves the connection when the person finishes signing in, in the other tab.
  const signedIn = signIn ? connections.some((connection) => connection.id === signIn.connectionId) : false;
  useEffect(() => {
    if (signedIn) onDone();
  }, [signedIn, onDone]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || !ready) return;
    setBusy(true);
    setError(null);
    const readableFolders = isOwner ? lines(folders) : [];
    try {
      const result = await connectMcp(byCommand ? {
        name: name.trim(),
        endpoint: "",
        command: {
          command: command.trim(),
          args: lines(args),
          env: filled(env),
          ...(readableFolders.length ? { readableFolders } : {}),
        },
      } : {
        name: name.trim(),
        endpoint: endpoint.trim(),
        ...(token.trim() ? { token: token.trim() } : {}),
        ...(filled(headers).length ? { headers: filled(headers) } : {}),
        ...(showClient && clientId.trim() ? { oauthClientId: clientId.trim() } : {}),
        ...(showClient && clientId.trim() && clientSecret.trim() ? { oauthClientSecret: clientSecret.trim() } : {}),
      });
      setError(result.error);
      if (result.signIn) setSignIn(result.signIn);
      else if (!result.error) onDone();
    } finally {
      setBusy(false);
    }
  }

  if (signIn) {
    return (
      <div className="secret-add-form">
        <p className="field-note">
          The link works once and expires in 10 minutes.
        </p>
        <div className="proposal-actions">
          <a className="button primary" href={signIn.url} target="_blank" rel="noopener noreferrer">
            Sign in to {name.trim()}
          </a>
          <button type="button" className="button" onClick={onDone}>
            Cancel
          </button>
        </div>
      </div>
    );
  }

  return (
    <form className="secret-add-form" onSubmit={(event) => void submit(event)}>
      {commandsAllowed && (
        <Segments
          label="How Skishes reaches the server"
          options={SERVER_MODES}
          value={mode}
          disabled={busy}
          onChange={setMode}
        />
      )}
      <label className="secret-field">
        <span className="secret-field-label">Server name</span>
        <input value={name} required disabled={busy} onChange={(event) => setName(event.target.value)} />
      </label>
      {byCommand ? (
        <>
          <label className="secret-field">
            <span className="secret-field-label">Command</span>
            <input
              value={command}
              placeholder="npx"
              autoCapitalize="none"
              autoComplete="off"
              spellCheck={false}
              required
              disabled={busy}
              onChange={(event) => setCommand(event.target.value)}
            />
          </label>
          <label className="secret-field">
            <span className="secret-field-label">Arguments, one per line</span>
            <textarea
              rows={3}
              value={args}
              placeholder={"-y\n@modelcontextprotocol/server-everything"}
              autoCapitalize="none"
              spellCheck={false}
              disabled={busy}
              onChange={(event) => setArgs(event.target.value)}
            />
          </label>
          {isOwner && (
            <>
              <label className="secret-field">
                <span className="secret-field-label">Readable folders (optional, one absolute path per line)</span>
                <textarea
                  rows={2}
                  value={folders}
                  placeholder="~/Documents/notes"
                  aria-describedby="mcp-folders-note"
                  autoCapitalize="none"
                  spellCheck={false}
                  disabled={busy}
                  onChange={(event) => setFolders(event.target.value)}
                />
              </label>
              <p id="mcp-folders-note" className="field-note">The server can read everything in these folders, but not change it.</p>
            </>
          )}
          <PairRows
            pairs={env}
            setPairs={setEnv}
            busy={busy}
            noun="environment variable"
            nameLabel="Variable name"
            valueLabel="Variable value"
            placeholder="API_KEY"
            max={16}
          />
        </>
      ) : (
        <>
          <label className="secret-field">
            <span className="secret-field-label">Server URL</span>
            <input
              type="url"
              placeholder={localAllowed ? "https://example.com/mcp or http://192.168.1.20:8080/mcp" : "https://example.com/mcp"}
              value={endpoint}
              autoCapitalize="none"
              spellCheck={false}
              required
              disabled={busy}
              onChange={(event) => setEndpoint(event.target.value)}
            />
          </label>
          <label className="secret-field">
            <span className="secret-field-label">Access token (leave empty for OAuth)</span>
            <input
              type="password"
              autoComplete="off"
              value={token}
              disabled={busy}
              onChange={(event) => setToken(event.target.value)}
            />
          </label>
          <PairRows
            pairs={headers}
            setPairs={setHeaders}
            busy={busy}
            noun="custom header"
            nameLabel="Header name"
            valueLabel="Header value"
            placeholder="X-API-Key"
            max={8}
          />
          {showClient ? (
            <>
              <label className="secret-field">
                <span className="secret-field-label">OAuth client ID</span>
                <input value={clientId} autoComplete="off" spellCheck={false} disabled={busy} onChange={(event) => setClientId(event.target.value)} />
              </label>
              <label className="secret-field">
                <span className="secret-field-label">OAuth client secret (optional)</span>
                <input
                  type="password"
                  autoComplete="off"
                  value={clientSecret}
                  disabled={busy}
                  onChange={(event) => setClientSecret(event.target.value)}
                />
              </label>
            </>
          ) : (
            <button type="button" className="link" disabled={busy} onClick={() => setShowClient(true)}>
              Use my own OAuth client
            </button>
          )}
        </>
      )}
      <div className="proposal-actions">
        <button type="submit" className="button primary" disabled={busy || !ready}>
          {busy ? "Connecting…" : "Connect server"}
        </button>
        <button type="button" className="button" disabled={busy} onClick={onDone}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function lines(text: string): string[] {
  return text.split("\n").map((line) => line.trim()).filter(Boolean);
}

type Pair = { name: string; value: string };

function filled(pairs: Pair[]): Pair[] {
  return pairs
    .filter((pair) => pair.name.trim() || pair.value.trim())
    .map(({ name, value }) => ({ name: name.trim(), value: value.trim() }));
}

/** Rows of secret name and value pairs, for custom headers and environment variables. */
function PairRows({ pairs, setPairs, busy, noun, nameLabel, valueLabel, placeholder, max }: {
  pairs: Pair[];
  setPairs: (pairs: Pair[]) => void;
  busy: boolean;
  noun: string;
  nameLabel: string;
  valueLabel: string;
  placeholder: string;
  max: number;
}) {
  const edit = (index: number, change: Partial<Pair>) =>
    setPairs(pairs.map((pair, at) => at === index ? { ...pair, ...change } : pair));
  return (
    <>
      {pairs.map((pair, index) => (
        <div key={index} className="mcp-header-row">
          <label className="secret-field">
            <span className="secret-field-label">{nameLabel}</span>
            <input
              value={pair.name}
              placeholder={placeholder}
              autoComplete="off"
              spellCheck={false}
              disabled={busy}
              onChange={(event) => edit(index, { name: event.target.value })}
            />
          </label>
          <label className="secret-field">
            <span className="secret-field-label">{valueLabel}</span>
            <input
              type="password"
              autoComplete="off"
              value={pair.value}
              disabled={busy}
              onChange={(event) => edit(index, { value: event.target.value })}
            />
          </label>
          <button
            type="button"
            className="button proposal-btn"
            aria-label={`Remove ${noun} ${index + 1}`}
            disabled={busy}
            onClick={() => setPairs(pairs.filter((_, at) => at !== index))}
          >
            Remove
          </button>
        </div>
      ))}
      {pairs.length < max && (
        <button type="button" className="link" disabled={busy} onClick={() => setPairs([...pairs, { name: "", value: "" }])}>
          Add {/^[aeiou]/.test(noun) ? "an" : "a"} {noun}
        </button>
      )}
    </>
  );
}

/** Settings → Access: the host owner's MCP switches for the whole host. */
export function McpHostSettings() {
  const settings = useMcpSettings();
  const loadingError = useStore((state) => state.mcpSettingsError);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void loadMcpSettings();
  }, []);

  async function change(action: () => Promise<string | null>): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      setError(await action());
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="provider integration-card">
      <header>
        <div>
          <h3>MCP servers</h3>
        </div>
      </header>
      {!settings ? (
        loadingError ? <p className="field-note error" role="alert">{loadingError}</p> : <Loading>Loading MCP settings…</Loading>
      ) : (
        <>
          <Switch
            label="Enable MCP for this host"
            on={settings.hostEnabled}
            disabled={busy}
            onChange={(enabled) => void change(() => saveMcpHostAccess(enabled))}
          >
            <span>Enable MCP for this host</span>
          </Switch>
          {settings.hostEnabled && (
            <>
              <Switch
                label="Allow local MCP servers"
                on={settings.localAllowed}
                disabled={busy}
                onChange={(allowed) => void change(() => saveMcpHostSettings({ localAllowed: allowed }))}
              >
                <span>Allow local MCP servers</span>
              </Switch>
              <Switch
                label="Allow command MCP servers"
                on={settings.commandsAllowed}
                disabled={busy}
                onChange={(allowed) => void change(() => saveMcpHostSettings({ commandsAllowed: allowed }))}
              >
                <span>Allow command MCP servers</span>
              </Switch>
              <p className="field-note">Runs programs that people choose on this host, in the sandbox.</p>
            </>
          )}
        </>
      )}
      {error && <p className="field-note error" role="alert">{error}</p>}
    </section>
  );
}
