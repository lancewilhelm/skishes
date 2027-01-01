import {
  accessRows,
  formatScheduleSummary,
  isEndpointId,
  type AgentAvatar as Avatar,
  type AgentInput,
  type AgentModelInput,
  type AgentSummary,
  type WorkspaceListing,
} from "@skishes/protocol";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { confirmAction } from "../confirm.ts";
import { formatDayTime } from "../dates.ts";
import {
  clearAgentFeed,
  effortName,
  listAgentWorkspace,
  loadAgentArtifacts,
  loadAgentMemory,
  loadAgentTasks,
  modelName,
  useDefaultModel,
  openAgentSettings,
  openSettings,
  openYou,
  removeAgent,
  saveAgent,
  saveAgentNotifications,
  useAgentArtifacts,
  useAgentMemory,
  useAgentTasks,
  useAuth,
  useStore,
} from "../store.ts";
import type { AgentSettingsSection } from "../view.ts";
import { AgentVoicePane } from "./AgentVoicePane.tsx";
import { ArtifactsPane } from "./ArtifactsPane.tsx";
import { AvatarEditor } from "./AvatarEditor.tsx";
import { ConnectionsPane } from "./ConnectionsPane.tsx";
import { ContextWindowField } from "./ContextWindowField.tsx";
import { MissingFolders } from "./HostAccessPane.tsx";
import { MemoryPane } from "./MemoryPane.tsx";
import { AgentModelPicker } from "./ModelPicker.tsx";
import { LockedProviderNote } from "./LockedProviderNote.tsx";
import { PrivateSpaceCard } from "./PrivateSpaceCard.tsx";
import { ScheduledTasksPane } from "./ScheduledTasksPane.tsx";
import { ToolsPane } from "./ToolsPane.tsx";
import { Switch } from "./Switch.tsx";
import { errorMessage } from "../errors.ts";
import { EmptyState, Loading } from "./EmptyState.tsx";

/**
 * An agent's settings page. Setup is on the left: model, instructions, tools, connections,
 * voice, notifications, and access. What the agent keeps is on the right: memory, scheduled tasks, and
 * artifacts, each summed up with a link to its own page. Changes save as the person makes them.
 */
export function AgentSettingsPage({
  agentId,
  section,
  taskId,
}: {
  agentId: string;
  section: AgentSettingsSection | null;
  taskId?: string;
}) {
  const agent = useStore((s) => s.agents.find((item) => item.id === agentId) ?? null);
  if (!agent) return null;
  if (section) {
    return (
      <div className="profile-page profile-subpage">
        {section === "memory" && <MemoryPane key={agent.id} agent={agent} />}
        {section === "tasks" && <ScheduledTasksPane key={agent.id} agent={agent} taskId={taskId} />}
        {section === "artifacts" && <ArtifactsPane key={agent.id} agent={agent} />}
      </div>
    );
  }
  return <AgentProfile key={agent.id} agent={agent} />;
}

interface Draft {
  /** The model that the person picked here and that is not saved yet. Null shows and keeps the agent's own. */
  model: AgentModelInput | null;
  name: string;
  avatar: Avatar;
  instructions: string;
  network: boolean;
}

type SaveStatus = "saved" | "pending" | "saving" | "failed" | "invalid";

const TYPING_DELAY_MS = 700;

function draftOf(agent: AgentSummary): Draft {
  return {
    name: agent.name,
    avatar: agent.avatar,
    model: null,
    instructions: agent.instructions,
    network: agent.network ?? true,
  };
}

/**
 * Keeps the editable profile fields and saves them shortly after each change. Typing waits a
 * moment, other changes save at once, and a change that is still waiting saves when the page closes.
 */
function useAutosave(agent: AgentSummary, canChangeNetwork: boolean) {
  const [draft, setDraft] = useState<Draft>(() => draftOf(agent));
  const [status, setStatus] = useState<SaveStatus>("saved");
  const latest = useRef(draft);
  const timer = useRef<number | null>(null);
  const saving = useRef<Promise<void> | null>(null);
  const savedNetwork = useRef(agent.network ?? true);

  // A picture uploads at once, so the saved picture becomes the draft's value too.
  useEffect(() => {
    if (agent.avatar.kind === "image") {
      latest.current = { ...latest.current, avatar: agent.avatar };
      setDraft(latest.current);
    }
  }, [agent.avatar]);

  const save = async () => {
    timer.current = null;
    if (saving.current) await saving.current;
    const next = latest.current;
    if (!next.name.trim()) {
      setStatus("invalid");
      return;
    }
    const networkChanged = canChangeNetwork && next.network !== savedNetwork.current;
    const input: Partial<AgentInput> = {
      name: next.name.trim(),
      ...next.model,
      instructions: next.instructions,
      ...(next.avatar.kind !== "image" ? { avatar: next.avatar } : {}),
      ...(networkChanged ? { network: next.network } : {}),
    };
    setStatus("saving");
    const run = saveAgent(agent.id, input).then((result) => {
      if (result) savedNetwork.current = result.network ?? next.network;
      // A newer change that waits for its turn keeps the status at pending.
      setStatus(result ? (latest.current === next ? "saved" : "pending") : "failed");
      // Settings → Models can change a saved model too, so the draft keeps only an unsaved one.
      if (result && next.model && latest.current.model === next.model) {
        latest.current = { ...latest.current, model: null };
        setDraft(latest.current);
      }
    });
    saving.current = run;
    await run;
    saving.current = null;
  };

  const change = (patch: Partial<Draft>, typing = false) => {
    latest.current = { ...latest.current, ...patch };
    setDraft(latest.current);
    setStatus("pending");
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => void save(), typing ? TYPING_DELAY_MS : 0);
  };

  // Save a change that is still waiting when the page closes.
  useEffect(() => () => {
    if (timer.current !== null) {
      window.clearTimeout(timer.current);
      void save();
    }
  }, []);

  return { draft, status, change };
}

const STATUS_TEXT: Record<SaveStatus, string> = {
  saved: "All changes saved",
  pending: "Saving…",
  saving: "Saving…",
  failed: "Not saved. Check the message above.",
  invalid: "Give this Skish a name to save",
};

function AgentProfile({ agent }: { agent: AgentSummary }) {
  const auth = useAuth();
  const isOwner = auth?.person?.role !== "member";
  const canChangeNetwork = auth?.authRequired === true && auth.authenticated;
  const localVoice = useStore((s) => s.preferences.localVoice);
  const others = useStore((s) => s.agents).filter((item) => item.id !== agent.id).map((item) => item.avatar);
  const model = useStore((s) => modelName(s.models, agent.harness, agent.model)) ?? agent.model;
  const threadCount = useStore((s) => s.threads.filter((t) => t.agentId === agent.id && t.source !== "feed").length);
  const { draft, status, change } = useAutosave(agent, canChangeNetwork);
  const networkHintId = useId();
  const defaultModel = useDefaultModel();
  const modelChoice: AgentModelInput = draft.model ?? agent;
  const modelHarness = modelChoice.followsDefaultModel ? defaultModel.harness : modelChoice.harness;

  const details = [
    agent.harnessLabel,
    model,
    agent.effort ? effortName(agent.effort) : null,
    `${threadCount} ${threadCount === 1 ? "thread" : "threads"}`,
  ].filter(Boolean).join(" · ");

  return (
    <div className="profile-page agent-settings-page">
      <div className="profile-hero">
        <AvatarEditor
          agent={agent}
          name={draft.name || agent.name}
          value={draft.avatar}
          others={others}
          onChange={(avatar) => change({ avatar })}
        />
        <div className="profile-hero-text">
          <label className="profile-name-field">
            <span className="visually-hidden">Name</span>
            <input
              className="profile-hero-name"
              value={draft.name}
              maxLength={60}
              required
              onChange={(event) => change({ name: event.target.value }, true)}
            />
          </label>
          <p className="profile-hero-sub">{details}</p>
        </div>
        <span className={`profile-save-status ${status}`} role="status">{STATUS_TEXT[status]}</span>
      </div>

      <div className="profile-columns">
        <div className="profile-column">
          <div className="profile-column-label">Setup</div>

          <section className="profile-card" aria-labelledby="model-heading">
            <div className="profile-card-head"><h3 id="model-heading">Model and instructions</h3></div>
            <div className="profile-card-body">
              <div className="field">
                <span>Model</span>
                <AgentModelPicker
                  value={modelChoice}
                  onChange={(choice) => change({ model: choice })}
                />
                {agent.locked && <LockedProviderNote harness={modelHarness} />}
              </div>
              {isEndpointId(modelHarness) && <ContextWindowField agent={agent} />}
              <label className="field">
                <span>Instructions</span>
                <textarea
                  value={draft.instructions}
                  rows={8}
                  placeholder="Who is this Skish, and how should it answer?"
                  onChange={(event) => change({ instructions: event.target.value }, true)}
                />
              </label>
            </div>
          </section>

          <section className="profile-card" aria-labelledby="tools-heading">
            <div className="profile-card-head"><h3 id="tools-heading">Tools</h3></div>
            <ToolsPane agent={agent} />
          </section>

          <section className="profile-card" aria-labelledby="connections-heading">
            <div className="profile-card-head"><h3 id="connections-heading">Connections</h3></div>
            <ConnectionsPane agent={agent} />
          </section>

          {localVoice && (
            <section className="profile-card" aria-labelledby="voice-heading">
              <div className="profile-card-head"><h3 id="voice-heading">Voice</h3></div>
              <AgentVoicePane agent={agent} />
            </section>
          )}

          <section className="profile-card" aria-labelledby="agent-notifications-heading">
            <div className="profile-card-head"><h3 id="agent-notifications-heading">Notifications</h3></div>
            <div className="profile-card-body">
              <Switch
                label={`Notifications from ${agent.name}`}
                on={agent.notifications}
                onChange={(on) => void saveAgentNotifications(agent.id, on)}
              >
                <strong>Notifications from {agent.name}</strong>
              </Switch>
            </div>
          </section>

          {/* A private Skish runs no commands and has no folders on the host. */}
          {!agent.locked && <section className="profile-card" aria-labelledby="access-heading">
            <div className="profile-card-head"><h3 id="access-heading">Access</h3></div>
            <div className="profile-row">
              <button
                type="button"
                className="toggle-row"
                role="switch"
                aria-label="Internet for commands"
                aria-checked={draft.network}
                aria-describedby={networkHintId}
                disabled={!canChangeNetwork}
                onClick={() => change({ network: !draft.network })}
              >
                <span className={`toggle${draft.network ? " on" : ""}`} aria-hidden="true" />
                <span>
                  Internet for commands
                  <span id={networkHintId} className="toggle-note">Web search works with this off.</span>
                </span>
              </button>
            </div>
            <div className="profile-card-body">
              {auth && !auth.authRequired && (
                <p className="field-note">
                  Set a password on{" "}
                  <button type="button" className="link" onClick={() => openYou()}>your profile</button>{" "}
                  to change this here.
                </p>
              )}
              <AccessSummary agent={agent} isOwner={isOwner} />
            </div>
          </section>}
        </div>

        <div className="profile-column">
          <div className="profile-column-label">What {agent.name} keeps</div>
          <MemorySummary agent={agent} />
          <TasksSummary agent={agent} />
          {agent.locked ? <PrivateFilesSummary agent={agent} /> : <ArtifactsSummary agent={agent} />}
          <PrivateSpaceCard agent={agent} />
          <DangerZone agent={agent} threadCount={threadCount} />
        </div>
      </div>
    </div>
  );
}

function AccessSummary({ agent, isOwner }: { agent: AgentSummary; isOwner: boolean }) {
  return (
    <>
      <dl className="access-rows">
        {accessRows(agent.access).map((row) => (
          <div key={row.label}>
            <dt>{row.label}</dt>
            <dd>{row.value}</dd>
          </div>
        ))}
      </dl>
      <MissingFolders agentId={agent.id} agentName={agent.name} folders={agent.missingFolders} />
      {isOwner && (
        <p className="field-note"><button type="button" className="link" onClick={() => openSettings({ section: "access" })}>Change host access</button></p>
      )}
    </>
  );
}

/** A card on the right that sums up a page and links to it. */
function SummaryCard({
  id,
  title,
  link,
  onOpen,
  children,
}: {
  id: string;
  title: string;
  link: string;
  onOpen: () => void;
  children: ReactNode;
}) {
  return (
    <section className="profile-card" aria-labelledby={id}>
      <div className="profile-card-head">
        <h3 id={id}>{title}</h3>
        <button type="button" className="link" onClick={onOpen}>{link}</button>
      </div>
      {children}
    </section>
  );
}

function MemorySummary({ agent }: { agent: AgentSummary }) {
  const snapshot = useAgentMemory(agent.id);
  useEffect(() => {
    void loadAgentMemory(agent.id);
  }, [agent.id]);
  const notes = snapshot?.active.filter((entry) => entry.block === "notes") ?? [];
  const proposals = snapshot?.proposed.length ?? 0;
  const open = () => openAgentSettings(agent.id, "memory");

  return (
    <SummaryCard id="memory-summary-heading" title="Memory" link="Open" onOpen={open}>
      {!snapshot ? (
        <div className="profile-row"><Loading /></div>
      ) : notes.length === 0 ? (
        <div className="profile-row"><EmptyState size="inline">No Skish notes yet.</EmptyState></div>
      ) : (
        notes.slice(0, 3).map((entry) => (
          <div key={entry.id} className="profile-row"><span className="profile-row-text">{entry.text}</span></div>
        ))
      )}
      {notes.length > 3 && (
        <button type="button" className="profile-row profile-row-link" onClick={open}>
          <span className="field-note">{notes.length - 3} more {notes.length - 3 === 1 ? "note" : "notes"}</span>
        </button>
      )}
      {proposals > 0 && (
        <button type="button" className="profile-row profile-row-link profile-row-warn" onClick={open}>
          <span>{proposals} new {proposals === 1 ? "memory" : "memories"} to review</span>
          <span>Review</span>
        </button>
      )}
    </SummaryCard>
  );
}

function TasksSummary({ agent }: { agent: AgentSummary }) {
  const tasks = useAgentTasks(agent.id);
  useEffect(() => {
    void loadAgentTasks(agent.id);
  }, [agent.id]);
  const open = () => openAgentSettings(agent.id, "tasks");

  return (
    <SummaryCard id="tasks-summary-heading" title="Scheduled tasks" link={tasks.length === 0 ? "New task" : "Open"} onOpen={open}>
      {tasks.length === 0 ? (
        <div className="profile-row"><span className="field-note">No scheduled tasks.</span></div>
      ) : (
        tasks.slice(0, 4).map((task) => (
          <button key={task.id} type="button" className="profile-row profile-row-link" onClick={open}>
            <span>
              {task.name}
              <span className="field-note profile-row-note">{formatScheduleSummary(task.schedule)}</span>
            </span>
            <span className={`status ${task.enabled ? "ok" : "neutral"}`}>{task.enabled ? "On" : "Paused"}</span>
          </button>
        ))
      )}
      {tasks.length > 4 && (
        <button type="button" className="profile-row profile-row-link" onClick={open}>
          <span className="field-note">{tasks.length - 4} more</span>
        </button>
      )}
    </SummaryCard>
  );
}

function ArtifactsSummary({ agent }: { agent: AgentSummary }) {
  const artifacts = useAgentArtifacts(agent.id);
  useEffect(() => {
    void loadAgentArtifacts(agent.id);
  }, [agent.id]);
  const delivered = artifacts?.delivered ?? [];
  const open = () => openAgentSettings(agent.id, "artifacts");

  return (
    <SummaryCard
      id="artifacts-summary-heading"
      title="Artifacts"
      link={delivered.length > 0 ? `Browse all ${delivered.length}` : "Browse"}
      onOpen={open}
    >
      {!artifacts ? (
        <div className="profile-row"><Loading /></div>
      ) : delivered.length === 0 ? (
        <div className="profile-row"><EmptyState size="inline">No files sent in chat yet.</EmptyState></div>
      ) : (
        delivered.slice(0, 3).map((file, index) => (
          <button key={`${file.url}-${index}`} type="button" className="profile-row profile-row-link" onClick={open}>
            <span className="profile-row-text">{file.name}</span>
            <span className="field-note">{file.threadTitle}</span>
          </button>
        ))
      )}
    </SummaryCard>
  );
}

/** The top of a private Skish's workspace. It delivers no attachments, so these are all of its files. */
function PrivateFilesSummary({ agent }: { agent: AgentSummary }) {
  const [listing, setListing] = useState<WorkspaceListing | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let current = true;
    void listAgentWorkspace(agent.id, "", false).then((next) => {
      if (!current) return;
      setListing(next);
      setFailed(next === null);
    });
    return () => {
      current = false;
    };
  }, [agent.id]);
  const open = () => openAgentSettings(agent.id, "artifacts");

  return (
    <SummaryCard id="artifacts-summary-heading" title="Artifacts" link="Browse" onOpen={open}>
      {failed ? (
        <div className="profile-row"><p className="field-note error" role="alert">Its files could not be read.</p></div>
      ) : !listing ? (
        <div className="profile-row"><Loading /></div>
      ) : listing.entries.length === 0 ? (
        <div className="profile-row"><EmptyState size="inline">No files yet.</EmptyState></div>
      ) : (
        listing.entries.slice(0, 3).map((entry) => (
          <button key={entry.path} type="button" className="profile-row profile-row-link" onClick={open}>
            <span className="profile-row-text">{entry.name}{entry.kind === "folder" ? "/" : ""}</span>
            <span className="field-note">{formatDayTime(entry.modifiedAt)}</span>
          </button>
        ))
      )}
    </SummaryCard>
  );
}

function DangerZone({ agent, threadCount }: { agent: AgentSummary; threadCount: number }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  const clearFeed = async () => {
    const ok = await confirmAction({
      title: `Clear ${agent.name}'s feed?`,
      body: "This permanently deletes the feed's messages, cards, and attachments. The next message starts a fresh conversation.",
      confirmLabel: "Clear feed",
      danger: true,
    });
    if (!ok) return;
    setBusy(true);
    setMessage(null);
    try {
      await clearAgentFeed(agent.id);
      setMessage({ kind: "ok", text: "Feed cleared." });
    } catch (error) {
      setMessage({ kind: "error", text: errorMessage(error, "Skishes could not clear the feed.") });
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    const ok = await confirmAction({
      title:
        threadCount > 0
          ? `Delete ${agent.name} and its ${threadCount} thread${threadCount === 1 ? "" : "s"}?`
          : `Delete ${agent.name}?`,
      body: "Its workspace moves to Skishes' trash folder.",
      confirmLabel: "Delete",
      danger: true,
    });
    if (!ok) return;
    setBusy(true);
    await removeAgent(agent.id);
    setBusy(false);
  };

  return (
    <section className="profile-card profile-danger" aria-labelledby="danger-heading">
      <div className="profile-card-head"><h3 id="danger-heading">Danger zone</h3></div>
      <div className="profile-card-body">
        <div className="proposal-actions">
          <button type="button" className="button danger" disabled={busy} onClick={() => void clearFeed()}>Clear feed</button>
          <button type="button" className="button danger" disabled={busy} onClick={() => void remove()}>Delete {agent.name}</button>
        </div>
        {message && (
          <p className={`field-note${message.kind === "error" ? " error" : ""}`} role={message.kind === "error" ? "alert" : "status"}>
            {message.text}
          </p>
        )}
      </div>
    </section>
  );
}
