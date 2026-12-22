import type { AgentSummary } from "@skishes/protocol";
import { movePinned } from "../sidebar.ts";
import { lockAgent, openAgent, pinAgent, reorderPinnedAgents } from "../store.ts";
import { Icon } from "./Icon.tsx";
import { RowActionsMenu } from "./RowActions.tsx";

/**
 * The ⋯ menu of an agent row in the sidebar and the phone roster. A pinned agent can also move
 * up or down among the pinned agents. A Skish with a passcode also has **Lock**, which closes it at
 * once, or **Unlock**, which opens its lock screen. The row owns `open`, so that a long press can open it.
 */
export function AgentActions({
  agent,
  pinnedIds,
  open,
  onOpenChange,
  fromRoster = false,
}: {
  agent: AgentSummary;
  /** The pinned agents that are shown, in their order. */
  pinnedIds: readonly string[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** On the phone roster, the back gesture from the page that opens returns to the roster. */
  fromRoster?: boolean;
}) {
  const index = pinnedIds.indexOf(agent.id);
  const pinned = index !== -1;
  const move = (toIndex: number) => void reorderPinnedAgents(movePinned(pinnedIds, agent.id, toIndex));
  const historyState = fromRoster ? { skishesFromRoot: true } : undefined;

  return (
    <RowActionsMenu name={agent.name} open={open} onOpenChange={onOpenChange}>
      <button type="button" role="menuitem" className="menu-item" onClick={() => void pinAgent(agent.id, !pinned)}>
        <Icon name={pinned ? "pin-off" : "pin"} size={15} />
        <span className="menu-label">{pinned ? "Unpin" : "Pin to top"}</span>
      </button>
      {pinned && index > 0 && (
        <button type="button" role="menuitem" className="menu-item" onClick={() => move(index - 1)}>
          <Icon name="arrow-up" size={15} />
          <span className="menu-label">Move up</span>
        </button>
      )}
      {pinned && index < pinnedIds.length - 1 && (
        <button type="button" role="menuitem" className="menu-item" onClick={() => move(index + 1)}>
          <Icon name="arrow-down" size={15} />
          <span className="menu-label">Move down</span>
        </button>
      )}
      <button type="button" role="menuitem" className="menu-item" onClick={() => openAgent(agent.id, { kind: "threads" }, { historyState })}>
        <Icon name="list" size={15} />
        <span className="menu-label">All threads</span>
      </button>
      {agent.locked && agent.unlocked && (
        <button type="button" role="menuitem" className="menu-item" onClick={() => void lockAgent(agent.id)}>
          <Icon name="lock" size={15} />
          <span className="menu-label">Lock</span>
        </button>
      )}
      {agent.locked && !agent.unlocked && (
        <button type="button" role="menuitem" className="menu-item" onClick={() => openAgent(agent.id, { kind: "feed" }, { historyState })}>
          <Icon name="lock-open" size={15} />
          <span className="menu-label">Unlock</span>
        </button>
      )}
      <button type="button" role="menuitem" className="menu-item" onClick={() => openAgent(agent.id, { kind: "settings", section: null }, { historyState })}>
        <Icon name="settings" size={15} />
        <span className="menu-label">Skish settings</span>
      </button>
    </RowActionsMenu>
  );
}
