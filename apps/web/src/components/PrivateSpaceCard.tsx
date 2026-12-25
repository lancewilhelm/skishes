import type { AgentSummary, LockCheck } from "@skishes/protocol";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { confirmAction } from "../confirm.ts";
import { useDialogEscape } from "../dialog-escape.ts";
import { errorMessage } from "../errors.ts";
import { checkLock, deleteProfileEntry, deleteSharedThread, moveIntoPrivateSpace, moveOutOfPrivateSpace, useAuth, useStore } from "../store.ts";
import { Icon } from "./Icon.tsx";
import { LockedProviderNote } from "./LockedProviderNote.tsx";
import { UnlockForm } from "./LockScreen.tsx";
import { PrivateNeedsSignIn } from "./PrivateNeedsSignIn.tsx";
import { SpaceSetup } from "./SpaceSetup.tsx";

/**
 * Moves a Skish into the private space or out of it, on the Skish's settings page. Before it moves in,
 * the card lists what stops it and what other Skishes and old copies already hold. When there is no
 * space yet, or it is locked, the card first sets it up or opens it.
 */
export function PrivateSpaceCard({ agent }: { agent: AgentSummary }) {
  const signInOff = useAuth()?.authRequired === false;
  const space = useStore((s) => s.privateSpace);
  const [open, setOpen] = useState(false);
  const [asking, setAsking] = useState<"setup" | "unlock" | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ text: string; error?: true } | null>(null);

  const move = async () => {
    setAsking(null);
    setBusy(true);
    const result = await moveIntoPrivateSpace(agent.id);
    setBusy(false);
    if (typeof result === "string") return setNote({ text: result, error: true });
    setOpen(false);
    const failed = result.backupsFailed;
    setNote({
      text: `Its plain copy is gone from skishes.db${result.backupsCleaned ? " and the update backups" : ""}.` + (failed.length
        ? ` Skishes could not clean ${failed.length === 1 ? "one update backup" : `${failed.length} update backups`} (${failed.join(", ")}), so delete ${failed.length === 1 ? "it" : "them"} from the backups folder.`
        : ""),
    });
  };

  const moveOut = async () => {
    const ok = await confirmAction({
      title: `Move ${agent.name} out of your private space?`,
      body: "Its chats, notes, scheduled tasks, and instructions go back to plain text on this host, and it shows with your other Skishes. This also locks the space.",
      confirmLabel: "Move out",
    });
    if (ok) await moveOutOfPrivateSpace(agent.id);
  };

  return (
    <section className="profile-card" aria-labelledby="private-space-heading">
      <div className="profile-card-head"><h3 id="private-space-heading">Private space</h3></div>
      {agent.locked ? (
        <div className="profile-row private-space-row">
          <div>
            {agent.name} is in your private space
            <div className="field-note" role={note ? "status" : undefined}>
              {note?.text ?? "Its chats, notes, and instructions are encrypted, and only the space's lock opens them."}
            </div>
          </div>
          <button type="button" className="button" onClick={() => void moveOut()}>Move out</button>
        </div>
      ) : signInOff ? (
        <div className="profile-card-body"><PrivateNeedsSignIn /></div>
      ) : open ? (
        <>
          <MoveInForm
            agent={agent}
            busy={busy}
            onMove={() => { setNote(null); if (space?.open) void move(); else setAsking(space ? "unlock" : "setup"); }}
            onDone={() => { setNote(null); setOpen(false); }}
          />
          {note?.error && <div className="profile-card-body"><p className="field-note error" role="alert">{note.text}</p></div>}
        </>
      ) : (
        <div className="profile-row private-space-row">
          <div>
            {agent.name} is with your other Skishes
            <div className="field-note">Move it into your private space to encrypt its chats, notes, and instructions, and to keep it out of sight.</div>
          </div>
          <button type="button" className="button" onClick={() => setOpen(true)}>Move in…</button>
        </div>
      )}
      {asking === "setup" && <SpaceSetup onClose={(made) => (made ? void move() : setAsking(null))} />}
      {asking === "unlock" && <UnlockDialog onUnlocked={() => void move()} onCancel={() => setAsking(null)} />}
    </section>
  );
}

function UnlockDialog({ onUnlocked, onCancel }: { onUnlocked: () => void; onCancel: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => dialog.current?.showModal(), []);
  useDialogEscape(onCancel);
  return createPortal(
    <dialog ref={dialog} className="lock-dialog" aria-labelledby="unlock-dialog-title" onCancel={(event) => event.preventDefault()}>
      <div className="lock-dialog-head">
        <span className="private-space-icon"><Icon name="lock" size={16} /></span>
        <h2 id="unlock-dialog-title">Open your private space</h2>
      </div>
      <UnlockForm onUnlocked={onUnlocked} onCancel={onCancel} />
    </dialog>,
    document.body,
  );
}

function MoveInForm({ agent, busy, onMove, onDone }: {
  agent: AgentSummary;
  busy: boolean;
  onMove: () => void;
  onDone: () => void;
}) {
  const [check, setCheck] = useState<LockCheck | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reload = () => {
    checkLock(agent.id).then(setCheck, (failure: unknown) => setError(errorMessage(failure)));
  };
  useEffect(reload, [agent.id]);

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
        {check.attachments > 0 && ` Its ${check.attachments === 1 ? "attachment is" : `${check.attachments} attachments are`} deleted, because a private Skish keeps no files.`}
        {" "}In the private space, it cannot use files, commands, skills, or other Skishes.
      </p>
      {check.connections.length > 0 && (
        <p className="field-note">
          A private Skish starts with no connections, so this turns off {listNames(check.connections)}. You can turn on the
          ones that you want again under Tools in its settings. What it sends to them leaves the vault.
        </p>
      )}
      <LockedProviderNote harness={agent.harness} />
      {check.blockers.length > 0 && (
        <div className="notice warn lock-blockers" role="alert">
          <p>{agent.name} cannot move yet:</p>
          <ul className="lock-list">
            {check.blockers.map((blocker) => <li key={blocker}>{blocker}</li>)}
          </ul>
        </div>
      )}
      {shared > 0 && (
        <div className="lock-shared">
          <p className="field-note">
            Other Skishes already read these, and they do not move with {agent.name}. Delete any that you want gone.
            {check.sharedThreads.some((thread) => thread.kind === "group") && ` ${agent.name} leaves its groups when it moves.`}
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
          <button type="button" className="button primary" disabled={busy} onClick={onMove}>{busy ? "Encrypting…" : "Move in"}</button>
        )}
        <button type="button" className="button" disabled={busy} onClick={() => onDone()}>Cancel</button>
      </div>
    </div>
  );
}

/** Names in a sentence, such as "Gmail, Notes, and Home". */
function listNames(names: string[]): string {
  return new Intl.ListFormat("en", { type: "conjunction" }).format(names);
}
