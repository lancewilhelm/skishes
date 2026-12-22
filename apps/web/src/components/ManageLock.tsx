import type { AgentSummary, LockStatus, PasscodeStrength } from "@skishes/protocol";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { accentScope } from "../accent.ts";
import { useDialogEscape } from "../dialog-escape.ts";
import { deviceUnlock, passkeySupport } from "../passkey.ts";
import { addPasskey, changeLockPasscode, loadLockStatus, newRecoveryKey, removeLock, removePasskey, useStore } from "../store.ts";
import { AgentAvatar } from "./AgentAvatar.tsx";
import { Field } from "./Field.tsx";
import { Icon } from "./Icon.tsx";
import { newPasscodeProblem, PasscodeInput } from "./PasscodeInput.tsx";
import { Segments } from "./Segments.tsx";

type View = "list" | "change" | "recovery" | "passkey" | "remove";
type Support = Awaited<ReturnType<typeof passkeySupport>>;

export const STRENGTH_LABEL: Record<PasscodeStrength, string> = { weak: "Weak", fair: "Fair", strong: "Strong", "very strong": "Very strong" };

export function shortDate(time: number): string {
  return new Date(time).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

/** The pill that says how strong a private Skish's passcode is. */
export function StrengthPill({ strength, suffix = "" }: { strength: PasscodeStrength; suffix?: string }) {
  return <span className="lock-strength" data-strength={strength}>{STRENGTH_LABEL[strength]}{suffix}</span>;
}

/**
 * Manages a private Skish's lock from its settings: a new passcode, a new recovery key, its
 * passkeys, and removing the lock. Each change asks for the passcode, as unlocking does. Calls
 * `onClose` with a sentence for the card after the lock is removed, and null otherwise.
 */
export function ManageLock({ agent, onClose }: { agent: AgentSummary; onClose: (done: string | null) => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const status = useStore((s) => s.lockStatus[agent.id] ?? null);
  const [view, setView] = useState<View>("list");
  const [support, setSupport] = useState<Support | null>(null);
  const [shownKey, setShownKey] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  // While a change runs, the dialog stays, so that a new recovery key is always seen.
  const working = useRef(false);
  const onBusy = (busy: boolean) => { working.current = busy; };
  const pressedOutside = useRef(false);
  const unlock = deviceUnlock();
  const name = agent.name;

  useEffect(() => {
    dialog.current?.showModal();
    void loadLockStatus(agent.id).catch(() => {});
    void passkeySupport().then(setSupport, () => setSupport("browser"));
  }, [agent.id]);

  // Escape goes back to the list, and from there closes. A new recovery key stays until it is saved.
  useDialogEscape(() => {
    if (shownKey || working.current) return;
    if (view === "list") onClose(null);
    else setView("list");
  });

  const back = (text: string | null = null) => {
    setNote(text);
    setView("list");
  };

  const title = view === "change" ? `Change ${name}'s passcode` : view === "remove" ? `Make ${name} not private` : `${name}'s lock`;

  return createPortal(
    <dialog ref={dialog} className="lock-dialog" aria-labelledby="manage-lock-title" onCancel={(event) => event.preventDefault()} {...accentScope(agent.avatar)}
      // Only a press that starts and ends outside closes it, not a text selection that is dragged out of a field.
      onPointerDown={(event) => { pressedOutside.current = event.target === event.currentTarget; }}
      onClick={(event) => {
        if (event.target === event.currentTarget && pressedOutside.current && !shownKey && !working.current) onClose(null);
      }}
    >
      <div className="lock-dialog-head">
        <AgentAvatar agent={agent} size={28} className="agent-avatar" />
        <h2 id="manage-lock-title">{title}</h2>
      </div>
      {shownKey ? (
        <NewRecoveryKey name={name} value={shownKey} onSaved={() => { setShownKey(null); back("The new recovery key replaced the old one."); }} />
      ) : view === "list" ? (
        <div className="lock-dialog-body">
          {note && <p className="field-note" role="status">{note}</p>}
          {status ? (
            <LockRows agent={agent} status={status} support={support} unlock={unlock} onView={(next) => { setNote(null); setView(next); }} />
          ) : (
            <p className="field-note">Loading…</p>
          )}
        </div>
      ) : view === "change" ? (
        <ChangePasscode agentId={agent.id} onBusy={onBusy} onDone={(changed) => back(changed ? `${name}'s passcode changed. Its recovery key and passkeys still work.` : null)} />
      ) : view === "recovery" ? (
        <AskPasscode
          name={name}
          onBusy={onBusy}
          text={`A new recovery key replaces the one from ${status ? shortDate(status.recoveryKeyMadeAt) : "before"}, which then stops working.`}
          action="Make a new key"
          busyAction="Making…"
          run={async (passcode) => {
            const result = await newRecoveryKey(agent.id, passcode);
            if ("error" in result) return result.error;
            setShownKey(result.recoveryKey);
            return null;
          }}
          onBack={() => back()}
        />
      ) : view === "passkey" ? (
        <AskPasscode
          name={name}
          onBusy={onBusy}
          text={`After the passcode, ${unlock.device === "this device" ? "your device" : unlock.device} asks for ${support === "device" ? "a phone or security key" : unlock.name}.`}
          action={support === "device" ? "Use a phone or security key" : unlock.button}
          busyAction="Waiting for the passkey…"
          run={async (passcode) => {
            const failure = await addPasskey(agent.id, passcode, unlock.label);
            if (failure && /PRF/.test(failure)) setSupport("browser");
            if (!failure) back(`${name} opens with ${support === "device" ? "the passkey" : unlock.name} now.`);
            return failure;
          }}
          onBack={() => back()}
        />
      ) : (
        <AskPasscode
          name={name}
          onBusy={onBusy}
          text={`This removes the passcode for good. ${name}'s chats, notes, scheduled tasks, and instructions move back into skishes.db as plain text, and its vault file is deleted. Other Skishes can then see it again.`}
          action="Make not private"
          busyAction="Decrypting…"
          danger
          run={async (passcode) => {
            const failure = await removeLock(agent.id, passcode);
            if (!failure) onClose(`${name} is no longer private.`);
            return failure;
          }}
          onBack={() => back()}
        />
      )}
    </dialog>,
    document.body,
  );
}

function LockRows({ agent, status, support, unlock, onView }: {
  agent: AgentSummary;
  status: LockStatus;
  support: Support | null;
  unlock: ReturnType<typeof deviceUnlock>;
  onView: (view: View) => void;
}) {
  const canAdd = support === "ready" || support === "device";
  return (
    <div className="lock-rows">
      <div className="lock-row">
        <div>Passcode <StrengthPill strength={status.strength} /><div className="field-note">Changed {shortDate(status.passcodeChangedAt)}</div></div>
        <button type="button" className="button" onClick={() => onView("change")}>Change</button>
      </div>
      <div className="lock-row">
        <div>Recovery key<div className="field-note">Made {shortDate(status.recoveryKeyMadeAt)}. A new one replaces it.</div></div>
        <button type="button" className="button" onClick={() => onView("recovery")}>Make a new one</button>
      </div>
      {status.passkeys.map((passkey) => (
        <div className="lock-row" key={passkey.credentialId}>
          <div>{passkey.label}<div className="field-note">Passkey · added {shortDate(passkey.createdAt)}</div></div>
          <button type="button" className="button" aria-label={`Remove ${passkey.label}`} onClick={() => void removePasskey(agent.id, passkey.credentialId)}>
            Remove
          </button>
        </div>
      ))}
      <div className="lock-row">
        {canAdd ? (
          <>
            <div>
              {support === "device" ? "A phone or security key" : unlock.name === "your fingerprint or screen lock" ? "Fingerprint or screen lock" : unlock.name}
              <div className="field-note">Open {agent.name} with it on {support === "device" ? "this device" : unlock.device} instead of typing the passcode.</div>
            </div>
            <button type="button" className="button" onClick={() => onView("passkey")}>{support === "device" ? "Add" : unlock.button}</button>
          </>
        ) : (
          <div className="field-note">
            {support === "address"
              ? `Face ID and Touch ID need Skishes' HTTPS address. This page is open at ${location.host}.`
              : support === "browser"
                ? "This browser cannot open a private Skish with a passkey. Safari, Chrome, Edge, and Firefox 135 or later can."
                : "Checking what this device can use…"}
          </div>
        )}
      </div>
      <div className="lock-row">
        <div>Make not private<div className="field-note">Removes the passcode for good, and moves {agent.name}'s chats back into skishes.db as plain text.</div></div>
        <button type="button" className="button danger" onClick={() => onView("remove")}>Make not private</button>
      </div>
    </div>
  );
}

/** Asks for the Skish's passcode before one change, and shows the host's answer. */
function AskPasscode(props: {
  name: string;
  text: string;
  action: string;
  busyAction: string;
  danger?: boolean;
  onBusy: (busy: boolean) => void;
  run: (passcode: string) => Promise<string | null>;
  onBack: () => void;
}) {
  const [passcode, setPasscode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    props.onBusy(true);
    setError(null);
    const failure = await props.run(passcode);
    props.onBusy(false);
    setBusy(false);
    if (failure) setError(failure);
  };
  return (
    <form className="lock-dialog-body" onSubmit={(event) => void submit(event)}>
      <p className="field-note">{props.text}</p>
      <Field label={`${props.name}'s passcode`} type="password" autoComplete="current-password" value={passcode} disabled={busy} required autoFocus
        onChange={(event) => setPasscode(event.target.value)} />
      {error && <p className="field-note error" role="alert">{error}</p>}
      <div className="proposal-actions">
        <button type="submit" className={props.danger ? "button primary danger" : "button primary"} disabled={busy || !passcode}>
          {busy ? props.busyAction : props.action}
        </button>
        <button type="button" className="button" disabled={busy} onClick={props.onBack}>Back</button>
      </div>
    </form>
  );
}

function ChangePasscode({ agentId, onBusy, onDone }: { agentId: string; onBusy: (busy: boolean) => void; onDone: (changed: boolean) => void }) {
  const [proofKind, setProofKind] = useState<"passcode" | "recovery">("passcode");
  const [proof, setProof] = useState("");
  const [passcode, setPasscode] = useState("");
  const [again, setAgain] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const problem = newPasscodeProblem(passcode, again);
    if (problem) return setError(problem);
    setBusy(true);
    onBusy(true);
    setError(null);
    const failure = await changeLockPasscode(agentId, proofKind === "passcode" ? { currentPasscode: proof } : { recoveryKey: proof }, passcode);
    onBusy(false);
    setBusy(false);
    if (failure) return setError(failure);
    onDone(true);
  };
  return (
    <form className="lock-dialog-body" onSubmit={(event) => void submit(event)}>
      <Segments
        label="Prove that it is you with"
        options={[{ id: "passcode", label: "Current passcode" }, { id: "recovery", label: "Recovery key" }] as const}
        value={proofKind}
        onChange={(next) => { setProofKind(next); setProof(""); }}
        disabled={busy}
      />
      <Field
        label={proofKind === "passcode" ? "Current passcode" : "Recovery key"}
        type={proofKind === "passcode" ? "password" : "text"}
        autoComplete="off"
        spellCheck={false}
        placeholder={proofKind === "recovery" ? "XXXX-XXXX-XXXX-XXXX-XXXX-XXXX" : undefined}
        value={proof}
        disabled={busy}
        required
        autoFocus
        onChange={(event) => setProof(event.target.value)}
      />
      <PasscodeInput label="New passcode" value={passcode} again={again} disabled={busy}
        onValue={(value) => { setPasscode(value); setError(null); }} onAgain={(value) => { setAgain(value); setError(null); }} />
      {error && <p className="field-note error" role="alert">{error}</p>}
      <div className="proposal-actions">
        <button type="submit" className="button primary" disabled={busy || !proof || !passcode || !again}>{busy ? "Changing…" : "Change passcode"}</button>
        <button type="button" className="button" disabled={busy} onClick={() => onDone(false)}>Back</button>
      </div>
    </form>
  );
}

function NewRecoveryKey({ name, value, onSaved }: { name: string; value: string; onSaved: () => void }) {
  const [saved, setSaved] = useState(false);
  const [copied, setCopied] = useState(false);
  return (
    <div className="lock-dialog-body">
      <p className="field-note">
        Save {name}'s new recovery key somewhere safe, such as a password manager. Skishes shows it only now, and the old one
        no longer works.
      </p>
      <code className="recovery-key" aria-label="Recovery key">{value}</code>
      <label className="lock-saved">
        <input type="checkbox" checked={saved} autoFocus onChange={(event) => setSaved(event.target.checked)} />
        I saved it somewhere safe
      </label>
      <div className="proposal-actions">
        <button type="button" className="button proposal-btn" onClick={() => void navigator.clipboard.writeText(value).then(() => setCopied(true), () => {})}>
          <Icon name={copied ? "check" : "copy"} size={15} />
          {copied ? "Copied" : "Copy"}
        </button>
        <button type="button" className="button primary" disabled={!saved} onClick={onSaved}>Done</button>
      </div>
    </div>
  );
}
