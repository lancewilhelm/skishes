import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HTMLBundle } from "bun";
import { type App } from "../src/app.ts";
import { resolvePaths } from "../src/config.ts";
import { createTestApp } from "./fixtures/test-app.ts";

const apps: App[] = [];

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.stop()));
});

const page = `<!doctype html><html><head><script type="module" src="/chunk-abc123.js"></script></head></html>`;
const script = `console.log(${JSON.stringify("Skishes ".repeat(2000))});`;
const icon = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);

/** A bundle shaped like the one that `bun build --compile` embeds, with its files on disk. */
function builtBundle(): HTMLBundle {
  const dir = mkdtempSync(join(tmpdir(), "skishes-web-"));
  const file = (name: string, body: string | Uint8Array, loader: "html" | "js" | "file", type: string, etag: string) => {
    writeFileSync(join(dir, name), body);
    return { path: join(dir, name), loader, isEntry: loader !== "file", headers: { etag, "content-type": type } };
  };
  const files = [
    file("index-xyz789.html", page, "html", "text/html;charset=utf-8", "page-etag"),
    file("chunk-abc123.js", script, "js", "text/javascript;charset=utf-8", "script-etag"),
    file("icon-def456.png", icon, "file", "image/png", "icon-etag"),
  ];
  return { index: files[0]!.path, files };
}

function start() {
  const paths = resolvePaths({ SKISHES_HOME: mkdtempSync(join(tmpdir(), "skishes-app-")) });
  const app = createTestApp({ paths, hostname: "127.0.0.1", port: 0, harnessOverride: "fake", web: builtBundle() });
  apps.push(app);
  return app.url.href.replace(/\/$/, "");
}

const browser = { "accept-encoding": "gzip, deflate, br, zstd" };
const noEncoding = { "accept-encoding": "" };

describe("the built web app", () => {
  test("gzips a hashed script and lets the browser keep it for a year", async () => {
    const url = start();
    const res = await fetch(`${url}/chunk-abc123.js`, { headers: browser, decompress: false });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-encoding")).toBe("gzip");
    expect(res.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    expect(res.headers.get("vary")).toBe("accept-encoding");
    expect(res.headers.get("content-type")).toBe("text/javascript;charset=utf-8");
    const body = new Uint8Array(await res.arrayBuffer());
    expect(body.length).toBeLessThan(script.length / 10);
    expect(new TextDecoder().decode(Bun.gunzipSync(body))).toBe(script);
  });

  test("sends the script as is to a client that accepts no encoding", async () => {
    const url = start();
    for (const headers of [noEncoding, { "accept-encoding": "gzip;q=0, identity" }]) {
      const res = await fetch(`${url}/chunk-abc123.js`, { headers, decompress: false });
      expect(res.headers.get("content-encoding")).toBeNull();
      expect(res.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
      expect(await res.text()).toBe(script);
    }
  });

  test("leaves images uncompressed", async () => {
    const url = start();
    const res = await fetch(`${url}/icon-def456.png`, { headers: browser, decompress: false });
    expect(res.headers.get("content-encoding")).toBeNull();
    expect(res.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(icon);
  });

  test("makes the browser check the page on every load, so it picks up a new build", async () => {
    const url = start();
    for (const path of ["/", "/threads/some-thread"]) {
      const res = await fetch(`${url}${path}`, { headers: browser });
      expect(res.status).toBe(200);
      expect(res.headers.get("cache-control")).toBe("no-cache");
      expect(res.headers.get("etag")).toBe("page-etag");
      expect(await res.text()).toBe(page);
    }
    const plain = await fetch(url, { headers: noEncoding, decompress: false });
    expect(plain.headers.get("content-encoding")).toBeNull();
    expect(await plain.text()).toBe(page);
    const unchanged = await fetch(url, { headers: { ...browser, "if-none-match": "page-etag" } });
    expect(unchanged.status).toBe(304);
    expect(await unchanged.text()).toBe("");
  });

  test("leaves API responses alone", async () => {
    const url = start();
    const res = await fetch(`${url}/api/health`, { headers: browser, decompress: false });
    expect(res.headers.get("content-encoding")).toBeNull();
    expect(res.headers.get("cache-control")).toBeNull();
    expect(await res.json()).toHaveProperty("version");
  });
});
