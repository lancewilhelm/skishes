import { retiredProviderReplacement } from "@skishes/protocol";
import type { Agents } from "../agents.ts";
import type { Store } from "../store.ts";

/** A provider's own defaults: Skishes forgets the retired harness's model, reasoning, and speed. */
const DEFAULTS = { model: null, effort: null, fast: false };

/** How many of each kind of assignment moved to another provider. */
export interface MovedAssignments {
  agents: number;
  tasks: number;
  threads: number;
}

/**
 * Moves agents, scheduled tasks, and conversations that name a retired harness to the
 * provider that replaces it. Skishes runs this at startup, before any turn, and again when the
 * host owner removes an endpoint. `fallback` names the replacement for a missing harness that
 * has no fixed one, such as a removed endpoint. A conversation starts a new session on its next
 * message, which receives the recent conversation from Skishes' saved history. A retired ID that
 * Skishes still has, such as a test's fake harness, and a replacement that Skishes does not have
 * are both left alone.
 */
export function moveRetiredAssignments({ store, agents, available, fallback }: {
  store: Store;
  agents: Agents;
  available: ReadonlySet<string>;
  fallback?: (harness: string) => string | null;
}): MovedAssignments {
  const moved: MovedAssignments = { agents: 0, tasks: 0, threads: 0 };
  const replacement = (harness: string | null): string | null => {
    if (!harness || available.has(harness)) return null;
    const next = retiredProviderReplacement(harness) ?? fallback?.(harness);
    return next && available.has(next) ? next : null;
  };

  for (const { id: personId } of store.listPeople()) {
    const assignments = new Map<string, string>();
    // The agents that follow the default model move with it, and only tasks that inherit it need a change.
    const followers = new Set<string>();
    const saved = store.getPreferences(personId).newAgentModel;
    const newDefault = replacement(saved?.harness ?? null);
    for (const agent of agents.list(personId)) {
      if (agent.followsDefaultModel) {
        if (newDefault) followers.add(agent.id);
        continue;
      }
      const harness = replacement(agent.harness);
      if (harness) assignments.set(agent.id, harness);
    }

    store.db.transaction(() => {
      for (const task of store.listScheduledTasks(undefined, personId)) {
        const harness = replacement(task.harness);
        if (harness) {
          store.updateScheduledTask(task.id, { harness, ...DEFAULTS });
          moved.tasks++;
        } else if (task.harness === null && (assignments.has(task.agentId) || followers.has(task.agentId)) && (task.model || task.effort || task.fast)) {
          store.updateScheduledTask(task.id, DEFAULTS);
        }
      }

      for (const thread of store.listThreadsForPerson(personId)) {
        const harness = replacement(thread.harness);
        if (harness) {
          store.updateThread(thread.id, { harness, ...DEFAULTS, sessionId: null });
          moved.threads++;
        }
      }
    })();

    if (newDefault) store.updatePreferences({ newAgentModel: { harness: newDefault, ...DEFAULTS } }, personId);
    moved.agents += followers.size;
    // Write agent files last so a retry can still identify tasks that inherited a retired provider.
    for (const [agentId, harness] of assignments) {
      agents.update(agentId, { harness, ...DEFAULTS }, personId);
      moved.agents++;
    }
  }
  return moved;
}
