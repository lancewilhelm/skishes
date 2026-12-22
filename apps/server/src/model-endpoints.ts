import { isEndpointId, type ModelProviderConfiguration, type RemovedModelEndpoint } from "@skishes/protocol";
import type { Agents } from "./agents.ts";
import type { EventBus } from "./bus.ts";
import type { HarnessAdapter } from "./harness/types.ts";
import { moveRetiredAssignments } from "./harness/retired.ts";
import { ModelProviderInputError, type ModelProviderSettings } from "./model-provider-settings.ts";
import type { Store } from "./store.ts";

/**
 * Adds and removes the host owner's OpenAI-compatible endpoints while Skishes runs. Each endpoint
 * is one harness in the shared `harnesses` map. Every part of Skishes reads that same map, so an
 * added endpoint shows up and a removed one disappears without a restart.
 */
export class ModelEndpoints {
  constructor(private readonly deps: {
    settings: ModelProviderSettings;
    harnesses: Map<string, HarnessAdapter>;
    /** Makes the harness for an endpoint ID. */
    create: (id: string) => HarnessAdapter;
    store: Store;
    agents: Agents;
    bus: EventBus;
    /** The provider that new agents use, which takes over a removed endpoint's assignments. */
    fallback: () => string;
    /** Marks the conversations on a harness to start a new session on their next message. */
    resetSessions: (harness: string) => void;
  }) {}

  /** Makes a harness for each saved endpoint that the map does not have yet. */
  load(): void {
    for (const id of this.deps.settings.endpointIds()) {
      if (!this.deps.harnesses.has(id)) this.deps.harnesses.set(id, this.deps.create(id));
    }
  }

  add(input: Record<string, unknown>): { id: string; configuration: ModelProviderConfiguration } {
    const id = this.deps.settings.addEndpoint(input);
    this.deps.harnesses.set(id, this.deps.create(id));
    this.deps.bus.publish({ type: "harnesses.changed" });
    return { id, configuration: this.deps.settings.describe(id) };
  }

  /**
   * Removes an endpoint. Agents, scheduled tasks, and conversations that used it move to the
   * fallback provider with its default model, as when a provider retires. A turn that is running
   * on the endpoint finishes, and the conversation's next message starts a new session.
   */
  remove(id: string): RemovedModelEndpoint {
    const { settings, harnesses, store, agents, bus } = this.deps;
    if (!isEndpointId(id) || !harnesses.has(id)) throw new ModelProviderInputError("That endpoint does not exist.");
    // Marked while the conversations still name the endpoint, so a running turn drops its session too.
    this.deps.resetSessions(id);
    settings.clear(id);
    harnesses.delete(id);
    const target = this.deps.fallback();
    const movedTo = harnesses.has(target) ? target : null;
    const moved = moveRetiredAssignments({
      store,
      agents,
      available: new Set(harnesses.keys()),
      fallback: (harness) => harness === id ? movedTo : null,
    });
    const titles = store.getTitleSettings();
    if (titles.harness === id) store.saveTitleSettings({ ...titles, harness: null, model: null });
    bus.publish({ type: "harnesses.changed" });
    if (moved.agents) bus.publish({ type: "agents.changed" });
    for (const { id: personId } of store.listPeople()) {
      bus.publish({ type: "preferences.changed", preferences: store.getPreferences(personId) }, personId);
    }
    return { movedTo, ...moved };
  }
}
