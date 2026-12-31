import { SseParser } from "@skishes/protocol";
import { errorText, isObject, plainDate, replyChunks, WebProviderError, withTimeout, type PagesRead, type TimeLimit, type WebPage, type WebProvider, type WebQuery, type WebResult } from "./provider.ts";

const EXA_ENDPOINT = "https://mcp.exa.ai/mcp?tools=web_search_exa,web_fetch_exa";
/** Only this tool takes a date. It answers in JSON instead of text. */
const EXA_DATED_ENDPOINT = "https://mcp.exa.ai/mcp?tools=web_search_advanced_exa";
const DAYS: Record<TimeLimit, number> = { day: 1, week: 7, month: 31 };
/** About as much of each page as Exa's plain search returns. */
const HIGHLIGHT_CHARS = 2_500;
const TIMEOUT_MS = 20_000;
const MAX_REPLY_BYTES = 256 * 1024;

interface ExaOptions {
  apiKey?: () => string | null;
  fetch?: typeof fetch;
  testEndpoint?: string;
}

/** Exa's hosted MCP service, which also works without a key up to a daily limit. Page URLs are arguments, never fetch destinations. */
export class ExaProvider implements WebProvider {
  readonly id = "exa";

  constructor(private readonly options: ExaOptions = {}) {}

  async search({ query, objective, results, within }: WebQuery, signal: AbortSignal): Promise<WebResult[]> {
    if (within) return this.searchSince(new Date(Date.now() - DAYS[within] * 86_400_000), { query, objective, results }, signal);
    const { text, failed } = await this.call("web_search_exa", { query, objective, numResults: results }, signal);
    if (failed) throw new WebProviderError(`Exa could not complete the search. ${errorText(text)}`.trim());
    return exaResults(text);
  }

  private async searchSince(since: Date, { query, objective, results }: WebQuery, signal: AbortSignal): Promise<WebResult[]> {
    const { text, failed } = await this.call("web_search_advanced_exa", {
      query, objective, numResults: results, startPublishedDate: since.toISOString().slice(0, 10),
      enableHighlights: true, highlightsMaxCharacters: HIGHLIGHT_CHARS,
    }, signal, EXA_DATED_ENDPOINT);
    if (failed) throw new WebProviderError(`Exa could not complete the search. ${errorText(text)}`.trim());
    let reply: unknown;
    try {
      reply = JSON.parse(text);
    } catch {
      throw new WebProviderError("Exa's answer to a search with a time limit could not be read.");
    }
    if (!isObject(reply) || !Array.isArray(reply.results)) throw new WebProviderError("Exa's answer to a search with a time limit could not be read.");
    return reply.results.flatMap((item: unknown) => isObject(item) && typeof item.url === "string"
      ? [{ url: item.url, text: [
        `Title: ${errorText(item.title)}`,
        `URL: ${item.url}`,
        ...(plainDate(item.publishedDate) ? [`Published: ${plainDate(item.publishedDate)}`] : []),
        ...(Array.isArray(item.highlights) ? item.highlights.filter((part) => typeof part === "string") : []),
      ].join("\n") }]
      : []);
  }

  /**
   * Reads each page with a call of its own, because Exa joins several pages into one text that Skishes cannot
   * split safely, and the cache and continued reading need each page apart.
   */
  async read(urls: string[], characters: number, signal: AbortSignal): Promise<PagesRead> {
    const results = await Promise.allSettled(urls.map((url) => this.readOne(url, characters, signal)));
    signal.throwIfAborted();
    const pages: WebPage[] = [];
    const unread: PagesRead["unread"] = [];
    let accountError: WebProviderError | undefined;
    results.forEach((result, index) => {
      const url = urls[index]!;
      if (result.status === "fulfilled") pages.push(result.value);
      else if (result.reason instanceof WebProviderError) {
        unread.push({ url, reason: result.reason.message });
        if (result.reason.account) accountError = result.reason;
      } else throw result.reason;
    });
    if (accountError && pages.length === 0) throw accountError;
    return { pages, unread, ...(accountError ? { problem: accountError } : {}) };
  }

  private async readOne(url: string, characters: number, signal: AbortSignal): Promise<WebPage> {
    const { text, failed } = await this.call("web_fetch_exa", { urls: [url], maxCharacters: characters }, signal);
    // Exa names a page that it could not read on a line of its own.
    const error = /^Error fetching (?:URL\(s\): )?(\S+): (.+)$/m.exec(text);
    if (error) throw new WebProviderError(error[2] === "SOURCE_NOT_AVAILABLE" ? "Exa cannot read this site." : `Exa could not read it: ${errorText(error[2])}.`);
    if (failed) throw new WebProviderError(`Exa could not read the page. ${errorText(text)}`.trim());
    if (!text.trim()) throw new WebProviderError("Exa found no text on the page.");
    // Exa stops at the number of characters that it was asked for, so a full text may go on.
    return { url, address: url, title: "", text: text.trim(), complete: text.length < characters };
  }

  private call(name: string, args: Record<string, unknown>, signal: AbortSignal, endpoint = EXA_ENDPOINT): Promise<{ text: string; failed: boolean }> {
    return withTimeout("Exa", TIMEOUT_MS, signal, async (limited) => {
      const apiKey = this.options.testEndpoint ? null : this.options.apiKey?.()?.trim();
      const response = await (this.options.fetch ?? fetch)(this.options.testEndpoint ?? endpoint, {
        method: "POST",
        redirect: "error",
        headers: {
          accept: "application/json, text/event-stream",
          "content-type": "application/json",
          ...(apiKey ? { "x-api-key": apiKey } : {}),
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
        signal: limited,
      });
      if (!response.ok) {
        void response.body?.cancel().catch(() => {});
        if (response.status === 429) throw limitError(Boolean(apiKey));
        if (response.status === 401 || response.status === 403) throw new WebProviderError("Exa refused the API key.", true);
        if (response.status === 402) throw new WebProviderError("The Exa account has no credits left.", true);
        throw new WebProviderError(`Exa returned HTTP ${response.status}.`, true);
      }
      const { text, failed, limited: overLimit } = await readToolReply(response);
      // Exa reports its free limit as a successful response with an error inside.
      if (overLimit) throw limitError(Boolean(apiKey));
      return { text: apiKey ? text.replaceAll(apiKey, "[redacted]") : text, failed };
    });
  }
}

/**
 * Exa sends its results as one text. Each starts with a "Title:" line and a "URL:" line right after it. An excerpt can
 * hold a line that starts with "Title:" too, so only the two together start a new result. A text without any, such as
 * a message that it found nothing, stays as it is.
 */
function exaResults(text: string): WebResult[] {
  const results = text.split(/^(?=Title: .*\r?\nURL: \S)/m).flatMap((block) => {
    const url = /^Title: .*\r?\nURL: (\S+)/.exec(block)?.[1];
    return url ? [{ url, text: block.replace(/\s+(?:---\s*)?$/, "") }] : [];
  });
  return results.length || !text.trim() ? results : [{ url: "", text: text.trim() }];
}

function limitError(hasKey: boolean): WebProviderError {
  return new WebProviderError(hasKey ? "Exa's rate limit was reached." : "The limit of Exa's free service was reached.", true);
}

interface ToolReply {
  text: string;
  failed: boolean;
  limited: boolean;
}

async function readToolReply(response: Response): Promise<ToolReply> {
  const parser = response.headers.get("content-type")?.includes("text/event-stream") ? new SseParser() : null;
  const decoder = new TextDecoder();
  let json = "";
  for await (const chunk of replyChunks(response, "Exa", MAX_REPLY_BYTES)) {
    if (!parser) {
      json += decoder.decode(chunk, { stream: true });
      continue;
    }
    for (const data of parser.push(chunk)) {
      const reply = toolReply(data);
      if (reply) return reply;
    }
  }
  const reply = parser ? undefined : toolReply(json + decoder.decode());
  if (!reply) throw new WebProviderError("Exa returned no tool reply.");
  return reply;
}

function toolReply(data: string): ToolReply | undefined {
  let reply: unknown;
  try {
    reply = JSON.parse(data);
  } catch {
    throw new WebProviderError("Exa returned an invalid response.");
  }
  if (!isObject(reply) || reply.id !== 1) return undefined;
  if (isObject(reply.error)) {
    const text = errorText(reply.error.message);
    return { text, failed: true, limited: isLimit(text) };
  }
  const result = reply.result;
  if (!isObject(result) || !Array.isArray(result.content)) throw new WebProviderError("Exa returned an invalid tool reply.");
  const text = result.content
    .flatMap((item: unknown) => isObject(item) && item.type === "text" && typeof item.text === "string" ? [item.text] : [])
    .join("\n\n");
  const failed = result.isError === true;
  const limited = failed && ((isObject(result._meta) && result._meta["ai.exa/rateLimited"] === true) || isLimit(text));
  return { text, failed, limited };
}

function isLimit(text: string): boolean {
  return /rate limit/i.test(text);
}
