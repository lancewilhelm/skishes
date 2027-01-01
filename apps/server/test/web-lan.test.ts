import { describe, expect, test } from "bun:test";
import { networkInterfaces } from "node:os";
import { LocalProvider } from "../src/web/local.ts";
import type { BrowserPage } from "../src/web/page-browser-worker.ts";
import { pageText } from "../src/web/page-text.ts";
import { fakeFetch, fakeWeb, tempConfig } from "./fixtures/web-search.ts";

const signal = new AbortController().signal;
const GRANT = "10.77.0.5:8123";
const DASHBOARD = `http://${GRANT}/`;
const REFUSED = "Skishes reads only pages on the public internet.";
const html = (body: string) => `<!doctype html><html><head><title>Home</title></head><body>${body}</body></html>`;
const page = (body: string) => () => new Response(html(body), { headers: { "content-type": "text/html" } });
const redirect = (location: string) => () => new Response("", { status: 302, headers: { location } });
const SHELL = `<div id="root"></div><script src="/app.js"></script>`;
const story = "The porch light is on and the door is locked. ".repeat(8);

/** Reads literal addresses with the real check, and `.example` names as public, without a network. */
function reader(pages: Record<string, () => Response>, text = pageText) {
  const asked: string[] = [];
  const opened: { urls: string[]; lan: readonly string[] }[] = [];
  const provider = new LocalProvider({
    searxng: () => "http://127.0.0.1:1",
    text,
    browser: () => async (urls, _signal, lan): Promise<BrowserPage[]> => {
      opened.push({ urls, lan });
      return urls.map((url) => ({ url, status: 200, html: html(`<p>${story}</p>`) }));
    },
    ...(Object.keys(pages).some((url) => url.includes(".example")) ? { isPublicHost: async (url: URL) => url.hostname.endsWith(".example") } : {}),
    get: async (url) => {
      asked.push(url.href);
      return pages[url.href]!();
    },
    sleep: async () => {},
  });
  return { provider, asked, opened };
}

async function reasons(provider: LocalProvider, urls: string[], lan?: string[]) {
  const { pages, unread } = await provider.read(urls, 3_000, signal, lan);
  expect(pages).toEqual([]);
  return unread.map(({ reason }) => reason);
}

describe("this computer's reader", () => {
  test("refuses private and Tailscale addresses without a grant", async () => {
    const { provider, asked } = reader({});
    const urls = [DASHBOARD, "http://192.168.77.1/", "http://172.20.77.1/", "http://100.64.7.7/", "http://[fd12:3456::7]/"];
    expect(await reasons(provider, urls)).toEqual(urls.map(() => REFUSED));
    expect(asked).toEqual([]);
  });

  test("reads exactly the granted address and port", async () => {
    const urls = [DASHBOARD, "http://100.64.7.7/", "https://10.77.0.6/", "http://[fd12:3456::7]:81/"];
    const { provider, asked } = reader(Object.fromEntries(urls.map((url) => [url, page("<p>Porch light: on</p>")])));
    const lan = [GRANT, "100.64.7.7:80", "10.77.0.6:443", "[fd12:3456::7]:81"];
    const { pages } = await provider.read(urls, 3_000, signal, lan);
    expect(pages.map(({ url, lan: local }) => [url, local])).toEqual(urls.map((url) => [url, true]));
    asked.length = 0;
    const others = ["http://10.77.0.5/", "https://10.77.0.5/", "http://10.77.0.5:8124/", "http://10.77.0.7:8123/", "https://100.64.7.7/", "http://10.77.0.6/"];
    expect(await reasons(provider, others, lan)).toEqual(others.map(() => REFUSED));
    expect(asked).toEqual([]);
  });

  test("refuses this computer's own and reserved addresses, also with a grant", async () => {
    const own = Object.values(networkInterfaces()).flatMap((entries) => entries ?? [])
      .filter(({ family }) => family === "IPv4").map(({ address }) => `${address}:4280`);
    const lan = [...new Set([...own, "127.0.0.1:4280", "127.9.9.9:80", "169.254.169.254:80", "[::1]:4280"])];
    const { provider, asked } = reader({});
    expect(await reasons(provider, lan.map((grant) => `http://${grant}/`), lan)).toEqual(lan.map(() => REFUSED));
    expect(asked).toEqual([]);
  });

  test("checks each redirect against the same grants", async () => {
    const { provider, asked } = reader({
      [DASHBOARD]: redirect("/home"),
      [`${DASHBOARD}home`]: page("<p>Porch light: on</p>"),
      [`${DASHBOARD}out`]: redirect("http://10.77.0.6:8123/"),
      [`${DASHBOARD}port`]: redirect("http://10.77.0.5:22/"),
      [`${DASHBOARD}self`]: redirect("http://127.0.0.1:4280/"),
    });
    const { pages, unread } = await provider.read([DASHBOARD, `${DASHBOARD}out`, `${DASHBOARD}port`, `${DASHBOARD}self`], 3_000, signal, [GRANT]);
    expect(pages.map(({ address }) => address)).toEqual([`${DASHBOARD}home`]);
    expect(unread.map(({ reason }) => reason)).toEqual([REFUSED, REFUSED, REFUSED]);
    expect(asked.every((url) => url.startsWith(DASHBOARD))).toBe(true);
  });

  test("gives the browser only the one grant that a requested address names", async () => {
    const other = "http://10.77.0.9/";
    const { provider, opened } = reader({
      [DASHBOARD]: page(SHELL),
      [`${DASHBOARD}lights`]: page(SHELL),
      [other]: page(SHELL),
      "https://app.example/": page(SHELL),
      // The real parser starts a process for each page, and this test reads eight.
    }, async (body) => ({ title: "Home", markdown: body.includes(story) ? story : "" }));
    const urls = [DASHBOARD, "https://app.example/", other, `${DASHBOARD}lights`];
    const { pages } = await provider.read(urls, 3_000, signal, [GRANT, "10.77.0.9:80", "10.77.0.10:80"]);
    expect(opened).toEqual([
      { urls: [DASHBOARD, `${DASHBOARD}lights`], lan: [GRANT] },
      { urls: ["https://app.example/"], lan: [] },
      { urls: [other], lan: ["10.77.0.9:80"] },
    ]);
    expect(pages.map(({ url, lan }) => [url, lan ?? false])).toEqual(urls.map((url) => [url, url !== "https://app.example/"]));
  });

  test("never opens a public address that led to a local page in the browser", async () => {
    const { provider, opened } = reader({
      [DASHBOARD]: page(SHELL),
      [`${DASHBOARD}busy`]: () => new Response("", { status: 403 }),
      "https://link.example/": redirect(DASHBOARD),
      "https://busy.example/": redirect(`${DASHBOARD}busy`),
    });
    expect(await reasons(provider, ["https://link.example/", "https://busy.example/"], [GRANT])).toEqual([
      "Skishes found no text on the page.",
      "The site answered with HTTP 403.",
    ]);
    expect(opened).toEqual([]);
  });
});

test("a host name never uses a grant, whatever address it has", async () => {
  const provider = new LocalProvider({ searxng: () => "", text: pageText, browser: () => null });
  expect(await reasons(provider, ["http://localhost:8123/"], ["127.0.0.1:8123", "[::1]:8123"])).toEqual([REFUSED]);
});

describe("web_fetch", () => {
  /** Sam has a grant and Alex has none. `order` holds the owner's providers. */
  function household(pages: Record<string, () => Response>, order: string[]) {
    const config = tempConfig();
    config.useLocal(true);
    config.setOrder(order);
    const exaAsked: string[] = [];
    const { provider, asked } = reader(pages);
    const web = fakeWeb({
      config,
      local: provider,
      lanForPerson: (personId) => personId === "sam" ? [GRANT] : [],
      fetch: fakeFetch(async (request) => {
        exaAsked.push(await request.text());
        return Response.json({}, { status: 500 });
      }),
    });
    const read = (url: string, personId?: string) => web.call("web_fetch", { urls: [url] }, signal, personId ? { personId } : {});
    return { read, asked, exaAsked };
  }

  test("never gives one person's local page to another", async () => {
    const { read, asked } = household({ [DASHBOARD]: page("<p>Porch light: on</p>") }, ["local"]);
    expect(await read(DASHBOARD, "sam")).toContain("Porch light: on");
    await expect(read(DASHBOARD, "alex")).rejects.toThrow(REFUSED);
    await expect(read(DASHBOARD)).rejects.toThrow(REFUSED);
    expect(await read(DASHBOARD, "sam")).toContain("Porch light: on");
    expect(asked).toEqual([DASHBOARD, DASHBOARD]);
  });

  test("keeps a public address that led to a local page out of the shared cache", async () => {
    const { read } = household({ [DASHBOARD]: page("<p>Porch light: on</p>"), "https://link.example/": redirect(DASHBOARD) }, ["local"]);
    expect(await read("https://link.example/", "sam")).toContain("Porch light: on");
    await expect(read("https://link.example/", "alex")).rejects.toThrow(REFUSED);
  });

  test("still shares public pages between people", async () => {
    const { read, asked } = household({ "https://a.example/": page("<p>Opening hours</p>") }, ["local"]);
    await read("https://a.example/", "sam");
    expect(await read("https://a.example/", "alex")).toContain("Opening hours");
    expect(asked).toEqual(["https://a.example/"]);
  });

  test("never sends a granted address to another service, whatever the order", async () => {
    for (const order of [["exa"], ["exa", "local"]]) {
      const { read, exaAsked } = household({ [DASHBOARD]: page("<p>Porch light: on</p>"), [`${DASHBOARD}gone`]: () => new Response("", { status: 404 }) }, order);
      expect(await read(DASHBOARD, "sam")).toContain("Porch light: on");
      await expect(read(`${DASHBOARD}gone`, "sam")).rejects.toThrow("HTTP 404");
      expect(exaAsked).toEqual([]);
    }
  });

  test("never sends an ungranted or revoked local address to another service", async () => {
    const urls = [
      DASHBOARD, "http://10.77.0.5:22/?token=1", "http://172.20.77.1/", "http://192.168.77.1/", "http://100.64.7.7/", "http://[fd12:3456::7]/",
      "http://127.0.0.1:4280/", "http://2130706433/", "http://[::1]/", "http://169.254.169.254/", "http://[fe80::1]/",
      "http://0.0.0.0/", "http://198.51.100.7/", "http://[::ffff:10.77.0.5]/",
    ];
    for (const order of [["exa"], ["exa", "local"], ["local", "exa"]]) {
      const { read, asked, exaAsked } = household({}, order);
      for (const url of urls) await expect(read(url, "alex")).rejects.toThrow(REFUSED);
      expect(asked).toEqual([]);
      expect(exaAsked).toEqual([]);
    }
  });

  test("still asks another service for a public IP address", async () => {
    const { read, exaAsked } = household({}, ["exa"]);
    await expect(read("http://1.1.1.1/", "sam")).rejects.toThrow();
    expect(exaAsked.join()).toContain("http://1.1.1.1/");
  });
});
