import { isPublicHost } from "../command-proxy.ts";
import { errorText, isObject, replyChunks, WebProviderError, withTimeout, type PagesRead, type WebProvider, type WebQuery } from "./provider.ts";

export const FIRECRAWL_CLOUD = "https://api.firecrawl.dev";
const SEARCH_TIMEOUT_MS = 20_000;
/** Firecrawl opens pages in a browser, which can take a while. Its own limit ends first, so that its error arrives. */
const PAGE_TIMEOUT_MS = 30_000;
const MAX_REPLY_BYTES = 5 * 1024 * 1024;
/** The free plan runs two browsers at once. */
const PAGES_AT_ONCE = 2;

interface FirecrawlOptions {
  settings: () => { apiKey?: string | undefined; baseUrl?: string | undefined };
  fetch?: typeof fetch;
  isPublicHost?: (url: URL) => Promise<boolean>;
}

/** Firecrawl's service, or the owner's own Firecrawl server. */
export class FirecrawlProvider implements WebProvider {
  readonly id = "firecrawl";

  constructor(private readonly options: FirecrawlOptions) {}

  async search({ query, results }: WebQuery, signal: AbortSignal): Promise<string> {
    const data = await this.post("search", { query, limit: results, timeout: SEARCH_TIMEOUT_MS - 2_000 }, SEARCH_TIMEOUT_MS, signal);
    const found = isObject(data) && Array.isArray(data.web) ? data.web : [];
    // A Firecrawl server reports success with no results when its search engine blocks it.
    if (found.length === 0 && this.options.settings().baseUrl) {
      throw new WebProviderError("Your Firecrawl server found no pages. Its search engine may be blocking it.");
    }
    return found
      .flatMap((item: unknown) => isObject(item) && typeof item.url === "string"
        ? [[`Title: ${errorText(item.title)}`, `URL: ${item.url}`, ...(typeof item.description === "string" ? [item.description.trim()] : [])].join("\n")]
        : [])
      .join("\n\n");
  }

  async read(urls: string[], maxCharacters: number, signal: AbortSignal): Promise<PagesRead> {
    const texts: string[] = [];
    const unread: PagesRead["unread"] = [];
    let accountError: WebProviderError | undefined;
    for (let start = 0; start < urls.length; start += PAGES_AT_ONCE) {
      const batch = urls.slice(start, start + PAGES_AT_ONCE);
      const pages = await Promise.allSettled(batch.map((url) => this.page(url, signal)));
      signal.throwIfAborted();
      pages.forEach((page, index) => {
        const url = batch[index]!;
        if (page.status === "fulfilled") {
          texts.push(`${page.value.title ? `# ${page.value.title}\n` : ""}URL: ${url}\n\n${page.value.markdown.slice(0, maxCharacters)}`);
        } else if (page.reason instanceof WebProviderError) {
          unread.push({ url, reason: page.reason.message });
          if (page.reason.account) accountError = page.reason;
        } else throw page.reason;
      });
    }
    if (accountError && texts.length === 0) throw accountError;
    return { text: texts.join("\n\n"), unread };
  }

  private async page(url: string, signal: AbortSignal): Promise<{ title: string; markdown: string }> {
    const { baseUrl } = this.options.settings();
    // The owner's own server can reach their home network, and a page must not lead an agent into it.
    if (baseUrl && !(await (this.options.isPublicHost ?? isPublicHost)(new URL(url)).catch(() => false))) {
      throw new WebProviderError("Skishes reads only pages on the public internet.");
    }
    const data = await this.post("scrape", {
      url, formats: ["markdown"], timeout: PAGE_TIMEOUT_MS,
      // Only Firecrawl's service has a shared cache. Its open-source server refuses the option.
      ...(baseUrl ? {} : { storeInCache: false }),
    }, PAGE_TIMEOUT_MS + 5_000, signal);
    const metadata = isObject(data) && isObject(data.metadata) ? data.metadata : {};
    if (typeof metadata.statusCode === "number" && metadata.statusCode >= 400) {
      throw new WebProviderError(`The site answered Firecrawl with HTTP ${metadata.statusCode}.`);
    }
    const markdown = isObject(data) && typeof data.markdown === "string" ? data.markdown.trim() : "";
    if (!markdown) throw new WebProviderError("Firecrawl found no text on the page.");
    return { title: errorText(metadata.title), markdown };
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
