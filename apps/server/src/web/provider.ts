import type { WebProviderId } from "@skishes/protocol";

/** How far back a search may go. */
export const TIME_LIMITS = ["day", "week", "month"] as const;
export type TimeLimit = (typeof TIME_LIMITS)[number];

export interface WebQuery {
  query: string;
  objective: string;
  results: number;
  /** Only pages published in the past day, week, or month, as far as the provider can tell. */
  within?: TimeLimit;
}

/** One search result: its address, and what the agent sees of it. */
export interface WebResult {
  url: string;
  text: string;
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
  /** Set when a granted local address was asked for this page, which must then stay out of the shared page cache. */
  lan?: true;
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const MONTH = "(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?";
const YEAR_FIRST = /(?<!\d)(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?!\d)/;
const DAY_FIRST = new RegExp(`(?<!\\d)(\\d{1,2})(?:st|nd|rd|th)?[\\s-]+${MONTH},?[\\s-]+(\\d{4})(?!\\d)`, "i");
const MONTH_FIRST = new RegExp(`\\b${MONTH}\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})(?!\\d)`, "i");

/**
 * A date that a page or a search engine gave, as a plain day such as "2026-12-29". It keeps the day as written, so
 * that no time zone moves it. Returns "" unless the text names a year, a month, and a day that exist, because a wrong
 * date that looks exact is worse than none.
 */
export function plainDate(value: unknown): string {
  if (typeof value !== "string") return "";
  const text = value.slice(0, 200);
  const yearFirst = YEAR_FIRST.exec(text);
  const dayFirst = DAY_FIRST.exec(text);
  const monthFirst = MONTH_FIRST.exec(text);
  const month = (name: string) => MONTHS.indexOf(name.slice(0, 3).toLowerCase()) + 1;
  const [year, monthNumber, day] = yearFirst ? [Number(yearFirst[1]), Number(yearFirst[2]), Number(yearFirst[3])]
    : dayFirst ? [Number(dayFirst[3]), month(dayFirst[2]!), Number(dayFirst[1])]
      : monthFirst ? [Number(monthFirst[3]), month(monthFirst[1]!), Number(monthFirst[2])] : [0, 0, 0];
  if (year < 1990 || year > 2100) return "";
  const date = new Date(Date.UTC(year, monthNumber - 1, day));
  // A day that does not exist, such as February 30, rolls over in Date.
  return date.getUTCMonth() === monthNumber - 1 && date.getUTCDate() === day ? date.toISOString().slice(0, 10) : "";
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
  /** Returns everything that it found, best first. The caller leaves out blocked sites and keeps `results` of the rest. */
  search(query: WebQuery, signal: AbortSignal): Promise<WebResult[]>;
  /**
   * Reads pages. `characters` is how much of each page the caller needs, from its start. `lan` is the person's
   * granted private addresses, which only this computer gets and may read.
   */
  read(urls: string[], characters: number, signal: AbortSignal, lan?: readonly string[]): Promise<PagesRead>;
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
