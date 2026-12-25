import { type FormEvent, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useDialogEscape } from "../dialog-escape.ts";
import { deviceUnlock, passkeySupport } from "../passkey.ts";
import { addPasskey, createPrivateSpace, useAuth } from "../store.ts";
import { Icon } from "./Icon.tsx";
import { newPasscodeProblem, PasscodeInput } from "./PasscodeInput.tsx";
import { PrivateNeedsSignIn } from "./PrivateNeedsSignIn.tsx";

type Step = "passcode" | "recovery" | "unlock";
type Support = Awaited<ReturnType<typeof passkeySupport>>;

/**
 * The dialog that makes the private space, in three steps: its passcode with the strength meter, its
 * recovery key, which Skishes shows once, and this device's own unlock, such as Touch ID. The space
 * exists when the first step ends, so the dialog can be closed only before then or at the end.
 */
export function SpaceSetup({ onClose }: { onClose: (made: boolean) => void }) {
  const signInOff = useAuth()?.authRequired === false;
  const dialog = useRef<HTMLDialogElement>(null);
  const [step, setStep] = useState<Step>("passcode");
  const [passcode, setPasscode] = useState("");
  const [again, setAgain] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [recoveryKey, setRecoveryKey] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [copied, setCopied] = useState(false);
  const [support, setSupport] = useState<Support | null>(null);
  const unlock = deviceUnlock();

  useEffect(() => {
    dialog.current?.showModal();
    void passkeySupport().then(setSupport, () => setSupport("browser"));
  }, []);

  const close = () => onClose(recoveryKey !== null);

  // Escape closes the dialog only before the space exists, so that the recovery key is always seen.
  useDialogEscape(() => {
    if (step === "passcode" && !busy) close();
  });

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const problem = newPasscodeProblem(passcode, again);
    if (problem) return setError(problem);
    setBusy(true);
    setError(null);
    const made = await createPrivateSpace(passcode);
    setBusy(false);
    if ("error" in made) return setError(made.error);
    setAgain("");
    setRecoveryKey(made.recoveryKey);
    setStep("recovery");
  };

  const addThisDevice = async () => {
    setBusy(true);
    setError(null);
    const failure = await addPasskey(passcode, unlock.label);
    setBusy(false);
    if (!failure) return close();
    // A browser that does not say whether it has PRF finds out here.
    if (/PRF/.test(failure)) setSupport("browser");
    else setError(failure);
  };

  return createPortal(
    <dialog
      ref={dialog}
      className="lock-dialog"
      aria-labelledby="lock-dialog-title"
      onCancel={(event) => event.preventDefault()}
    >
      <div className="lock-dialog-head">
        <span className="private-space-icon"><Icon name="lock" size={16} /></span>
        <h2 id="lock-dialog-title">Set up your private space</h2>
      </div>
      {signInOff ? (
        <div className="lock-dialog-body">
          <PrivateNeedsSignIn onLeave={close} />
          <div className="proposal-actions"><button type="button" className="button" autoFocus onClick={close}>Close</button></div>
        </div>
      ) : <>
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
            Skishes in your private space are encrypted, and they stay out of sight until you unlock it. One passcode opens
            all of them. It is separate from your account password, and nobody can reset it for you.
          </p>
          <PasscodeInput label="Passcode" value={passcode} again={again} disabled={busy} autoFocus
            onValue={(value) => { setPasscode(value); setError(null); }} onAgain={(value) => { setAgain(value); setError(null); }} />
          {error && <p className="field-note error" role="alert">{error}</p>}
          <div className="proposal-actions">
            <button type="submit" className="button primary" disabled={busy || !passcode || !again}>{busy ? "Encrypting…" : "Next"}</button>
            <button type="button" className="button" disabled={busy} onClick={close}>Cancel</button>
          </div>
        </form>
      )}

      {step === "recovery" && recoveryKey && (
        <div className="lock-dialog-body">
          <p className="field-note">
            Save this recovery key somewhere safe, such as a password manager. It sets a new passcode if you forget yours.
            Skishes shows it only now. If you lose both, nothing in the space can be recovered.
          </p>
          <code className="recovery-key" aria-label="Recovery key">{recoveryKey}</code>
          <label className="lock-saved">
            <input type="checkbox" checked={saved} autoFocus onChange={(event) => setSaved(event.target.checked)} />
            I saved it somewhere safe
          </label>
          <div className="proposal-actions">
            <button
              type="button"
              className="button proposal-btn"
              onClick={() => void navigator.clipboard.writeText(recoveryKey).then(() => setCopied(true), () => {})}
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
          <UnlockStep support={support} unlock={unlock} />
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
      </>}
    </dialog>,
    document.body,
  );
}

/** The third step's words, which name this device's unlock or say why it cannot be used here. */
function UnlockStep({ support, unlock }: { support: Support | null; unlock: ReturnType<typeof deviceUnlock> }) {
  const passcodeStill = "The passcode still opens it on every device. You can add another device later in the space's lock settings.";
  if (support === null) return <p className="field-note">Checking what this device can use…</p>;
  if (support === "address") {
    return (
      <>
        <p className="lock-question">Face ID and Touch ID need Skishes' HTTPS address.</p>
        <p className="field-note">
          This page is open at {location.host}. To add one, open the space's lock settings from the HTTPS address later. The passcode
          works here now.
        </p>
      </>
    );
  }
  if (support === "browser") {
    return (
      <>
        <p className="lock-question">This browser cannot open the private space with a passkey.</p>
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
      <p className="lock-question">Open your private space with {unlock.name} on {unlock.device}?</p>
      <p className="field-note">{passcodeStill}</p>
    </>
  );
}
