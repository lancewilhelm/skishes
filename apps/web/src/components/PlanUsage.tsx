import type { UsageWindow } from "@skishes/protocol";
import { type CSSProperties, useEffect, useState, useSyncExternalStore } from "react";
import { loadUsage, useStore } from "../store.ts";
import {
  barShares, currentUsageView, elapsedShare, formatResetsIn, paceOf, setUsageView, subscribeUsageView, type UsageView,
} from "../usage.ts";
import { Switch } from "./ConnectionsPane.tsx";
import { Icon } from "./Icon.tsx";

/** Providers that report how much of a subscription plan is used. */
export const USAGE_PROVIDERS = new Set(["chatgpt", "claude-subscription"]);

const PACE_TEXT = {
  ahead: "Ahead of pace: using it faster than the window passes.",
  on: "On pace with the window.",
  under: "Under pace: room left for the rest of the window.",
} as const;

/**
 * A subscription plan's allowance windows as bars. Each bar has a mark where steady use would
 * be by now, so a fill past the mark means the allowance runs out before the window resets.
 */
export function PlanUsage({ harness, refresh = false }: { harness: string; refresh?: boolean }) {
  const state = useStore((s) => s.usage[harness]);
  const view = useSyncExternalStore(subscribeUsageView, currentUsageView);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    void loadUsage(harness);
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, [harness]);
  // Move the marks forward when a new reading arrives.
  useEffect(() => setNow(Date.now()), [state]);

  if (!state || (state.status === "ready" && !state.usage)) return null;
  const usage = state.status === "ready" ? state.usage : null;
  return (
    <div className="plan-usage" data-provider={harness} aria-busy={state.status === "loading"}>
      <div className="plan-usage-heading">
        <h3>Usage{usage?.plan && <span className="muted"> · {planName(usage.plan)}</span>}</h3>
        {refresh && (
          <button
            type="button"
            className="icon-button"
            aria-label="Check usage again"
            title="Check usage again"
            disabled={state.status === "loading"}
            onClick={() => void loadUsage(harness, { fresh: true })}
          >
            <Icon name="refresh" size={14} />
          </button>
        )}
      </div>
      {state.status === "loading" && <p className="plan-usage-status">Checking usage…</p>}
      {state.status === "error" && <p className="plan-usage-status error">{state.error}</p>}
      {usage?.windows.map((window) => <UsageRow key={window.id} window={window} now={now} view={view} />)}
    </div>
  );
}

function UsageRow({ window, now, view }: { window: UsageWindow; now: number; view: UsageView }) {
  const used = Math.round(window.usedPercent);
  const left = 100 - Math.min(100, used);
  const elapsed = elapsedShare(window, now);
  const pace = paceOf(window, now);
  const { fill, mark } = barShares(window, now, view);
  const resetsIn = formatResetsIn(window, now);
  const resetsAt = window.resetsAt === undefined ? null : formatResetTime(window.resetsAt, now);
  const amount = view === "used" ? `${used}% used` : `${left}% left`;
  const summary = [
    `${window.label}: ${amount}.`,
    elapsed === null
      ? null
      : view === "used"
        ? `${Math.round(elapsed * 100)}% of the window has passed, where the line is.`
        : `${Math.round((1 - elapsed) * 100)}% of the window is left, where the line is.`,
    pace ? PACE_TEXT[pace] : null,
    resetsAt ? `Resets ${resetsAt}${resetsIn && resetsIn !== "now" ? `, in ${resetsIn}` : ""}.` : null,
  ].filter(Boolean).join(" ");
  const style = {
    "--used": `${fill}%`,
    ...(mark !== null ? { "--pace": `${mark}%` } : {}),
  } as CSSProperties;
  return (
    <div className="usage-row" data-pace={pace ?? undefined} data-full={used >= 100 || undefined}>
      <div className="usage-line">
        <span className="usage-label">{window.label}</span>
        <span className="usage-value">
          {amount}{resetsIn && <span className="muted"> · {resetsIn === "now" ? "resets now" : resetsIn}</span>}
        </span>
      </div>
      <div className="usage-bar" role="img" aria-label={summary} title={summary} style={style}>
        <div className={`usage-track${mark !== null ? " gapped" : ""}`}>
          <span className="usage-fill" />
        </div>
        {mark !== null && <span className="usage-tick" aria-hidden="true" />}
      </div>
    </div>
  );
}

function planName(plan: string): string {
  const names: Record<string, string> = { prolite: "Pro Lite", pro: "Pro", plus: "Plus", max: "Max", team: "Team" };
  return names[plan] ?? plan.charAt(0).toUpperCase() + plan.slice(1);
}

/** The reset time, with the weekday when it is not today. */
function formatResetTime(at: number, now: number): string {
  const date = new Date(at);
  const time = date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  if (date.toDateString() === new Date(now).toDateString()) return `at ${time}`;
  return `${date.toLocaleDateString([], { weekday: "short" })} at ${time}`;
}

/** The one switch, in Settings → Appearance, that makes every usage bar on this device show what is left. */
export function UsageViewSetting() {
  const view = useSyncExternalStore(subscribeUsageView, currentUsageView);
  return (
    <Switch
      label="Show what's left of each plan"
      on={view === "remaining"}
      disabled={false}
      onChange={(on) => setUsageView(on ? "remaining" : "used")}
    >
      <strong>Show what's left of each plan</strong>
      <span className="field-note">
        Usage bars in the model picker and Settings → Providers fill with what remains instead of what is used.
        This choice is kept on this device.
      </span>
    </Switch>
  );
}
