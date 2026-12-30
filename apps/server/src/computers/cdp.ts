/** Sends one command to a Chromium page. Used only inside the sandbox where that Chromium runs. */
export async function cdp(
  endpoint: string, method: string, params: Record<string, unknown>, signal: AbortSignal,
): Promise<Record<string, unknown>> {
  signal.throwIfAborted();
  const ws = new WebSocket(endpoint);
  const lifetime = new AbortController();
  return await new Promise<Record<string, unknown>>((resolve, reject) => {
    const fail = () => reject(new Error("Chromium did not answer the computer action."));
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true, signal: lifetime.signal });
    ws.addEventListener("open", () => ws.send(JSON.stringify({ id: 1, method, params })), { once: true });
    ws.addEventListener("error", fail, { once: true });
    ws.addEventListener("close", fail, { once: true });
    ws.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data));
      if (message.id !== 1) return;
      if (message.error) reject(new Error(String(message.error.message ?? "Chromium could not perform the action.")));
      else resolve(message.result ?? {});
    });
  }).finally(() => { lifetime.abort(); ws.close(); });
}

/** Asks again until there is an answer, the process ended, or 12 seconds passed. */
export async function waitFor(read: () => Promise<string>, exited: () => boolean): Promise<string> {
  const until = Date.now() + 12_000;
  while (!exited() && Date.now() < until) {
    const result = await read().catch(() => "");
    if (result) return result;
    await Bun.sleep(80);
  }
  throw new Error("The virtual display or Chromium could not start.");
}
