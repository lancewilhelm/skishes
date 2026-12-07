import type { AppVersion } from "@staf/protocol";
import { useEffect, useState } from "react";
import { useNow } from "../hooks.ts";
import { formatThreadAge } from "../sidebar.ts";
import { api, listAppVersions, restoreAppVersion, toggleAppHistory, useStore } from "../store.ts";
import { Icon } from "./Icon.tsx";

const PHONE = "(max-width: 760px)";

/**
 * An agent's personal app in a sandboxed frame. The frame reloads when the agent saves a
 * newer version. History lists the saved versions, and one can be previewed and restored.
 */
export function AppView({ agentId, slug }: { agentId: string; slug: string }) {
  const app = useStore((s) => s.apps[agentId]?.find((item) => item.slug === slug) ?? null);
  const historyOpen = useStore((s) => s.appHistory);
  const [viewing, setViewing] = useState<number | null>(null);
  const [restoring, setRestoring] = useState(false);

  const choose = (version: number | null) => {
    setViewing(version === app?.version ? null : version);
    if (window.matchMedia(PHONE).matches) toggleAppHistory();
  };

  const restore = async (version: number) => {
    setRestoring(true);
    const ok = await restoreAppVersion(agentId, slug, version);
    setRestoring(false);
    if (ok) setViewing(null);
  };

  return (
    <main className="app-view">
      {viewing !== null && (
        <div className="app-version-bar" role="status">
          <span>Viewing version {viewing}</span>
          <span aria-hidden="true">·</span>
          <button type="button" className="link" disabled={restoring} onClick={() => void restore(viewing)}>
            Restore
          </button>
          <span aria-hidden="true">·</span>
          <button type="button" className="link" onClick={() => setViewing(null)}>
            Back to current
          </button>
        </div>
      )}
      <div className="app-stage">
        {app && (
          <iframe
            key={viewing === null ? `current-${app.version}` : `version-${viewing}`}
            className="app-frame"
            title={viewing === null ? app.name : `${app.name}, version ${viewing}`}
            sandbox="allow-scripts"
            src={api.appUrl(agentId, slug, viewing ?? undefined)}
          />
        )}
        {historyOpen && app && (
          <AppHistory agentId={agentId} slug={slug} current={app.version} viewing={viewing} onChoose={choose} />
        )}
      </div>
    </main>
  );
}

function AppHistory({
  agentId,
  slug,
  current,
  viewing,
  onChoose,
}: {
  agentId: string;
  slug: string;
  current: number;
  viewing: number | null;
  onChoose: (version: number) => void;
}) {
  const agentName = useStore((s) => s.agents.find((agent) => agent.id === agentId)?.name ?? "Staf");
  const [versions, setVersions] = useState<AppVersion[] | null>(null);
  const now = useNow(30_000);

  useEffect(() => {
    let live = true;
    void listAppVersions(agentId, slug).then((list) => {
      if (live && list) setVersions(list);
    });
    return () => {
      live = false;
    };
  }, [agentId, slug, current]);

  const shown = viewing ?? current;
  return (
    <aside className="app-history" aria-labelledby="app-history-title">
      <div className="app-history-head">
        <h2 id="app-history-title">History</h2>
        <button type="button" className="icon-button small" onClick={toggleAppHistory} aria-label="Close history">
          <Icon name="close" size={16} />
        </button>
      </div>
      <div className="app-history-list">
        {versions === null ? (
          <p className="app-history-empty">Loading…</p>
        ) : (
          versions.map((version) => (
            <button
              key={version.version}
              type="button"
              className={`app-history-row${version.version === shown ? " selected" : ""}`}
              aria-current={version.version === shown ? "true" : undefined}
              aria-label={`Version ${version.version}${version.version === current ? ", current" : ""}`}
              aria-describedby={`app-version-${version.version}`}
              onClick={() => onChoose(version.version)}
            >
              <span className="app-history-line">
                <span className="app-history-version">
                  Version {version.version}
                  {version.version === current && <span className="app-history-tag">Current</span>}
                </span>
                <span className="thread-time">{formatThreadAge(version.createdAt, now)}</span>
              </span>
              <span className="app-history-meta" id={`app-version-${version.version}`}>
                {version.author === "person" ? "You" : agentName}
                {version.note && ` · ${version.note}`}
              </span>
            </button>
          ))
        )}
      </div>
    </aside>
  );
}
