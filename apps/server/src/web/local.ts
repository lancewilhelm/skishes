import { gunzipSync, inflateRawSync, inflateSync } from "node:zlib";
import { dialAddress, isPublicHost } from "../command-proxy.ts";
import { fetchPinned } from "../mcp/client.ts";
import type { BrowserPage } from "./page-browser-worker.ts";
import { isPlaceholderText, needsScripts } from "./page-shell.ts";
import type { PageText } from "./page-text.ts";
import { errorText, isObject, plainDate, replyChunks, WebProviderError, withTimeout, type PagesRead, type WebPage, type WebProvider, type WebQuery, type WebResult } from "./provider.ts";

const SEARCH_TIMEOUT_MS = 20_000;
/** The engines that keep to a time limit. Bing has none, and Mojeek returned old pages in our test on 2026-12-31. */
const DATED_ENGINES = "duckduckgo,yahoo";
const PAGE_TIMEOUT_MS = 12_000;
const MAX_REPLY_BYTES = 5 * 1024 * 1024;
const MAX_REDIRECTS = 5;
/** The most text that Skishes keeps of one page. A longer page counts as not read to its end. */
const MAX_PAGE_TEXT = 1_000_000;
/** Less text than this from a page with scripts means that the scripts write the page. */
const THIN_TEXT = 200;
/** Answers that some sites give to a program and not to a browser. */
const ASK_WITH_BROWSER = [202, 403, 503];
/** A short page with such a title checks its visitor, and its text is not what anyone asked for. */
const CHECK_TITLE = /prove your humanity|just a moment|attention required|are you (?:a )?(?:human|robot)|verify you are|access denied|captcha/i;
const CHECK_TEXT = 2_000;
const USER_AGENT = "Mozilla/5.0 (X11; Linux x86_64) Skishes";
const ACCEPT = "text/html,application/xhtml+xml,text/*;q=0.9,*/*;q=0.5";
/** Some sites refuse a request that accepts anything, and answer one that asks only for a web page. */
const ACCEPT_HTML = "text/html,application/xhtml+xml";
/** The longest Retry-After that Skishes waits for. A site that asks for longer counts as refusing. */
const MAX_RETRY_AFTER_MS = 3_000;
/** The wait before Skishes tries a connection that failed once more. */
const RECONNECT_MS = 250;
/** Files that Skishes does not read itself, by type. Another provider may read them. */
const DOCUMENT_TYPES: [RegExp, string][] = [
  [/^application\/pdf$/, "a PDF file"],
  [/^application\/(msword|vnd\.openxmlformats-officedocument\.wordprocessingml\..*|vnd\.oasis\.opendocument\.text)$/, "a Word document"],
  [/^application\/(vnd\.ms-excel|vnd\.openxmlformats-officedocument\.spreadsheetml\..*|vnd\.oasis\.opendocument\.spreadsheet)$/, "a spreadsheet"],
  [/^application\/(vnd\.ms-powerpoint|vnd\.openxmlformats-officedocument\.presentationml\..*|vnd\.oasis\.opendocument\.presentation)$/, "a slide deck"],
];

interface LocalProviderOptions {
  /** The address of SearXNG. Throws a `WebProviderError` while it does not run. */
  searxng: () => string;
  text: (html: string, url: string, signal: AbortSignal) => Promise<PageText>;
  /** Opens pages in Chromium, which reaches the private addresses in `lan`, or null when this host has none. */
  browser: () => ((urls: string[], signal: AbortSignal, lan: readonly string[]) => Promise<BrowserPage[]>) | null;
  fetch?: typeof fetch;
  /** Sends one GET request to a public address or one in `lan`, and does not follow redirects. */
  get?: (url: URL, signal: AbortSignal, accept: string, lan: readonly string[]) => Promise<Response>;
  isPublicHost?: (url: URL) => Promise<boolean>;
  /** Waits, for tests that should not. */
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  pageTimeoutMs?: number;
}

/** What one page may reach, and whether it, or a redirect on its way, led to a granted local address. */
interface Reach {
  lan: readonly string[];
  usedLan: boolean;
}

type Attempt = { page: WebPage } | { reason: string; tryBrowser: boolean; stub?: WebPage };

/** This computer: SearXNG finds pages, and Skishes reads them itself, with Chromium for those that need a browser. */
export class LocalProvider implements WebProvider {
  readonly id = "local";

  constructor(private readonly options: LocalProviderOptions) {}

  async search({ query, within }: WebQuery, signal: AbortSignal): Promise<WebResult[]> {
    const reply = await withTimeout("SearXNG", SEARCH_TIMEOUT_MS, signal, async (limited) => {
      const address = new URL("/search", this.options.searxng());
      address.search = new URLSearchParams({
        q: query, format: "json", ...(within ? { time_range: within, engines: DATED_ENGINES } : {}),
      }).toString();
      const response = await (this.options.fetch ?? fetch)(address, { redirect: "error", signal: limited });
      if (!response.ok) throw new WebProviderError(`SearXNG returned HTTP ${response.status}.`, true);
      return JSON.parse(await bodyText(response, "SearXNG")) as unknown;
    });
    const found = isObject(reply) && Array.isArray(reply.results) ? reply.results : [];
    const onSite = siteFilter(query);
    const pages = found
      .flatMap((item: unknown) => isObject(item) && typeof item.url === "string" && onSite(item.url)
        ? [{ url: item.url, text: [
          `Title: ${errorText(item.title)}`,
          `URL: ${item.url}`,
          ...(plainDate(item.publishedDate) ? [`Published: ${plainDate(item.publishedDate)}`] : []),
          ...(errorText(item.content) ? [errorText(item.content)] : []),
        ].join("\n") }]
        : []);
    if (pages.length === 0 && isObject(reply) && Array.isArray(reply.unresponsive_engines) && reply.unresponsive_engines.length > 0) {
      throw new WebProviderError("The search engines found nothing, and some of them are blocking this computer for now.");
    }
    return pages;
  }

  async read(urls: string[], _characters: number, signal: AbortSignal, lan: readonly string[] = []): Promise<PagesRead> {
    const reaches = new Map(urls.map((url) => [url, { lan, usedLan: false } as Reach]));
    const attempts = new Map(await Promise.all(urls.map(async (url) => [url, await this.fetchPage(url, signal, reaches.get(url)!)] as const)));
    const browser = this.options.browser();
    // Only a page whose own address is granted gets a grant in the browser, and only that one. Anything else could hand
    // the home network to scripts: a public site may answer the browser differently than it answered Skishes, and one
    // local device must not reach another. A public page that led to a local address is not opened again at all,
    // because the browser could not follow it there.
    const groups = new Map<string, string[]>();
    for (const url of urls) {
      const attempt = attempts.get(url)!;
      if (!("reason" in attempt) || !attempt.tryBrowser) continue;
      const grant = grantFor(new URL(url), lan);
      if (!grant && reaches.get(url)!.usedLan) continue;
      groups.set(grant ?? "", [...(groups.get(grant ?? "") ?? []), url]);
    }
    for (const [grant, group] of groups) {
      if (!browser) break;
      const opened = await browser(group, signal, grant ? [grant] : []).catch((error: unknown) => {
        signal.throwIfAborted();
        console.error("Page browser:", error);
        return [] as BrowserPage[];
      });
      for (const page of opened) {
        const before = attempts.get(page.url);
        if (before && "reason" in before) attempts.set(page.url, await this.browserPage(page, before, signal));
      }
    }
    const pages: WebPage[] = [];
    const unread: PagesRead["unread"] = [];
    for (const [url, attempt] of attempts) {
      if ("page" in attempt) pages.push(reaches.get(url)!.usedLan ? { ...attempt.page, lan: true } : attempt.page);
      else unread.push({ url, reason: attempt.reason, ...(attempt.stub ? { stub: attempt.stub } : {}) });
    }
    return { pages, unread };
  }

  private async fetchPage(page: string, signal: AbortSignal, reach: Reach): Promise<Attempt> {
    const ms = this.options.pageTimeoutMs ?? PAGE_TIMEOUT_MS;
    const timeout = AbortSignal.timeout(ms);
    try {
      return await this.load(page, AbortSignal.any([signal, timeout]), reach);
    } catch (error) {
      signal.throwIfAborted();
      // A slow site may still open in a browser, which waits longer.
      if (timeout.aborted) return { reason: `The site did not answer within ${ms / 1000} seconds.`, tryBrowser: true };
      // A site's own trouble is not a problem with this provider, so it never shows in Settings.
      return { reason: error instanceof WebProviderError ? error.message : "Skishes could not read the page.", tryBrowser: false };
    }
  }

  private async load(page: string, signal: AbortSignal, reach: Reach): Promise<Attempt> {
    const first = new URL(page);
    let { response, url } = await this.follow(first, signal, ACCEPT, reach);
    if (response.status >= 400 && response.status < 500 && response.status !== 429) {
      discard(response);
      ({ response, url } = await this.follow(first, signal, ACCEPT_HTML, reach));
    } else if (response.status === 429 || response.status === 503) {
      const wait = retryAfter(response.headers.get("retry-after"));
      if (wait !== null && wait <= MAX_RETRY_AFTER_MS) {
        discard(response);
        await (this.options.sleep ?? sleep)(wait, signal);
        ({ response, url } = await this.follow(first, signal, ACCEPT, reach));
      }
    }
    if (!response.ok || response.status === 202) {
      discard(response);
      return { reason: `The site answered with HTTP ${response.status}.`, tryBrowser: ASK_WITH_BROWSER.includes(response.status) };
    }
    const type = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "";
    const document = DOCUMENT_TYPES.find(([pattern]) => pattern.test(type))?.[1];
    if (document) {
      discard(response);
      return { reason: documentReason(document), tryBrowser: false };
    }
    if (type && !/^text\/|[/+](json|xml)$/.test(type)) {
      discard(response);
      return { reason: `Skishes cannot read this kind of file (${errorText(type)}).`, tryBrowser: false };
    }
    const body = await bodyText(response, "The site", !type || /html|xml/.test(type));
    if (body.startsWith("%PDF-")) return { reason: documentReason("a PDF file"), tryBrowser: false };
    // Some sites send a web page as plain text, or with no type at all.
    const html = /html/.test(type) || ((!type || type === "text/plain" || /^(text|application)\/xml$/.test(type)) && looksLikeHtml(body));
    if (!html) return { page: webPage(page, url.href, { title: "", markdown: body }) };
    const text = await this.options.text(body, url.href, signal);
    const { title, markdown } = text;
    if (isCheck(title, markdown)) return { reason: CHECK_REASON, tryBrowser: true };
    // A menu or a notice can make a page that scripts write look long enough.
    if (markdown && !needsScripts(body, markdown) && (markdown.length >= THIN_TEXT || !/<script/i.test(body))) return { page: webPage(page, url.href, text) };
    if (!markdown) return { reason: "Skishes found no text on the page.", tryBrowser: true };
    return { reason: STUB_REASON, tryBrowser: true, stub: webPage(page, url.href, text) };
  }

  private async browserPage(page: BrowserPage, before: Extract<Attempt, { reason: string }>, signal: AbortSignal): Promise<Attempt> {
    if ("error" in page) return before;
    if (page.status >= 400) return { ...before, reason: `The site answered with HTTP ${page.status}, also in a browser.` };
    const text: PageText = await this.options.text(page.html, page.url, signal).catch(() => {
      signal.throwIfAborted();
      return { title: "", markdown: "" };
    });
    const { title, markdown } = text;
    if (isCheck(title, markdown)) return { ...before, reason: CHECK_REASON };
    const found = webPage(page.url, page.url, text);
    // The real page counts even when it is shorter than the menu or the notice that stood there before.
    if (markdown.length >= THIN_TEXT && !isPlaceholderText(markdown)) return { page: found };
    if (markdown.length <= (before.stub?.text.length ?? 0)) return before;
    // A page that stays this short in a browser, or still only loads, is a stub, which the next provider may better.
    return { reason: STUB_REASON, tryBrowser: false, stub: found };
  }

  /** Follows redirects itself, so that every address on the way is checked. */
  private async follow(url: URL, signal: AbortSignal, accept: string, reach: Reach): Promise<{ response: Response; url: URL }> {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const granted = grantFor(url, reach.lan) !== undefined;
      // A grant does not open this computer's own addresses, so a granted one is checked too.
      const allowed = granted
        ? await dialAddress(url, portOf(url), reach.lan).then(() => true, () => false)
        : await (this.options.isPublicHost ?? isPublicHost)(url);
      if (!allowed) throw new WebProviderError("Skishes reads only pages on the public internet.");
      if (granted) reach.usedLan = true;
      const response = await this.get(url, signal, accept, reach.lan);
      const next = response.status >= 300 && response.status < 400 ? response.headers.get("location") : null;
      if (!next) return { response, url };
      discard(response);
      url = new URL(next, url);
      if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) break;
    }
    throw new WebProviderError("The page redirects too often, or to an address that Skishes does not open.");
  }

  /** Sends one request, and once more a moment later when the connection failed. A timeout is not tried again. */
  private async get(url: URL, signal: AbortSignal, accept: string, lan: readonly string[]): Promise<Response> {
    const get = this.options.get ?? getPinned;
    try {
      return await get(url, signal, accept, lan);
    } catch (error) {
      if (signal.aborted || error instanceof WebProviderError) throw error;
      await (this.options.sleep ?? sleep)(RECONNECT_MS, signal);
      return get(url, signal, accept, lan);
    }
  }
}

function portOf(url: URL): number {
  return Number(url.port || (url.protocol === "http:" ? 80 : 443));
}

/** The grant that names this URL's exact IP address and port. A host name never matches, so DNS cannot lead to one. */
function grantFor(url: URL, lan: readonly string[]): string | undefined {
  return lan.find((grant) => grant === `${url.hostname}:${portOf(url)}`);
}

const CHECK_REASON = "The site wants proof that a person is reading it.";
const STUB_REASON = "Skishes found only a short stub of the page, which needs scripts to show the rest.";

function documentReason(kind: string): string {
  return `This is ${kind}, which Skishes cannot read itself.`;
}

function isCheck(title: string, text: string): boolean {
  return text.length < CHECK_TEXT && CHECK_TITLE.test(title);
}

function webPage(url: string, address: string, { title, markdown, published, author }: PageText): WebPage {
  return {
    url, address, title, text: markdown.slice(0, MAX_PAGE_TEXT), complete: markdown.length <= MAX_PAGE_TEXT,
    ...(published ? { published } : {}), ...(author ? { author } : {}),
  };
}

function discard(response: Response): void {
  void response.body?.cancel().catch(() => {});
}

function looksLikeHtml(body: string): boolean {
  return /^\s*(?:<\?xml[^>]*>\s*)?(?:<!--[\s\S]*?-->\s*)*<(?:!doctype\s+html|html[\s>]|head[\s>]|body[\s>])/i.test(body.replace(/^\uFEFF/, ""));
}

/** The wait that a Retry-After header asks for, in milliseconds, or null when it has none that Skishes understands. */
export function retryAfter(value: string | null, now = Date.now()): number | null {
  if (!value) return null;
  if (/^\s*\d+\s*$/.test(value)) return Number(value) * 1000;
  const at = Date.parse(value);
  return Number.isNaN(at) ? null : Math.max(0, at - now);
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const stop = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", stop);
      resolve();
    }, ms);
    signal.addEventListener("abort", stop, { once: true });
  });
}

/** Dials the address that was checked, so that a second DNS answer cannot lead into the home network. */
async function getPinned(url: URL, signal: AbortSignal, accept: string, lan: readonly string[]): Promise<Response> {
  return fetchPinned(url, await dialAddress(url, portOf(url), lan), {
    method: "GET", signal, headers: { accept, "accept-language": "en", "user-agent": USER_AGENT },
  });
}

/** Reads a reply as text. A web page may name its character set inside, when the reply's header does not. */
async function bodyText(response: Response, label: string, markup = false): Promise<string> {
  const chunks: Uint8Array[] = [];
  for await (const chunk of replyChunks(response, label, MAX_REPLY_BYTES)) chunks.push(chunk);
  const bytes = unpack(Buffer.concat(chunks), response.headers.get("content-encoding")?.trim().toLowerCase() ?? "", label);
  const charset = /charset=["']?([\w-]+)/i.exec(response.headers.get("content-type") ?? "")?.[1]
    ?? (markup ? declaredCharset(bytes) : undefined)
    ?? "utf-8";
  try {
    return new TextDecoder(charset as Bun.Encoding).decode(bytes);
  } catch {
    return new TextDecoder().decode(bytes);
  }
}

/** Some sites compress a page although the request says not to, with or without saying so. */
function unpack(bytes: Buffer, encoding: string, label: string): Buffer {
  const limit = { maxOutputLength: MAX_REPLY_BYTES };
  const gzip = encoding === "gzip" || encoding === "x-gzip" || (bytes[0] === 0x1f && bytes[1] === 0x8b);
  // A zlib stream starts with 0x78 and a check number. Plain text can too, so a guess that fails keeps the bytes.
  const zlib = bytes[0] === 0x78 && bytes.length > 1 && ((bytes[0] << 8) | bytes[1]!) % 31 === 0;
  try {
    if (gzip) return gunzipSync(bytes, limit);
    if (encoding === "deflate") {
      try {
        return inflateSync(bytes, limit);
      } catch (error) {
        if (error instanceof RangeError) throw error;
        // Some servers send raw deflate data without the zlib wrapper.
        return inflateRawSync(bytes, limit);
      }
    }
    if (zlib) return inflateSync(bytes, limit);
  } catch (error) {
    if (error instanceof RangeError || (error as { code?: string }).code === "ERR_BUFFER_TOO_LARGE") {
      throw new WebProviderError(`${label}'s response was too large. Request fewer results or shorter pages.`);
    }
    if (gzip || encoding === "deflate") throw new WebProviderError(`${label} sent a compressed response that Skishes could not unpack.`);
  }
  return bytes;
}

/** The character set that a page names in a meta tag near its start. */
function declaredCharset(bytes: Uint8Array): string | undefined {
  const head = new TextDecoder("latin1").decode(bytes.subarray(0, 4096));
  return /<meta[^>]+charset\s*=\s*["']?\s*([\w-]+)/i.exec(head)?.[1];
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
