import type { AgentSummary } from "@skishes/protocol";
import type { AvatarState } from "../avatar/engine.ts";
import { AgentAvatar } from "./AgentAvatar.tsx";

/** "locked" or "unlocked" for a Skish that has a lock, and null for any other Skish. */
export function lockWord(agent: Pick<AgentSummary, "locked" | "unlocked">): "locked" | "unlocked" | null {
  return agent.locked ? (agent.unlocked ? "unlocked" : "locked") : null;
}

/**
 * An agent's avatar for a list and the lock screen. A Skish with a lock has the lock on the avatar's bottom edge,
 * closed and solid or open and outlined. The avatar is cut around the lock with a mask
 * (`.lock-avatar` in styles.css), so the row's own background shows between them in every state.
 */
export function LockedAvatar({ agent, size, state }: { agent: AgentSummary; size: number; state?: AvatarState }) {
  const word = lockWord(agent);
  const avatar = <AgentAvatar agent={agent} size={size} className="agent-avatar" {...(state ? { state } : {})} />;
  if (!word) return avatar;
  return (
    <span className={`lock-avatar ${word}`} style={{ width: size, height: size }} title={`${agent.name}, ${word}`}>
      <span className="lock-avatar-art">{avatar}</span>
      <svg
        className="lock-avatar-mark"
        viewBox="0 0 14 14"
        role="img"
        aria-label={word}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        {word === "locked" ? (
          <>
            <path d="M4 6.5V4a3 3 0 0 1 6 0v2.5" />
            <rect x="1.25" y="6" width="11.5" height="7" rx="1.75" fill="currentColor" stroke="none" />
          </>
        ) : (
          <>
            <path d="M8 6.75V3.5a2.5 2.5 0 0 1 5 0" />
            <rect x="1.5" y="6.75" width="9.5" height="5.5" rx="1.25" />
          </>
        )}
      </svg>
    </span>
  );
}
