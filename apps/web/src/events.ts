// Live events from the host, shared by tabs that use the same authenticated session.
//
// Browsers allow about six open connections to one site over HTTP/1.1, and each event
// stream holds one for as long as the tab is open. With one stream per tab, a few open
// tabs would leave no connections for anything else, and pages would stop loading. So one
// tab, the one that holds a Web Lock, opens the stream and passes every event to the other
// tabs over a BroadcastChannel. When that tab closes, the lock passes to another tab, which
// opens a new stream.

import { SkishesApiError, type SkishesClient, type StreamEvent } from "@skishes/protocol";

const RETRY_MS = 1500;

type Relay = { kind: "event"; event: StreamEvent } | { kind: "offline" } | { kind: "unauthorized" };

export interface EventHandlers {
  event: (event: StreamEvent) => void;
  /** The stream dropped. A "ready" event follows when it is back. */
  offline: () => void;
  /** This tab does not hold the stream, so it loads the current state itself. */
  joined: () => void;
  /** The server rejected the stream with 401 (signed out or session expired). */
  unauthorized?: () => void;
}

export function listenShared(api: SkishesClient, scope: string, on: EventHandlers): () => void {
  const controller = new AbortController();
  const { signal } = controller;
  const shared = typeof BroadcastChannel !== "undefined" && "locks" in navigator;
  if (!shared) {
    void stream(api, scope, on, () => {}, signal);
    return () => controller.abort();
  }
  const channelName = `skishes-events:${scope}`;
  const channel = new BroadcastChannel(channelName);
  channel.onmessage = (message: MessageEvent<Relay>) => {
    if (signal.aborted) return;
    if (message.data.kind === "event") on.event(message.data.event);
    else if (message.data.kind === "unauthorized") on.unauthorized?.();
    else on.offline();
  };
  const relay = (data: Relay) => {
    if (!signal.aborted) channel.postMessage(data);
  };
  const lead = () => stream(api, scope, on, relay, signal);

  void navigator.locks.request(channelName, { ifAvailable: true }, async (lock) => {
    if (signal.aborted) return;
    if (lock) return lead();
    on.joined();
    void navigator.locks.request(channelName, { signal }, lead).catch(() => {});
  });

  return () => {
    controller.abort();
    channel.close();
  };
}

/** Keeps one event stream open, and reconnects after a short wait when it drops, until aborted. */
async function stream(
  api: SkishesClient,
  scope: string,
  on: EventHandlers,
  relay: (data: Relay) => void,
  signal: AbortSignal,
): Promise<void> {
  while (!signal.aborted) {
    try {
      for await (const event of api.events(signal, scope)) {
        if (signal.aborted) return;
        on.event(event);
        relay({ kind: "event", event });
      }
    } catch (error) {
      if (signal.aborted) return;
      if (error instanceof SkishesApiError && error.status === 401) {
        relay({ kind: "unauthorized" });
        on.unauthorized?.();
        return;
      }
    }
    if (signal.aborted) return;
    on.offline();
    relay({ kind: "offline" });
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, RETRY_MS);
      signal.addEventListener(
        "abort",
        () => {
          clearTimeout(timer);
          resolve();
        },
        { once: true },
      );
    });
  }
}
