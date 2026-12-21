import type { LastModelRequestStats, MessageStats } from "@skishes/protocol";
import { type ReactNode, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { useNow } from "../hooks.ts";
import { useStore } from "../store.ts";
import { ChatPill } from "./ChatPill.tsx";

type Direction = "up" | "down";

export function ComposerMeta({ direction, threadId, modelPicker, children }: {
  direction: Direction;
  threadId: string | null;
  modelPicker: boolean;
  /** More controls after the model picker, such as the switch for a temporary chat. */
  children?: ReactNode;
}) {
  const enabled = useStore((s) => s.preferences.contextStats);
  if (!enabled && !modelPicker && !children) return null;
  return (
    <div className="composer-meta">
      {modelPicker && <ChatPill direction={direction} />}
      {children}
      {enabled && <ContextPill key={threadId} direction={direction} threadId={threadId} />}
    </div>
  );
}

const number = new Intl.NumberFormat();
const compact = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 });
const percent = new Intl.NumberFormat(undefined, { style: "percent", maximumFractionDigits: 1 });
const CACHE_ACTIVITY_WINDOW_MS = 5 * 60_000;

function ContextPill({ direction, threadId }: { direction: Direction; threadId: string | null }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLElement>(null);
  const panelId = useId();
  const [room, setRoom] = useState<number | null>(null);
  const thread = useStore((s) => s.threads.find((item) => item.id === threadId));
  const latest = useStore((s) => threadId && s.messages[threadId]?.findLast(
    (message) => (message.role === "assistant" && message.status === "complete") || message.card?.kind === "summary",
  ));

  useLayoutEffect(() => {
    if (!open) return;
    const measure = () => {
      const box = root.current?.getBoundingClientRect();
      if (!box) return;
      const viewportHeight = window.visualViewport?.height ?? window.innerHeight;
      setRoom(Math.max(0, (direction === "up" ? box.top : viewportHeight - box.bottom) - 14));
    };
    measure();
    panel.current?.focus();
    window.addEventListener("resize", measure);
    window.visualViewport?.addEventListener("resize", measure);
    return () => {
      window.removeEventListener("resize", measure);
      window.visualViewport?.removeEventListener("resize", measure);
    };
  }, [open, direction]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open]);

  const compacted = latest && latest.card?.kind === "summary";
  const matchesModel = latest && latest.harness === thread?.harness && (latest.model ?? null) === thread?.model;
  const stats = matchesModel && !compacted ? latest.stats : undefined;
  const request = stats?.lastModelRequest;
  const cacheUsage = request?.usage ?? stats?.usage;
  const hasCacheActivity = (cacheUsage?.cachedInputTokens ?? 0) > 0 || (cacheUsage?.cacheCreationTokens ?? 0) > 0;
  const matchesCacheSettings = stats && thread
    && (stats.effort === undefined || stats.effort === thread.effort)
    && (stats.fast === undefined || stats.fast === thread.fast);
  const cacheActivityAt = latest && matchesCacheSettings && hasCacheActivity ? latest.createdAt : undefined;
  const tokens = contextTokens(stats);
  const limit = request ? request.contextWindow : stats?.usage?.contextWindow;
  const share = tokens !== undefined && limit && limit > 0 ? tokens / limit : undefined;
  const value = share !== undefined ? percent.format(share) : tokens !== undefined ? compact.format(tokens) : undefined;
  const unavailable = compacted
    ? "Feed compacted. Stats update after the next reply."
    : latest && !matchesModel
      ? "Send a message to see stats for this model."
      : latest ? "The last reply has no recorded context stats." : "Send a message to see context stats.";

  return (
    <div
      className="pill-root context-root"
      ref={root}
      onBlur={(event) => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
      onKeyDown={(event) => {
        if (open && event.key === "Escape") {
          event.stopPropagation();
          setOpen(false);
          trigger.current?.focus();
        }
      }}
    >
      <button
        type="button"
        className={`chat-pill context-pill${open ? " open" : ""}`}
        ref={trigger}
        aria-label="Context stats"
        aria-describedby={value === undefined ? undefined : `${panelId}-value`}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => setOpen((value) => !value)}
      >
        <span
          className="context-ring"
          aria-hidden="true"
          style={share === undefined ? undefined : {
            background: `conic-gradient(var(--context-accent) ${Math.min(share, 1) * 100}%, var(--line) 0)`,
          }}
        />
        <span>Context</span>
        {value !== undefined && <span className="context-value" id={`${panelId}-value`}>{value}</span>}
      </button>
      {open && (
        <section
          className={`menu context-panel ${direction}`}
          id={panelId}
          aria-labelledby={`${panelId}-title`}
          ref={panel}
          tabIndex={-1}
          style={room === null ? undefined : { maxHeight: `min(540px, ${room}px)` }}
        >
          <div className="context-heading">
            <h2 id={`${panelId}-title`}>Context stats</h2>
            <CacheStatus activityAt={cacheActivityAt} />
          </div>
          {stats && (request || stats.usage)
            ? <ContextDetails stats={stats} tokens={tokens} limit={limit} share={share} />
            : <p className="context-note">{unavailable}</p>}
        </section>
      )}
    </div>
  );
}

function CacheStatus({ activityAt }: { activityAt: number | undefined }) {
  const now = useNow(1000);
  const warm = activityAt !== undefined && now >= activityAt && now - activityAt < CACHE_ACTIVITY_WINDOW_MS;
  return (
    <span className="context-cache-status" data-warm={warm} role="status">
      {warm ? "Cache likely warm" : "Cache likely cold"}
    </span>
  );
}

function contextTokens(stats: MessageStats | undefined): number | undefined {
  const request = stats?.lastModelRequest;
  if (!request) return stats?.usage?.contextTokens;
  const usage = request.usage;
  if (usage?.inputTokens !== undefined && usage.outputTokens !== undefined) {
    return usage.inputTokens + usage.outputTokens;
  }
  return usage?.totalTokens;
}

function ContextDetails({ stats, tokens, limit, share }: {
  stats: MessageStats;
  tokens: number | undefined;
  limit: number | undefined;
  share: number | undefined;
}) {
  const request = stats.lastModelRequest;
  const usage = request ? request.usage : stats.usage;
  const { inputTokens, cachedInputTokens, cacheCreationTokens, outputTokens, reasoningTokens, totalTokens } = usage ?? {};
  const hitRate = request && inputTokens && inputTokens > 0 && cachedInputTokens !== undefined
    ? percent.format(cachedInputTokens / inputTokens)
    : undefined;
  const total = totalTokens ?? (inputTokens !== undefined && outputTokens !== undefined ? inputTokens + outputTokens : undefined);
  return (
    <>
      <p className="context-note">{request ? "Last model request" : "Last reply · Turn totals"}</p>
      {tokens !== undefined && (
        <div className="context-meter">
          <div>
            <span><strong>{number.format(tokens)}</strong>{limit ? ` / ${number.format(limit)} tokens` : " tokens in context"}</span>
            {share !== undefined && <span>{percent.format(share)}</span>}
          </div>
          {limit && limit > 0 ? <meter min={0} max={limit} value={Math.min(tokens, limit)} aria-label="Context used" /> : null}
        </div>
      )}
      {usage ? (
        <dl className="context-rows">
          <StatRow label="Input tokens" value={tokenValue(inputTokens)} />
          <StatRow label="Cache read" value={tokenValue(cachedInputTokens)} />
          <StatRow label="Cache written" value={tokenValue(cacheCreationTokens)} />
          {request && <StatRow label="Cache hit rate" value={hitRate} />}
          <StatRow label="Output tokens" value={tokenValue(outputTokens)} />
          <StatRow label="Reasoning tokens" value={tokenValue(reasoningTokens)} />
          <StatRow label="Total tokens" value={tokenValue(total)} />
        </dl>
      ) : <p className="context-note">The provider did not report token counts.</p>}
      {request && <RequestBody body={request.bodyBytes} />}
    </>
  );
}

function tokenValue(tokens: number | undefined): string | undefined {
  return tokens === undefined ? undefined : number.format(tokens);
}

function RequestBody({ body }: { body: LastModelRequestStats["bodyBytes"] }) {
  return (
    <div className="context-body">
      <h3>Request body</h3>
      <p className="context-note">Before provider formatting. Image data excluded.</p>
      <dl className="context-rows">
        <StatRow label="Instructions" value={byteValue(body.instructions)} />
        <StatRow label="Turn input" value={byteValue(body.turnInput)} />
        <StatRow label="Conversation and tool results" value={byteValue(body.conversation)} />
        <StatRow label="Tool definitions" value={byteValue(body.tools)} />
      </dl>
    </div>
  );
}

function byteValue(bytes: number): string {
  return `${number.format(bytes)} B`;
}

function StatRow({ label, value }: { label: string; value: string | undefined }) {
  return (
    <>
      <dt>{label}</dt>
      <dd className={value === undefined ? "context-missing" : undefined}>{value ?? "Not reported"}</dd>
    </>
  );
}
