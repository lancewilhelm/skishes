import { expect, test } from "bun:test";
import { LocalProvider } from "../src/web/local.ts";
import type { BrowserPage } from "../src/web/page-browser-worker.ts";
import { pageText } from "../src/web/page-text.ts";
import type { PagesRead } from "../src/web/provider.ts";
import { fakeFetch } from "./fixtures/web-search.ts";

const signal = new AbortController().signal;
const story = "The jukebox plays a record when someone drops a coin. ".repeat(8);
const html = (body: string, title = "Jukeboxes") => `<!doctype html><html><head><title>${title}</title></head><body>${body}</body></html>`;
/** The pages' text as the tool shows it, without the window notes. */
const textOf = ({ pages }: PagesRead) => pages.map((page) => `${page.title ? `# ${page.title}\n` : ""}URL: ${page.address}\n\n${page.text}`).join("\n\n");
const answer = (body: string, status = 200, headers: Record<string, string> = { "content-type": "text/html" }) => new Response(body, { status, headers });

function reader(pages: Record<string, () => Response>, opened: Record<string, BrowserPage> | null = {}) {
  const asked: string[] = [];
  const inBrowser: string[] = [];
  const provider = new LocalProvider({
    searxng: () => "http://127.0.0.1:1",
    text: pageText,
    browser: () => opened && (async (urls) => {
      inBrowser.push(...urls);
      return urls.flatMap((url) => opened[url] ?? []);
    }),
    isPublicHost: async (url) => url.hostname.endsWith(".example"),
    get: async (url) => {
      asked.push(url.href);
      return pages[url.href]!();
    },
  });
  return { provider, asked, inBrowser };
}

test("a plain page is read without a browser, and its menus and pictures are left out", async () => {
  const { provider, inBrowser } = reader({
    "https://a.example/": () => answer(html(`<nav><a href="/x">Menu entry</a></nav><article><h1>Jukeboxes</h1><p>${story}</p><img src="/i.png" alt="Pic"></article><script>1</script>`)),
    "https://a.example/notes.txt": () => answer("plain notes", 200, { "content-type": "text/plain" }),
  });
  const read = await provider.read(["https://a.example/", "https://a.example/notes.txt"], 3_000, signal);
  const { unread } = read;
  const text = textOf(read);
  expect(unread).toEqual([]);
  expect(text).toContain("# Jukeboxes\nURL: https://a.example/\n\n");
  expect(text).toContain("drops a coin");
  expect(text).toContain("URL: https://a.example/notes.txt\n\nplain notes");
  expect(text).not.toMatch(/Menu entry|i\.png/);
  expect(inBrowser).toEqual([]);
});

test("a page that scripts write, or that refuses a program, opens in the browser", async () => {
  const pages = {
    "https://app.example/": () => answer(html(`<div id="root"></div><script src="/app.js"></script>`)),
    "https://shy.example/": () => answer("no", 403),
    "https://gone.example/": () => answer("no", 404),
  };
  const urls = Object.keys(pages);
  const { provider, inBrowser } = reader(pages, {
    "https://app.example/": { url: "https://app.example/", status: 200, html: html(`<article><p>${story}</p></article>`) },
    "https://shy.example/": { url: "https://shy.example/", status: 200, html: html(`<p>Please solve this puzzle.</p>`, "Prove your humanity") },
  });
  const read = await provider.read(urls, 3_000, signal);
  const { unread } = read;
  const text = textOf(read);
  expect(inBrowser).toEqual(["https://app.example/", "https://shy.example/"]);
  expect(text).toContain("drops a coin");
  expect(unread).toEqual([
    { url: "https://shy.example/", reason: "The site wants proof that a person is reading it." },
    { url: "https://gone.example/", reason: "The site answered with HTTP 404." },
  ]);
  const without = await reader(pages, null).provider.read(["https://shy.example/"], 3_000, signal);
  expect(without.unread[0]?.reason).toBe("The site answered with HTTP 403.");
});

test("a redirect cannot lead into the home network", async () => {
  const { provider, asked } = reader({
    "https://a.example/": () => answer("", 302, { location: "http://192.168.1.1/admin" }),
    "https://b.example/": () => answer("", 302, { location: "file:///etc/passwd" }),
  });
  const { pages, unread } = await provider.read(["https://a.example/", "https://b.example/"], 3_000, signal);
  expect(pages).toEqual([]);
  expect(unread.map((page) => page.reason)).toEqual([
    "Skishes reads only pages on the public internet.",
    "The page redirects too often, or to an address that Skishes does not open.",
  ]);
  expect(asked).toEqual(["https://a.example/", "https://b.example/"]);
});

test("a search keeps to the site that it names, and says when the engines block this computer", async () => {
  let reply: unknown = { results: [
    { title: "Elsewhere", url: "https://other.example/", content: "No." },
    { title: "Thread", url: "https://www.forum.example/r/music/1", content: "Yes." },
    { title: "Lookalike", url: "https://www.forum.example/r/musicals/1", content: "No." },
  ], unresponsive_engines: [] };
  const provider = new LocalProvider({
    searxng: () => "http://127.0.0.1:8080", text: pageText, browser: () => null,
    fetch: fakeFetch((request) => {
      expect(new URL(request.url).searchParams.get("format")).toBe("json");
      return Response.json(reply);
    }),
  });
  const search = async (query: string) => (await provider.search({ query, objective: "", results: 5 }, signal)).map((result) => result.text).join("\n\n");
  expect(await search("site:forum.example/r/music jukebox")).toBe("Title: Thread\nURL: https://www.forum.example/r/music/1\nYes.");
  expect((await search("jukebox")).match(/^URL: /gm)).toHaveLength(3);
  reply = { results: [], unresponsive_engines: [["bing", "CAPTCHA"]] };
  await expect(search("jukebox")).rejects.toThrow("blocking this computer");
  reply = { results: [], unresponsive_engines: [] };
  expect(await search("jukebox")).toBe("");
});
