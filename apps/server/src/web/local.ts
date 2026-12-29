import { gunzipSync } from "node:zlib";
import { isPublicHost, resolvePublicAddress } from "../command-proxy.ts";
import { fetchPinned } from "../mcp/client.ts";
import type { BrowserPage } from "./page-browser-worker.ts";
import type { PageText } from "./page-text.ts";
import { errorText, isObject, replyChunks, WebProviderError, withTimeout, type PagesRead, type WebProvider, type WebQuery } from "./provider.ts";

const SEARCH_TIMEOUT_MS = 20_000;
const PAGE_TIMEOUT_MS = 12_000;
const MAX_REPLY_BYTES = 5 * 1024 * 1024;
const MAX_REDIRECTS = 5;
/** Less text than this from a page with scripts means that the scripts write the page. */
const THIN_TEXT = 200;
/** Answers that some sites give to a program and not to a browser. */
const ASK_WITH_BROWSER = [202, 403, 503];
/** A short page with such a title checks its visitor, and its text is not what anyone asked for. */
const CHECK_TITLE = /prove your humanity|just a moment|attention required|are you (?:a )?(?:human|robot)|verify you are|access denied|captcha/i;
const CHECK_TEXT = 2_000;
const USER_AGENT = "Mozilla/5.0 (X11; Linux x86_64) Skishes";

interface LocalProviderOptions {
  /** The address of SearXNG. Throws a `WebProviderError` while it does not run. */
  searxng: () => string;
  text: (html: string, url: string, signal: AbortSignal) => Promise<PageText>;
  /** Opens pages in Chromium, or null when this host has none. */
  browser: () => ((urls: string[], signal: AbortSignal) => Promise<BrowserPage[]>) | null;
  fetch?: typeof fetch;
  /** Sends one GET request to a public address, and does not follow redirects. */
  get?: (url: URL, signal: AbortSignal) => Promise<Response>;
  isPublicHost?: (url: URL) => Promise<boolean>;
}

type Attempt = { text: string } | { reason: string; tryBrowser: boolean; thin?: string };

/** This computer: SearXNG finds pages, and Skishes reads them itself, with Chromium for those that need a browser. */
export class LocalProvider implements WebProvider {
  readonly id = "local";

  constructor(private readonly options: LocalProviderOptions) {}

  async search({ query, results }: WebQuery, signal: AbortSignal): Promise<string> {
    const reply = await withTimeout("SearXNG", SEARCH_TIMEOUT_MS, signal, async (limited) => {
      const address = new URL("/search", this.options.searxng());
      address.search = new URLSearchParams({ q: query, format: "json" }).toString();
      const response = await (this.options.fetch ?? fetch)(address, { redirect: "error", signal: limited });
      if (!response.ok) throw new WebProviderError(`SearXNG returned HTTP ${response.status}.`, true);
      return JSON.parse(await bodyText(response, "SearXNG")) as unknown;
    });
    const found = isObject(reply) && Array.isArray(reply.results) ? reply.results : [];
    const onSite = siteFilter(query);
    const pages = found
      .flatMap((item: unknown) => isObject(item) && typeof item.url === "string" && onSite(item.url)
        ? [[`Title: ${errorText(item.title)}`, `URL: ${item.url}`, ...(errorText(item.content) ? [errorText(item.content)] : [])].join("\n")]
        : [])
      .slice(0, results);
    if (pages.length === 0 && isObject(reply) && Array.isArray(reply.unresponsive_engines) && reply.unresponsive_engines.length > 0) {
      throw new WebProviderError("The search engines found nothing, and some of them are blocking this computer for now.");
    }
    return pages.join("\n\n");
  }

  async read(urls: string[], maxCharacters: number, signal: AbortSignal): Promise<PagesRead> {
    const attempts = new Map(await Promise.all(urls.map(async (url) => [url, await this.fetchPage(url, signal)] as const)));
    const browser = this.options.browser();
    const again = urls.filter((url) => {
      const attempt = attempts.get(url)!;
      return "reason" in attempt && attempt.tryBrowser;
    });
    if (browser && again.length) {
      const opened = await browser(again, signal).catch((error: unknown) => {
        signal.throwIfAborted();
        console.error("Page browser:", error);
        return [] as BrowserPage[];
      });
      for (const page of opened) {
        const before = attempts.get(page.url);
        if (before && "reason" in before) attempts.set(page.url, await this.browserPage(page, before, signal));
      }
    }
    const texts: string[] = [];
    const unread: PagesRead["unread"] = [];
    for (const [url, attempt] of attempts) {
      const text = "text" in attempt ? attempt.text : attempt.thin;
      if (text) texts.push(text.slice(0, maxCharacters));
      else if ("reason" in attempt) unread.push({ url, reason: attempt.reason });
    }
    return { text: texts.join("\n\n"), unread };
  }

  private async fetchPage(page: string, signal: AbortSignal): Promise<Attempt> {
    try {
      return await withTimeout("The site", PAGE_TIMEOUT_MS, signal, async (limited): Promise<Attempt> => {
        const { response, url } = await this.follow(new URL(page), limited);
        const type = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() || "text/html";
        if (!response.ok || response.status === 202) {
          void response.body?.cancel().catch(() => {});
          return { reason: `The site answered with HTTP ${response.status}.`, tryBrowser: ASK_WITH_BROWSER.includes(response.status) };
        }
        if (!/^text\/|[/+](json|xml)$/.test(type)) {
          void response.body?.cancel().catch(() => {});
          return { reason: `Skishes cannot read this kind of file (${errorText(type)}).`, tryBrowser: false };
        }
        const body = await bodyText(response, "The site");
        if (!/html|xml/.test(type)) return { text: format(url.href, "", body) };
        const { title, markdown } = await this.options.text(body, url.href, limited);
        if (isCheck(title, markdown)) return { reason: CHECK_REASON, tryBrowser: true };
        if (markdown.length >= THIN_TEXT || (markdown && !/<script/i.test(body))) return { text: format(url.href, title, markdown) };
        return {
          reason: "Skishes found no text on the page.", tryBrowser: true,
          ...(markdown ? { thin: format(url.href, title, markdown) } : {}),
        };
      });
    } catch (error) {
      signal.throwIfAborted();
      // A site's own trouble is not a problem with this provider, so it never shows in Settings.
      return { reason: error instanceof WebProviderError ? error.message : "Skishes could not read the page.", tryBrowser: false };
    }
  }

  private async browserPage(page: BrowserPage, before: Extract<Attempt, { reason: string }>, signal: AbortSignal): Promise<Attempt> {
    if ("error" in page) return before;
    if (page.status >= 400) return { ...before, reason: `The site answered with HTTP ${page.status}, also in a browser.` };
    const { title, markdown } = await this.options.text(page.html, page.url, signal).catch(() => {
      signal.throwIfAborted();
      return { title: "", markdown: "" };
    });
    if (isCheck(title, markdown)) return { ...before, reason: CHECK_REASON };
    return markdown.length > (before.thin?.length ?? 0) ? { text: format(page.url, title, markdown) } : before;
  }

  /** Follows redirects itself, so that every address on the way is checked. */
  private async follow(url: URL, signal: AbortSignal): Promise<{ response: Response; url: URL }> {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      if (!await (this.options.isPublicHost ?? isPublicHost)(url)) throw new WebProviderError("Skishes reads only pages on the public internet.");
      const response = await (this.options.get ?? getPublic)(url, signal);
      const next = response.status >= 300 && response.status < 400 ? response.headers.get("location") : null;
      if (!next) return { response, url };
      void response.body?.cancel().catch(() => {});
      url = new URL(next, url);
      if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) break;
    }
    throw new WebProviderError("The page redirects too often, or to an address that Skishes does not open.");
  }
}

const CHECK_REASON = "The site wants proof that a person is reading it.";

function isCheck(title: string, text: string): boolean {
  return text.length < CHECK_TEXT && CHECK_TITLE.test(title);
}

/** Dials the address that was checked, so that a second DNS answer cannot lead into the home network. */
async function getPublic(url: URL, signal: AbortSignal): Promise<Response> {
  return fetchPinned(url, await resolvePublicAddress(url), {
    method: "GET", signal, headers: { accept: "text/html,application/xhtml+xml,text/*;q=0.9,*/*;q=0.5", "accept-language": "en", "user-agent": USER_AGENT },
  });
}

async function bodyText(response: Response, label: string): Promise<string> {
  const chunks: Uint8Array[] = [];
  for await (const chunk of replyChunks(response, label, MAX_REPLY_BYTES)) chunks.push(chunk);
  let bytes: Uint8Array = Buffer.concat(chunks);
  // Some sites compress a page although the request says not to.
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) bytes = gunzipSync(bytes, { maxOutputLength: MAX_REPLY_BYTES });
  const charset = /charset=["']?([\w-]+)/i.exec(response.headers.get("content-type") ?? "")?.[1] ?? "utf-8";
  try {
    return new TextDecoder(charset as Bun.Encoding).decode(bytes);
  } catch {
    return new TextDecoder().decode(bytes);
  }
}

function format(url: string, title: string, text: string): string {
  return `${title ? `# ${title}\n` : ""}URL: ${url}\n\n${text}`;
}

/** Some engines ignore `site:`. Keeps only the results that a search asked for. */
function siteFilter(query: string): (url: string) => boolean {
  const sites = [...query.matchAll(/(?:^|\s)site:(\S+)/gi)].map((match) => match[1]!.replace(/^https?:\/\//i, "").replace(/^www\./i, "").replace(/\/+$/, "").toLowerCase());
  if (sites.length === 0) return () => true;
  return (value) => {
    const url = URL.parse(value);
    if (!url) return false;
    const host = url.hostname.replace(/^www\./, "");
    return sites.some((site) => {
      const [domain, ...path] = site.split("/");
      return (host === domain || host.endsWith(`.${domain}`)) && (path.length === 0 || `${url.pathname.toLowerCase()}/`.startsWith(`/${path.join("/")}/`));
    });
  };
}
