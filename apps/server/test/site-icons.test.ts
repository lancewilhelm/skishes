import { describe, expect, test } from "bun:test";
import { readdirSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { SiteIcons, type SiteIconFetch } from "../src/site-icons.ts";
import { testHosts } from "./fixtures/test-app.ts";

const { start, tempHome } = testHosts();
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);

/** Serves responses by URL, and records each request. */
function site(pages: Record<string, () => Response>) {
  const asked: string[] = [];
  const fetchIcon: SiteIconFetch = async (url) => {
    asked.push(url.href);
    const page = pages[url.href];
    if (!page) throw new Error("unreachable");
    return page();
  };
  return { asked, fetchIcon };
}
const image = (bytes: Uint8Array<ArrayBuffer> = PNG) => () => new Response(bytes);
const redirect = (location: string) => () => new Response(null, { status: 302, headers: { location } });

describe("site icons", () => {
  test("asks a site once, however many readers want its icon, and keeps the copy across restarts", async () => {
    const home = tempHome();
    const { asked, fetchIcon } = site({ "https://example.com/favicon.ico": redirect("https://www.example.com/icon.png"), "https://www.example.com/icon.png": image() });
    const icons = new SiteIcons(home, fetchIcon);
    const [a, b] = await Promise.all([icons.get("example.com"), icons.get("example.com")]);
    expect(a).toEqual({ bytes: PNG, type: "image/png" });
    expect(b).toEqual(a);
    expect((await new SiteIcons(home, fetchIcon).get("example.com"))?.type).toBe("image/png");
    expect(asked).toEqual(["https://example.com/favicon.ico", "https://www.example.com/icon.png"]);
  });

  test("remembers a site with no usable icon, and keeps an old icon when the site stops answering", async () => {
    const home = tempHome();
    const page = new TextEncoder().encode("<html><script>1</script></html>");
    const pages: Record<string, () => Response> = {
      "https://html.com/favicon.ico": image(page),
      "https://big.com/favicon.ico": image(new Uint8Array([...PNG, ...new Uint8Array(300 * 1024)])),
      "https://plain.com/favicon.ico": redirect("http://plain.com/favicon.png"),
      "https://loop.com/favicon.ico": redirect("https://loop.com/favicon.ico"),
      "https://old.com/favicon.ico": image(),
    };
    const { asked, fetchIcon } = site(pages);
    const icons = new SiteIcons(home, fetchIcon);
    for (const domain of ["html.com", "big.com", "plain.com", "loop.com", "gone.com"]) expect(await icons.get(domain)).toBeNull();
    const count = asked.length;
    expect(await icons.get("gone.com")).toBeNull();
    expect(asked).toHaveLength(count);
    expect(asked).not.toContain("http://plain.com/favicon.png");

    await icons.get("old.com");
    delete pages["https://old.com/favicon.ico"];
    utimesSync(join(home, "old.com"), 0, 0);
    expect((await icons.get("old.com"))?.type).toBe("image/png");
    expect(asked.filter((url) => url.includes("old.com"))).toHaveLength(2);
  });

  test("never asks for a name that is not a registered domain", async () => {
    const home = tempHome();
    const { asked, fetchIcon } = site({});
    const icons = new SiteIcons(home, fetchIcon);
    for (const name of ["secret.example.com", "..", "../x", "127.0.0.1", "localhost", ".example.com"]) expect(await icons.get(name)).toBeNull();
    expect(asked).toEqual([]);
    expect(readdirSync(home)).toEqual([]);
  });

  test("icons are on by default, and the host contacts no site for a person who turned them off", async () => {
    const { asked, fetchIcon } = site({ "https://example.com/favicon.ico": image() });
    const { client, url } = start({ siteIconFetch: fetchIcon });
    const get = (domain: string) => fetch(`${url}/api/site-icons/${domain}`);
    expect((await client.getPreferences()).siteIcons).toBe(true);
    expect((await client.updatePreferences({ siteIcons: false })).siteIcons).toBe(false);
    expect((await get("example.com")).status).toBe(404);
    expect(asked).toEqual([]);

    expect((await client.updatePreferences({ siteIcons: true })).siteIcons).toBe(true);
    const icon = await get("example.com");
    expect(icon.headers.get("content-type")).toBe("image/png");
    expect(icon.headers.get("x-content-type-options")).toBe("nosniff");
    // A site without an icon gets a plain globe, so that links stay aligned.
    expect((await get("gone.com")).headers.get("content-type")).toBe("image/svg+xml");
    await expect(client.updatePreferences({ siteIcons: "yes" as never })).rejects.toMatchObject({ status: 400 });
  });
});
