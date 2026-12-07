import type { AppSource, AppVersion } from "@staf/protocol";
import { useEffect, useState } from "react";
import { confirmAction } from "../confirm.ts";
import { useNow } from "../hooks.ts";
import { formatThreadAge } from "../sidebar.ts";
import {
  api,
  getAppSource,
  listAppVersions,
  loadThread,
  openThread,
  restoreAppVersion,
  saveAppSource,
  sendAppMessage,
  showAppSource,
  stopAnswer,
  toggleAppPanel,
  useStore,
} from "../store.ts";
import { Conversation } from "./ChatView.tsx";
import { Icon } from "./Icon.tsx";

const PHONE = "(max-width: 760px)";

/**
 * An agent's personal app in a sandboxed frame. The frame reloads when the agent saves a
 * newer version. Beside it, one panel shows at a time: the app's chat or its History, where
 * a saved version can be previewed and restored. The source editor takes the frame's place.
 */
export function AppView({ agentId, slug }: { agentId: string; slug: string }) {
  const app = useStore((s) => s.apps[agentId]?.find((item) => item.slug === slug) ?? null);
  const panel = useStore((s) => s.appPanel);
  const sourceOpen = useStore((s) => s.appSource);
  const [viewing, setViewing] = useState<number | null>(null);
  const [restoring, setRestoring] = useState(false);

  const choose = (version: number | null) => {
    setViewing(version === app?.version ? null : version);
    if (window.matchMedia(PHONE).matches) toggleAppPanel("history");
  };

  const restore = async (version: number) => {
    setRestoring(true);
    const ok = await restoreAppVersion(agentId, slug, version);
    setRestoring(false);
    if (ok) setViewing(null);
  };

  return (
    <main className="app-view">
      {viewing !== null && !sourceOpen && (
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
        {app &&
          (sourceOpen ? (
            <AppSourceEditor agentId={agentId} slug={slug} />
          ) : (
            <iframe
              key={viewing === null ? `current-${app.version}` : `version-${viewing}`}
              className="app-frame"
              title={viewing === null ? app.name : `${app.name}, version ${viewing}`}
              sandbox="allow-scripts"
              src={api.appUrl(agentId, slug, viewing ?? undefined)}
            />
          ))}
        {panel === "history" && app && (
          <AppHistory agentId={agentId} slug={slug} current={app.version} viewing={viewing} onChoose={choose} />
        )}
        {panel === "chat" && app && <AppChat agentId={agentId} slug={slug} />}
      </div>
    </main>
  );
}

/**
 * The app's thread with its agent: the newest open thread about the app. Without one, the
 * first message starts it.
 */
function AppChat({ agentId, slug }: { agentId: string; slug: string }) {
  const thread = useStore(
    (s) => s.threads.find((t) => t.agentId === agentId && t.app === slug && t.settledAt === null) ?? null,
  );
  const threadId = thread?.id ?? null;
  const loaded = useStore((s) => threadId === null || threadId in s.messages);

  useEffect(() => {
    if (threadId && !loaded) void loadThread(threadId);
  }, [threadId, loaded]);

  return (
    <aside className="app-panel" aria-labelledby="app-chat-title">
      <div className="app-panel-head">
        <h2 id="app-chat-title">Chat</h2>
        {thread && (
          <button type="button" className="link app-panel-link" onClick={() => openThread(thread.id)}>
            Open in Threads
          </button>
        )}
        <button type="button" className="icon-button small" onClick={() => toggleAppPanel("chat")} aria-label="Close chat">
          <Icon name="close" size={16} />
        </button>
      </div>
      <div className="chat">
        <Conversation
          threadId={threadId}
          placeholder="Ask for a change"
          onSend={(text, files) => void sendAppMessage(agentId, slug, threadId, text, files)}
          onStop={() => void stopAnswer(threadId)}
        />
      </div>
    </aside>
  );
}

/**
 * The app's page as text. Saving names the version that the edit started from, so Staf
 * refuses it when the agent changed the page in the meantime, and the text stays here.
 */
function AppSourceEditor({ agentId, slug }: { agentId: string; slug: string }) {
  const [source, setSource] = useState<AppSource | null>(null);
  const [text, setText] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dirty = source !== null && text !== source.html;

  useEffect(() => {
    let live = true;
    void getAppSource(agentId, slug).then((loaded) => {
      if (!live) return;
      if (!loaded) return showAppSource(false);
      setSource(loaded);
      setText(loaded.html);
    });
    return () => {
      live = false;
    };
  }, [agentId, slug]);

  const save = async () => {
    if (!source) return;
    setSaving(true);
    const failed = await saveAppSource(agentId, slug, text, source.version);
    setSaving(false);
    setError(failed);
    if (!failed) showAppSource(false);
  };

  const cancel = async () => {
    if (dirty) {
      const discard = await confirmAction({
        title: "Discard your changes?",
        body: "Your edits to the source have not been saved.",
        confirmLabel: "Discard",
        danger: true,
      });
      if (!discard) return;
    }
    showAppSource(false);
  };

  return (
    <form
      className="app-source"
      aria-label="Source"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <div className="app-source-bar">
        <span className="app-source-name">index.html</span>
        {dirty && <span className="app-source-state">Unsaved changes</span>}
        <button type="button" className="button" onClick={() => void cancel()}>
          Cancel
        </button>
        <button type="submit" className="button primary" disabled={!dirty || saving}>
          Save
        </button>
      </div>
      {error && (
        <div className="notice error app-source-error" role="alert">
          <Icon name="alert" size={16} />
          <span>{error}</span>
        </div>
      )}
      {source === null ? (
        <p className="app-history-empty">Loading…</p>
      ) : (
        <textarea
          className="app-source-text"
          aria-label="Page source"
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
      )}
    </form>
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
    <aside className="app-panel" aria-labelledby="app-history-title">
      <div className="app-panel-head">
        <h2 id="app-history-title">History</h2>
        <button type="button" className="icon-button small" onClick={() => toggleAppPanel("history")} aria-label="Close history">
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
