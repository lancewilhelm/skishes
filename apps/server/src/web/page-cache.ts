import type { WebPage } from "./provider.ts";

const TTL_MS = 15 * 60_000;
const MAX_BYTES = 10 * 1024 * 1024;

/**
 * The text of pages that agents read lately, in memory only, so that reading on in a page, or reading it again,
 * does not fetch it or open Chromium once more. The least recently used page goes first when it is full.
 */
export class PageCache {
  private readonly pages = new Map<string, { page: WebPage; at: number; bytes: number }>();
  private bytes = 0;

  constructor(
    private readonly now: () => number = Date.now,
    private readonly ttlMs = TTL_MS,
    private readonly maxBytes = MAX_BYTES,
  ) {}

  /** The page, when it is fresh and holds at least `characters` of text or all of it. */
  get(url: string, characters: number): WebPage | undefined {
    const entry = this.pages.get(url);
    if (!entry) return undefined;
    if (this.now() - entry.at > this.ttlMs) {
      this.remove(url);
      return undefined;
    }
    if (!entry.page.complete && entry.page.text.length < characters) return undefined;
    this.pages.delete(url);
    this.pages.set(url, entry);
    return entry.page;
  }

  set(page: WebPage): void {
    const bytes = 2 * (page.text.length + page.title.length + page.address.length + page.url.length);
    this.remove(page.url);
    if (bytes > this.maxBytes) return;
    this.pages.set(page.url, { page, at: this.now(), bytes });
    this.bytes += bytes;
    for (const [url] of this.pages) {
      if (this.bytes <= this.maxBytes) break;
      this.remove(url);
    }
  }

  clear(): void {
    this.pages.clear();
    this.bytes = 0;
  }

  get size(): number {
    return this.bytes;
  }

  private remove(url: string): void {
    const entry = this.pages.get(url);
    if (!entry) return;
    this.pages.delete(url);
    this.bytes -= entry.bytes;
  }
}
