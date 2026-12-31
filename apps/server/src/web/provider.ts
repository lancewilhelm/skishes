import type { WebProviderId } from "@skishes/protocol";

export interface WebQuery {
  query: string;
  objective: string;
  results: number;
}

/** One page that a provider read. */
export interface WebPage {
  /** The address that was asked for, which the cache and the results use. */
  url: string;
  /** The address that the text came from, after redirects. */
  address: string;
  title: string;
  text: string;
  /** False when the provider stopped before the end of the page, so more of it may exist. */
  complete: boolean;
}

export interface PagesRead {
  pages: WebPage[];
  /**
   * The pages that it could not read, which the next provider can try. A stub is the little text that a page
   * showed without its scripts, which is better than nothing when no other provider reads more.
   */
  unread: { url: string; reason: string; stub?: WebPage }[];
  /** A problem with the owner's account or server that did not stop every page. */
  problem?: WebProviderError;
}

export interface WebProvider {
  readonly id: WebProviderId;
  /** Returns the results as text, or "" when it found nothing. */
  search(query: WebQuery, signal: AbortSignal): Promise<string>;
  /** Reads pages. `characters` is how much of each page the caller needs, from its start. */
  read(urls: string[], characters: number, signal: AbortSignal): Promise<PagesRead>;
}

/** A provider could not answer. The next one can still try. */
export class WebProviderError extends Error {
  constructor(
    message: string,
    /**
     * Whether the owner's account or server is the problem, not this one request. Such a message
     * shows in Settings and the host log, so it must never quote a search, an address, or a reply.
     */
    readonly account = false,
  ) {
    super(message);
  }
}

/** Reads a reply's bytes up to a limit. The caller stops early by leaving the loop. */
export async function* replyChunks(response: Response, label: string, maxBytes: number): AsyncGenerator<Uint8Array> {
  const reader = response.body?.getReader();
  if (!reader) throw new WebProviderError(`${label} returned an empty response.`);
  let bytes = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      bytes += value.byteLength;
      if (bytes > maxBytes) throw new WebProviderError(`${label}'s response was too large. Request fewer results or shorter pages.`);
      yield value;
    }
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

/** Runs one request with a time limit, and turns every failure except a stopped turn into a `WebProviderError`. */
export async function withTimeout<T>(label: string, ms: number, signal: AbortSignal, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const timeout = AbortSignal.timeout(ms);
  try {
    return await run(AbortSignal.any([signal, timeout]));
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof WebProviderError) throw error;
    if (timeout.aborted) throw new WebProviderError(`${label} did not respond within ${ms / 1000} seconds.`, true);
    throw new WebProviderError(`Skishes could not get a readable response from ${label}.`, true);
  }
}

export function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** A provider's own words about an error, on one short line. */
export function errorText(value: unknown): string {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, 300) : "";
}
