import type { AgentSummary, LockCheck } from "@skishes/protocol";
import { useEffect, useRef, useState } from "react";
import { confirmAction } from "../confirm.ts";
import { errorMessage } from "../errors.ts";
import { addLock, checkLock, deleteProfileEntry, deleteSharedThread, loadLockStatus, lockSetupOpened, useStore } from "../store.ts";
import { LockedProviderNote } from "./LockedProviderNote.tsx";
import { LockDialog, type LockOutcome } from "./LockDialog.tsx";
import { ManageLock, shortDate, StrengthPill } from "./ManageLock.tsx";

/**
 * Locks a Skish that already has history, or removes a lock, on the Skish's settings page. Before
 * a lock, it lists what stops it and what other Skishes and old copies already hold.
 */
export function PrivateLockCard({ agent }: { agent: AgentSummary }) {
  const [open, setOpen] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  // The card holds the lock dialog, because the Skish counts as locked as soon as its first step ends.
  const [locking, setLocking] = useState(false);
  const [managing, setManaging] = useState(false);
  const outcome = useRef<string | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  // **Add a lock** in the Skish's ⋯ menu opens this form and brings it into view.
  const requested = useStore((s) => s.lockSetup === agent.id);
  const [reveal, setReveal] = useState(false);
  useEffect(() => {
    if (!requested) return;
    lockSetupOpened();
    setDone(null);
    setOpen(true);
    setReveal(true);
  }, [requested]);
  const showForm = () => {
    if (!reveal) return;
    setReveal(false);
    heading.current?.focus({ preventScroll: true });
    heading.current?.closest("section")?.scrollIntoView({ block: "start" });
  };

  const lock = async (passcode: string): Promise<LockOutcome> => {
    const result = await addLock(agent.id, passcode);
    if (typeof result === "string") return result;
    const failed = result.backupsFailed.length
      ? ` Skishes could not clean ${result.backupsFailed.length === 1 ? "one update backup" : `${result.backupsFailed.length} update backups`} (${result.backupsFailed.join(", ")}), so delete ${result.backupsFailed.length === 1 ? "it" : "them"} from the backups folder.`
      : "";
    outcome.current = `${agent.name} is locked, and its plain copy is gone from skishes.db${result.backupsCleaned ? " and the update backups" : ""}.${failed}`;
    return { agentId: agent.id, recoveryKey: result.recoveryKey };
  };

  return (
    <section className="profile-card private-lock-card" aria-labelledby="private-lock-heading">
      <div className="profile-card-head"><h3 id="private-lock-heading" ref={heading} tabIndex={-1}>Private lock</h3></div>
      {agent.locked ? (
        <LockedSummary agent={agent} done={done} onManage={() => { setDone(null); setManaging(true); }} />
      ) : open && !locking ? (
        <AddLockForm agent={agent} reveal={reveal} onReveal={showForm} onLock={() => setLocking(true)} onDone={(text) => { setOpen(false); setDone(text); }} />
      ) : (
        <div className="profile-row">
          <div>
            {agent.name} is not locked
            <div className="field-note" role={done ? "status" : undefined}>
              {done ?? "Lock it to keep its chats, notes, and instructions in an encrypted vault that only its own passcode opens."}
            </div>
          </div>
          <button type="button" className="button" onClick={() => { setDone(null); setOpen(true); }}>{`Lock ${agent.name}`}</button>
        </div>
      )}
      {managing && <ManageLock agent={agent} onClose={(text) => { setManaging(false); setDone(text); }} />}
      {locking && (
        <LockDialog
          agent={agent}
          lock={lock}
          onClose={(agentId) => {
            setLocking(false);
            if (!agentId) return;
            setOpen(false);
            setDone(outcome.current);
          }}
        />
      )}
    </section>
  );
}

function AddLockForm({ agent, reveal, onReveal, onLock, onDone }: {
  agent: AgentSummary;
  /** Whether to bring the form into view once it has its full height. */
  reveal: boolean;
  onReveal: () => void;
  onLock: () => void;
  onDone: (text: string | null) => void;
}) {
  const [check, setCheck] = useState<LockCheck | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reload = () => {
    checkLock(agent.id).then(setCheck, (failure: unknown) => setError(errorMessage(failure)));
  };
  useEffect(reload, [agent.id]);
  const ready = check !== null || error !== null;
  useEffect(() => {
    if (ready && reveal) onReveal();
  }, [ready, reveal]);

  const removeThread = async (thread: LockCheck["sharedThreads"][number]) => {
    const ok = await confirmAction({
      title: `Delete "${thread.title}"?`,
      body: thread.kind === "group" ? "This deletes the group's conversation for every Skish in it." : "This deletes the conversation for both Skishes.",
      confirmLabel: "Delete",
      danger: true,
    });
    if (ok && (await deleteSharedThread(thread.id))) reload();
  };

  const removeEntry = async (id: string) => {
    if (await deleteProfileEntry(id)) reload();
  };

  if (!check) {
    return (
      <div className="profile-card-body">
        {error ? <p className="field-note error" role="alert">{error}</p> : <p className="field-note">Checking {agent.name}…</p>}
      </div>
    );
  }
  const shared = check.sharedThreads.length + check.sharedMemories.length;
  return (
    <div className="profile-card-body profile-form">
      <p className="field-note">
        Skishes moves {agent.name}'s chats, notes, scheduled tasks, and instructions into an encrypted vault, then rewrites skishes.db
        and the update backups so that no plain copy stays in them.
        {check.attachments > 0 && ` Its ${check.attachments === 1 ? "attachment is" : `${check.attachments} attachments are`} deleted, because a locked Skish keeps no files.`}
        {" "}After the lock, it cannot use files, commands, skills, or other Skishes.
      </p>
      <LockedProviderNote harness={agent.harness} />
      {check.blockers.length > 0 && (
        <div className="notice warn lock-blockers" role="alert">
          <p>{agent.name} cannot be locked yet:</p>
          <ul className="lock-list">
            {check.blockers.map((blocker) => <li key={blocker}>{blocker}</li>)}
          </ul>
        </div>
      )}
      {shared > 0 && (
        <div className="lock-shared">
          <p className="field-note">
            Other Skishes already read these, and a lock does not move them. Delete any that you want gone.
            {check.sharedThreads.some((thread) => thread.kind === "group") && ` ${agent.name} leaves its groups when it is locked.`}
          </p>
          <ul className="lock-list">
            {check.sharedThreads.map((thread) => (
              <li key={thread.id}>
                <span>{thread.kind === "group" ? "Group" : "Chat with a Skish"}: {thread.title}</span>
                <button type="button" className="button" onClick={() => void removeThread(thread)}>Delete</button>
              </li>
            ))}
            {check.sharedMemories.map((entry) => (
              <li key={entry.id}>
                <span>About you: {entry.text}</span>
                <button type="button" className="button" onClick={() => void removeEntry(entry.id)}>Delete</button>
              </li>
            ))}
          </ul>
        </div>
      )}
      <p className="field-note">
        {check.backups > 0
          ? `Skishes also cleans ${check.backups === 1 ? "the update backup" : `the ${check.backups} update backups`} in its data folder. `
          : ""}
        Copies that Skishes did not make, such as Time Machine or a backup of the data folder, still hold plain text.
      </p>
      {error && <p className="field-note error" role="alert">{error}</p>}
      <div className="proposal-actions">
        {check.blockers.length === 0 && (
          <button type="button" className="button primary" onClick={onLock}>{`Lock ${agent.name}`}</button>
        )}
        <button type="button" className="button" onClick={() => onDone(null)}>Cancel</button>
      </div>
    </div>
  );
}

/** One line for a locked Skish: how strong its passcode is, its recovery key's date, and its passkeys. */
function LockedSummary({ agent, done, onManage }: { agent: AgentSummary; done: string | null; onManage: () => void }) {
  const status = useStore((s) => s.lockStatus[agent.id] ?? null);
  useEffect(() => {
    void loadLockStatus(agent.id).catch(() => {});
  }, [agent.id]);
  const passkeys = status?.passkeys.map((passkey) => passkey.label) ?? [];
  return (
    <div className="profile-row">
      <div>
        <div className="lock-summary-title">
          {agent.name} is locked {status && <StrengthPill strength={status.strength} suffix=" passcode" />}
        </div>
        <div className="field-note" role={done ? "status" : undefined}>
          {done ?? (status
            ? `Recovery key made ${shortDate(status.recoveryKeyMadeAt)} · ${passkeys.length ? `Passkeys: ${passkeys.join(", ")}` : "No passkeys"}`
            : "Its chats, notes, and instructions are in an encrypted vault that only its passcode opens.")}
        </div>
      </div>
      <button type="button" className="button" onClick={onManage}>Manage</button>
    </div>
  );
}
