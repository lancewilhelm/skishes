import type { HostLogEntry, HostLogQuery } from "@skishes/protocol";
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../store.ts";
import { Icon } from "./Icon.tsx";
import { errorMessage } from "../errors.ts";
import { copyText } from "../clipboard.ts";
import { Segments } from "./Segments.tsx";
import { formatDayTime } from "../dates.ts";

type Filter = NonNullable<HostLogQuery["filter"]>;

const FILTERS: { id: Filter; label: string }[] = [
  { id: "problems", label: "Problems" },
  { id: "all", label: "Everything" },
];

const LEVEL_LABELS: Record<HostLogEntry["level"], string> = { error: "Error", warn: "Warning", info: "Info" };

/** Settings → Logs, which only the host owner sees. */
export function LogsPane() {
  const [filter, setFilter] = useState<Filter>("problems");
  const [entries, setEntries] = useState<HostLogEntry[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Only the newest request fills the pane, so a slow answer for the other filter cannot replace it.
  const request = useRef(0);
  const load = useCallback(async (next: Filter) => {
    const current = ++request.current;
    setLoading(true);
    setError(null);
    try {
      const log = await api.getHostLog({ filter: next });
      if (current === request.current) setEntries(log);
    } catch (err) {
      if (current === request.current) setError(errorMessage(err));
    } finally {
      if (current === request.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load(filter);
  }, [filter, load]);

  return (
    <div className="secrets-pane logs-pane">
      <div className="secrets-head">
        <div className="secrets-intro">
          <h3>Logs</h3>
          <p className="field-note">
            Failed answers and other problems on this host, newest first. The log stays on this machine and holds
            errors, not conversations.
          </p>
        </div>
        <button type="button" className="button" disabled={loading} onClick={() => void load(filter)}>
          <Icon name="refresh" size={14} />
          {loading ? "Loading…" : "Refresh"}
        </button>
      </div>

      <Segments className="logs-filter" label="Show" options={FILTERS} value={filter} onChange={setFilter} />

      {error && (
        <p className="field-note error" role="alert">
          {error}
        </p>
      )}

      {entries === null ? (
        !error && <p className="field-note">Loading…</p>
      ) : entries.length === 0 ? (
        <p className="field-note">{filter === "problems" ? "No problems recorded." : "The log is empty."}</p>
      ) : (
        <ol className="log-list">
          {entries.map((entry, index) => (
            <LogEntry key={`${entry.time}-${index}`} entry={entry} />
          ))}
        </ol>
      )}
    </div>
  );
}

function LogEntry({ entry }: { entry: HostLogEntry }) {
  const [copied, setCopied] = useState(false);
  const context = Object.entries(entry.context ?? {});

  const copy = () => {
    copyText(entryText(entry)).then(
      (done) => {
        if (!done) return;
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      },
      () => {},
    );
  };

  return (
    <li className={`log-entry ${entry.level}`}>
      <div className="log-entry-head">
        <span className={`log-level ${entry.level}`}>{LEVEL_LABELS[entry.level]}</span>
        <span className="log-source">{entry.source}</span>
        <time className="log-time" dateTime={new Date(entry.time).toISOString()}>
          {formatDayTime(entry.time, { seconds: true })}
        </time>
        <button type="button" className="icon-button log-copy" onClick={copy} aria-label="Copy this entry" title="Copy">
          <Icon name={copied ? "check" : "copy"} size={14} />
        </button>
      </div>
      <pre className="log-message">{entry.message}</pre>
      {context.length > 0 && (
        <dl className="log-context">
          {context.map(([key, value]) => (
            <div key={key}>
              <dt>{key}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      )}
    </li>
  );
}

function entryText(entry: HostLogEntry): string {
  const head = `${new Date(entry.time).toISOString()} ${entry.level.toUpperCase()} [${entry.source}] ${entry.message}`;
  const context = Object.entries(entry.context ?? {}).map(([key, value]) => `  ${key}: ${value}`);
  return [head, ...context].join("\n");
}
