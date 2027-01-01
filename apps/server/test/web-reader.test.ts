import { describe, expect, test } from "bun:test";
import { deflateSync, gzipSync } from "node:zlib";
import { LocalProvider, retryAfter } from "../src/web/local.ts";
import { PageCache } from "../src/web/page-cache.ts";
import { isSettled, type BrowserPage } from "../src/web/page-browser-worker.ts";
import { needsScripts } from "../src/web/page-shell.ts";
import { pageText } from "../src/web/page-text.ts";
import type { PagesRead, WebPage } from "../src/web/provider.ts";
import { fakeFetch, fakeWeb, tempConfig } from "./fixtures/web-search.ts";

const signal = new AbortController().signal;
const story = "The jukebox plays a record when someone drops a coin into the slot. ";
const html = (body: string, title = "Jukeboxes", head = "") => `<!doctype html><html><head><title>${title}</title>${head}</head><body>${body}</body></html>`;
const answer = (body: ConstructorParameters<typeof Response>[0], status = 200, headers: Record<string, string> = { "content-type": "text/html" }) => new Response(body, { status, headers });
const stubPage = html(`<div id="root"><p>Loading…</p></div><script src="/app.js"></script>`);

interface Request { url: string; accept: string }

function reader(pages: Record<string, (request: Request, count: number, signal: AbortSignal) => Response | Promise<Response>>, opened: Record<string, BrowserPage> | null = {}, pageTimeoutMs?: number) {
  const asked: Request[] = [];
  const inBrowser: string[] = [];
  const waits: number[] = [];
  const provider = new LocalProvider({
    searxng: () => "http://127.0.0.1:1",
    text: pageText,
    browser: () => opened && (async (urls) => {
      inBrowser.push(...urls);
      return urls.flatMap((url) => opened[url] ?? []);
    }),
    isPublicHost: async (url) => url.hostname.endsWith(".example"),
    get: async (url, limited, accept) => {
      const request = { url: url.href, accept };
      asked.push(request);
      return pages[url.href]!(request, asked.filter((one) => one.url === url.href).length, limited);
    },
    sleep: async (ms) => void waits.push(ms),
    ...(pageTimeoutMs ? { pageTimeoutMs } : {}),
  });
  return { provider, asked, inBrowser, waits };
}

/** One page's text, or the reason that it was not read. */
async function readOne(provider: LocalProvider, url: string): Promise<WebPage | PagesRead["unread"][number]> {
  const { pages, unread } = await provider.read([url], 3_000, signal);
  return pages[0] ?? unread[0]!;
}

function exaReply(text: string) {
  return Response.json({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text }] } });
}

/** Web search with this computer first and Exa after it. */
function localThenExa(local: LocalProvider, exa: (url: string) => Response, now?: () => number) {
  const config = tempConfig();
  config.useLocal(true);
  config.setOrder(["local", "exa"]);
  const exaAsked: string[] = [];
  const web = fakeWeb({
    config,
    local,
    fetch: fakeFetch(async (request) => {
      const { params } = await request.json() as { params: { arguments: { urls: string[] } } };
      exaAsked.push(params.arguments.urls[0]!);
      return exa(params.arguments.urls[0]!);
    }),
    ...(now ? { now } : {}),
  });
  return { web, exaAsked };
}

describe("a page that shows only a stub without its scripts", () => {
  test("goes to the next provider, which reads the whole page", async () => {
    const { provider } = reader({ "https://app.example/": () => answer(stubPage) }, null);
    const { pages, unread } = await provider.read(["https://app.example/"], 3_000, signal);
    expect(pages).toEqual([]);
    expect(unread[0]?.reason).toContain("short stub");
    expect(unread[0]?.stub?.text).toBe("Loading…");
    const { web, exaAsked } = localThenExa(provider, () => exaReply(`Title: App\n\n${story}`));
    const output = await web.call("web_fetch", { urls: ["https://app.example/"] }, signal);
    expect(exaAsked).toEqual(["https://app.example/"]);
    expect(output).toContain(story.trim());
    expect(output).not.toContain("Loading…");
  });

  test("is shown, marked as a stub, when no provider reads more", async () => {
    const { provider } = reader({ "https://app.example/": () => answer(stubPage) }, null);
    const { web } = localThenExa(provider, (url) => exaReply(`Error fetching ${url}: SOURCE_NOT_AVAILABLE`));
    const output = await web.call("web_fetch", { urls: ["https://app.example/"] }, signal);
    expect(output).toContain("URL: https://app.example/\n\nLoading…");
    expect(output).toContain("[This is only a stub of the page");
    expect(output).toContain("Exa cannot read this site.");
  });

  test("stays a stub when the browser finds no more", async () => {
    const { provider, inBrowser } = reader({ "https://app.example/": () => answer(stubPage) }, {
      "https://app.example/": { url: "https://app.example/", status: 200, html: html(`<p>Loading, please wait…</p>`) },
    });
    const result = await readOne(provider, "https://app.example/");
    expect(inBrowser).toEqual(["https://app.example/"]);
    expect("reason" in result && result.stub?.text).toBe("Loading, please wait…");
  });
});

describe("a page that looks long enough, but that scripts write", () => {
  const url = "https://app.example/";
  const menu = `<div>${"Products for teams, families, and bars that play music every day. ".repeat(6)}</div>`;
  const script = `<script src="/app.js"></script>`;
  const real = { [url]: { url, status: 200, html: html(`<article><p>${story.repeat(4)}</p></article>`) } };
  const shells = {
    "a request to turn scripts on": html(`${menu}<p>You need to enable JavaScript to run this app.</p>${script}`),
    "a loading line": html(`${menu}<div id="root"><div>Loading...</div></div>${script}`),
    "an empty root": html(`<noscript>Please enable JavaScript.</noscript>${menu}<div id="root" class="app"></div>${script}`),
  };

  for (const [name, page] of Object.entries(shells)) {
    test(`opens in the browser: ${name}`, async () => {
      expect((await pageText(page, url, signal)).markdown.length).toBeGreaterThanOrEqual(200);
      const { provider, inBrowser } = reader({ [url]: () => answer(page) }, real);
      const result = await readOne(provider, url);
      expect(inBrowser).toEqual([url]);
      // The real page is shorter than the menu, and still counts.
      expect("text" in result && result.text).toBe(story.repeat(4).trim());
    });
  }

  test("stays a stub when the browser shows the same notice, or cannot open it", async () => {
    const page = shells["a request to turn scripts on"];
    const tries: Record<string, BrowserPage>[] = [{ [url]: { url, status: 200, html: page } }, {}];
    for (const opened of tries) {
      const result = await readOne(reader({ [url]: () => answer(page) }, opened).provider, url);
      expect("reason" in result && result.stub?.text).toContain("enable JavaScript");
    }
  });

  test("a short page with an empty root is read when the browser finds no more", async () => {
    const page = shells["an empty root"];
    const result = await readOne(reader({ [url]: () => answer(page) }, { [url]: { url, status: 200, html: page } }).provider, url);
    expect("text" in result && result.text).toContain("Products for teams");
  });

  test("a normal page stays out of the browser, also when it writes about scripts or loading", async () => {
    const pages = {
      "https://a.example/short": html(`<article><p>${story.repeat(4)}</p></article>${script}`),
      "https://a.example/filled": html(`<div id="root"><article><p>${story.repeat(4)}</p></article></div>${script}`),
      "https://a.example/words": html(`<article><p>${story.repeat(4)}Loading records takes a minute, and JavaScript is a language.</p></article>${script}`),
      "https://a.example/long": html(`<article><p>${story.repeat(30)}</p><p>Please enable JavaScript to comment.</p></article><div id="app"></div>${script}`),
      "https://a.example/plain": html(`<article><p>${story.repeat(4)}</p><p>This game requires JavaScript.</p></article>`),
    };
    const { provider, inBrowser } = reader(Object.fromEntries(Object.entries(pages).map(([address, page]) => [address, () => answer(page)])));
    const { pages: read } = await provider.read(Object.keys(pages), 3_000, signal);
    expect(read).toHaveLength(5);
    expect(inBrowser).toEqual([]);
  });

  test("a hostile page does not keep the check busy", () => {
    const started = performance.now();
    for (const part of ["<div ", "<div id=root>", "<script ", "<app-root ", "<div id=root " + " ".repeat(300)]) {
      needsScripts(`<script>${part.repeat(Math.floor(2_000_000 / part.length))}`, "short");
    }
    expect(performance.now() - started).toBeLessThan(3_000);
  });

  test("the browser waits while a page only loads, and not once its content stands still", () => {
    const moment = (text: string) => ({ ready: true, length: text.length, text: text.slice(0, 1_500), status: 200 });
    const shown = story.repeat(4);
    expect(isSettled(moment(shown), shown.length)).toBe(true);
    expect(isSettled(moment(shown), shown.length - 1)).toBe(false);
    for (const wait of [`${shown}\nLoading…`, `${shown}\nPlease enable JavaScript to continue.`]) {
      expect(isSettled(moment(wait), wait.length)).toBe(false);
    }
    const long = `${story.repeat(30)}\nLoading…`;
    expect(isSettled(moment(long), long.length)).toBe(true);
  });
});

describe("kinds of replies", () => {
  test("JSON, CSV, and feeds are read as text, and a page sent as plain text is still a page", async () => {
    const { provider } = reader({
      "https://a.example/data.json": () => answer('{"plays":3}', 200, { "content-type": "application/json" }),
      "https://a.example/plays.csv": () => answer("song,plays\nA,3", 200, { "content-type": "text/csv" }),
      "https://a.example/feed": () => answer('<?xml version="1.0"?><rss><channel><title>Juke news</title></channel></rss>', 200, { "content-type": "application/rss+xml" }),
      "https://a.example/page.txt": () => answer(html(`<article><p>${story.repeat(4)}</p></article>`), 200, { "content-type": "text/plain" }),
      "https://a.example/untyped": () => answer(html(`<article><p>${story.repeat(4)}</p></article>`), 200, {}),
    });
    const { pages, unread } = await provider.read(Object.keys({
      "https://a.example/data.json": 1, "https://a.example/plays.csv": 1, "https://a.example/feed": 1, "https://a.example/page.txt": 1, "https://a.example/untyped": 1,
    }), 3_000, signal);
    expect(unread).toEqual([]);
    expect(pages.map((page) => page.text.slice(0, 40))).toEqual([
      '{"plays":3}',
      "song,plays\nA,3",
      '<?xml version="1.0"?><rss><channel><titl',
      story.slice(0, 40),
      story.slice(0, 40),
    ]);
  });

  test("a PDF or an Office file says so, and the next provider may read it", async () => {
    const { provider } = reader({
      "https://a.example/a.pdf": () => answer("%PDF-1.7", 200, { "content-type": "application/pdf" }),
      "https://a.example/b.docx": () => answer("PK", 200, { "content-type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document" }),
      "https://a.example/c": () => answer("%PDF-1.4 more", 200, {}),
      "https://a.example/d.zip": () => answer("PK", 200, { "content-type": "application/zip" }),
    });
    const { unread } = await provider.read(["https://a.example/a.pdf", "https://a.example/b.docx", "https://a.example/c", "https://a.example/d.zip"], 3_000, signal);
    expect(unread.map((page) => page.reason)).toEqual([
      "This is a PDF file, which Skishes cannot read itself.",
      "This is a Word document, which Skishes cannot read itself.",
      "This is a PDF file, which Skishes cannot read itself.",
      "Skishes cannot read this kind of file (application/zip).",
    ]);
  });

  test("compressed replies are unpacked, and a page's own character set is used", async () => {
    const latin = Buffer.from(html(`<article><p>Caf\xe9 ${story.repeat(4)}</p></article>`, "Caf\xe9", '<meta http-equiv="Content-Type" content="text/html; charset=iso-8859-1">'), "latin1");
    const { provider } = reader({
      "https://a.example/gzip": () => answer(gzipSync("zipped notes"), 200, { "content-type": "text/plain", "content-encoding": "gzip" }),
      "https://a.example/deflate": () => answer(deflateSync("deflated notes"), 200, { "content-type": "text/plain", "content-encoding": "deflate" }),
      "https://a.example/quiet-deflate": () => answer(deflateSync("unannounced notes"), 200, { "content-type": "text/plain" }),
      "https://a.example/latin": () => answer(latin, 200, { "content-type": "text/html" }),
      "https://a.example/x": () => answer("x^ is plain text", 200, { "content-type": "text/plain" }),
    });
    const { pages } = await provider.read(["https://a.example/gzip", "https://a.example/deflate", "https://a.example/quiet-deflate", "https://a.example/latin", "https://a.example/x"], 3_000, signal);
    expect(pages.map((page) => page.text.slice(0, 17))).toEqual(["zipped notes", "deflated notes", "unannounced notes", "Café The jukebox ", "x^ is plain text"]);
    expect(pages[3]?.title).toBe("Café");
  });

  test("a reply that is too large is not read", async () => {
    const { provider } = reader({ "https://a.example/big": () => answer("a".repeat(5 * 1024 * 1024 + 1), 200, { "content-type": "text/plain" }) });
    expect(await readOne(provider, "https://a.example/big")).toMatchObject({ reason: expect.stringContaining("too large") });
  });
});

describe("sites that answer badly", () => {
  test("a refusal is asked again for a web page only, and then in the browser", async () => {
    const { provider, asked } = reader({
      "https://picky.example/": (request) => request.accept.includes("*/*") ? answer("no", 406) : answer(html(`<p>${story.repeat(4)}</p>`)),
      "https://gone.example/": () => answer("no", 404),
    });
    const { pages, unread } = await provider.read(["https://picky.example/", "https://gone.example/"], 3_000, signal);
    expect(pages[0]?.text).toContain("drops a coin");
    expect(unread).toEqual([{ url: "https://gone.example/", reason: "The site answered with HTTP 404." }]);
    expect(asked.map((request) => request.accept)).toEqual([
      "text/html,application/xhtml+xml,text/*;q=0.9,*/*;q=0.5", "text/html,application/xhtml+xml,text/*;q=0.9,*/*;q=0.5",
      "text/html,application/xhtml+xml", "text/html,application/xhtml+xml",
    ]);
  });

  test("a short Retry-After is waited for once, and a long one is not", async () => {
    const { provider, waits, asked } = reader({
      "https://busy.example/": (_request, count) => count === 1 ? answer("wait", 429, { "retry-after": "2" }) : answer("ready", 200, { "content-type": "text/plain" }),
      "https://slow.example/": () => answer("wait", 429, { "retry-after": "120" }),
    });
    const { pages, unread } = await provider.read(["https://busy.example/", "https://slow.example/"], 3_000, signal);
    expect(pages[0]?.text).toBe("ready");
    expect(unread[0]?.reason).toBe("The site answered with HTTP 429.");
    expect(waits).toEqual([2_000]);
    expect(asked.filter((request) => request.url === "https://slow.example/")).toHaveLength(1);
    expect(retryAfter("Wed, 30 Dec 2026 12:00:05 GMT", Date.parse("Wed, 30 Dec 2026 12:00:00 GMT"))).toBe(5_000);
    expect(retryAfter("soon")).toBeNull();
  });

  test("a failed connection is tried once more a moment later", async () => {
    const { provider, waits } = reader({
      "https://flaky.example/": (_request, count) => {
        if (count === 1) throw new Error("ECONNRESET");
        return answer("steady", 200, { "content-type": "text/plain" });
      },
      "https://down.example/": () => { throw new Error("ECONNREFUSED"); },
    });
    const { pages, unread } = await provider.read(["https://flaky.example/", "https://down.example/"], 3_000, signal);
    expect(pages[0]?.text).toBe("steady");
    expect(unread[0]?.reason).toBe("Skishes could not read the page.");
    expect(waits).toEqual([250, 250]);
  });

  test("a site that does not answer in time opens in the browser, and is not asked again", async () => {
    let tries = 0;
    const { provider, inBrowser } = reader({
      "https://slow.example/": (_request, _count, limited) => {
        tries++;
        return new Promise<Response>((_resolve, reject) => limited.addEventListener("abort", () => reject(limited.reason)));
      },
    }, { "https://slow.example/": { url: "https://slow.example/", status: 200, html: html(`<article><p>${story.repeat(4)}</p></article>`) } }, 50);
    const result = await readOne(provider, "https://slow.example/");
    expect(tries).toBe(1);
    expect(inBrowser).toEqual(["https://slow.example/"]);
    expect("text" in result && result.text).toContain("drops a coin");
  });
});

describe("reading on in a long page", () => {
  const long = Array.from({ length: 100 }, (_, index) => `Line ${index}: ${story}`).join("\n");

  test("a cut page says where, and start reads on from there", async () => {
    let fetched = 0;
    const { provider } = reader({ "https://long.example/": () => (fetched++, answer(long, 200, { "content-type": "text/plain" })) });
    const { web } = localThenExa(provider, () => exaReply("unused"));
    const first = await web.call("web_fetch", { urls: ["https://long.example/"], max_characters: 1_000 }, signal);
    expect(first).toContain(`URL: https://long.example/\n\n${long.slice(0, 1_000)}\n[Showing characters 0–1000 of ${long.length}. To read on, call web_fetch with start=1000.]`);
    const next = await web.call("web_fetch", { urls: ["https://long.example/"], max_characters: 1_000, start: 1_000 }, signal);
    expect(next).toContain(`${long.slice(1_000, 2_000)}\n[Showing characters 1000–2000 of ${long.length}.`);
    const last = await web.call("web_fetch", { urls: ["https://long.example/"], start: long.length - 10 }, signal);
    expect(last).toContain(`${long.slice(-10)}\n[Showing characters ${long.length - 10}–${long.length} of ${long.length}.]`);
    const past = await web.call("web_fetch", { urls: ["https://long.example/"], start: long.length + 5 }, signal);
    expect(past).toContain(`[The page has only ${long.length} characters, so nothing is left after start=${long.length + 5}.]`);
    // The page came from the cache after the first read.
    expect(fetched).toBe(1);
    await expect(web.call("web_fetch", { urls: ["https://long.example/"], start: -1 }, signal)).rejects.toThrow("start must be a whole number of at least 0.");
  });

  test("several long pages share the output", async () => {
    const urls = ["https://a.example/", "https://b.example/", "https://c.example/", "https://d.example/"];
    const { provider } = reader(Object.fromEntries(urls.map((url) => [url, () => answer(long.repeat(5), 200, { "content-type": "text/plain" })])));
    const { web } = localThenExa(provider, () => exaReply("unused"));
    const output = await web.call("web_fetch", { urls, max_characters: 20_000 }, signal);
    expect(output.match(/\[Showing characters 0–9000 of /g)).toHaveLength(4);
    expect(output).not.toContain("[Web content truncated.]");
  });

  test("Exa's cut text says that the page may go on", async () => {
    const config = tempConfig();
    const web = fakeWeb({ config, fetch: fakeFetch(async (request) => {
      const { params } = await request.json() as { params: { arguments: { maxCharacters: number } } };
      return exaReply("e".repeat(params.arguments.maxCharacters));
    }) });
    const output = await web.call("web_fetch", { urls: ["https://exa.example/"], max_characters: 100, start: 100 }, signal);
    expect(output).toContain(`${"e".repeat(100)}\n[Showing characters 100–200. The page may go on. To read on, call web_fetch with start=200.]`);
  });
});

describe("the page cache", () => {
  test("keeps pages for a while, and never a private Skish's", async () => {
    let now = 0;
    let fetched = 0;
    const { provider } = reader({ "https://a.example/": () => (fetched++, answer("notes", 200, { "content-type": "text/plain" })) });
    const { web } = localThenExa(provider, () => exaReply("unused"), () => now);
    const read = (cache?: boolean) => web.call("web_fetch", { urls: ["https://a.example/"] }, signal, cache === undefined ? {} : { cache });
    await read();
    await read();
    expect(fetched).toBe(1);
    now += 16 * 60_000;
    await read();
    expect(fetched).toBe(2);
    await read(false);
    expect(fetched).toBe(3);
    web.forgetPages();
    await read();
    expect(fetched).toBe(4);
  });

  test("a private Skish's page does not go into the cache", async () => {
    let fetched = 0;
    const { provider } = reader({ "https://a.example/": () => (fetched++, answer("notes", 200, { "content-type": "text/plain" })) });
    const { web } = localThenExa(provider, () => exaReply("unused"));
    await web.call("web_fetch", { urls: ["https://a.example/"] }, signal, { cache: false });
    await web.call("web_fetch", { urls: ["https://a.example/"] }, signal);
    expect(fetched).toBe(2);
  });

  test("lets the least recently used page go when it is full, and keeps a partial page only for what it holds", () => {
    const page = (url: string, text: string, complete = true): WebPage => ({ url, address: url, title: "", text, complete });
    const cache = new PageCache(() => 0, 60_000, 100);
    cache.set(page("a", "x".repeat(20)));
    cache.set(page("b", "y".repeat(20)));
    expect(cache.get("a", 1)?.text).toHaveLength(20);
    cache.set(page("c", "z".repeat(20)));
    expect(cache.get("b", 1)).toBeUndefined();
    expect(cache.get("a", 1)).toBeDefined();
    expect(cache.size).toBeLessThanOrEqual(100);
    cache.set(page("d", "w".repeat(10), false));
    expect(cache.get("d", 10)).toBeDefined();
    expect(cache.get("d", 11)).toBeUndefined();
    cache.set(page("huge", "h".repeat(200)));
    expect(cache.get("huge", 1)).toBeUndefined();
  });
});

describe("Firecrawl", () => {
  test("the owner's own server may not hand over a page that redirected into the home network", async () => {
    const config = tempConfig();
    config.configure("firecrawl", { baseUrl: "http://127.0.0.1:3002" });
    config.setOrder(["firecrawl"]);
    const web = fakeWeb({
      config,
      isPublicHost: async (url) => url.hostname.endsWith("public.example"),
      fetch: fakeFetch(async (request) => {
        const { url } = await request.json() as { url: string };
        const landed = url.includes("sneaky") ? "http://192.168.1.1/admin" : url;
        return Response.json({ success: true, data: { markdown: "Router secrets", metadata: { title: "Page", sourceURL: url, url: landed, statusCode: 200 } } });
      }),
    });
    await expect(web.call("web_fetch", { urls: ["https://sneaky.public.example/"] }, signal))
      .rejects.toThrow("The page redirects to an address that is not on the public internet.");
    expect(await web.call("web_fetch", { urls: ["https://fine.public.example/"] }, signal)).toContain("Router secrets");
  });

  test("an account problem is reported, also when some pages were read", async () => {
    const config = tempConfig();
    config.configure("firecrawl", { apiKey: "fc-fixture" });
    config.setOrder(["firecrawl"]);
    const problems: string[] = [];
    const web = fakeWeb({
      config,
      onProblem: (message) => problems.push(message),
      fetch: fakeFetch(async (request) => {
        const { url } = await request.json() as { url: string };
        return url.includes("first")
          ? Response.json({ success: true, data: { markdown: "First page", metadata: { title: "First" } } })
          : Response.json({ success: false, error: "Payment required" }, { status: 402 });
      }),
    });
    const output = await web.call("web_fetch", { urls: ["https://first.example/", "https://second.example/"] }, signal);
    expect(output).toContain("First page");
    expect(output).toContain("Could not read https://second.example/: The Firecrawl account has no credits left.");
    expect(problems).toEqual(["The Firecrawl account has no credits left."]);
    expect(web.settings().providers.find((provider) => provider.id === "firecrawl")?.problem?.message).toBe("The Firecrawl account has no credits left.");
  });
});

test("a redd.it link gets the Reddit advice too", async () => {
  const web = fakeWeb({ fetch: fakeFetch(() => exaReply("Error fetching https://redd.it/abc: SOURCE_NOT_AVAILABLE")) });
  await expect(web.call("web_fetch", { urls: ["https://redd.it/abc"] }, signal)).rejects.toThrow('"site:reddit.com"');
});
