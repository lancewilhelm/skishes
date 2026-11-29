import type { StreamEvent } from "@staf/protocol";

type Listener = (event: StreamEvent) => void;

interface Subscription {
  listener: Listener;
  personId: string | null;
}

/**
 * Delivers host events to connected SSE clients, strictly isolating per-person events
 * so one household member never receives another person's threads, messages, or updates.
 */
export class EventBus {
  private readonly subscriptions = new Set<Subscription>();

  /**
   * Subscribes a listener. When `personId` is given, the listener only receives global events
   * (`targetPersonId == null`) and events scoped to that `personId`.
   */
  subscribe(listener: Listener, personId: string | null = null): () => void {
    const sub: Subscription = { listener, personId };
    this.subscriptions.add(sub);
    return () => this.subscriptions.delete(sub);
  }

  /**
   * Publishes an event. Pass `personId` for every person-scoped event; omit it (or pass `null`)
   * only for host-wide events such as `harnesses.changed`.
   */
  publish(event: StreamEvent, personId: string | null = null): void {
    for (const sub of this.subscriptions) {
      if (personId !== null && sub.personId !== null && sub.personId !== personId) {
        continue;
      }
      try {
        sub.listener(event);
      } catch {
        // A failing client must not stop delivery to the others.
      }
    }
  }

  get size(): number {
    return this.subscriptions.size;
  }
}
