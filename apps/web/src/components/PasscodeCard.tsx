import type { PasscodeKind } from "@skishes/protocol";
import { useEffect, useState, type FormEvent } from "react";
import { passkeysAvailable } from "../passkey.ts";
import { addPasskey, changePasscode, loadPasscode, removePasskey, setPasscode, useStore } from "../store.ts";
import { Field } from "./Field.tsx";
import { Icon } from "./Icon.tsx";
import { Segments } from "./Segments.tsx";

const KINDS = [
  { id: "passphrase", label: "Passphrase" },
  { id: "code", label: "6-digit code" },
] as const;

/** Says how strong each kind of passcode is. A six-digit code is weak, and the page says so plainly. */
const KIND_NOTES: Record<PasscodeKind, string> = {
  passphrase: "Use 12 characters or more, or four words or more.",
  code:
    "A 6-digit code is easy to type, but someone who copies this computer could guess it in about a day. " +
    "A passphrase of 12 characters or four words is much stronger.",
};

/** Checks a new passcode in the page, before the host checks it again. */
function problem(passcode: string, confirm: string, kind: PasscodeKind): string | null {
  if (kind === "code" && !/^\d{6}$/.test(passcode)) return "A code has exactly 6 digits.";
  if (kind === "passphrase" && passcode.length < 12 && passcode.trim().split(/\s+/).length < 4) {
    return "Use 12 characters or more, or four words or more.";
  }
  if (passcode !== confirm) return "The two passcodes do not match.";
  return null;
}

/**
 * The private passcode that opens the person's locked Skishes, with the recovery key that
 * Skishes shows once when the passcode is set.
 */
export function PasscodeCard() {
  const status = useStore((s) => s.passcode);
  const [recoveryKey, setRecoveryKey] = useState<string | null>(null);
  const [changing, setChanging] = useState(false);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    void loadPasscode().catch(() => {});
  }, []);

  if (!status) return null;

  return (
    <section className="profile-card" aria-labelledby="passcode-heading">
      <div className="profile-card-head">
        <h3 id="passcode-heading">Private passcode</h3>
      </div>
      {recoveryKey ? (
        <RecoveryKey value={recoveryKey} onDone={() => setRecoveryKey(null)} />
      ) : !status.set ? (
        <NewPasscodeForm onSet={setRecoveryKey} />
      ) : changing ? (
        <ChangePasscodeForm
          onDone={(changed) => {
            setChanging(false);
            setSaved(changed);
          }}
        />
      ) : (
        <div className="profile-row">
          <div>
            {status.kind === "code" ? "A 6-digit code is set" : "A passphrase is set"}
            <div className="field-note">
              {saved ? "Passcode changed. Your locked Skishes open with the new one." : "It opens your locked Skishes."}
            </div>
          </div>
          <button type="button" className="button" onClick={() => { setSaved(false); setChanging(true); }}>
            Change passcode
          </button>
        </div>
      )}
      {status.set && !recoveryKey && !changing && <Passkeys />}
    </section>
  );
}

/** Passkeys, such as Face ID or Touch ID, that open locked Skishes in place of the passcode. */
function Passkeys() {
  const passkeys = useStore((s) => s.passcode?.passkeys ?? []);
  const [adding, setAdding] = useState(false);
  const [passcode, setValue] = useState("");
  const [label, setLabel] = useState(() => defaultLabel());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const available = passkeysAvailable();

  const add = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    const failure = await addPasskey(passcode, label);
    setBusy(false);
    if (failure) return setError(failure);
    setValue("");
    setAdding(false);
  };

  return (
    <>
      <div className="profile-row">
        <div>
          Face ID or Touch ID
          <div className="field-note">
            {available
              ? "Open locked Skishes with a passkey on this device instead of typing the passcode."
              : "This page cannot use a passkey. It needs HTTPS or localhost, and a host name rather than an IP address."}
          </div>
        </div>
        {available && !adding && (
          <button type="button" className="button passkey-add" onClick={() => setAdding(true)}>Add a passkey</button>
        )}
      </div>
      {(passkeys.length > 0 || adding) && (
        <div className="profile-card-body profile-form">
          {passkeys.length > 0 && (
            <ul className="lock-list passkey-list">
              {passkeys.map((passkey) => (
                <li key={passkey.credentialId}>
                  <span>
                    {passkey.label}
                    <span className="field-note"> · added {new Date(passkey.createdAt).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })}</span>
                  </span>
                  <button type="button" className="button" onClick={() => void removePasskey(passkey.credentialId)}>
                    Remove {passkey.label}
                  </button>
                </li>
              ))}
            </ul>
          )}
          {adding && (
            <form className="profile-form passkey-form" onSubmit={(event) => void add(event)}>
              <Field label="Name for this passkey" value={label} disabled={busy} maxLength={60} onChange={(event) => setLabel(event.target.value)} />
              <Field label="Private passcode" type="password" autoComplete="current-password" value={passcode} disabled={busy} required
                onChange={(event) => setValue(event.target.value)} />
              {error && <p className="field-note error" role="alert">{error}</p>}
              <div className="proposal-actions">
                <button type="submit" className="button primary" disabled={busy || !passcode}>{busy ? "Waiting for the passkey…" : "Add passkey"}</button>
                <button type="button" className="button" disabled={busy} onClick={() => { setAdding(false); setError(null); }}>Cancel</button>
              </div>
            </form>
          )}
        </div>
      )}
    </>
  );
}

/** A name for a new passkey from the device, such as "Mac" or "iPhone". */
function defaultLabel(): string {
  const agent = typeof navigator === "undefined" ? "" : navigator.userAgent;
  if (/iPhone/.test(agent)) return "iPhone";
  if (/iPad/.test(agent)) return "iPad";
  if (/Mac/.test(agent)) return "Mac";
  if (/Android/.test(agent)) return "Android phone";
  if (/Windows/.test(agent)) return "Windows Hello";
  return "Passkey";
}

function NewPasscodeForm({ onSet }: { onSet: (recoveryKey: string) => void }) {
  const [kind, setKind] = useState<PasscodeKind>("passphrase");
  const [passcode, setValue] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    const found = problem(passcode, confirm, kind);
    if (found) return setError(found);
    setBusy(true);
    const result = await setPasscode(passcode, kind);
    setBusy(false);
    if ("error" in result) return setError(result.error);
    onSet(result.recoveryKey);
  };

  return (
    <form className="profile-card-body profile-form" onSubmit={(event) => void save(event)}>
      <p className="field-note">
        A locked Skish keeps its chats, notes, and instructions encrypted on this host, and they open only with this
        passcode. It is separate from your account password, and nobody can reset it for you.
      </p>
      <Segments label="Kind of passcode" options={KINDS} value={kind} onChange={(next) => { setKind(next); setError(null); }} disabled={busy} />
      <p className={kind === "code" ? "notice warn passcode-strength" : "field-note"}>{KIND_NOTES[kind]}</p>
      <PasscodePair kind={kind} value={passcode} confirm={confirm} busy={busy} onValue={setValue} onConfirm={setConfirm} />
      {error && <p className="field-note error" role="alert">{error}</p>}
      <div className="proposal-actions">
        <button type="submit" className="button primary" disabled={busy || !passcode || !confirm}>
          {busy ? "Setting…" : "Set passcode"}
        </button>
      </div>
    </form>
  );
}

function ChangePasscodeForm({ onDone }: { onDone: (changed: boolean) => void }) {
  const current = useStore((s) => s.passcode?.kind ?? "passphrase");
  const [proofKind, setProofKind] = useState<"passcode" | "recovery">("passcode");
  const [proof, setProof] = useState("");
  const [kind, setKind] = useState<PasscodeKind>(current);
  const [passcode, setValue] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    const found = problem(passcode, confirm, kind);
    if (found) return setError(found);
    setBusy(true);
    const failed = await changePasscode(
      proofKind === "passcode" ? { currentPasscode: proof } : { recoveryKey: proof },
      passcode,
      kind,
    );
    setBusy(false);
    if (failed) return setError(failed);
    onDone(true);
  };

  return (
    <form className="profile-card-body profile-form" onSubmit={(event) => void save(event)}>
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
        onChange={(event) => setProof(event.target.value)}
      />
      <Segments label="Kind of new passcode" options={KINDS} value={kind} onChange={(next) => { setKind(next); setError(null); }} disabled={busy} />
      <p className={kind === "code" ? "notice warn passcode-strength" : "field-note"}>{KIND_NOTES[kind]}</p>
      <PasscodePair kind={kind} value={passcode} confirm={confirm} busy={busy} onValue={setValue} onConfirm={setConfirm} />
      {error && <p className="field-note error" role="alert">{error}</p>}
      <div className="proposal-actions">
        <button type="submit" className="button primary" disabled={busy || !proof || !passcode || !confirm}>
          {busy ? "Changing…" : "Change passcode"}
        </button>
        <button type="button" className="button" disabled={busy} onClick={() => onDone(false)}>Cancel</button>
      </div>
    </form>
  );
}

function PasscodePair(props: {
  kind: PasscodeKind;
  value: string;
  confirm: string;
  busy: boolean;
  onValue: (value: string) => void;
  onConfirm: (value: string) => void;
}) {
  const code = props.kind === "code";
  const input = code ? { inputMode: "numeric" as const, maxLength: 6, pattern: "[0-9]*" } : {};
  return (
    <div className="secret-add-row">
      <Field label={code ? "New code" : "New passphrase"} type="password" autoComplete="new-password" value={props.value}
        disabled={props.busy} required {...input} onChange={(event) => props.onValue(event.target.value)} />
      <Field label={code ? "Confirm code" : "Confirm passphrase"} type="password" autoComplete="new-password" value={props.confirm}
        disabled={props.busy} required {...input} onChange={(event) => props.onConfirm(event.target.value)} />
    </div>
  );
}

/** Shows the recovery key once, right after the passcode is set. */
function RecoveryKey({ value, onDone }: { value: string; onDone: () => void }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="profile-card-body profile-form">
      <p className="field-note">
        Save this recovery key somewhere safe, such as a password manager. It can set a new passcode if you forget
        yours. Skishes shows it only now. If you lose both, the chats in your locked Skishes cannot be recovered.
      </p>
      <code className="recovery-key" aria-label="Recovery key">{value}</code>
      <div className="proposal-actions">
        <button
          type="button"
          className="button proposal-btn"
          onClick={() => void navigator.clipboard.writeText(value).then(() => setCopied(true), () => {})}
        >
          <Icon name={copied ? "check" : "copy"} size={15} />
          {copied ? "Copied" : "Copy"}
        </button>
        <button type="button" className="button primary" onClick={onDone}>I saved it</button>
      </div>
    </div>
  );
}
