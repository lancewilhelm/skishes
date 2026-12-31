import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { LocalProvider } from "../src/web/local.ts";
import { fakeFetch, fakeWeb, tempConfig } from "./fixtures/web-search.ts";

const signal = new AbortController().signal;
afterEach(() => setSystemTime());

function exaReply(text: string): Response {
  return Response.json({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text }] } });
}

describe("a search with a time limit", () => {
  test("asks SearXNG only for the engines that keep to it", async () => {
    const asked: URLSearchParams[] = [];
    const local = new LocalProvider({
      searxng: () => "http://127.0.0.1:1", text: async () => ({ title: "", markdown: "" }), browser: () => null,
      fetch: fakeFetch((request) => {
        asked.push(new URL(request.url).searchParams);
        return Response.json({ results: [{ url: "https://news.example/a", title: "Jukebox" }] });
      }),
    });
    const config = tempConfig();
    config.useLocal(true);
    config.setOrder(["local"]);
    const web = fakeWeb({ config, local, fetch: fakeFetch(() => new Response(null, { status: 500 })) });
    await web.call("web_search", { query: "jukebox", published_within: "week" }, signal);
    await web.call("web_search", { query: "jukebox" }, signal);
    expect(asked.map((params) => [params.get("time_range"), params.get("engines")])).toEqual([["week", "duckduckgo,yahoo"], [null, null]]);
  });

  test("gives Exa the first day, and shows its JSON results like any others", async () => {
    setSystemTime(new Date("2026-12-31T12:00:00Z"));
    const asked: any[] = [];
    const web = fakeWeb({ fetch: fakeFetch(async (request) => {
      asked.push({ url: request.url, ...(await request.json() as any).params });
      return exaReply(JSON.stringify({ results: [
        { url: "https://ndaa.ai/x", title: "Tracker", publishedDate: "2026-12-30T10:00:00.000Z", highlights: ["Spam."] },
        { url: "https://news.example/a", title: "Jukebox", publishedDate: "2026-12-29T10:00:00.000Z", highlights: ["It plays.", "A coin starts it."] },
      ] }));
    }) });
    const output = await web.call("web_search", { query: "jukebox", num_results: 2, published_within: "week" }, signal);
    expect(asked[0].url).toBe("https://mcp.exa.ai/mcp?tools=web_search_advanced_exa");
    expect(asked[0].name).toBe("web_search_advanced_exa");
    expect(asked[0].arguments).toMatchObject({ query: "jukebox", numResults: 2, startPublishedDate: "2026-12-24" });
    expect(output).toContain("Title: Jukebox\nURL: https://news.example/a\nPublished: 2026-12-29\nIt plays.\nA coin starts it.\n\n[Skishes left out 1 result ");
    expect(output).not.toContain("Spam.");
  });

  test("goes to the next provider when Exa's answer cannot be read", async () => {
    const config = tempConfig();
    config.configure("firecrawl", { apiKey: "fc-key" });
    config.setOrder(["exa", "firecrawl"]);
    const filters: unknown[] = [];
    const web = fakeWeb({ config, fetch: fakeFetch(async (request) => {
      if (request.url.includes("exa.ai")) return exaReply("Something else");
      filters.push((await request.json() as { tbs?: string }).tbs);
      return Response.json({ success: true, data: { web: [{ url: "https://news.example/a", title: "Jukebox" }] } });
    }) });
    expect(await web.call("web_search", { query: "jukebox", published_within: "day" }, signal)).toContain("https://news.example/a");
    expect(filters).toEqual(["qdr:d"]);
  });

  test("says that the time was the limit when it finds nothing, and refuses another value", async () => {
    const web = fakeWeb({ fetch: fakeFetch(() => exaReply('{"results":[]}')) });
    expect(await web.call("web_search", { query: "jukebox", published_within: "day" }, signal)).toContain("The search found no pages from the past day. Try a longer time or none.");
    await expect(web.call("web_search", { query: "jukebox", published_within: "year" }, signal)).rejects.toThrow('"day", "week", or "month"');
  });
});
