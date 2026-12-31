import { describe, expect, test } from "bun:test";
import { isBlockedUrl, SHIPPED_BLOCKED_SITES, siteDomain, withoutBlockedSites } from "../src/web/blocked-sites.ts";
import { LocalProvider } from "../src/web/local.ts";
import { extractText } from "../src/web/page-text.ts";
import { plainDate, type WebProvider } from "../src/web/provider.ts";
import { fakeFetch, fakeWeb, tempConfig } from "./fixtures/web-search.ts";

const signal = new AbortController().signal;
const story = "The jukebox plays a record when someone drops a coin into the slot. ".repeat(6);

function searxng(results: unknown[]) {
  return new LocalProvider({
    searxng: () => "http://127.0.0.1:1",
    text: async () => ({ title: "", markdown: "" }),
    browser: () => null,
    fetch: fakeFetch(() => Response.json({ results })),
  });
}

describe("dates", () => {
  test("plainDate keeps the day that a date names, and drops what is not a date", () => {
    expect(plainDate("2026-12-29T23:30:00-05:00")).toBe("2026-12-29");
    expect(plainDate("2026-12-29")).toBe("2026-12-29");
    expect(plainDate("December 29, 2026")).toBe("2026-12-29");
    expect(plainDate("2026-02-30")).toBe("");
    expect(plainDate("N/A")).toBe("");
    expect(plainDate(null)).toBe("");
    expect(plainDate("1066-10-14")).toBe("");
  });

  test("a SearXNG result shows its published date, and one without a date shows none", async () => {
    const text = await searxng([
      { url: "https://news.example/a", title: "Budget", content: "The budget passed.", publishedDate: "2026-12-29T14:00:00" },
      { url: "https://news.example/b", title: "Older", content: "Undated.", publishedDate: null },
    ]).search({ query: "budget", objective: "", results: 5 }, signal);
    expect(text).toBe("Title: Budget\nURL: https://news.example/a\nPublished: 2026-12-29\nThe budget passed.\n\nTitle: Older\nURL: https://news.example/b\nUndated.");
  });

  test("defuddle's published date and author come out of the page text", async () => {
    const page = await extractText(
      `<!doctype html><html><head><title>Jukeboxes</title><meta name="author" content="Ada Byline">`
        + `<meta property="article:published_time" content="2026-12-28T09:00:00Z"></head><body><article><p>${story}</p></article></body></html>`,
      "https://news.example/jukebox",
    );
    expect(page.published).toBe("2026-12-28");
    expect(page.author).toBe("Ada Byline");
  });

  test("web_fetch shows the date and author under the address", async () => {
    const config = tempConfig();
    config.useLocal(true);
    config.setOrder(["local"]);
    const local: WebProvider = {
      id: "local",
      search: async () => "",
      read: async (urls) => ({
        pages: urls.map((url) => ({ url, address: url, title: "Jukeboxes", text: story, complete: true, published: "2026-12-28", author: "Ada Byline" })),
        unread: [],
      }),
    };
    const output = await fakeWeb({ config, local, fetch: fakeFetch(() => new Response(null, { status: 500 })) })
      .call("web_fetch", { urls: ["https://news.example/jukebox"] }, signal);
    expect(output).toContain("# Jukeboxes\nURL: https://news.example/jukebox\nPublished: 2026-12-28 | Author: Ada Byline\n\nThe jukebox");
  });

  test("Firecrawl's search date and page metadata are shown", async () => {
    const config = tempConfig();
    config.configure("firecrawl", { apiKey: "fc-key" });
    config.setOrder(["firecrawl"]);
    const web = fakeWeb({
      config,
      fetch: fakeFetch((request) => request.url.endsWith("/search")
        ? Response.json({ success: true, data: { web: [{ url: "https://news.example/a", title: "Budget", description: "Passed.", date: "2026-12-29" }] } })
        : Response.json({ success: true, data: { markdown: story, metadata: { title: "Jukeboxes", publishedTime: "2026-12-27T10:00:00Z", author: "Ada Byline", statusCode: 200 } } })),
    });
    expect(await web.call("web_search", { query: "budget" }, signal)).toContain("URL: https://news.example/a\nPublished: 2026-12-29\nPassed.");
    expect(await web.call("web_fetch", { urls: ["https://news.example/jukebox"] }, signal)).toContain("Published: 2026-12-27 | Author: Ada Byline");
  });
});

describe("spam sites", () => {
  const sites = new Set(["ndaa.ai", "startrise.io"]);

  test("a site and its subdomains are matched, and a look-alike is not", () => {
    expect(isBlockedUrl("https://ndaa.ai/fy27", sites)).toBe(true);
    expect(isBlockedUrl("https://www.news.startrise.io/a", sites)).toBe(true);
    expect(isBlockedUrl("https://notndaa.ai/", sites)).toBe(false);
    expect(isBlockedUrl("https://ndaa.ai.example.com/", sites)).toBe(false);
    expect(isBlockedUrl("not a url", sites)).toBe(false);
  });

  test("the owner's entries are read as domains", () => {
    expect(siteDomain("https://www.Example.com/news?x=1")).toBe("example.com");
    expect(siteDomain(" spam.example ")).toBe("spam.example");
    expect(siteDomain("not a domain")).toBeNull();
    expect(siteDomain("localhost")).toBeNull();
  });

  test("the shipped list holds only domains", () => {
    expect(SHIPPED_BLOCKED_SITES.every((site) => siteDomain(site) === site)).toBe(true);
    expect(SHIPPED_BLOCKED_SITES).toContain("ndaa.ai");
  });

  test("results on blocked sites are left out, and the rest keep their order", () => {
    const text = "Title: A\nURL: https://ndaa.ai/x\nSpam.\n\nTitle: B\nURL: https://www.defensenews.com/b\nReal.\n\nTitle: C\nURL: https://startrise.io/c";
    expect(withoutBlockedSites(text, sites)).toEqual({ text: "Title: B\nURL: https://www.defensenews.com/b\nReal.", kept: 1, removed: 2 });
  });

  test("web_search filters every provider, with the shipped list and the owner's, and says how many it left out", async () => {
    const config = tempConfig();
    config.setBlockedSites(["https://www.owner-spam.example/page", "ndaa.ai", ""]);
    expect(config.ownBlockedSites()).toEqual(["owner-spam.example"]);
    const web = fakeWeb({
      config,
      fetch: fakeFetch(() => Response.json({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: [
        "Title: Tracker\nURL: https://approps.ai/fy27\nPublished: 2026-12-29",
        "Title: Owner's spam\nURL: https://blog.owner-spam.example/a",
        "Title: Real\nURL: https://www.defensenews.com/real\nPublished: 2026-12-29\nHighlights:\nText.",
      ].join("\n\n") }] } })),
    });
    const output = await web.call("web_search", { query: "appropriations", num_results: 5 }, signal);
    expect(output).toContain("https://www.defensenews.com/real");
    expect(output).not.toContain("approps.ai");
    expect(output).not.toContain("owner-spam");
    expect(output).toContain("left out 2 results");
    expect(web.settings().blockedSites.own).toEqual(["owner-spam.example"]);
  });

  test("when every result is spam, the next provider is asked, and the note stays when none finds more", async () => {
    const config = tempConfig();
    config.useLocal(true);
    config.setOrder(["local", "exa"]);
    const local: WebProvider = { id: "local", search: async () => "Title: Tracker\nURL: https://ndaa.ai/x", read: async () => ({ pages: [], unread: [] }) };
    const web = fakeWeb({ config, local, fetch: fakeFetch(() => Response.json({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: "" }] } })) });
    expect(await web.call("web_search", { query: "ndaa" }, signal)).toContain("The search found no pages. [Skishes left out 1 result");
  });

  test("the owner's list refuses what is not a domain", () => {
    expect(() => tempConfig().setBlockedSites(["not a domain"])).toThrow("is not a domain");
    expect(() => tempConfig().setBlockedSites("ndaa.ai")).toThrow();
  });
});
