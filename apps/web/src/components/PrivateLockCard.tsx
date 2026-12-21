import { type AgentSummary, type LockCheck, PASSCODE_MIN_LENGTH } from "@skishes/protocol";
import { type FormEvent, useEffect, useState } from "react";
import { confirmAction } from "../confirm.ts";
import { errorMessage } from "../errors.ts";
import { addLock, checkLock, deleteProfileEntry, deleteSharedThread, removeLock } from "../store.ts";
import { Field } from "./Field.tsx";
import { LockedProviderNote } from "./LockedProviderNote.tsx";
import { RecoveryKey } from "./RecoveryKey.tsx";

/**
 * Locks a Skish that already has history, or removes a lock, on the Skish's settings page. Before
 * a lock, it lists what stops it and what other Skishes and old copies already hold.
 */
export function PrivateLockCard({ agent }: { agent: AgentSummary }) {
  const [open, setOpen] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  // The card holds the new recovery key, because the Skish counts as locked as soon as the lock ends.
  const [locked, setLocked] = useState<{ recoveryKey: string; text: string } | null>(null);
  return (
    <section className="profile-card" aria-labelledby="private-lock-heading">
      <div className="profile-card-head"><h3 id="private-lock-heading">Private lock</h3></div>
      {locked ? (
        <RecoveryKey agentName={agent.name} value={locked.recoveryKey} onDone={() => { setDone(locked.text); setLocked(null); }} />
      ) : open ? (
        agent.locked ? (
          <RemoveLockForm agent={agent} onDone={(text) => { setOpen(false); setDone(text); }} />
        ) : (
          <AddLockForm agent={agent} onLocked={(result) => { setOpen(false); setLocked(result); }} onDone={(text) => { setOpen(false); setDone(text); }} />
        )
      ) : (
        <div className="profile-row">
          <div>
            {agent.locked ? `${agent.name} is locked` : `${agent.name} is not locked`}
            <div className="field-note" role={done ? "status" : undefined}>
              {done ?? (agent.locked
                ? "Its chats, notes, and instructions are in an encrypted vault that only its passcode opens."
                : "Lock it to keep its chats, notes, and instructions in an encrypted vault that only its own passcode opens.")}
            </div>
          </div>
          <button type="button" className="button" onClick={() => { setDone(null); setOpen(true); }}>
            {agent.locked ? "Remove the lock" : `Lock ${agent.name}`}
          </button>
        </div>
      )}
    </section>
  );
}

function AddLockForm({ agent, onLocked, onDone }: {
  agent: AgentSummary;
  onLocked: (result: { recoveryKey: string; text: string }) => void;
  onDone: (text: string | null) => void;
}) {
  const [check, setCheck] = useState<LockCheck | null>(null);
  const [passcode, setPasscode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reload = () => {
    checkLock(agent.id).then(setCheck, (failure: unknown) => setError(errorMessage(failure)));
  };
  useEffect(reload, [agent.id]);

  const lock = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    const result = await addLock(agent.id, passcode);
    setBusy(false);
    if (typeof result === "string") {
      setError(result);
      return;
    }
    setPasscode("");
    const failed = result.backupsFailed.length
      ? ` Skishes could not clean ${result.backupsFailed.length === 1 ? "one update backup" : `${result.backupsFailed.length} update backups`} (${result.backupsFailed.join(", ")}), so delete ${result.backupsFailed.length === 1 ? "it" : "them"} from the backups folder.`
      : "";
    onLocked({
      recoveryKey: result.recoveryKey,
      text: `${agent.name} is locked, and its plain copy is gone from skishes.db${result.backupsCleaned ? " and the update backups" : ""}.${failed}`,
    });
  };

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
    <form className="profile-card-body profile-form" onSubmit={(event) => void lock(event)}>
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
      {check.blockers.length === 0 && (
        <Field label={`New passcode for ${agent.name}`} type="password" autoComplete="new-password" value={passcode} disabled={busy} required
          minLength={PASSCODE_MIN_LENGTH} onChange={(event) => setPasscode(event.target.value)} />
      )}
      {error && <p className="field-note error" role="alert">{error}</p>}
      <div className="proposal-actions">
        {check.blockers.length === 0 && (
          <button type="submit" className="button primary" disabled={busy || [...passcode].length < PASSCODE_MIN_LENGTH}>{busy ? "Locking…" : `Lock ${agent.name}`}</button>
        )}
        <button type="button" className="button" disabled={busy} onClick={() => onDone(null)}>Cancel</button>
      </div>
    </form>
  );
}

function RemoveLockForm({ agent, onDone }: { agent: AgentSummary; onDone: (text: string | null) => void }) {
  const [passcode, setPasscode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const remove = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    const failure = await removeLock(agent.id, passcode);
    setBusy(false);
    if (failure) {
      setError(failure);
      return;
    }
    onDone(`${agent.name} is no longer locked.`);
  };

  return (
    <form className="profile-card-body profile-form" onSubmit={(event) => void remove(event)}>
      <p className="field-note">
        {agent.name}'s chats, notes, scheduled tasks, and instructions move back into skishes.db as plain text, and its vault file is
        deleted. Other Skishes can then see it again.
      </p>
      <Field label={`${agent.name}'s passcode`} type="password" autoComplete="current-password" value={passcode} disabled={busy} required
        onChange={(event) => setPasscode(event.target.value)} />
      {error && <p className="field-note error" role="alert">{error}</p>}
      <div className="proposal-actions">
        <button type="submit" className="button danger" disabled={busy || !passcode}>{busy ? "Removing…" : "Remove the lock"}</button>
        <button type="button" className="button" disabled={busy} onClick={() => onDone(null)}>Cancel</button>
      </div>
    </form>
  );
}
