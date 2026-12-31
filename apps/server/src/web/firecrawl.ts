import { isPublicHost } from "../command-proxy.ts";
import { errorText, isObject, plainDate, replyChunks, WebProviderError, withTimeout, type PagesRead, type TimeLimit, type WebPage, type WebProvider, type WebQuery, type WebResult } from "./provider.ts";

export const FIRECRAWL_CLOUD = "https://api.firecrawl.dev";
const SEARCH_TIMEOUT_MS = 20_000;
/** Firecrawl opens pages in a browser, which can take a while. Its own limit ends first, so that its error arrives. */
const PAGE_TIMEOUT_MS = 30_000;
const MAX_REPLY_BYTES = 5 * 1024 * 1024;
/** The free plan runs two browsers at once. */
const PAGES_AT_ONCE = 2;

const TIME_FILTERS: Record<TimeLimit, string> = { day: "qdr:d", week: "qdr:w", month: "qdr:m" };

interface FirecrawlOptions {
  settings: () => { apiKey?: string | undefined; baseUrl?: string | undefined };
  fetch?: typeof fetch;
  isPublicHost?: (url: URL) => Promise<boolean>;
}

/** Firecrawl's service, or the owner's own Firecrawl server. */
export class FirecrawlProvider implements WebProvider {
  readonly id = "firecrawl";

  constructor(private readonly options: FirecrawlOptions) {}

  async search({ query, results, within }: WebQuery, signal: AbortSignal): Promise<WebResult[]> {
    const data = await this.post("search", {
      query, limit: results, timeout: SEARCH_TIMEOUT_MS - 2_000, ...(within ? { tbs: TIME_FILTERS[within] } : {}),
    }, SEARCH_TIMEOUT_MS, signal);
    const found = isObject(data) && Array.isArray(data.web) ? data.web : [];
    // A Firecrawl server reports success with no results when its search engine blocks it.
    if (found.length === 0 && this.options.settings().baseUrl) {
      throw new WebProviderError("Your Firecrawl server found no pages. Its search engine may be blocking it.");
    }
    return found
      .flatMap((item: unknown) => isObject(item) && typeof item.url === "string"
        ? [{ url: item.url, text: [
          `Title: ${errorText(item.title)}`,
          `URL: ${item.url}`,
          ...(plainDate(item.date) ? [`Published: ${plainDate(item.date)}`] : []),
          ...(typeof item.description === "string" ? [item.description.trim()] : []),
        ].join("\n") }]
        : []);
  }

  async read(urls: string[], _characters: number, signal: AbortSignal): Promise<PagesRead> {
    const found: WebPage[] = [];
    const unread: PagesRead["unread"] = [];
    let accountError: WebProviderError | undefined;
    for (let start = 0; start < urls.length; start += PAGES_AT_ONCE) {
      const batch = urls.slice(start, start + PAGES_AT_ONCE);
      const pages = await Promise.allSettled(batch.map((url) => this.page(url, signal)));
      signal.throwIfAborted();
      pages.forEach((page, index) => {
        const url = batch[index]!;
        if (page.status === "fulfilled") found.push(page.value);
        else if (page.reason instanceof WebProviderError) {
          unread.push({ url, reason: page.reason.message });
          if (page.reason.account) accountError = page.reason;
        } else throw page.reason;
      });
    }
    if (accountError && found.length === 0) throw accountError;
    // Some pages were read, but the owner still hears of the problem, such as credits that ran out on the way.
    return { pages: found, unread, ...(accountError ? { problem: accountError } : {}) };
  }

  private async page(url: string, signal: AbortSignal): Promise<WebPage> {
    const { baseUrl } = this.options.settings();
    const isPublic = (address: string) => (this.options.isPublicHost ?? isPublicHost)(new URL(address)).catch(() => false);
    // The owner's own server can reach their home network, and a page must not lead an agent into it.
    if (baseUrl && !(await isPublic(url))) throw new WebProviderError("Skishes reads only pages on the public internet.");
    const data = await this.post("scrape", {
      url, formats: ["markdown"], timeout: PAGE_TIMEOUT_MS,
      // Only Firecrawl's service has a shared cache. Its open-source server refuses the option.
      ...(baseUrl ? {} : { storeInCache: false }),
    }, PAGE_TIMEOUT_MS + 5_000, signal);
    const metadata = isObject(data) && isObject(data.metadata) ? data.metadata : {};
    // The server follows redirects itself, inside the owner's network. Firecrawl has no option to stop it, so
    // Skishes checks where the page ended up, and refuses the text of one that is not public.
    const address = typeof metadata.url === "string" ? metadata.url : typeof metadata.sourceURL === "string" ? metadata.sourceURL : url;
    if (baseUrl) {
      const landed = [...new Set([address, ...(typeof metadata.sourceURL === "string" ? [metadata.sourceURL] : [])])];
      for (const step of landed) {
        if (!URL.canParse(step) || !(await isPublic(step))) throw new WebProviderError("The page redirects to an address that is not on the public internet.");
      }
    }
    if (typeof metadata.statusCode === "number" && metadata.statusCode >= 400) {
      throw new WebProviderError(`The site answered Firecrawl with HTTP ${metadata.statusCode}.`);
    }
    const markdown = isObject(data) && typeof data.markdown === "string" ? data.markdown.trim() : "";
    if (!markdown) throw new WebProviderError("Firecrawl found no text on the page.");
    // Firecrawl names a page's meta tags as they are, so the date has more than one possible name.
    const published = plainDate(metadata.publishedTime ?? metadata["article:published_time"] ?? metadata.datePublished ?? metadata.dcDate);
    const author = errorText(Array.isArray(metadata.author) ? metadata.author[0] : metadata.author).slice(0, 120);
    return {
      url, address: URL.canParse(address) ? address : url, title: errorText(metadata.title), text: markdown, complete: true,
      ...(published ? { published } : {}), ...(author ? { author } : {}),
    };
  }

  private post(path: "search" | "scrape", body: Record<string, unknown>, timeoutMs: number, signal: AbortSignal): Promise<unknown> {
    return withTimeout("Firecrawl", timeoutMs, signal, async (limited) => {
      const { apiKey, baseUrl } = this.options.settings();
      const response = await (this.options.fetch ?? fetch)(`${baseUrl ?? FIRECRAWL_CLOUD}/v2/${path}`, {
        method: "POST",
        redirect: "error",
        headers: { "content-type": "application/json", ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}) },
        body: JSON.stringify(body),
        signal: limited,
      });
      const decoder = new TextDecoder();
      let text = "";
      for await (const chunk of replyChunks(response, "Firecrawl", MAX_REPLY_BYTES)) text += decoder.decode(chunk, { stream: true });
      text += decoder.decode();
      let reply: unknown;
      try {
        reply = JSON.parse(apiKey ? text.replaceAll(apiKey, "[redacted]") : text);
      } catch {
        reply = null;
      }
      if (response.ok && isObject(reply) && reply.success === true) return reply.data;
      throw failure(response.status, isObject(reply) ? reply : {});
    });
  }
}

function failure(status: number, reply: Record<string, unknown>): WebProviderError {
  const text = errorText(reply.error);
  if (status === 401) return new WebProviderError("Firecrawl refused the API key.", true);
  if (status === 402) return new WebProviderError("The Firecrawl account has no credits left.", true);
  if (status === 429) return new WebProviderError("Firecrawl's rate limit was reached.", true);
  if (reply.code === "UNSUPPORTED_SITE" || /do not support this site/i.test(text)) return new WebProviderError("Firecrawl does not read this site.");
  if (status === 408) return new WebProviderError("The page took too long to load.");
  if (status >= 500 && !text) return new WebProviderError(`Firecrawl returned HTTP ${status}.`, true);
  return new WebProviderError(text ? `Firecrawl could not do it: ${text}` : `Firecrawl returned HTTP ${status}.`);
}
