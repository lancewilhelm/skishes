import type { AgentSummary } from "@skishes/protocol";
import { movePinned, type PairRow } from "../sidebar.ts";
import { openAgent, pinAgent, reorderPinnedAgents, settleThread } from "../store.ts";
import { Icon } from "./Icon.tsx";
import { RowActionsMenu } from "./RowActions.tsx";
import { confirmDeleteThread } from "./ThreadActions.tsx";

/**
 * The ⋯ menu of an agent row in the sidebar and the phone roster. A pinned agent can also move
 * up or down among the pinned agents. The row owns `open`, so that a long press can open it.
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
      <button type="button" role="menuitem" className="menu-item" onClick={() => openAgent(agent.id, { kind: "settings", section: null }, { historyState })}>
        <Icon name="settings" size={15} />
        <span className="menu-label">Skish settings</span>
      </button>
    </RowActionsMenu>
  );
}

/** The ⋯ menu of the row of a conversation between two agents. */
export function PairActions({ row, open, onOpenChange }: { row: PairRow; open: boolean; onOpenChange: (open: boolean) => void }) {
  const { thread, name } = row;
  return (
    <RowActionsMenu name={name} open={open} onOpenChange={onOpenChange}>
      <button type="button" role="menuitem" className="menu-item" onClick={() => void settleThread(thread.id, true)}>
        <Icon name="check" size={15} />
        <span className="menu-label">Settle</span>
      </button>
      <button type="button" role="menuitem" className="menu-item danger" onClick={() => void confirmDeleteThread(thread.id, name)}>
        <Icon name="trash" size={15} />
        <span className="menu-label">Delete</span>
      </button>
    </RowActionsMenu>
  );
}
