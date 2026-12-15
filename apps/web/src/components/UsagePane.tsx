import {
  USAGE_PERIODS,
  type StorageReport,
  type UsageBilling,
  type UsageConversationKind,
  type UsagePeriod,
  type UsageReport,
  type UsageTotals,
} from "@skishes/protocol";
import { type ReactNode, useCallback, useEffect, useState } from "react";
import { api, closeSettings, openAgent, openAgentPanel, openSettings } from "../store.ts";
import { Icon } from "./Icon.tsx";

type Grouping = "model" | "person" | "agent" | "task";

const GROUPINGS: { id: Grouping; label: string }[] = [
  { id: "model", label: "Provider and model" },
  { id: "person", label: "Person" },
  { id: "agent", label: "Skish" },
  { id: "task", label: "Scheduled task" },
];

const BILLING: Record<UsageBilling, string> = { plan: "Plan", tokens: "API", local: "Local", other: "Other" };

const KINDS: Record<UsageConversationKind, string> = {
  feed: "Feed",
  thread: "Thread",
  scheduled: "Scheduled run",
  agents: "Between Skishes",
  messaging: "Discord or Slack",
};

/** Settings → Usage, which only the host owner sees. */
export function UsagePane() {
  const [period, setPeriod] = useState<UsagePeriod>("7d");
  const [report, setReport] = useState<UsageReport | null>(null);
  const [storage, setStorage] = useState<StorageReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [storageError, setStorageError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [measuring, setMeasuring] = useState(false);

  const load = useCallback(async (next: UsagePeriod) => {
    setLoading(true);
    setError(null);
    try {
      setReport(await api.getUsage(next));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  const measure = useCallback(async (fresh: boolean) => {
    setMeasuring(true);
    setStorageError(null);
    try {
      setStorage(await api.getStorageUsage({ fresh }));
    } catch (err) {
      setStorageError(err instanceof Error ? err.message : String(err));
    } finally {
      setMeasuring(false);
    }
  }, []);

  useEffect(() => void load(period), [period, load]);
  useEffect(() => void measure(false), [measure]);

  return (
    <div className="secrets-pane usage-pane">
      <div className="secrets-head">
        <div className="secrets-intro">
          <h3>Usage</h3>
          <p className="field-note">
            What the household&apos;s Skishes use, what keeps failing, and what fills this host&apos;s disk. Skishes
            counts all of it on this machine.
          </p>
        </div>
        <button type="button" className="button" disabled={loading} onClick={() => void load(period)}>
          <Icon name="refresh" size={14} />
          {loading ? "Loading…" : "Refresh"}
        </button>
      </div>

      <Segments
        label="Period"
        options={Object.entries(USAGE_PERIODS).map(([id, { label }]) => ({ id: id as UsagePeriod, label }))}
        value={period}
        onChange={setPeriod}
      />

      {error && <p className="secret-error" role="alert">{error}</p>}
      {report === null ? (
        !error && <p className="field-note">Loading…</p>
      ) : (
        <>
          <ModelUse report={report} />
          <TopConversations report={report} />
          <Schedules report={report} />
        </>
      )}

      <Storage storage={storage} error={storageError} measuring={measuring} onMeasure={() => void measure(true)} />
    </div>
  );
}

function Segments<T extends string>({ label, options, value, onChange }: {
  label: string;
  options: { id: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <div className="segments usage-segments" role="radiogroup" aria-label={label}>
      {options.map((option) => (
        <button
          key={option.id}
          type="button"
          role="radio"
          aria-checked={value === option.id}
          className={value === option.id ? "selected" : ""}
          onClick={() => onChange(option.id)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

function Section({ title, note, children }: { title: string; note?: ReactNode; children: ReactNode }) {
  return (
    <section className="usage-section">
      <h4>{title}</h4>
      {note && <p className="field-note">{note}</p>}
      {children}
    </section>
  );
}

// Model use

type Row = UsageTotals & { key: string; name: ReactNode; billing?: UsageBilling };

function ModelUse({ report }: { report: UsageReport }) {
  const [grouping, setGrouping] = useState<Grouping>("model");
  const { totals } = report;
  const rows: Row[] =
    grouping === "model"
      ? report.byModel.map((row) => ({
        ...row,
        key: `${row.harness}/${row.model}`,
        name: <>{row.providerLabel}<span className="muted"> · {row.model ?? "default model"}</span></>,
      }))
      : grouping === "person"
        ? report.byPerson.map((row) => ({ ...row, key: row.personId, name: row.personName }))
        : grouping === "agent"
          ? report.byAgent.map((row) => ({
            ...row,
            key: `${row.personId}/${row.agentId}`,
            name: <>{row.agentName}<span className="muted"> · {row.personName}</span></>,
          }))
          : report.byTask.map((row) => ({
            ...row,
            key: row.taskId,
            name: <>{row.name ?? "A scheduled task"}<span className="muted"> · {row.agentName} · {row.personName}</span></>,
          }));
  const hasPlan = report.byModel.some((row) => row.billing === "plan");
  const hasTokens = report.byModel.some((row) => row.billing === "tokens");
  const showCost = grouping !== "model" && totals.reportedCostUsd !== null;

  return (
    <Section title="Model use">
      <p className="usage-summary">
        <strong>{count(totals.turns)}</strong> answers · <strong>{count(totals.modelRequests)}</strong> model requests ·{" "}
        <strong>{tokens(totals.inputTokens)}</strong> input, {tokens(totals.cachedInputTokens)} of it cached ·{" "}
        <strong>{tokens(totals.outputTokens)}</strong> output
        {totals.failedTurns > 0 && <> · <span className="usage-failed">{count(totals.failedTurns)} failed</span></>}
      </p>
      <Segments label="Group by" options={GROUPINGS} value={grouping} onChange={setGrouping} />
      {rows.length === 0 ? (
        <p className="field-note">No answers in this period.</p>
      ) : (
        <div className="usage-table-scroll">
          <table className="usage-table">
            <thead>
              <tr>
                <th scope="col">{GROUPINGS.find((item) => item.id === grouping)!.label}</th>
                <th scope="col">Answers</th>
                <th scope="col">Requests</th>
                <th scope="col">Input</th>
                <th scope="col">Cached</th>
                <th scope="col">Output</th>
                {(grouping === "model" || showCost) && <th scope="col">{grouping === "model" ? "Billing" : "Reported cost"}</th>}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.key}>
                  <th scope="row">{row.name}</th>
                  <td>
                    {count(row.turns)}
                    {row.failedTurns > 0 && <span className="usage-failed"> ({count(row.failedTurns)} failed)</span>}
                  </td>
                  <td>{count(row.modelRequests)}</td>
                  <td>{tokens(row.inputTokens)}</td>
                  <td>{tokens(row.cachedInputTokens)}</td>
                  <td>{tokens(row.outputTokens)}</td>
                  {grouping === "model" && <td>{billingCell(row)}</td>}
                  {showCost && <td>{row.reportedCostUsd === null ? "—" : usd(row.reportedCostUsd)}</td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="field-note">
        Input includes cached input. Requests count only what each provider reported.
        {hasPlan && (
          <>
            {" "}Plans use their allowance, not money. See how much is left in{" "}
            <button type="button" className="link" onClick={() => openSettings({ section: "providers" })}>
              Providers
            </button>
            .
          </>
        )}
        {hasTokens && " Skishes has no price list, so it shows API use in tokens. A cost appears only when the provider reported one."}
      </p>
    </Section>
  );
}

function billingCell(row: Row): ReactNode {
  if (row.billing === "plan") return "Plan allowance";
  if (row.billing === "tokens") return row.reportedCostUsd === null ? "Tokens only" : usd(row.reportedCostUsd);
  return BILLING[row.billing ?? "other"];
}

// Top conversations

function TopConversations({ report }: { report: UsageReport }) {
  const top = report.topConversations;
  const most = Math.max(1, ...top.map((row) => row.inputTokens + row.outputTokens));
  return (
    <Section
      title="Top conversations"
      note="Other people's conversations show the person and the Skish, but not titles or content."
    >
      {top.length === 0 ? (
        <p className="field-note">No conversations in this period.</p>
      ) : (
        <div className="usage-table-scroll">
          <table className="usage-table">
            <thead>
              <tr>
                <th scope="col">Conversation</th>
                <th scope="col">Kind</th>
                <th scope="col">Answers</th>
                <th scope="col" className="usage-bar-cell">Tokens</th>
              </tr>
            </thead>
            <tbody>
              {top.map((row) => {
                const total = row.inputTokens + row.outputTokens;
                return (
                  <tr key={row.threadId}>
                    <th scope="row">
                      {row.own ? (
                        <button
                          type="button"
                          className="link"
                          onClick={() => {
                            closeSettings();
                            openAgent(row.agentId, row.kind === "feed" ? { kind: "feed" } : { kind: "thread", threadId: row.threadId });
                          }}
                        >
                          {row.kind === "feed" ? `${row.agentName}'s feed` : row.title || "Untitled"}
                        </button>
                      ) : (
                        <span className="muted">{row.personName}&apos;s conversation</span>
                      )}
                      <span className="muted"> · {row.agentName}</span>
                    </th>
                    <td>{KINDS[row.kind]}</td>
                    <td>{count(row.turns)}</td>
                    <td className="usage-bar-cell">
                      <Bar share={total / most} label={tokens(total)} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </Section>
  );
}

// Scheduled tasks

function Schedules({ report }: { report: UsageReport }) {
  const rows = report.schedules;
  return (
    <Section
      title="Scheduled tasks"
      note="Runs in this period from each task's history. Errors of other people's tasks stay with them. Failed answers also appear in Logs."
    >
      {rows.length === 0 ? (
        <p className="field-note">No scheduled runs in this period.</p>
      ) : (
        <div className="usage-table-scroll">
          <table className="usage-table">
            <thead>
              <tr>
                <th scope="col">Task</th>
                <th scope="col">Runs</th>
                <th scope="col" title="Finished without a report, including script-only runs">Quiet</th>
                <th scope="col">Reports</th>
                <th scope="col">Failed</th>
                <th scope="col">Tokens</th>
                <th scope="col">Latest failure</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.taskId} className={row.failing ? "failing" : ""}>
                  <th scope="row">
                    {row.own ? (
                      <button
                        type="button"
                        className="link"
                        onClick={() => openAgentPanel({ mode: "edit", agentId: row.agentId, section: "tasks" })}
                      >
                        {row.name}
                      </button>
                    ) : (
                      <span className="muted">{row.personName}&apos;s task</span>
                    )}
                    <span className="muted"> · {row.agentName}</span>
                    {row.failing && <span className="tag usage-failing">Failing</span>}
                    {!row.enabled && <span className="tag">Off</span>}
                  </th>
                  <td>
                    {count(row.runs)}
                    {row.missed > 0 && <span className="muted"> (+{count(row.missed)} missed)</span>}
                  </td>
                  <td>{count(row.quiet + row.complete)}</td>
                  <td>{count(row.reported)}</td>
                  <td className={row.failed > 0 ? "usage-failed" : ""}>{count(row.failed)}</td>
                  <td>{tokens(row.tokens)}</td>
                  <td className="usage-error">
                    {row.lastFailureAt !== null && <time dateTime={new Date(row.lastFailureAt).toISOString()}>{when(row.lastFailureAt)}</time>}
                    {row.lastFailureError && <span title={row.lastFailureError}>{row.lastFailureError}</span>}
                    {row.lastFailureAt === null && !row.lastFailureError && "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Section>
  );
}

// Storage

function Storage({ storage, error, measuring, onMeasure }: {
  storage: StorageReport | null;
  error: string | null;
  measuring: boolean;
  onMeasure: () => void;
}) {
  return (
    <section className="usage-section">
      <div className="usage-section-head">
        <h4>Storage</h4>
        <button type="button" className="button" disabled={measuring} onClick={onMeasure}>
          <Icon name="refresh" size={14} />
          {measuring ? "Measuring…" : "Measure again"}
        </button>
      </div>
      {error && <p className="secret-error" role="alert">{error}</p>}
      {storage === null ? (
        !error && <p className="field-note">Measuring the data folder…</p>
      ) : (
        <>
          <p className="usage-summary">
            <strong>{bytes(storage.totalBytes)}</strong> in the data folder · measured {when(storage.measuredAt)} in{" "}
            {(storage.durationMs / 1000).toFixed(1)} s
          </p>
          {storage.partial && <p className="field-note error">{storage.partial} The sizes are at least this large.</p>}
          <SizeList items={storage.categories.map((item) => ({ ...item, detail: `${count(item.files)} ${item.files === 1 ? "file" : "files"}` }))} total={storage.totalBytes} />
          {storage.tables && (
            <>
              <h5>Inside the database</h5>
              <SizeList items={storage.tables} total={storage.tables.reduce((sum, item) => sum + item.bytes, 0)} />
            </>
          )}
          <p className="field-note">
            {count(storage.threads.total)} conversations, {count(storage.threads.scheduled)} of them scheduled runs. Old
            backups and the trash stay until you delete them by hand.
          </p>
        </>
      )}
    </section>
  );
}

function SizeList({ items, total }: { items: { id: string; label: string; bytes: number; detail?: string }[]; total: number }) {
  return (
    <ul className="usage-sizes">
      {items.map((item) => (
        <li key={item.id}>
          <span className="usage-size-label">
            {item.label}
            {item.detail && <span className="muted"> · {item.detail}</span>}
          </span>
          <Bar share={total > 0 ? item.bytes / total : 0} label={bytes(item.bytes)} />
        </li>
      ))}
    </ul>
  );
}

function Bar({ share, label }: { share: number; label: string }) {
  return (
    <span className="usage-share">
      <span className="usage-share-track" aria-hidden="true">
        <span className="usage-share-fill" style={{ width: `${Math.max(1, Math.round(share * 100))}%` }} />
      </span>
      <span className="usage-share-value">{label}</span>
    </span>
  );
}

const counts = new Intl.NumberFormat();
const compact = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 });

function count(value: number): string {
  return counts.format(value);
}

function tokens(value: number): string {
  return value < 10_000 ? counts.format(value) : compact.format(value);
}

function usd(value: number): string {
  return `$${value < 1 ? value.toFixed(3) : value.toFixed(2)}`;
}

function bytes(value: number): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let size = value;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit += 1;
  }
  return `${unit === 0 ? size : size.toFixed(size < 10 ? 1 : 0)} ${units[unit]}`;
}

function when(time: number): string {
  return new Date(time).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}
