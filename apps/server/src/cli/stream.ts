import type { Activity, Message, PendingRequest, SkishesClient, StreamEvent } from "@skishes/protocol";

export interface AnswerOutput {
  text(chunk: string): void;
  activity(activity: Activity): void;
  /** Approvals, questions, and secret requests in this thread that were added or settled. */
  requests?(requests: PendingRequest[]): void;
}

type NextEvent = () => Promise<StreamEvent>;

/**
 * Sends one message and streams the answer to `out`. Resolves with the finished
 * assistant message. Aborting `signal` asks the host to stop the answer.
 */
export function streamAnswer(
  client: SkishesClient,
  threadId: string,
  text: string,
  out: AnswerOutput,
  signal?: AbortSignal,
): Promise<Message> {
  return withEvents(client, async (next) => {
    await client.sendMessage(threadId, text);
    return readAnswer(client, next, threadId, out, signal);
  });
}

/**
 * Follows an answer that is already running, such as one that waits for an approval. Resolves
 * with the finished message, or null when nothing runs. The text prints whole at the end,
 * because the events cannot tell which part of it the thread already held.
 */
export function followAnswer(
  client: SkishesClient,
  threadId: string,
  out: AnswerOutput,
  signal?: AbortSignal,
): Promise<Message | null> {
  return withEvents(client, async (next) => {
    const detail = await client.getThread(threadId);
    const running = detail.messages.findLast((message) => message.role === "assistant" && message.status === "streaming");
    if (!running) return null;
    out.requests?.(detail.pendingRequests ?? []);
    const message = await readAnswer(client, next, threadId, out, signal, running);
    if (message.text) out.text(message.text);
    return message;
  });
}

/** Subscribes to the host's events before `run` starts, so that it misses none. */
async function withEvents<T>(client: SkishesClient, run: (next: NextEvent) => Promise<T>): Promise<T> {
  const connection = new AbortController();
  const events = client.events(connection.signal)[Symbol.asyncIterator]();
  const next = async (): Promise<StreamEvent> => {
    const result = await events.next();
    if (result.done) throw new Error("Lost the connection to Skishes.");
    return result.value;
  };
  try {
    while ((await next()).type !== "ready") {}
    return await run(next);
  } finally {
    connection.abort();
    await events.return?.(undefined).catch(() => {});
  }
}

/** Reads events until the answer finishes: `running`, or else the next one that starts in the thread. */
async function readAnswer(
  client: SkishesClient,
  next: NextEvent,
  threadId: string,
  out: AnswerOutput,
  signal?: AbortSignal,
  running?: Message,
): Promise<Message> {
  const onAbort = () => void client.interrupt(threadId).catch(() => {});
  if (signal?.aborted) onAbort();
  signal?.addEventListener("abort", onAbort, { once: true });

  let messageId = running?.id ?? null;
  const printed = new Set<string>();
  // A terminal cannot take back text. When streamed text turns out to be commentary,
  // it stays on screen, so its step line is not printed again.
  let segment = "";
  const retracted = new Set<string>();
  const step = (activity: Activity) => {
    if (activity.status === "running" || printed.has(activity.id)) return;
    printed.add(activity.id);
    const repeat = activity.kind === "note" && retracted.has((activity.detail ?? activity.title).trim());
    if (!repeat) out.activity(activity);
  };
  running?.activities.forEach(step);
  try {
    for (;;) {
      const event = await next();
      if (event.type === "requests.changed") {
        if (event.threadId === threadId) out.requests?.(event.requests);
        continue;
      }
      if (event.type === "message.created") {
        if (event.message.threadId === threadId && event.message.role === "assistant") {
          messageId ??= event.message.id;
        }
        continue;
      }
      if (!messageId) continue;
      if (event.type === "message.delta" && event.messageId === messageId) {
        // A followed answer prints its text at the end, so nothing is on screen to repeat.
        if (running) continue;
        segment += event.text;
        out.text(event.text);
      } else if (event.type === "message.text" && event.messageId === messageId) {
        if (segment.trim()) {
          retracted.add(segment.trim());
          if (!segment.endsWith("\n")) out.text("\n");
        }
        if (!running) segment = event.text;
      } else if (event.type === "message.activity" && event.messageId === messageId) {
        step(event.activity);
      } else if (event.type === "message.completed" && event.message.id === messageId) {
        // The terminal showed the answer, so the web app does not mark it as new.
        await client.markThreadRead(threadId).catch(() => {});
        return event.message;
      }
    }
  } finally {
    signal?.removeEventListener("abort", onAbort);
  }
}
