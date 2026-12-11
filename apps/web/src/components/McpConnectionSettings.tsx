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
  useMcpSettings,
  useStore,
} from "../store.ts";
import { Switch } from "./ConnectionsPane.tsx";

export function McpConnectionSettings({ isOwner }: { isOwner: boolean }) {
  const settings = useMcpSettings();
  const loadingError = useStore((state) => state.mcpSettingsError);
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void loadMcpSettings();
  }, []);

  if (!settings) {
    return (
      <section className="provider integration-card">
        <h3>MCP servers</h3>
        {loadingError ? (
          <>
            <p className="field-note error" role="alert">{loadingError}</p>
            <button type="button" className="button" onClick={() => void loadMcpSettings()}>Retry</button>
          </>
        ) : <p className="field-note">Loading MCP settings…</p>}
      </section>
    );
  }

  const canConnect = settings.hostEnabled && settings.personEnabled;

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
      <header>
        <div>
          <h3>MCP servers</h3>
          <p className="provider-sub">Connect services and choose which Skishes may use their tools.</p>
        </div>
      </header>

      {isOwner && (
        <Switch
          label="Enable MCP for this host"
          on={settings.hostEnabled}
          disabled={busy}
          onChange={(enabled) => void change(() => saveMcpHostAccess(enabled))}
        >
          <span>Enable MCP for this host</span>
        </Switch>
      )}

      {!settings.hostEnabled && <p className="field-note">MCP connections are paused for this host.</p>}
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
                <span className="status neutral">
                  {connection.tools.length} {connection.tools.length === 1 ? "tool" : "tools"}
                </span>
              </div>
              <p className="field-note mcp-wrap">{connection.endpoint}</p>
              <div className="integration-actions">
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
        <McpConnectionForm busy={busy} onCancel={() => { setAdding(false); setError(null); }} change={change} />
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

function McpConnectionForm({ busy, change, onCancel }: {
  busy: boolean;
  change: (action: () => Promise<string | null>) => Promise<boolean>;
  onCancel: () => void;
}) {
  const [name, setName] = useState("");
  const [endpoint, setEndpoint] = useState("");
  const [token, setToken] = useState("");

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || !name.trim() || !endpoint.trim()) return;
    const connected = await change(() => connectMcp({
      name: name.trim(),
      endpoint: endpoint.trim(),
      ...(token.trim() ? { token: token.trim() } : {}),
    }));
    if (connected) onCancel();
  }

  return (
    <form className="secret-add-form" onSubmit={(event) => void submit(event)}>
      <label className="secret-field">
        <span className="secret-field-label">Server name</span>
        <input value={name} required disabled={busy} onChange={(event) => setName(event.target.value)} />
      </label>
      <label className="secret-field">
        <span className="secret-field-label">Server URL</span>
        <input
          type="url"
          placeholder="https://example.com/mcp"
          value={endpoint}
          autoCapitalize="none"
          spellCheck={false}
          required
          disabled={busy}
          onChange={(event) => setEndpoint(event.target.value)}
        />
      </label>
      <label className="secret-field">
        <span className="secret-field-label">Access token (optional)</span>
        <input
          type="password"
          autoComplete="off"
          value={token}
          disabled={busy}
          onChange={(event) => setToken(event.target.value)}
        />
      </label>
      <div className="proposal-actions">
        <button type="submit" className="button primary" disabled={busy || !name.trim() || !endpoint.trim()}>
          {busy ? "Connecting…" : "Connect server"}
        </button>
        <button type="button" className="button" disabled={busy} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}
