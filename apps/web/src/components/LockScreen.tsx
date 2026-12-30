import type { AgentSummary } from "@skishes/protocol";
import { useEffect, useState, type FormEvent } from "react";
import { deviceUnlock, passkeysAvailable } from "../passkey.ts";
import { leavePrivateSpace, unlockPrivateSpace, useAuth, useStore } from "../store.ts";
import { Icon } from "./Icon.tsx";
import { PrivateNeedsSignIn } from "./PrivateNeedsSignIn.tsx";
import { ChangePasscode } from "./SpaceLockSettings.tsx";

/**
 * Shows in place of the private space until this session unlocks it. It names no Skish, and the app asks
 * for none of their content until the host accepts the passcode.
 */
export function LockScreen() {
  const signInOff = useAuth()?.authRequired === false;
  // Someone whose Skishes are all in the space has nowhere to go back to.
  const canLeave = useStore((s) => s.agents.some((agent) => !agent.locked));
  const [forgot, setForgot] = useState(false);
  return (
    <div className="lock-screen">
      <div className="lock-card">
        <span className="lock-card-mark"><Icon name="lock" size={28} /></span>
        <h2 className="lock-card-title">{forgot ? "Set a new passcode" : "Your private space is locked"}</h2>
        {signInOff ? (
          <PrivateNeedsSignIn />
        ) : forgot ? (
          <div className="lock-card-reset">
            <ChangePasscode
              start="recovery"
              onDone={(passcode) => {
                setForgot(false);
                if (passcode !== null) void unlockPrivateSpace(passcode);
              }}
            />
          </div>
        ) : (
          <UnlockForm onForgot={() => setForgot(true)} />
        )}
        {canLeave && !forgot && <button type="button" className="link lock-card-switch" onClick={leavePrivateSpace}>Go back</button>}
      </div>
    </div>
  );
}

/** Shows for a private Skish whose vault the host could not open, while the rest of the space is open. */
export function BrokenVault({ agent }: { agent: AgentSummary }) {
  return (
    <div className="lock-screen">
      <div className="lock-card">
        <span className="lock-card-mark"><Icon name="alert" size={28} /></span>
        <h2 className="lock-card-title">Skishes cannot open {agent.name}</h2>
        <p className="lock-card-text">Its vault file is missing or damaged. The host log says why. A backup of the data folder may still hold a good copy.</p>
      </div>
    </div>
  );
}

/** Asks for the passcode, or for a passkey when the space has one, and calls `onUnlocked` once the space is open. */
export function UnlockForm({ onForgot, onUnlocked, onCancel }: { onForgot?: () => void; onUnlocked?: () => void; onCancel?: () => void }) {
  const canUsePasskey = useStore((s) => (s.privateSpace?.passkeys.length ?? 0) > 0) && passkeysAvailable();
  // With a passkey, the passkey is the first way in, and the passcode waits behind a link.
  const [typing, setTyping] = useState(false);
  const askPasskey = canUsePasskey && !typing;
  const [passcode, setPasscode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retryAt, setRetryAt] = useState<number | null>(null);
  const now = useNow(retryAt !== null);
  const waiting = retryAt !== null && retryAt > now;

  const unlock = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || waiting || (!askPasskey && !passcode)) return;
    setBusy(true);
    const failed = await unlockPrivateSpace(askPasskey ? undefined : passcode);
    setBusy(false);
    setPasscode("");
    setError(failed?.error ?? null);
    setRetryAt(failed?.retryAt ?? null);
    if (!failed) onUnlocked?.();
  };

  return (
    <form className="lock-card-form" onSubmit={(event) => void unlock(event)}>
      <p className="lock-card-text">
        {askPasskey ? `Open it in this browser with ${deviceUnlock().name}, or with its passcode.` : "Enter its passcode to open it in this browser."}
        {" "}It locks when you leave, or after 5 minutes without use.
      </p>
      {!askPasskey && (
        <input
          className="lock-card-input"
          type="password"
          aria-label="Private space passcode"
          autoComplete="off"
          autoFocus
          value={passcode}
          // A disabled box would lose the focus, and the next try would start with a click.
          readOnly={busy || waiting}
          placeholder="Passcode"
          onChange={(event) => setPasscode(event.target.value)}
        />
      )}
      {error && (
        <p className="lock-card-error" role="alert">
          {waiting ? `Too many wrong tries. Try again in ${waitText(retryAt - now)}.` : error}
        </p>
      )}
      <button type="submit" className="button primary" autoFocus={askPasskey} disabled={busy || waiting || (!askPasskey && !passcode)}>
        {busy ? "Unlocking…" : askPasskey ? deviceUnlock().unlock : "Unlock"}
      </button>
      {onCancel && <button type="button" className="button" disabled={busy} onClick={onCancel}>Cancel</button>}
      {askPasskey && (
        <button type="button" className="link lock-card-switch" onClick={() => { setError(null); setTyping(true); }}>
          Use the passcode instead
        </button>
      )}
      {onForgot && !askPasskey && <button type="button" className="link lock-card-switch" onClick={onForgot}>Forgot the passcode?</button>}
    </form>
  );
}

/** The time, every second while `ticking`, for the countdown after wrong tries. */
function useNow(ticking: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!ticking) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [ticking]);
  return now;
}

function waitText(ms: number): string {
  const seconds = Math.max(1, Math.ceil(ms / 1000));
  if (seconds < 90) return `${seconds} second${seconds === 1 ? "" : "s"}`;
  const minutes = Math.ceil(seconds / 60);
  return `${minutes} minutes`;
}
