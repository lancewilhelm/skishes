import { APP_RECORD_COLLECTION, isAppRecordId, type AppSource, type AppVersion } from "@skishes/protocol";
import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import { confirmAction } from "../confirm.ts";
import { PHONE_LAYOUT, useNow } from "../hooks.ts";
import { formatThreadAge } from "../sidebar.ts";
import {
  api,
  getAppSource,
  listAppVersions,
  loadThread,
  onAppRecordsChanged,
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
import { Icon, type IconName } from "./Icon.tsx";
import { PAGE_SANDBOX } from "../page-sandbox.ts";
import { errorMessage } from "../errors.ts";
import { Loading } from "./EmptyState.tsx";

/** The page's Chat, Source, and History buttons, in the desktop and the phone header. */
export function AppPanelButtons({ iconSize, titles = false }: { iconSize: number; titles?: boolean }) {
  const appPanel = useStore((s) => s.appPanel);
  const sourceOpen = useStore((s) => s.appSource);
  const buttons: Array<{ label: string; icon: IconName; pressed: boolean; onClick: () => void }> = [
    { label: "Chat", icon: "chat", pressed: appPanel === "chat", onClick: () => toggleAppPanel("chat") },
    { label: "Source", icon: "code", pressed: sourceOpen, onClick: () => showAppSource(true) },
    { label: "History", icon: "history", pressed: appPanel === "history", onClick: () => toggleAppPanel("history") },
  ];
  return (
    <>
      {buttons.map((button) => (
        <button
          key={button.label}
          type="button"
          className="icon-button"
          onClick={button.onClick}
          aria-pressed={button.pressed}
          aria-label={button.label}
          title={titles ? button.label : undefined}
        >
          <Icon name={button.icon} size={iconSize} />
        </button>
      ))}
    </>
  );
}

/**
 * An agent's personal app in a sandboxed frame. The frame reloads when the agent saves a
 * newer version, and its page reads and writes the app's records through `window.skishes`.
 * Beside it, one panel shows at a time: the app's chat or its History, where a saved version
 * can be previewed and restored. The source editor takes the frame's place.
 */
export function AppView({ agentId, slug }: { agentId: string; slug: string }) {
  const app = useStore((s) => s.apps[agentId]?.find((item) => item.slug === slug) ?? null);
  const panel = useStore((s) => s.appPanel);
  const sourceOpen = useStore((s) => s.appSource);
  const [viewing, setViewing] = useState<number | null>(null);
  const [restoring, setRestoring] = useState(false);

  const choose = (version: number | null) => {
    setViewing(version === app?.version ? null : version);
    if (window.matchMedia(PHONE_LAYOUT).matches) toggleAppPanel("history");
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
            <AppFrame
              // The page's policy comes with its load, so a change to its permissions loads it again.
              key={viewing === null ? `current-${app.version}-${JSON.stringify(app.permissions ?? null)}` : `version-${viewing}`}
              agentId={agentId}
              slug={slug}
              version={viewing}
              title={viewing === null ? app.name : `${app.name}, version ${viewing}`}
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
 * One load of the app's page, the current one or an old `version`, in a sandboxed frame. Each
 * load has its own bridge token in the frame's address, so a new version, a version from
 * History, and a return from the source editor each get a new one.
 */
function AppFrame({ agentId, slug, version, title }: { agentId: string; slug: string; version: number | null; title: string }) {
  const [token] = useState(bridgeToken);
  const frame = useRef<HTMLIFrameElement>(null);
  useRecordsBridge(frame, token, agentId, slug, version !== null);
  return (
    <iframe
      ref={frame}
      className="app-frame"
      title={title}
      sandbox={PAGE_SANDBOX}
      src={`${api.appUrl(agentId, slug, version ?? undefined)}?bridge=${token}`}
    />
  );
}

/** A random token of 32 letters, digits, `-`, and `_`. */
function bridgeToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  return btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_");
}

const OLD_VERSION = "This is an old version, so it can only read data.";

type RecordsCall =
  | { op: "list"; collection: string }
  | { op: "put"; collection: string; id: string | undefined; data: unknown }
  | { op: "delete"; collection: string; id: string };

const OLD_VERSION_MCP = "This is an old version, so it cannot use MCP tools.";

type RecordsReply = { ok: true; result: unknown } | { ok: false; error: string };

/**
 * Answers the records and MCP calls of the page in `frame` with Skishes' API for this app, and tells
 * the page when the app's records change. The page is untrusted. The bridge takes a hello
 * from the frame with this load's `token`, and the message port in the latest hello then
 * carries every call, answer, and notice. A page that the frame goes to next has neither the
 * token nor the port, so it cannot use the bridge. A reload of the app's own page sends a new
 * hello, which replaces the port. The agent and app always come from what this view shows, and an old version can only
 * read. The layout effect listens before the frame's page can run.
 */
function useRecordsBridge(
  frame: RefObject<HTMLIFrameElement | null>,
  token: string,
  agentId: string,
  slug: string,
  readOnly: boolean,
) {
  useLayoutEffect(() => {
    let port: MessagePort | null = null;
    // The collections that the page listed or changed, which a resync refreshes even when
    // their last record was deleted while the stream was down.
    const used = new Set<string>();
    const notify = (collection: string) => port?.postMessage({ type: "skishes:records-changed", collection });
    const onHello = (event: MessageEvent) => {
      const channel = event.ports[0];
      if (!channel || event.source !== frame.current?.contentWindow || !isHello(event.data, token)) return;
      // The page itself can reload, which sends a new hello with the same token.
      port?.close();
      port = channel;
      channel.onmessage = (message) => {
        const mcp = readMcpRequest(message.data);
        if (mcp) {
          void answerMcpCall(mcp, token, agentId, slug, readOnly).then((reply) =>
            channel.postMessage({ type: "skishes:mcp-result", requestId: mcp.requestId, ...reply }),
          );
          return;
        }
        const request = readRecordsRequest(message.data);
        if (!request) return;
        if (typeof request.call !== "string") used.add(request.call.collection);
        void answerRecordsCall(request.call, agentId, slug, readOnly).then((reply) =>
          channel.postMessage({ type: "skishes:records-result", requestId: request.requestId, ...reply }),
        );
      };
    };
    window.addEventListener("message", onHello);
    const stop = onAppRecordsChanged((notice) => {
      if (notice.type === "resync") {
        void api
          .listAppRecordCollections(agentId, slug)
          .catch(() => [])
          .then((collections) => {
            for (const collection of new Set([...used, ...collections.map((item) => item.collection)])) notify(collection);
          });
      } else if (notice.agentId === agentId && notice.slug === slug) {
        notify(notice.collection);
      }
    });
    return () => {
      window.removeEventListener("message", onHello);
      stop();
      port?.close();
    };
  }, [frame, token, agentId, slug, readOnly]);
}

function isHello(message: unknown, token: string): boolean {
  if (typeof message !== "object" || message === null) return false;
  const { type, token: sent } = message as Record<string, unknown>;
  return type === "skishes:bridge" && sent === token;
}

/** A records call from the page, or the reason that it is not one. Null when the message is not a call. */
function readRecordsRequest(message: unknown): { requestId: number; call: RecordsCall | string } | null {
  if (typeof message !== "object" || message === null) return null;
  const { type, requestId, op, collection, id, data } = message as Record<string, unknown>;
  if (type !== "skishes:records" || typeof requestId !== "number") return null;
  const badId = 'A record ID is text of 1 to 100 characters, other than "." and "..".';
  let call: RecordsCall | string;
  if (typeof collection !== "string" || !APP_RECORD_COLLECTION.test(collection)) {
    call = "A collection name uses lowercase letters, digits, _, and -, up to 40 characters.";
  } else if (op === "list") {
    call = { op, collection };
  } else if (op === "put") {
    call = id === undefined || isAppRecordId(id) ? { op, collection, id, data } : badId;
  } else if (op === "delete") {
    call = isAppRecordId(id) ? { op, collection, id } : badId;
  } else {
    call = "skishes.records has only list, put, delete, and onChange.";
  }
  return { requestId, call };
}

/** An MCP call from the page, or null when the message is not one. The host checks the alias and the arguments. */
function readMcpRequest(message: unknown): { requestId: number; alias: unknown; args: unknown } | null {
  if (typeof message !== "object" || message === null) return null;
  const { type, requestId, alias, args } = message as Record<string, unknown>;
  return type === "skishes:mcp" && typeof requestId === "number" ? { requestId, alias, args } : null;
}

async function answerMcpCall(
  { alias, args }: { alias: unknown; args: unknown },
  token: string,
  agentId: string,
  slug: string,
  readOnly: boolean,
): Promise<RecordsReply> {
  if (readOnly) return { ok: false, error: OLD_VERSION_MCP };
  try {
    return { ok: true, result: await api.callAppMcp(agentId, slug, { token, alias: alias as string, args: args as Record<string, unknown> }) };
  } catch (error) {
    return { ok: false, error: errorMessage(error, "Skishes could not reach the MCP tool.") };
  }
}

async function answerRecordsCall(call: RecordsCall | string, agentId: string, slug: string, readOnly: boolean): Promise<RecordsReply> {
  if (typeof call === "string") return { ok: false, error: call };
  if (readOnly && call.op !== "list") return { ok: false, error: OLD_VERSION };
  try {
    switch (call.op) {
      case "list":
        return { ok: true, result: await api.listAppRecords(agentId, slug, call.collection) };
      case "put":
        return {
          ok: true,
          result: await api.putAppRecord(agentId, slug, call.collection, { data: call.data as Record<string, unknown> }, call.id),
        };
      case "delete":
        await api.deleteAppRecord(agentId, slug, call.collection, call.id);
        return { ok: true, result: null };
    }
  } catch (error) {
    return { ok: false, error: errorMessage(error, "Skishes could not reach the page's data.") };
  }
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
          agentId={agentId}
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
 * The app's page as text. Saving names the version that the edit started from, so Skishes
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
        <Loading />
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
  const agentName = useStore((s) => s.agents.find((agent) => agent.id === agentId)?.name ?? "Skishes");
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
          <Loading />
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
