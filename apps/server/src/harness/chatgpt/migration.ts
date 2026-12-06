import type { Agents } from "../../agents.ts";
import type { EventBus } from "../../bus.ts";
import type { ChatService } from "../../chat.ts";
import type { Store } from "../../store.ts";

export const NATIVE_CHATGPT_DEFAULTS = {
  harness: "chatgpt",
  model: null,
  effort: null,
  fast: false,
} as const;

/** Write overrides on inherited tasks before switching their agents. */
export function migrateCodexAssignments({ store, agents, chat, bus }: {
  store: Store;
  agents: Agents;
  chat: ChatService;
  bus: EventBus;
}): void {
  for (const { id: personId } of store.listPeople()) {
    const codexAgents = agents.list(personId).filter((agent) => agent.harness === "codex");
    const codexAgentIds = new Set(codexAgents.map((agent) => agent.id));
    const changedTaskAgents = new Set<string>();
    for (const task of store.listScheduledTasks(undefined, personId)) {
      const explicit = task.harness === "codex";
      const inherited = task.harness === null && codexAgentIds.has(task.agentId) && (task.model || task.effort || task.fast);
      if (!explicit && !inherited) continue;
      store.updateScheduledTask(task.id, {
        ...NATIVE_CHATGPT_DEFAULTS,
        harness: explicit ? NATIVE_CHATGPT_DEFAULTS.harness : null,
      });
      changedTaskAgents.add(task.agentId);
    }
    for (const agent of codexAgents) {
      agents.update(agent.id, NATIVE_CHATGPT_DEFAULTS, personId);
    }
    if (codexAgents.length > 0) bus.publish({ type: "agents.changed" }, personId);
    for (const agentId of changedTaskAgents) bus.publish({ type: "tasks.changed", agentId }, personId);
  }
  chat.retireCodex();
}
