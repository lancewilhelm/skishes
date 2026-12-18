import {
  MAX_MEMORY_LIMIT,
  MAX_NUDGE_INTERVAL,
  MIN_MEMORY_LIMIT,
  type AgentSummary,
  type MemoryBlock,
  type MemoryEntry,
} from "@skishes/protocol";
import { useEffect, useState } from "react";
import {
  addMemory,
  closeAgentPanel,
  editMemory,
  loadAgentMemory,
  openYou,
  openThread,
  removeMemory,
  saveAgentMemorySettings,
  useAgentMemory,
  useStore,
} from "../store.ts";
import { Icon } from "./Icon.tsx";
import { MemoryProposalCard, memoryAutoSaveDescription } from "./MemoryProposals.tsx";

export interface MemoryBlockInfo {
  id: MemoryBlock;
  title: string;
  hint: string;
  placeholder: string;
}

/** The person's About you block, which About you on the You page shows and edits. */
export const ABOUT_YOU_BLOCK: MemoryBlockInfo = {
  id: "profile",
  title: "About you",
  hint: "What all of your Skishes know about you: people, places, routines, and preferences that apply everywhere. Each Skish reads it and can update it.",
  placeholder: "For example: Prefers morning flights and direct routes.",
};

const NOTES_BLOCK: MemoryBlockInfo = {
  id: "notes",
  title: "Skish notes",
  hint: "What only this Skish needs for its work: how tasks are done, where things live, and what to avoid.",
  placeholder: "For example: Keep the morning briefing under 2 pages.",
};

/**
 * An agent's memory: its own Skish notes, and a summary of the person's About you block with a
 * link to About you on the You page, where all of the person's agents' shared entries are managed.
 */
export function MemoryPane({ agent }: { agent: AgentSummary }) {
  const snapshot = useAgentMemory(agent.id);
  const [notesLimit, setNotesLimit] = useState(String(agent.memory.notesLimit));
  const [nudgeInterval, setNudgeInterval] = useState(String(agent.memory.nudgeInterval));
  const [savingLimits, setSavingLimits] = useState(false);
  const [limitsSaved, setLimitsSaved] = useState(false);

  useEffect(() => {
    void loadAgentMemory(agent.id);
  }, [agent.id]);

  useEffect(() => {
    setNotesLimit(String(agent.memory.notesLimit));
    setNudgeInterval(String(agent.memory.nudgeInterval));
  }, [agent.memory.notesLimit, agent.memory.nudgeInterval]);

  const openSourceThread = (threadId: string) => {
    closeAgentPanel();
    openThread(threadId);
  };

  const limitsChanged =
    Number(notesLimit) !== agent.memory.notesLimit || Number(nudgeInterval) !== agent.memory.nudgeInterval;

  const saveLimits = async (event: React.FormEvent) => {
    event.preventDefault();
    setSavingLimits(true);
    setLimitsSaved(false);
    const ok = await saveAgentMemorySettings(agent.id, {
      notesLimit: Number(notesLimit),
      nudgeInterval: Number(nudgeInterval),
    });
    setSavingLimits(false);
    if (ok) {
      setLimitsSaved(true);
      window.setTimeout(() => setLimitsSaved(false), 1800);
    }
  };

  // This agent's own proposals. Ones from other agents that would change About you are in Settings.
  const proposed = snapshot ? snapshot.proposed.filter((entry) => entry.block === "notes" || entry.agentId === agent.id) : [];
  const profile = snapshot?.usage.profile;
  const notes = snapshot?.usage.notes ?? { used: 0, limit: agent.memory.notesLimit, count: 0 };

  return (
    <div className="drawer-scroll memory-pane">
      <p className="tasks-intro">
        Skish notes belong only to {agent.name}. About you is shared by all of your Skishes. Both follow {agent.name}{" "}
        across providers, and entries are copied into each new conversation when it starts.
      </p>

      {proposed.length > 0 && (
        <section className="memory-section">
          <div className="memory-section-head">
            <h3>
              Pending proposals <span className="sidebar-count">{proposed.length}</span>
            </h3>
          </div>
          <div className="proposal-list">
            {proposed.map((proposal) => (
              <MemoryProposalCard key={proposal.id} proposal={proposal} onOpenThread={openSourceThread} />
            ))}
          </div>
        </section>
      )}

      <section className="memory-block memory-shared">
        <div className="memory-block-head">
          <div>
            <h3>About you</h3>
            <p className="memory-block-hint">
              Shared by all of your Skishes.
              {profile && (
                <>
                  {" "}
                  {profile.count === 1 ? "1 entry" : `${profile.count.toLocaleString("en-US")} entries`},{" "}
                  {profile.used.toLocaleString("en-US")} / {profile.limit.toLocaleString("en-US")} chars.
                </>
              )}
            </p>
          </div>
          <button type="button" className="task-btn" onClick={() => openYou()}>
            Open on your profile
          </button>
        </div>
      </section>

      <MemoryBlockSection
        block={NOTES_BLOCK}
        used={notes.used}
        limit={notes.limit}
        entries={snapshot ? snapshot.active.filter((e) => e.block === "notes") : []}
        onAdd={(text) => addMemory(agent.id, "notes", text)}
      />

      <MemoryAutoSave agent={agent} />

      <details className="access memory-limits">
        <summary>Limits and reminders</summary>
        <form className="memory-limits-form" onSubmit={(e) => void saveLimits(e)}>
          <div className="memory-limits-grid">
            <label className="field">
              <span>Skish notes limit (chars)</span>
              <input
                type="number"
                min={MIN_MEMORY_LIMIT}
                max={MAX_MEMORY_LIMIT}
                value={notesLimit}
                onChange={(e) => setNotesLimit(e.target.value)}
                required
              />
            </label>
            <label className="field">
              <span>Reminder every N messages</span>
              <input
                type="number"
                min={0}
                max={MAX_NUDGE_INTERVAL}
                value={nudgeInterval}
                onChange={(e) => setNudgeInterval(e.target.value)}
                required
              />
            </label>
          </div>
          <p className="field-note">
            Set the reminder interval to 0 to turn off memory reminders during chats and voice calls. The About you limit
            is in Settings, because all of your Skishes share it.
          </p>
          <div className="memory-limits-actions">
            {limitsSaved && <span className="saved">Saved</span>}
            <button type="submit" className="button primary" disabled={savingLimits || !limitsChanged}>
              Save limits
            </button>
          </div>
        </form>
      </details>
    </div>
  );
}

/** One memory block with its usage meter, its entries, and an Add form. */
export function MemoryBlockSection({
  block,
  used,
  limit,
  entries,
  onAdd,
  showSource = false,
}: {
  block: MemoryBlockInfo;
  used: number;
  limit: number;
  entries: MemoryEntry[];
  onAdd: (text: string) => Promise<boolean>;
  /** Says under each entry who saved it, for a block that several agents share. */
  showSource?: boolean;
}) {
  const [adding, setAdding] = useState(false);
  const [newText, setNewText] = useState("");
  const [busy, setBusy] = useState(false);

  const ratio = limit > 0 ? Math.min(1, used / limit) : 0;
  const nearFull = ratio >= 0.85;

  const submitAdd = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!newText.trim()) return;
    setBusy(true);
    const ok = await onAdd(newText);
    setBusy(false);
    if (ok) {
      setNewText("");
      setAdding(false);
    }
  };

  return (
    <section className="memory-block">
      <div className="memory-block-head">
        <div>
          <h3>{block.title}</h3>
          <p className="memory-block-hint">{block.hint}</p>
        </div>
        <button
          type="button"
          className="task-btn"
          onClick={() => setAdding((v) => !v)}
          aria-label={`Add ${block.title.toLowerCase()} memory`}
        >
          <Icon name="plus" size={13} />
          Add
        </button>
      </div>

      <div className="memory-meter-row">
        <div className="memory-meter" aria-hidden="true">
          <div className={`memory-meter-fill${nearFull ? " warn" : ""}`} style={{ width: `${ratio * 100}%` }} />
        </div>
        <span className={`memory-usage${nearFull ? " warn" : ""}`}>
          {used.toLocaleString("en-US")} / {limit.toLocaleString("en-US")} chars
        </span>
      </div>

      {adding && (
        <form className="memory-add-form" onSubmit={(e) => void submitAdd(e)}>
          <textarea
            value={newText}
            onChange={(e) => setNewText(e.target.value)}
            placeholder={block.placeholder}
            rows={2}
            autoFocus
          />
          <div className="memory-entry-actions">
            <button type="submit" className="button primary proposal-btn" disabled={busy || !newText.trim()}>
              Save
            </button>
            <button
              type="button"
              className="button proposal-btn"
              disabled={busy}
              onClick={() => {
                setAdding(false);
                setNewText("");
              }}
            >
              Cancel
            </button>
          </div>
        </form>
      )}

      {entries.length === 0 ? (
        <p className="memory-empty">Nothing saved in {block.title} yet.</p>
      ) : (
        <ul className="memory-list">
          {entries.map((entry) => (
            <MemoryEntryRow key={entry.id} entry={entry} showSource={showSource} />
          ))}
        </ul>
      )}
    </section>
  );
}

function MemoryEntryRow({ entry, showSource }: { entry: MemoryEntry; showSource: boolean }) {
  const agentName = useStore((s) => s.agents.find((agent) => agent.id === entry.agentId)?.name ?? null);
  // An entry that the person added, in Settings or in an agent's Memory section, is theirs.
  const source = !showSource ? null : entry.source.kind === "person" ? "Added by you" : agentName ? `Saved by ${agentName}` : null;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(entry.text);
  const [busy, setBusy] = useState(false);

  const save = async () => {
    if (!draft.trim()) return;
    setBusy(true);
    const ok = await editMemory(entry, draft);
    setBusy(false);
    if (ok) setEditing(false);
  };

  const remove = async () => {
    setBusy(true);
    await removeMemory(entry);
    setBusy(false);
  };

  return (
    <li className={`memory-entry${entry.flaggedReason ? " flagged" : ""}`}>
      {editing ? (
        <div className="memory-edit-box">
          <textarea value={draft} onChange={(e) => setDraft(e.target.value)} rows={3} autoFocus />
          <div className="memory-entry-actions">
            <button type="button" className="button primary proposal-btn" disabled={busy || !draft.trim()} onClick={() => void save()}>
              Save
            </button>
            <button
              type="button"
              className="button proposal-btn"
              disabled={busy}
              onClick={() => {
                setDraft(entry.text);
                setEditing(false);
              }}
            >
              Cancel
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className="memory-entry-body">
            <p className="memory-entry-text">{entry.text}</p>
            {source && <p className="memory-entry-source">{source}</p>}
            {entry.flaggedReason && (
              <p className="memory-flag-note">
                <Icon name="alert" size={13} />
                <span>Withheld from model: {entry.flaggedReason}</span>
              </p>
            )}
          </div>
          <div className="memory-row-tools">
            <button
              type="button"
              className="icon-button small"
              aria-label="Edit memory"
              title="Edit"
              disabled={busy}
              onClick={() => {
                setDraft(entry.text);
                setEditing(true);
              }}
            >
              <Icon name="edit" size={14} />
            </button>
            <button
              type="button"
              className="icon-button small"
              aria-label="Delete memory"
              title="Delete"
              disabled={busy}
              onClick={() => void remove()}
            >
              <Icon name="trash" size={14} />
            </button>
          </div>
        </>
      )}
    </li>
  );
}

/** The person's choice to let this agent save memory without a proposal card for each change. */
function MemoryAutoSave({ agent }: { agent: AgentSummary }) {
  const [saving, setSaving] = useState(false);
  return (
    <section className="memory-section memory-auto-save">
      <label className="integration-check">
        <input
          type="checkbox"
          checked={agent.memory.autoSave}
          disabled={saving}
          onChange={async (event) => {
            setSaving(true);
            await saveAgentMemorySettings(agent.id, { autoSave: event.target.checked });
            setSaving(false);
          }}
        />
        <span>
          <span className="integration-service-name">Save memory without asking</span>
          <span className="tool-card-desc">
            {memoryAutoSaveDescription(agent.name, true)}
          </span>
        </span>
      </label>
    </section>
  );
}
