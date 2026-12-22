import type { AgentSummary } from "@skishes/protocol";
import { useEffect, useState, type FormEvent } from "react";
import { accentScope } from "../accent.ts";
import { deviceUnlock, passkeysAvailable } from "../passkey.ts";
import { loadLockStatus, unlockAgent, unlockAgentWithPasskey, useAuth, useStore } from "../store.ts";
import { PrivateNeedsSignIn } from "./PrivateNeedsSignIn.tsx";
import { LockedAvatar } from "./LockedAvatar.tsx";

/**
 * Shows in place of a private Skish's pages until this session unlocks it. The app asks for none
 * of the Skish's content until the host accepts the passcode.
 */
export function LockScreen({ agent }: { agent: AgentSummary }) {
  const canUsePasskey = useStore((s) => (s.lockStatus[agent.id]?.passkeys.length ?? 0) > 0) && passkeysAvailable();
  const signInOff = useAuth()?.authRequired === false;
  // With a passkey, the passkey is the first way in, and the passcode waits behind a link.
  const [typing, setTyping] = useState(false);
  const askPasskey = canUsePasskey && !typing;
  const [passcode, setPasscode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retryAt, setRetryAt] = useState<number | null>(null);
  const now = useNow(retryAt !== null);
  const waiting = retryAt !== null && retryAt > now;

  useEffect(() => {
    void loadLockStatus(agent.id).catch(() => {});
  }, [agent.id]);

  const unlock = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || waiting || !passcode) return;
    setBusy(true);
    const failed = await unlockAgent(agent.id, passcode);
    setBusy(false);
    setPasscode("");
    setError(failed?.error ?? null);
    setRetryAt(failed?.retryAt ?? null);
  };

  const usePasskey = async () => {
    if (busy || waiting) return;
    setBusy(true);
    const failed = await unlockAgentWithPasskey(agent.id);
    setBusy(false);
    setError(failed?.error ?? null);
    setRetryAt(failed?.retryAt ?? null);
  };

  if (signInOff) {
    return (
      <div className="lock-screen" {...accentScope(agent.avatar)}>
        <div className="lock-card">
          <span className="lock-card-avatar"><LockedAvatar agent={agent} size={60} /></span>
          <h2 className="lock-card-title">{agent.name} is locked</h2>
          <PrivateNeedsSignIn />
        </div>
      </div>
    );
  }

  return (
    <div className="lock-screen" {...accentScope(agent.avatar)}>
      <form className="lock-card" onSubmit={(event) => void unlock(event)}>
        {/* From 64 px, a bot is drawn smaller in its box, and the lock would miss a short one. */}
        <span className="lock-card-avatar"><LockedAvatar agent={agent} size={60} /></span>
        <h2 className="lock-card-title">{agent.name} is locked</h2>
        <p className="lock-card-text">
          {askPasskey
            ? `Open ${agent.name} in this browser with ${deviceUnlock().name}, or with its passcode.`
            : `Enter ${agent.name}'s passcode to open it in this browser.`}
          {" "}It locks again after 5 minutes without use.
        </p>
        {!askPasskey && (
          <input
            className="lock-card-input"
            type="password"
            aria-label={`${agent.name}'s passcode`}
            autoComplete="off"
            autoFocus
            value={passcode}
            disabled={busy || waiting}
            placeholder="Passcode"
            onChange={(event) => setPasscode(event.target.value)}
          />
        )}
        {error && (
          <p className="lock-card-error" role="alert">
            {waiting ? `Too many wrong tries. Try again in ${waitText(retryAt - now)}.` : error}
          </p>
        )}
        {askPasskey ? (
          <>
            <button type="button" className="button primary" autoFocus disabled={busy || waiting} onClick={() => void usePasskey()}>
              {busy ? "Unlocking…" : deviceUnlock().unlock}
            </button>
            <button type="button" className="link lock-card-switch" onClick={() => { setError(null); setTyping(true); }}>
              Use the passcode instead
            </button>
          </>
        ) : (
          <button type="submit" className="button primary" disabled={busy || waiting || !passcode}>
            {busy ? "Unlocking…" : "Unlock"}
          </button>
        )}
      </form>
    </div>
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
