import type { AgentAvatar as Avatar } from "@skishes/protocol";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { accentScope } from "../accent.ts";
import { deviceUnlock, passkeySupport } from "../passkey.ts";
import { addPasskey } from "../store.ts";
import { AgentAvatar } from "./AgentAvatar.tsx";
import { Icon } from "./Icon.tsx";
import { newPasscodeProblem, PasscodeInput } from "./PasscodeInput.tsx";

type Step = "passcode" | "recovery" | "unlock";
type Support = Awaited<ReturnType<typeof passkeySupport>>;

/** What locking returns: the locked Skish and its recovery key, or an error message. */
export type LockOutcome = { agentId: string; recoveryKey: string } | string;

/**
 * The dialog that locks a Skish, from New Skish or from its **Private lock** card, in three steps:
 * its passcode with the strength meter, its recovery key, which Skishes shows once, and this
 * device's own unlock, such as Touch ID. The Skish is locked when the first step ends, so the
 * dialog can be closed only before then or at the end.
 */
export function LockDialog(props: {
  agent: { id: string; name: string; avatar: Avatar };
  /** Locks the Skish with the passcode. */
  lock: (passcode: string) => Promise<LockOutcome>;
  /** Called before the lock with null, and after it with the Skish's ID. */
  onClose: (agentId: string | null) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [step, setStep] = useState<Step>("passcode");
  const [passcode, setPasscode] = useState("");
  const [again, setAgain] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [locked, setLocked] = useState<{ agentId: string; recoveryKey: string } | null>(null);
  const [saved, setSaved] = useState(false);
  const [copied, setCopied] = useState(false);
  const [support, setSupport] = useState<Support | null>(null);
  const unlock = deviceUnlock();
  const name = props.agent.name;

  useEffect(() => {
    dialog.current?.showModal();
    void passkeySupport().then(setSupport, () => setSupport("browser"));
  }, []);

  const close = () => props.onClose(locked?.agentId ?? null);

  // Escape closes the dialog only before the lock, so that the recovery key is always seen. New
  // Skish and Settings close on Escape from the document, even when focus left the dialog after a
  // step changed, so the key stops at the window first.
  const escape = useRef(() => {});
  escape.current = () => {
    if (step === "passcode" && !busy) close();
  };
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      escape.current();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const problem = newPasscodeProblem(passcode, again);
    if (problem) return setError(problem);
    setBusy(true);
    setError(null);
    const outcome = await props.lock(passcode);
    setBusy(false);
    if (typeof outcome === "string") return setError(outcome);
    setAgain("");
    setLocked(outcome);
    setStep("recovery");
  };

  const addThisDevice = async () => {
    if (!locked) return;
    setBusy(true);
    setError(null);
    const failure = await addPasskey(locked.agentId, passcode, unlock.label);
    setBusy(false);
    if (!failure) return close();
    // A browser that does not say whether it has PRF finds out here.
    if (/PRF/.test(failure)) setSupport("browser");
    else setError(failure);
  };

  // The dialog has its own form, and New Skish is a form too, so it renders at the end of the page.
  return createPortal(
    <dialog
      ref={dialog}
      className="lock-dialog"
      {...accentScope(props.agent.avatar)}
      aria-labelledby="lock-dialog-title"
      onCancel={(event) => event.preventDefault()}
    >
      <div className="lock-dialog-head">
        <AgentAvatar agent={props.agent} size={28} className="agent-avatar" />
        <h2 id="lock-dialog-title">Lock {name}</h2>
      </div>
      <ol className="lock-steps" aria-label="Steps">
        {(["passcode", "recovery", "unlock"] as const).map((each, index) => {
          const order = ["passcode", "recovery", "unlock"].indexOf(step);
          const label = each === "passcode" ? "Passcode" : each === "recovery" ? "Recovery key" : support === null || support === "ready" ? unlock.step : "Passkey";
          return (
            <li key={each} className={index < order ? "done" : index === order ? "current" : ""} aria-current={index === order ? "step" : undefined}>
              {index + 1} · {label}
            </li>
          );
        })}
      </ol>

      {step === "passcode" && (
        <form className="lock-dialog-body" onSubmit={(event) => void submit(event)}>
          <p className="field-note">
            {name}'s chats, notes, and instructions open only with this passcode. It is separate from your account password,
            and nobody can reset it for you.
          </p>
          <PasscodeInput label="Passcode" value={passcode} again={again} disabled={busy} autoFocus
            onValue={(value) => { setPasscode(value); setError(null); }} onAgain={(value) => { setAgain(value); setError(null); }} />
          {error && <p className="field-note error" role="alert">{error}</p>}
          <div className="proposal-actions">
            <button type="submit" className="button primary" disabled={busy || !passcode || !again}>{busy ? "Locking…" : "Next"}</button>
            <button type="button" className="button" disabled={busy} onClick={close}>Cancel</button>
          </div>
        </form>
      )}

      {step === "recovery" && locked && (
        <div className="lock-dialog-body">
          <p className="field-note">
            Save {name}'s recovery key somewhere safe, such as a password manager. It sets a new passcode if you forget it.
            Skishes shows it only now. If you lose both, {name}'s chats cannot be recovered.
          </p>
          <code className="recovery-key" aria-label="Recovery key">{locked.recoveryKey}</code>
          <label className="lock-saved">
            <input type="checkbox" checked={saved} autoFocus onChange={(event) => setSaved(event.target.checked)} />
            I saved it somewhere safe
          </label>
          <div className="proposal-actions">
            <button
              type="button"
              className="button proposal-btn"
              onClick={() => void navigator.clipboard.writeText(locked.recoveryKey).then(() => setCopied(true), () => {})}
            >
              <Icon name={copied ? "check" : "copy"} size={15} />
              {copied ? "Copied" : "Copy"}
            </button>
            <button type="button" className="button primary" disabled={!saved} onClick={() => setStep("unlock")}>Next</button>
          </div>
        </div>
      )}

      {step === "unlock" && (
        <div className="lock-dialog-body">
          <UnlockStep name={name} support={support} unlock={unlock} />
          {error && <p className="field-note error" role="alert">{error}</p>}
          <div className="proposal-actions">
            {(support === "ready" || support === "device") && (
              <button type="button" className="button primary" disabled={busy} autoFocus onClick={() => void addThisDevice()}>
                {busy ? "Waiting for the passkey…" : support === "device" ? "Use a phone or security key" : unlock.button}
              </button>
            )}
            <button type="button" className={support === "ready" || support === "device" ? "button" : "button primary"} disabled={busy}
              autoFocus={support !== "ready" && support !== "device"} onClick={close}>
              {support === "ready" || support === "device" ? "Skip" : "Finish"}
            </button>
          </div>
        </div>
      )}
    </dialog>,
    document.body,
  );
}

/** The third step's words, which name this device's unlock or say why it cannot be used here. */
function UnlockStep({ name, support, unlock }: { name: string; support: Support | null; unlock: ReturnType<typeof deviceUnlock> }) {
  const passcodeStill = `The passcode still opens ${name} on every device. You can add another device later in ${name}'s settings.`;
  if (support === null) return <p className="field-note">Checking what this device can use…</p>;
  if (support === "address") {
    return (
      <>
        <p className="lock-question">Face ID and Touch ID need Skishes' HTTPS address.</p>
        <p className="field-note">
          This page is open at {location.host}. To add one, open {name}'s settings from the HTTPS address later. The passcode
          works here now.
        </p>
      </>
    );
  }
  if (support === "browser") {
    return (
      <>
        <p className="lock-question">This browser cannot open a locked Skish with a passkey.</p>
        <p className="field-note">Safari, Chrome, Edge, and Firefox 135 or later can. The passcode works in every browser.</p>
      </>
    );
  }
  if (support === "device") {
    return (
      <>
        <p className="lock-question">This device has no Face ID, Touch ID, or Windows Hello.</p>
        <p className="field-note">You can still use a passkey on your phone or a security key, or skip this and type the passcode.</p>
      </>
    );
  }
  return (
    <>
      <p className="lock-question">Open {name} with {unlock.name} on {unlock.device}?</p>
      <p className="field-note">{passcodeStill}</p>
    </>
  );
}
