import type { AppSummary } from "@staf/protocol";
import { useId } from "react";
import { useNow } from "../hooks.ts";
import { formatThreadAge } from "../sidebar.ts";
import { openAgent, useStore } from "../store.ts";
import { Icon } from "./Icon.tsx";

/** The agent's Apps tab: each personal app that the agent keeps. A row opens the app. */
export function AppsView() {
  const agentId = useStore((s) => s.view.agentId);
  const name = useStore((s) => s.agents.find((agent) => agent.id === s.view.agentId)?.name ?? "Staf");
  // Undefined until the list loads, so the empty state does not flash first.
  const apps = useStore((s) => s.apps[agentId]);
  const now = useNow(30_000);

  return (
    <main className="chat threads-view">
      <div className="messages">
        <div className="column">
          {apps?.length === 0 && (
            <p className="threads-empty">
              No apps yet. Ask {name} to build one, such as a budget calculator or a task board, and it
              appears here.
            </p>
          )}
          {apps && apps.length > 0 && (
            <section className="threads-group" aria-labelledby="apps-heading">
              <h2 id="apps-heading">
                {name}'s apps · {apps.length}
              </h2>
              {apps.map((app) => (
                <AppsRow key={app.slug} app={app} now={now} />
              ))}
            </section>
          )}
        </div>
      </div>
    </main>
  );
}

/** A row named after the app, described by its version and when it last changed. */
function AppsRow({ app, now }: { app: AppSummary; now: number }) {
  const id = useId();
  return (
    <div className="thread-row threads-row">
      <button
        type="button"
        className="thread-link"
        aria-labelledby={`${id}-name`}
        aria-describedby={`${id}-version ${id}-time`}
        onClick={() => openAgent(app.agentId, { kind: "app", slug: app.slug })}
      >
        <span className="thread-origin-slot">
          <Icon name="app" size={15} />
        </span>
        <span className="thread-meta">
          <span className="thread-title" id={`${id}-name`}>
            {app.name}
          </span>
          <span className="thread-origin-line" id={`${id}-version`}>
            Version {app.version}
          </span>
        </span>
        <time
          className="thread-time"
          id={`${id}-time`}
          dateTime={new Date(app.updatedAt).toISOString()}
          title={`Changed ${new Date(app.updatedAt).toLocaleString()}`}
        >
          {formatThreadAge(app.updatedAt, now)}
        </time>
      </button>
    </div>
  );
}
