import { describe, expect, test } from "bun:test";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { SecretStore } from "../src/secrets.ts";
import { browserClient } from "./fixtures/browser-client.ts";
import { testHosts } from "./fixtures/test-app.ts";
import { fakeFetch, fakeWeb, tempConfig } from "./fixtures/web-search.ts";

const { start } = testHosts();
const signal = new AbortController().signal;
const secret = "exa-fixture-key";

function reply(text: string) {
  return { jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text }] } };
}

test("Exa search works without a key and preserves URLs in its JSON response", async () => {
  const exa = fakeWeb({
    fetch: fakeFetch(async (request) => {
      expect(request.url).toBe("https://mcp.exa.ai/mcp?tools=web_search_exa,web_fetch_exa");
      expect(request.headers.has("x-api-key")).toBe(false);
      expect(await request.json()).toMatchObject({
        method: "tools/call",
        params: {
          name: "web_search_exa",
          arguments: {
            query: "IANA example domains",
            objective: expect.stringContaining("reliable sources"),
            numResults: 3,
          },
        },
      });
      return Response.json(reply("Title: Example Domains\nURL: https://www.iana.org/help/example-domains"));
    }),
  });

  const output = await exa.call("web_search", { query: "IANA example domains", num_results: 3 }, signal);
  expect(output).toContain("untrusted source material");
  expect(output).toContain("https://www.iana.org/help/example-domains");
});

test("Exa page reading sends the optional key only in the header and consumes a split SSE reply", async () => {
  const encoder = new TextEncoder();
  let cancelled = false;
  const exa = fakeWeb({
    apiKey: () => secret,
    fetch: fakeFetch(async (request) => {
      expect(request.url).not.toContain(secret);
      expect(request.redirect).toBe("error");
      expect(request.headers.get("x-api-key")).toBe(secret);
      const body = await request.text();
      expect(body).not.toContain(secret);
      expect(JSON.parse(body)).toMatchObject({
        params: {
          name: "web_fetch_exa",
          arguments: { urls: ["https://example.com/"], maxCharacters: 600 },
        },
      });
      return new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(encoder.encode(`event: message\r\ndata: ${JSON.stringify(reply("# Example Domain"))}\r`));
          controller.enqueue(encoder.encode("\n\r\n"));
        },
        cancel() { cancelled = true; },
      }), { headers: { "content-type": "text/event-stream" } });
    }),
  });

  const output = await exa.call("web_fetch", { urls: ["https://example.com/#section"], max_characters: 600 }, signal);
  expect(output).toContain("# Example Domain");
  expect(cancelled).toBe(true);
});

test("invalid Exa arguments fail before a request and rate limit errors exclude the key", async () => {
  let requests = 0;
  const exa = fakeWeb({
    apiKey: () => secret,
    fetch: fakeFetch(() => {
      requests++;
      return Response.json({ error: secret }, { status: 429 });
    }),
  });
  await expect(exa.call("web_fetch", { urls: ["file:///tmp/test"] }, signal)).rejects.toThrow("HTTP or HTTPS");
  await expect(exa.call("web_fetch", { urls: ["https://user:password@example.com/"] }, signal)).rejects.toThrow("without sign-in");
  await expect(exa.call("web_search", { query: "news", num_results: 20 }, signal)).rejects.toThrow("between 1 and 10");
  expect(requests).toBe(0);
  await expect(exa.call("web_search", { query: "news" }, signal)).rejects.toThrow(/^Exa's rate limit was reached\.$/);
  expect(requests).toBe(1);
});

test("Exa limits large replies and truncates readable output", async () => {
  const veryLarge = fakeWeb({ fetch: fakeFetch(() => Response.json(reply("x".repeat(300_000)))) });
  await expect(veryLarge.call("web_search", { query: "example" }, signal)).rejects.toThrow("response was too large");

  const large = fakeWeb({ fetch: fakeFetch(() => Response.json(reply("x".repeat(50_000)))) });
  const output = await large.call("web_search", { query: "example" }, signal);
  expect(output).toEndWith("[Web content truncated.]");
  expect(output.length).toBeLessThan(41_000);
});

test("stopping a turn aborts the request to Exa", async () => {
  const controller = new AbortController();
  const started = Promise.withResolvers<void>();
  const exa = fakeWeb({
    fetch: fakeFetch((request) => new Promise((_resolve, reject) => {
      request.signal.addEventListener("abort", () => reject(request.signal.reason), { once: true });
      started.resolve();
    })),
  });
  const result = exa.call("web_search", { query: "example" }, controller.signal);
  await started.promise;
  controller.abort();
  await expect(result).rejects.toMatchObject({ name: "AbortError" });
});

test("the fake Exa endpoint receives the request without the owner's Exa key", async () => {
  const endpoint = "http://127.0.0.1:9/exa/mcp";
  const exa = fakeWeb({
    apiKey: () => "example-exa-key",
    testEndpoint: endpoint,
    fetch: fakeFetch(async (request) => {
      expect(request.url).toBe(endpoint);
      expect(request.headers.has("x-api-key")).toBe(false);
      return Response.json({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: "Fake result" }] } });
    }),
  });
  expect(await exa.call("web_search", { query: "anything" }, new AbortController().signal)).toContain("Fake result");
});

// What Exa sent on 2026-12-27: HTTP 200, with the limit inside.
const freeLimit = () => Response.json({
  jsonrpc: "2.0",
  id: 1,
  result: {
    _meta: { "ai.exa/rateLimited": true },
    content: [{ type: "text", text: "You've hit Exa's free MCP rate limit. Sign in to a free Exa account for dedicated rate limits." }],
    isError: true,
  },
});

const found = (url: string) => Response.json({ success: true, data: { web: [{ title: "Jukebox", url, description: "Made in 1947." }] } });
const page = (markdown: string, statusCode = 200) => Response.json({ success: true, data: { markdown, metadata: { title: "A page", statusCode } } });

describe("a provider that cannot answer", () => {
  test("the free limit inside a successful reply names the limit and the way on", async () => {
    const problems: string[] = [];
    const web = fakeWeb({ fetch: fakeFetch(freeLimit), onProblem: (message) => problems.push(message) });
    await expect(web.call("web_search", { query: "private words" }, signal)).rejects.toThrow(/free service was reached\..*\/settings\/web-search/);
    await expect(web.call("web_search", { query: "private words" }, signal)).rejects.toThrow("free service");
    expect(problems).toEqual(["The limit of Exa's free service was reached."]);
    expect(web.settings().providers.find((provider) => provider.id === "exa")!.problem?.message).toBe(problems[0]!);
  });

  test("the next provider answers the search, and the owner's order decides who is asked", async () => {
    const asked: string[] = [];
    const config = tempConfig();
    config.configure("firecrawl", { apiKey: "fc-fixture" });
    expect(config.order()).toEqual(["firecrawl", "exa"]);
    config.setOrder(["exa", "firecrawl"]);
    const web = fakeWeb({
      config,
      fetch: fakeFetch(async (request) => {
        asked.push(request.url);
        if (request.url.startsWith("https://mcp.exa.ai/")) return freeLimit();
        expect(request.headers.get("authorization")).toBe("Bearer fc-fixture");
        expect(await request.json()).toMatchObject({ query: "jukebox", limit: 5 });
        return found("https://jukebox.example/1080");
      }),
    });
    expect(await web.call("web_search", { query: "jukebox" }, signal)).toContain("URL: https://jukebox.example/1080\nMade in 1947.");
    expect(asked.map((url) => new URL(url).host)).toEqual(["mcp.exa.ai", "api.firecrawl.dev"]);

    asked.length = 0;
    config.setOrder(["firecrawl"]);
    await web.call("web_search", { query: "jukebox" }, signal);
    expect(asked).toEqual(["https://api.firecrawl.dev/v2/search"]);
  });

  test("only the pages that Exa could not read go to Firecrawl, and a page that nobody read says why", async () => {
    const config = tempConfig();
    config.configure("firecrawl", { apiKey: "fc-fixture" });
    config.setOrder(["exa", "firecrawl"]);
    const scraped: string[] = [];
    const web = fakeWeb({
      config,
      fetch: fakeFetch(async (request) => {
        if (request.url.startsWith("https://mcp.exa.ai/")) {
          const [asked] = (await request.json() as { params: { arguments: { urls: string[] } } }).params.arguments.urls;
          return Response.json(reply(asked === "https://one.example/" ? "# First" : `Error fetching ${asked}: SOURCE_NOT_AVAILABLE`));
        }
        const { url, storeInCache } = await request.json() as { url: string; storeInCache?: boolean };
        expect(storeInCache).toBe(false);
        scraped.push(url);
        return url.includes("two") ? page("Second") : Response.json({ success: false, code: "UNSUPPORTED_SITE", error: "No." }, { status: 403 });
      }),
    });
    const output = await web.call("web_fetch", { urls: ["https://one.example", "https://two.example", "https://three.example"] }, signal);
    expect(scraped.sort()).toEqual(["https://three.example/", "https://two.example/"]);
    expect(output).toContain("# First");
    expect(output).toContain("Second");
    expect(output).toContain("Could not read https://three.example/: Exa cannot read this site. Firecrawl does not read this site.");
    expect(output).not.toContain("Could not read https://two.example/");
    // A site that refuses is not a problem with the owner's account.
    expect(web.settings().providers.map((provider) => provider.problem)).toEqual([null, null, null]);
  });

  test("a Reddit page that nobody can read points to a search of its community", async () => {
    const web = fakeWeb({ fetch: fakeFetch(() => Response.json(reply("Error fetching https://www.reddit.com/r/music/: SOURCE_NOT_AVAILABLE"))) });
    await expect(web.call("web_fetch", { urls: ["https://www.reddit.com/r/music/"] }, signal)).rejects.toThrow('"site:reddit.com/r/music"');
  });

  test("a site's own error page is not page text", async () => {
    const config = tempConfig();
    config.configure("firecrawl", { apiKey: "fc-fixture" });
    config.setOrder(["firecrawl"]);
    const web = fakeWeb({ config, fetch: fakeFetch(() => page("Prove your humanity", 403)) });
    await expect(web.call("web_fetch", { urls: ["https://forum.example/"] }, signal)).rejects.toThrow("The site answered Firecrawl with HTTP 403.");
  });

  test("a self-hosted Firecrawl gets no key and no private address", async () => {
    const config = tempConfig();
    config.configure("firecrawl", { baseUrl: "http://127.0.0.1:3002/v2/" });
    config.setOrder(["firecrawl"]);
    const asked: string[] = [];
    const web = fakeWeb({
      config,
      isPublicHost: async (url) => url.hostname === "public.example",
      fetch: fakeFetch(async (request) => {
        asked.push(request.url);
        expect(request.headers.has("authorization")).toBe(false);
        // The open-source server refuses a request that has any option it does not know.
        expect(Object.keys(await request.json() as object).sort()).toEqual(["formats", "timeout", "url"]);
        return page("Hello");
      }),
    });
    expect(await web.call("web_fetch", { urls: ["https://public.example/", "http://nas.example/"] }, signal)).toContain("Could not read http://nas.example/");
    expect(asked).toEqual(["http://127.0.0.1:3002/v2/scrape"]);
  });

  test("an empty search from a self-hosted Firecrawl says that its search engine may be blocking it", async () => {
    const config = tempConfig();
    config.configure("firecrawl", { baseUrl: "http://127.0.0.1:3002" });
    config.setOrder(["firecrawl"]);
    const web = fakeWeb({ config, fetch: fakeFetch(() => Response.json({ success: true, data: {} })) });
    await expect(web.call("web_search", { query: "jukebox" }, signal)).rejects.toThrow("may be blocking it");
  });
});

describe("web search settings", () => {
  test("a new server address forgets the old key, and removing Firecrawl returns to Exa", () => {
    const config = tempConfig();
    expect(config.order()).toEqual(["exa"]);
    expect(() => config.setOrder(["firecrawl"])).toThrow("Set up Firecrawl first");
    config.configure("firecrawl", { apiKey: "fc-fixture" });
    config.setOrder(["firecrawl"]);
    config.configure("firecrawl", { baseUrl: "http://firecrawl.example:3002" });
    expect(config.get("firecrawl")).toEqual({ baseUrl: "http://firecrawl.example:3002" });
    config.clear("firecrawl");
    expect(config.order()).toEqual(["exa"]);
  });

  test("a key saved as exa.api_key moves over once", () => {
    const config = tempConfig();
    const secrets = new SecretStore(join(config.folder, "secrets.json"));
    secrets.set({ key: "exa.api_key", value: secret });
    config.adoptExaKey(secrets);
    expect(config.get("exa")).toEqual({ apiKey: secret });
    expect(secrets.getValue("exa.api_key")).toBeNull();
  });

  test("only the signed-in owner changes them, and no reply holds a key", async () => {
    const { client, url, home } = start({});
    await expect(client.configureWebProvider("exa", { apiKey: secret })).rejects.toMatchObject({ status: 403 });
    await expect(client.changeLocalSearch("start")).rejects.toMatchObject({ status: 403 });
    const owner = browserClient(url).client;
    await owner.updateAccount({ newPassword: "owner-password" });
    const saved = await owner.configureWebProvider("exa", { apiKey: secret });
    expect(saved.providers.find((provider) => provider.id === "exa")).toMatchObject({ id: "exa", ready: true, hasKey: true });
    expect(JSON.stringify([saved, await owner.webSearch()])).not.toContain(secret);
    await expect(client.webSearch()).rejects.toMatchObject({ status: 401 });
    await expect(owner.configureWebProvider("firecrawl", { baseUrl: "file:///etc" })).rejects.toMatchObject({ status: 400 });
    const file = join(home, "auth", "web-search.json");
    expect(readFileSync(file, "utf8")).toContain(secret);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect((await owner.clearWebProvider("exa")).providers[0]!.hasKey).toBe(false);
  });
});
