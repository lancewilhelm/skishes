import type { AgentSummary } from "@skishes/protocol";
import { lockAgent } from "../store.ts";
import { Icon } from "./Icon.tsx";

/** Locks an unlocked private Skish in every session. Shows nothing for any other Skish. */
export function LockButton({ agent, phone = false }: { agent: AgentSummary; phone?: boolean }) {
  if (!agent.locked || !agent.unlocked) return null;
  return (
    <button
      type="button"
      className={phone ? "icon-button mobile-icon-button" : "icon-button view-head-lock"}
      aria-label={`Lock ${agent.name}`}
      title={`Lock ${agent.name}`}
      onClick={() => void lockAgent(agent.id)}
    >
      <Icon name="lock" size={phone ? 20 : 16} />
    </button>
  );
}
