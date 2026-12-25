import type { PasscodeStrength, PrivateSpaceStatus } from "@skishes/protocol";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useDialogEscape } from "../dialog-escape.ts";
import { deviceUnlock, passkeySupport } from "../passkey.ts";
import { addPasskey, changeSpacePasscode, newRecoveryKey, removePasskey, removePrivateSpace, useStore } from "../store.ts";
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

/** The pill that says how strong the passcode is. */
export function StrengthPill({ strength, suffix = "" }: { strength: PasscodeStrength; suffix?: string }) {
  return <span className="lock-strength" data-strength={strength}>{STRENGTH_LABEL[strength]}{suffix}</span>;
}

/**
 * The private space's lock settings: a new passcode, a new recovery key, its passkeys, and removing the
 * space. Each change asks for the passcode, as unlocking does.
 */
export function SpaceLockSettings({ onClose }: { onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const status = useStore((s) => s.privateSpace);
  const [view, setView] = useState<View>("list");
  const [support, setSupport] = useState<Support | null>(null);
  const [shownKey, setShownKey] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  // While a change runs, the dialog stays, so that a new recovery key is always seen.
  const working = useRef(false);
  const onBusy = (busy: boolean) => { working.current = busy; };
  const pressedOutside = useRef(false);
  const unlock = deviceUnlock();

  useEffect(() => {
    dialog.current?.showModal();
    void passkeySupport().then(setSupport, () => setSupport("browser"));
  }, []);

  // Escape goes back to the list, and from there closes. A new recovery key stays until it is saved.
  useDialogEscape(() => {
    if (shownKey || working.current) return;
    if (view === "list") onClose();
    else setView("list");
  });

  const back = (text: string | null = null) => {
    setNote(text);
    setView("list");
  };

  const title = view === "change" ? "Change the passcode" : view === "remove" ? "Remove the private space" : "Private space lock";

  return createPortal(
    <dialog ref={dialog} className="lock-dialog" aria-labelledby="manage-lock-title" onCancel={(event) => event.preventDefault()}
      // Only a press that starts and ends outside closes it, not a text selection that is dragged out of a field.
      onPointerDown={(event) => { pressedOutside.current = event.target === event.currentTarget; }}
      onClick={(event) => {
        if (event.target === event.currentTarget && pressedOutside.current && !shownKey && !working.current) onClose();
      }}
    >
      <div className="lock-dialog-head">
        <span className="private-space-icon"><Icon name="lock" size={16} /></span>
        <h2 id="manage-lock-title">{title}</h2>
        {view === "list" && !shownKey && (
          <button type="button" className="icon-button lock-dialog-close" aria-label="Close" onClick={onClose}><Icon name="close" size={16} /></button>
        )}
      </div>
      {shownKey ? (
        <NewRecoveryKey value={shownKey} onSaved={() => { setShownKey(null); back("The new recovery key replaced the old one."); }} />
      ) : view === "list" ? (
        <div className="lock-dialog-body">
          {note && <p className="field-note" role="status">{note}</p>}
          {status ? (
            <LockRows status={status} support={support} unlock={unlock} onView={(next) => { setNote(null); setView(next); }} />
          ) : (
            <p className="field-note">Loading…</p>
          )}
        </div>
      ) : view === "change" ? (
        <ChangePasscode onBusy={onBusy} onDone={(changed) => back(changed === null ? null : "The passcode changed. The recovery key and passkeys still work.")} />
      ) : view === "recovery" ? (
        <AskPasscode
          onBusy={onBusy}
          text={`A new recovery key replaces the one from ${status ? shortDate(status.recoveryKeyMadeAt) : "before"}, which then stops working.`}
          action="Make a new key"
          busyAction="Making…"
          run={async (passcode) => {
            const result = await newRecoveryKey(passcode);
            if ("error" in result) return result.error;
            setShownKey(result.recoveryKey);
            return null;
          }}
          onBack={() => back()}
        />
      ) : view === "passkey" ? (
        <AskPasscode
          onBusy={onBusy}
          text={`After the passcode, ${unlock.device === "this device" ? "your device" : unlock.device} asks for ${support === "device" ? "a phone or security key" : unlock.name}.`}
          action={support === "device" ? "Use a phone or security key" : unlock.button}
          busyAction="Waiting for the passkey…"
          run={async (passcode) => {
            const failure = await addPasskey(passcode, unlock.label);
            if (failure && /PRF/.test(failure)) setSupport("browser");
            if (!failure) back(`The private space opens with ${support === "device" ? "the passkey" : unlock.name} now.`);
            return failure;
          }}
          onBack={() => back()}
        />
      ) : (
        <AskPasscode
          onBusy={onBusy}
          text="Every Skish in it moves out, to your other Skishes. Their chats, notes, scheduled tasks, and instructions go back into skishes.db as plain text, and the passcode is gone for good."
          action="Remove the private space"
          busyAction="Decrypting…"
          danger
          run={async (passcode) => {
            const failure = await removePrivateSpace(passcode);
            if (!failure) onClose();
            return failure;
          }}
          onBack={() => back()}
        />
      )}
    </dialog>,
    document.body,
  );
}

function LockRows({ status, support, unlock, onView }: {
  status: PrivateSpaceStatus;
  support: Support | null;
  unlock: ReturnType<typeof deviceUnlock>;
  onView: (view: View) => void;
}) {
  const canAdd = support === "ready" || support === "device";
  return (
    <div className="lock-rows">
      <div className="lock-row">
        <div>Passcode <StrengthPill strength={status.strength} /><div className="field-note">Opens every Skish in the space. Changed {shortDate(status.passcodeChangedAt)}</div></div>
        <button type="button" className="button" onClick={() => onView("change")}>Change</button>
      </div>
      <div className="lock-row">
        <div>Recovery key<div className="field-note">Made {shortDate(status.recoveryKeyMadeAt)}. A new one replaces it.</div></div>
        <button type="button" className="button" onClick={() => onView("recovery")}>Make a new one</button>
      </div>
      {status.passkeys.map((passkey) => (
        <div className="lock-row" key={passkey.credentialId}>
          <div>{passkey.label}<div className="field-note">Passkey · added {shortDate(passkey.createdAt)}</div></div>
          <button type="button" className="button" aria-label={`Remove ${passkey.label}`} onClick={() => void removePasskey(passkey.credentialId)}>
            Remove
          </button>
        </div>
      ))}
      <div className="lock-row">
        {canAdd ? (
          <>
            <div>
              {support === "device" ? "A phone or security key" : unlock.name === "your fingerprint or screen lock" ? "Fingerprint or screen lock" : unlock.name}
              <div className="field-note">Open the space with it on {support === "device" ? "this device" : unlock.device} instead of typing the passcode.</div>
            </div>
            <button type="button" className="button" onClick={() => onView("passkey")}>{support === "device" ? "Add" : unlock.button}</button>
          </>
        ) : (
          <div className="field-note">
            {support === "address"
              ? `Face ID and Touch ID need Skishes' HTTPS address. This page is open at ${location.host}.`
              : support === "browser"
                ? "This browser cannot open the private space with a passkey. Safari, Chrome, Edge, and Firefox 135 or later can."
                : "Checking what this device can use…"}
          </div>
        )}
      </div>
      <div className="lock-row">
        <div>Remove the private space<div className="field-note">Moves every Skish out, back to plain text.</div></div>
        <button type="button" className="button danger" onClick={() => onView("remove")}>Remove</button>
      </div>
    </div>
  );
}

/** Asks for the passcode before one change, and shows the host's answer. */
function AskPasscode(props: {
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
      <Field label="Private space passcode" type="password" autoComplete="current-password" value={passcode} disabled={busy} required autoFocus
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

/** Sets a new passcode, from the current one or from the recovery key. Calls `onDone` with it, or with null on Back. */
export function ChangePasscode({ start = "passcode", onBusy, onDone }: {
  start?: "passcode" | "recovery";
  onBusy?: (busy: boolean) => void;
  onDone: (changed: string | null) => void;
}) {
  const [proofKind, setProofKind] = useState<"passcode" | "recovery">(start);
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
    onBusy?.(true);
    setError(null);
    const failure = await changeSpacePasscode(proofKind === "passcode" ? { currentPasscode: proof } : { recoveryKey: proof }, passcode);
    onBusy?.(false);
    setBusy(false);
    if (failure) return setError(failure);
    onDone(passcode);
  };
  return (
    <form className="lock-dialog-body" onSubmit={(event) => void submit(event)}>
      {start === "passcode" && (
        <Segments
          label="Prove that it is you with"
          options={[{ id: "passcode", label: "Current passcode" }, { id: "recovery", label: "Recovery key" }] as const}
          value={proofKind}
          onChange={(next) => { setProofKind(next); setProof(""); }}
          disabled={busy}
        />
      )}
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
        <button type="button" className="button" disabled={busy} onClick={() => onDone(null)}>Back</button>
      </div>
    </form>
  );
}

function NewRecoveryKey({ value, onSaved }: { value: string; onSaved: () => void }) {
  const [saved, setSaved] = useState(false);
  const [copied, setCopied] = useState(false);
  return (
    <div className="lock-dialog-body">
      <p className="field-note">
        Save the new recovery key somewhere safe, such as a password manager. Skishes shows it only now, and the old one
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
