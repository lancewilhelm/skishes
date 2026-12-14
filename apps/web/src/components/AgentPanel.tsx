import { accessRows, randomAvatar, type AgentAvatar as Avatar, type AgentSummary } from "@skishes/protocol";
import { useEffect, useId, useRef, useState } from "react";
import {
  type AgentPanelSection,
  type AgentPanelView,
  clearAgentFeed,
  closeAgentPanel,
  openAgent,
  openAgentPanel,
  openSettings,
  removeAgent,
  saveAgent,
  useAuth,
  useHarnesses,
  useStore,
} from "../store.ts";
import { AgentAvatar } from "./AgentAvatar.tsx";
import { AgentVoicePane } from "./AgentVoicePane.tsx";
import { ArtifactsPane } from "./ArtifactsPane.tsx";
import { AvatarEditor } from "./AvatarEditor.tsx";
import { ConnectionsPane } from "./ConnectionsPane.tsx";
import { Icon, type IconName } from "./Icon.tsx";
import { MemoryPane } from "./MemoryPane.tsx";
import { ModelPickerField, type ModelPickerValue } from "./ModelPicker.tsx";
import { ScheduledTasksPane } from "./ScheduledTasksPane.tsx";
import { ToolsPane } from "./ToolsPane.tsx";
import { confirmAction } from "../confirm.ts";
import { newAgentChoice } from "../providers.ts";

const SECTIONS: Array<{ id: AgentPanelSection; label: string; icon: IconName }> = [
  { id: "profile", label: "Profile", icon: "user" },
  { id: "tasks", label: "Scheduled tasks", icon: "clock" },
  { id: "memory", label: "Memory", icon: "bookmark" },
  { id: "tools", label: "Tools", icon: "tool" },
  { id: "voice", label: "Voice", icon: "audio" },
  { id: "connections", label: "Connections", icon: "chat" },
  { id: "artifacts", label: "Artifacts", icon: "file" },
];

/** Dedicated modal window for creating, editing, and managing one agent. */
export function AgentPanel({ view }: { view: AgentPanelView }) {
  const dialog = useRef<HTMLDivElement>(null);
  const agents = useStore((s) => s.agents);
  // The Voice section appears once the person turns on local voice calls in Labs.
  const localVoice = useStore((s) => s.preferences.localVoice);
  const sections = SECTIONS.filter((section) => section.id !== "voice" || localVoice);
  const [notice, setNotice] = useState<string | null>(null);
  const noticeTimer = useRef<number | null>(null);

  const agent = view.mode === "edit" ? (agents.find((a) => a.id === view.agentId) ?? null) : null;

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) closeAgentPanel();
    };
    document.addEventListener("keydown", onKey);
    if (view.mode === "edit") dialog.current?.focus();
    return () => document.removeEventListener("keydown", onKey);
  }, [view.mode]);

  useEffect(() => {
    return () => {
      if (noticeTimer.current !== null) window.clearTimeout(noticeTimer.current);
    };
  }, []);

  const flashNotice = (text: string) => {
    setNotice(text);
    if (noticeTimer.current !== null) window.clearTimeout(noticeTimer.current);
    noticeTimer.current = window.setTimeout(() => setNotice(null), 1800);
  };

  if (view.mode === "edit" && !agent) return null;

  const title = agent ? agent.name : "New Skish";
  const subtitle = agent ? agent.harnessLabel : null;

  return (
    <div
      className="modal-scrim"
      onPointerDown={(event) => event.target === event.currentTarget && closeAgentPanel()}
    >
      <div
        className={`modal agent-modal${view.mode === "create" ? " compact" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-label={agent ? `${agent.name} settings` : "New Skish"}
        tabIndex={-1}
        ref={dialog}
      >
        <header className="modal-head">
          <div className="drawer-title">
            {agent && (
              <AgentAvatar agent={agent} size={32} className="agent-avatar" />
            )}
            <div className="drawer-title-text">
              <h2>{title}</h2>
              {subtitle && <p className="drawer-sub">{subtitle}</p>}
            </div>
          </div>
          <button
            type="button"
            className="icon-button"
            onClick={closeAgentPanel}
            aria-label="Close Skish settings"
          >
            <Icon name="close" />
          </button>
        </header>

        <div className="modal-body">
          {view.mode === "edit" && (
            <nav className="settings-nav" aria-label="Skish sections">
              {sections.map((section) => (
                <button
                  key={section.id}
                  type="button"
                  className={view.section === section.id ? "active" : ""}
                  aria-current={view.section === section.id ? "page" : undefined}
                  onClick={() => openAgentPanel({ mode: "edit", agentId: view.agentId, section: section.id })}
                >
                  <Icon name={section.icon} size={16} />
                  {section.label}
                </button>
              ))}
            </nav>
          )}

          <div className="settings-pane agent-modal-pane">
            {view.mode === "edit" && (
              <h3 className="settings-heading">{SECTIONS.find((section) => section.id === view.section)?.label}</h3>
            )}

            {(view.mode === "create" || view.section === "profile") && (
              <AgentProfileForm
                key={agent?.id ?? "new"}
                agent={agent}
                notice={notice}
                onFeedCleared={() => flashNotice("Feed cleared")}
                onSaved={(saved, created) => {
                  flashNotice(created ? "Created" : "Saved");
                  if (created) {
                    openAgent(saved.id);
                    openAgentPanel({ mode: "edit", agentId: saved.id, section: "profile" });
                  }
                }}
                onDeleted={closeAgentPanel}
              />
            )}

            {view.mode === "edit" && view.section === "tasks" && agent && (
              <ScheduledTasksPane key={agent.id} agent={agent} />
            )}

            {view.mode === "edit" && view.section === "memory" && agent && (
              <MemoryPane key={agent.id} agent={agent} />
            )}

            {view.mode === "edit" && view.section === "tools" && agent && (
              <ToolsPane key={agent.id} agent={agent} />
            )}

            {view.mode === "edit" && view.section === "voice" && localVoice && agent && (
              <AgentVoicePane key={agent.id} agent={agent} />
            )}

            {view.mode === "edit" && view.section === "connections" && agent && (
              <ConnectionsPane key={agent.id} agent={agent} />
            )}

            {view.mode === "edit" && view.section === "artifacts" && agent && (
              <ArtifactsPane key={agent.id} agent={agent} />
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function AgentProfileForm({
  agent,
  notice,
  onFeedCleared,
  onSaved,
  onDeleted,
}: {
  agent: AgentSummary | null;
  notice: string | null;
  onFeedCleared: () => void;
  onSaved: (agent: AgentSummary, created: boolean) => void;
  onDeleted: () => void;
}) {
  const harnesses = useHarnesses();
  const auth = useAuth();
  const canChangeNetwork = auth?.authRequired === true && auth.authenticated;
  const networkHintId = useId();
  const agentId = agent?.id ?? null;
  const threadCount = useStore((s) => (agentId ? s.threads.filter((t) => t.agentId === agentId && t.source !== "feed").length : 0));

  const preferred = useStore((s) => s.preferences.newAgentModel);
  // A new agent starts with the default model from Settings → Agents.
  const [start] = useState(() => agent ?? newAgentChoice(harnesses, preferred));

  const others = useStore((s) => s.agents).filter((item) => item.id !== agentId).map((item) => item.avatar);
  const [name, setName] = useState(agent?.name ?? "");
  // A new agent starts with a random bot that differs from the person's other agents.
  const [avatar, setAvatar] = useState<Avatar>(() => agent?.avatar ?? randomAvatar(others));
  // A picture uploads at once, so the saved agent's picture becomes the form's value too.
  useEffect(() => {
    if (agent?.avatar.kind === "image") setAvatar(agent.avatar);
  }, [agent?.avatar]);
  const [harness, setHarness] = useState(start.harness);
  const [model, setModel] = useState<string | null>(start.model);
  const [effort, setEffort] = useState<string | null>(start.effort);
  const [fast, setFast] = useState(start.fast);
  const [instructions, setInstructions] = useState(agent?.instructions ?? "");
  const [networkChoice, setNetworkChoice] = useState<boolean>();
  const [busy, setBusy] = useState(false);
  const [clearError, setClearError] = useState<string | null>(null);

  const applyChoice = (change: Partial<ModelPickerValue>) => {
    if (change.harness !== undefined) setHarness(change.harness);
    if (change.model !== undefined) setModel(change.model);
    if (change.effort !== undefined) setEffort(change.effort);
    if (change.fast !== undefined) setFast(change.fast);
  };

  const savedNetwork = agent?.network ?? true;
  const network = networkChoice ?? savedNetwork;
  const networkChanged = canChangeNetwork && network !== savedNetwork;
  const changed =
    !agent ||
    name !== agent.name ||
    harness !== agent.harness ||
    model !== agent.model ||
    effort !== agent.effort ||
    fast !== agent.fast ||
    instructions !== agent.instructions ||
    JSON.stringify(avatar) !== JSON.stringify(agent.avatar) ||
    networkChanged;

  const save = async () => {
    setBusy(true);
    const created = agent === null;
    const result = await saveAgent(agent?.id ?? null, {
      name, harness, model, effort, fast, instructions,
      ...(avatar.kind !== "image" ? { avatar } : {}),
      ...(networkChanged ? { network } : {}),
    });
    setBusy(false);
    if (result) {
      setNetworkChoice(undefined);
      onSaved(result, created);
    }
  };

  const remove = async () => {
    if (!agent) return;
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
    const removed = await removeAgent(agent.id);
    setBusy(false);
    if (removed) onDeleted();
  };

  const clearFeed = async () => {
    if (!agent) return;
    const ok = await confirmAction({
      title: `Clear ${agent.name}'s feed?`,
      body: "This permanently deletes the feed's messages, cards, and attachments. The next message starts a fresh conversation.",
      confirmLabel: "Clear feed",
      danger: true,
    });
    if (!ok) return;
    setBusy(true);
    setClearError(null);
    try {
      await clearAgentFeed(agent.id);
      onFeedCleared();
    } catch (error) {
      setClearError(error instanceof Error ? error.message : "Skishes could not clear the feed.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="drawer-form"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <div className="drawer-scroll">
        <div className="agent-profile-header">
          <AvatarEditor
            agent={agent}
            name={name || agent?.name || ""}
            value={avatar}
            others={others}
            onChange={setAvatar}
          />
          <div className="agent-profile-fields">
            <label className="field">
              <span>Name</span>
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="For example, Paper"
                maxLength={60}
                autoFocus={!agent}
                required
              />
            </label>

            <div className="field">
              <span>Model</span>
              <ModelPickerField
                value={{ harness, model, effort, fast }}
                onChange={applyChoice}
                note="The feed answers with this model. New threads start with it, and each thread can change its own."
              />
            </div>
          </div>
        </div>

        <label className="field">
          <span>Instructions</span>
          <textarea
            value={instructions}
            onChange={(e) => setInstructions(e.target.value)}
            rows={10}
            placeholder="Who is this Skish, and how should it answer?"
          />
        </label>

        <details className="access">
          <summary>Access</summary>
          <button
            type="button"
            className="toggle-row"
            role="switch"
            aria-label="Internet for commands"
            aria-checked={network}
            aria-describedby={networkHintId}
            disabled={!canChangeNetwork || busy}
            onClick={() => setNetworkChoice(!network)}
          >
            <span className={`toggle${network ? " on" : ""}`} aria-hidden="true" />
            <span>
              Internet for commands
              <span id={networkHintId} className="toggle-note">Web search works with this off.</span>
            </span>
          </button>
          {auth && !auth.authRequired && (
            <p className="field-note">
              Set a password in{" "}
              <button type="button" className="link" onClick={() => openSettings({ section: "account" })}>
                Account settings
              </button>{" "}
              to change this here.
            </p>
          )}
          {agent && <AccessSummary agent={agent} isOwner={auth?.person?.role !== "member"} />}
        </details>
        {clearError && <p className="field-note error" role="alert">{clearError}</p>}
      </div>

      <footer className="drawer-foot">
        {agent && (
          <>
            <button type="button" className="button danger" onClick={() => void remove()} disabled={busy}>
              Delete
            </button>
            <button type="button" className="button danger" onClick={() => void clearFeed()} disabled={busy}>
              Clear feed
            </button>
          </>
        )}
        <span className="spacer" />
        {notice && <span className="saved" role="status">{notice}</span>}
        <button type="submit" className="button primary" disabled={busy || !changed || !name.trim()}>
          {agent ? "Save" : "Create Skish"}
        </button>
      </footer>
    </form>
  );
}

function AccessSummary({ agent, isOwner }: { agent: AgentSummary; isOwner: boolean }) {
  return (
    <>
      <p className="field-note">What this Skish&apos;s commands can reach now:</p>
      <dl className="access-rows">
        {accessRows(agent.access).map((row) => (
          <div key={row.label}>
            <dt>{row.label}</dt>
            <dd>{row.value}</dd>
          </div>
        ))}
      </dl>
      <p className="field-note">
        {isOwner ? (
          <>
            Choose which Skishes may run commands on the host in{" "}
            <button type="button" className="link" onClick={() => openSettings({ section: "hostAccess" })}>
              Settings → Host access
            </button>
            .
          </>
        ) : (
          "Only the host owner can let a Skish run commands on the host."
        )}{" "}
        Set extra folders in the Skish’s <code>agent.json</code> file.
      </p>
    </>
  );
}
