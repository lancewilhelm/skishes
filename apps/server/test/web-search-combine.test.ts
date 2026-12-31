import { describe, expect, test } from "bun:test";
import { combineResults } from "../src/web/combine.ts";
import { WebProviderError, type WebProvider, type WebResult } from "../src/web/provider.ts";
import { WebSearchConfig } from "../src/web/settings.ts";
import { fakeFetch, fakeWeb, tempConfig } from "./fixtures/web-search.ts";
import { join } from "node:path";

const signal = new AbortController().signal;
const result = (url: string, text = url): WebResult => ({ url, text });
const freeLimit = () => new Response(null, { status: 429 });

function exaNews(...urls: string[]): Response {
  const results = urls.map((url) => ({ url, title: "From Exa", highlights: ["It plays."] }));
  return Response.json({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: JSON.stringify({ results }) }] } });
}

function setUp(search: WebProvider["search"], exa: () => Response | Promise<Response>) {
  const asked: string[] = [];
  const config = tempConfig();
  config.useLocal(true);
  config.setOrder(["exa", "local"]);
  const web = fakeWeb({
    config,
    local: { id: "local", search: async (...args) => { asked.push("local"); return search(...args); }, read: async () => ({ pages: [], unread: [] }) },
    fetch: fakeFetch(() => { asked.push("exa"); return exa(); }),
  });
  const urls = async (args: Record<string, unknown>) =>
    [...(await web.call("web_search", { query: "jukebox", ...args }, signal)).matchAll(/https:\S+/g)].map(([url]) => url);
  return { asked, config, web, urls };
}

describe("joined results", () => {
  test("take turns, and a page that two providers found comes first, once, with the longer text", () => {
    const joined = combineResults([
      [result("https://a.example/1"), result("https://a.example/2"), result("https://www.both.example/story/?utm_source=x", "long text of the story")],
      [result("https://b.example/1"), result("https://both.example/story", "short"), result("https://b.example/3")],
    ]);
    expect(joined.map(({ text }) => text)).toEqual([
      "long text of the story", "https://a.example/1", "https://b.example/1", "https://a.example/2", "https://b.example/3",
    ]);
  });

  test("keep pages apart that differ in their address, and a repeat in one list does not count twice", () => {
    const joined = combineResults([[
      result("https://a.example/first"), result("https://a.example/?id=1"), result("https://a.example/?id=2"), result("https://a.example/?id=2#part"),
    ]]);
    expect(joined.map(({ url }) => url)).toEqual(["https://a.example/first", "https://a.example/?id=1", "https://a.example/?id=2"]);
  });
});

describe("a search for recent news with every provider", () => {
  const local = async () => [result("https://ndaa.ai/spam"), result("https://l.example/1"), result("https://l.example/2"), result("https://l.example/3")];

  test("is off until the owner chooses it, and survives a restart", async () => {
    const { asked, config, urls } = setUp(local, () => exaNews("https://e.example/1"));
    expect(await urls({ published_within: "day" })).toEqual(["https://e.example/1"]);
    expect(asked).toEqual(["exa"]);
    config.setCombinesNews(true);
    expect(new WebSearchConfig(join(config.folder, "web-search.json")).combinesNews()).toBe(true);
    config.setCombinesNews(false);
    expect(config.combinesNews()).toBe(false);
    expect(() => config.setCombinesNews("yes")).toThrow("true or false");
  });

  test("asks all of them, gives each its full number of results, and leaves out blocked sites", async () => {
    const { asked, config, urls } = setUp(local, () => exaNews("https://e.example/1", "https://e.example/2"));
    config.setCombinesNews(true);
    expect(await urls({ published_within: "day", num_results: 2 })).toEqual(["https://e.example/1", "https://l.example/1", "https://e.example/2", "https://l.example/2"]);
    expect(asked.sort()).toEqual(["exa", "local"]);
    // A provider that the owner turned off is never asked.
    asked.length = 0;
    config.setOrder(["local"]);
    await urls({ published_within: "day" });
    expect(asked).toEqual(["local"]);
  });

  test("a search without a time limit still asks one after the other", async () => {
    const { asked, config, web } = setUp(local, () => Response.json({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: "Title: Exa\nURL: https://e.example/1\nIt plays." }] } }));
    config.setCombinesNews(true);
    expect(await web.call("web_search", { query: "jukebox" }, signal)).toContain("https://e.example/1");
    expect(asked).toEqual(["exa"]);
  });

  test("one that fails does not stop the others, and the owner sees its problem", async () => {
    const { config, web, urls } = setUp(local, freeLimit);
    config.setCombinesNews(true);
    expect(await urls({ published_within: "week", num_results: 1 })).toEqual(["https://l.example/1"]);
    const output = await web.call("web_search", { query: "jukebox", published_within: "week" }, signal);
    // The note comes first, so that a long answer cannot cut it off.
    expect(output).toMatch(/\n\n\[Not every search service answered, so pages may be missing\. .*Exa.*\]\n\nhttps:/);
    expect(web.settings()).toMatchObject({ combineNews: true });
    expect(web.settings().providers.find(({ id }) => id === "exa")!.problem).not.toBeNull();
  });

  test("says nothing about missing services when all answered, or when the next one took over", async () => {
    const all = setUp(local, () => exaNews("https://e.example/1"));
    all.config.setCombinesNews(true);
    expect(await all.web.call("web_search", { query: "jukebox", published_within: "week" }, signal)).not.toContain("Not every");
    const inTurn = setUp(local, freeLimit);
    expect(await inTurn.web.call("web_search", { query: "jukebox", published_within: "week" }, signal)).not.toContain("Not every");
  });

  test("an empty answer names the service that failed, also when they are asked in turn", async () => {
    const { config, web } = setUp(async () => [], freeLimit);
    for (const together of [false, true]) {
      config.setCombinesNews(together);
      const output = await web.call("web_search", { query: "jukebox", published_within: "week" }, signal);
      expect(output).toMatch(/The search found no pages from the past week\..* \[Not every search service answered.*Exa/);
    }
  });

  test("when all of them fail, the search fails with each reason", async () => {
    const { config, urls } = setUp(async () => { throw new WebProviderError("SearXNG returned HTTP 500.", true); }, freeLimit);
    config.setCombinesNews(true);
    await expect(urls({ published_within: "week" })).rejects.toThrow(/SearXNG returned HTTP 500/);
    await expect(urls({ published_within: "week" })).rejects.toThrow(/Exa/);
  });

  test("a stopped turn stops the search", async () => {
    const stop = new AbortController();
    const { config, web } = setUp(async () => { stop.abort(); throw new Error("stopped"); }, () => exaNews("https://e.example/1"));
    config.setCombinesNews(true);
    await expect(web.call("web_search", { query: "jukebox", published_within: "day" }, stop.signal)).rejects.toThrow("abort");
  });
});
