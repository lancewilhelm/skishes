import { memoryBlockLabel, type MemoryEntry } from "@skishes/protocol";
import { useState } from "react";
import { approveMemoryProposal, rejectMemoryProposal, saveAgentMemorySettings, useStore } from "../store.ts";
import { AlwaysAllowButton } from "./AlwaysAllowButton.tsx";
import { Icon } from "./Icon.tsx";

const ACTION_LABEL: Record<string, string> = {
  add: "Add",
  replace: "Update",
  remove: "Remove",
};

export function MemoryProposalCard({
  proposal,
  onOpenThread,
}: {
  proposal: MemoryEntry;
  onOpenThread?: (threadId: string) => void;
}) {
  const action = proposal.proposedAction ?? "add";
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(proposal.text);
  const [busy, setBusy] = useState(false);
  const agentName = useStore((s) => s.agents.find((agent) => agent.id === proposal.agentId)?.name ?? null);

  const sourceThreadId =
    proposal.source.kind === "schedule" || proposal.source.kind === "thread" ? proposal.source.threadId : null;

  const approve = async () => {
    setBusy(true);
    const ok = await approveMemoryProposal(proposal, editing ? { text: draft } : undefined);
    setBusy(false);
    if (ok) setEditing(false);
  };

  /** Approves this proposal, then lets its agent save memory without asking from now on. */
  const approveAlways = async () => {
    setBusy(true);
    const ok = await approveMemoryProposal(proposal, editing ? { text: draft } : undefined);
    if (ok) await saveAgentMemorySettings(proposal.agentId, { autoSave: true });
    setBusy(false);
  };

  const reject = async () => {
    setBusy(true);
    await rejectMemoryProposal(proposal);
    setBusy(false);
  };

  return (
    <article className="proposal-card">
      <div className="proposal-head">
        <span className="proposal-title">
          <Icon name="bookmark" size={14} />
          <span>Memory proposal</span>
          <span className="proposal-pill">{ACTION_LABEL[action] ?? "Add"}</span>
          <span className="proposal-pill subtle">{memoryBlockLabel(proposal.block)}</span>
        </span>
        {onOpenThread && sourceThreadId && (
          <button type="button" className="link proposal-link" onClick={() => onOpenThread(sourceThreadId)}>
            Open thread
          </button>
        )}
      </div>

      {proposal.targetText && (action === "replace" || action === "remove") && (
        <p className="proposal-old">
          <span className="proposal-diff-label">{action === "remove" ? "Removing:" : "Current:"}</span>{" "}
          {proposal.targetText}
        </p>
      )}

      {action !== "remove" &&
        (editing ? (
          <textarea
            className="proposal-editor"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            rows={3}
            autoFocus
          />
        ) : (
          <p className="proposal-text">{proposal.text}</p>
        ))}

      {proposal.flaggedReason && (
        <div className="notice error proposal-flag">
          <Icon name="alert" size={15} />
          <span>{proposal.flaggedReason}</span>
        </div>
      )}

      <div className="proposal-actions">
        <button
          type="button"
          className="button primary proposal-btn"
          disabled={busy || (editing && !draft.trim())}
          onClick={() => void approve()}
        >
          <Icon name="check" size={13} />
          {editing ? "Approve edit" : action === "remove" ? "Approve removal" : "Approve"}
        </button>
        {action !== "remove" &&
          (editing ? (
            <button
              type="button"
              className="button proposal-btn"
              disabled={busy}
              onClick={() => {
                setDraft(proposal.text);
                setEditing(false);
              }}
            >
              Cancel
            </button>
          ) : (
            <button
              type="button"
              className="button proposal-btn"
              disabled={busy}
              onClick={() => {
                setDraft(proposal.text);
                setEditing(true);
              }}
            >
              <Icon name="edit" size={13} />
              Edit
            </button>
          ))}
        {agentName && (
          <AlwaysAllowButton
            option={{ id: "memory", label: "Always allow", description: memoryAutoSaveDescription(agentName) }}
            busy={busy || (editing && !draft.trim())}
            onChoose={() => void approveAlways()}
          />
        )}
        <button type="button" className="button proposal-btn" disabled={busy} onClick={() => void reject()}>
          Reject
        </button>
      </div>
    </article>
  );
}

/** What letting an agent save memory without asking means, shown on the card and in its Memory settings. */
export function memoryAutoSaveDescription(agentName: string, inSettings = false): string {
  return `${agentName} saves, changes, and removes memory at once instead of asking you first. ` +
    "That includes changes from scheduled runs, from conversations that another Skish started, and changes that repeat " +
    "an email, a web page, or other outside content, which could plant a false fact or an instruction. " +
    "Changes to About you reach all of your Skishes. Skishes still refuses entries that look like injected instructions." +
    (inSettings ? "" : ` You can read and delete every entry, and turn this off, in ${agentName}'s Memory settings.`);
}
