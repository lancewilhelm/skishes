import type { AgentSummary } from "@skishes/protocol";
import { useEffect, useState, type FormEvent } from "react";
import { accentScope } from "../accent.ts";
import { passkeysAvailable } from "../passkey.ts";
import { loadPasscode, unlockAgent, unlockAgentWithPasskey, useStore } from "../store.ts";
import { AgentAvatar } from "./AgentAvatar.tsx";
import { Icon } from "./Icon.tsx";

/**
 * Shows in place of a locked Skish's pages until this session unlocks it. The app asks for none
 * of the Skish's content until the host accepts the passcode.
 */
export function LockScreen({ agent }: { agent: AgentSummary }) {
  const kind = useStore((s) => s.passcode?.kind ?? null);
  const canUsePasskey = useStore((s) => (s.passcode?.passkeys.length ?? 0) > 0) && passkeysAvailable();
  const [passcode, setPasscode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retryAt, setRetryAt] = useState<number | null>(null);
  const now = useNow(retryAt !== null);
  const waiting = retryAt !== null && retryAt > now;

  useEffect(() => {
    void loadPasscode().catch(() => {});
  }, []);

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

  return (
    <div className="lock-screen" {...accentScope(agent.avatar)}>
      <form className="lock-card" onSubmit={(event) => void unlock(event)}>
        <span className="lock-card-avatar">
          <AgentAvatar agent={agent} size={64} className="agent-avatar" />
          <span className="lock-card-badge" aria-hidden="true"><Icon name="lock" size={13} /></span>
        </span>
        <h2 className="lock-card-title">{agent.name} is locked</h2>
        <p className="lock-card-text">
          Enter your private passcode to open it in this browser. It locks again after 5 minutes without use.
        </p>
        <input
          className="lock-card-input"
          type="password"
          aria-label="Private passcode"
          autoComplete="off"
          autoFocus
          value={passcode}
          disabled={busy || waiting}
          placeholder={kind === "code" ? "6-digit code" : "Passphrase"}
          {...(kind === "code" ? { inputMode: "numeric" as const, maxLength: 6, pattern: "[0-9]*" } : {})}
          onChange={(event) => setPasscode(event.target.value)}
        />
        {error && (
          <p className="lock-card-error" role="alert">
            {waiting ? `Too many wrong tries. Try again in ${waitText(retryAt - now)}.` : error}
          </p>
        )}
        <button type="submit" className="button primary" disabled={busy || waiting || !passcode}>
          {busy ? "Unlocking…" : "Unlock"}
        </button>
        {canUsePasskey && (
          <button type="button" className="button" disabled={busy || waiting} onClick={() => void usePasskey()}>
            Use Face ID or Touch ID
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
