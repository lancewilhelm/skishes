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
  /** The day that the page says it was published, such as "2026-12-29". */
  published?: string;
  author?: string;
}

/**
 * A date that a page or a search engine gave, as a plain day such as "2026-12-29", or "" when it gave none that
 * Skishes understands. A date and time keeps the day that it names, so that a time zone cannot move it.
 */
export function plainDate(value: unknown): string {
  if (typeof value !== "string" && typeof value !== "number") return "";
  const text = String(value).trim();
  const day = /^(\d{4})-(\d{2})-(\d{2})(?:$|[T\s])/.exec(text);
  let date = day ? new Date(Date.UTC(Number(day[1]), Number(day[2]) - 1, Number(day[3]))) : new Date(typeof value === "number" ? value : text);
  if (Number.isNaN(date.getTime())) return "";
  // Words such as "December 29, 2026" parse as midnight here, so the day is the one in this computer's time zone.
  if (!day && typeof value === "string") date = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const year = date.getUTCFullYear();
  if (year < 1990 || year > 2100) return "";
  const iso = date.toISOString().slice(0, 10);
  // A day that does not exist, such as February 30, rolls over in Date. It is not a date that the page gave.
  return day && iso !== `${day[1]}-${day[2]}-${day[3]}` ? "" : iso;
}

/** A page's publishing day and author on one line, or "" when it names neither. */
export function bylineText(page: { published?: string | undefined; author?: string | undefined }): string {
  return [page.published ? `Published: ${page.published}` : "", page.author ? `Author: ${page.author}` : ""].filter(Boolean).join(" | ");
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
