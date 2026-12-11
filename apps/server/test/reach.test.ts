import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type App } from "../src/app.ts";
import { createTestApp } from "./fixtures/test-app.ts";
import {
  isLoopbackHost,
  normalizeHostEntry,
  resolveAllowedHosts,
  resolveHost,
  resolvePaths,
  resolvePublicUrl,
} from "../src/config.ts";
import { FakeHarness } from "../src/harness/fake.ts";

const tempDirs: string[] = [];
const apps: App[] = [];

function makeTempPaths() {
  const home = mkdtempSync(join(tmpdir(), "skishes-reach-"));
  tempDirs.push(home);
  return resolvePaths({ SKISHES_HOME: home });
}

function startReachApp(options: {
  paths?: ReturnType<typeof resolvePaths>;
  hostname?: string;
  publicUrl?: string | null;
  allowedHosts?: string[];
} = {}): App {
  const app = createTestApp({
    paths: options.paths ?? makeTempPaths(),
    hostname: options.hostname ?? "127.0.0.1",
    port: 0,
    publicUrl: options.publicUrl ?? null,
    allowedHosts: options.allowedHosts ?? [],
    harnesses: [new FakeHarness()],
    harnessOverride: "fake",
  });
  apps.push(app);
  return app;
}

afterEach(async () => {
  while (apps.length > 0) {
    await apps.pop()!.stop();
  }
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("Slice 6a: remote access configuration helpers", () => {
  test("normalizes hostnames, ports, URLs, and IPv6 addresses", () => {
    expect(normalizeHostEntry("Mac-Mini.Tail12345.ts.net")).toBe("mac-mini.tail12345.ts.net");
    expect(normalizeHostEntry("mac-mini.tail12345.ts.net:443")).toBe("mac-mini.tail12345.ts.net");
    expect(normalizeHostEntry("https://mac-mini.tail12345.ts.net/path")).toBe("mac-mini.tail12345.ts.net");
    expect(normalizeHostEntry("[::1]:4280")).toBe("[::1]");
    expect(normalizeHostEntry("::1")).toBe("[::1]");
    expect(normalizeHostEntry("   ")).toBeNull();
  });

  test("identifies loopback vs non-loopback hosts", () => {
    expect(isLoopbackHost("127.0.0.1")).toBe(true);
    expect(isLoopbackHost("127.0.1.1:4280")).toBe(true);
    expect(isLoopbackHost("localhost:4280")).toBe(true);
    expect(isLoopbackHost("[::1]:4280")).toBe(true);
    expect(isLoopbackHost("::1")).toBe(true);
    expect(isLoopbackHost("0.0.0.0")).toBe(false);
    expect(isLoopbackHost("192.168.1.50")).toBe(false);
    expect(isLoopbackHost("mac-mini.tail12345.ts.net")).toBe(false);
  });

  test("resolves SKISHES_HOST, SKISHES_PUBLIC_URL, and SKISHES_ALLOWED_HOSTS", () => {
    expect(resolveHost({})).toBe("127.0.0.1");
    expect(resolveHost({ SKISHES_HOST: " 0.0.0.0 " })).toBe("0.0.0.0");

    expect(resolvePublicUrl({})).toBeNull();
    expect(resolvePublicUrl({ SKISHES_PUBLIC_URL: "https://mac-mini.tail12345.ts.net/" })).toBe(
      "https://mac-mini.tail12345.ts.net",
    );
    expect(() => resolvePublicUrl({ SKISHES_PUBLIC_URL: "ftp://example.com" })).toThrow("http:// or https://");
    expect(() => resolvePublicUrl({ SKISHES_PUBLIC_URL: "not a url" })).toThrow("SKISHES_PUBLIC_URL");

    expect(
      resolveAllowedHosts({
        SKISHES_PUBLIC_URL: "https://mac-mini.tail12345.ts.net",
        SKISHES_ALLOWED_HOSTS: "skishes.home.arpa:443, mac-mini.tail12345.ts.net",
      }),
    ).toEqual(["skishes.home.arpa", "mac-mini.tail12345.ts.net"]);
  });
});

describe("Slice 6a: remote access hardening and proxy support", () => {
  test("refuses to bind a non-loopback address until the host owner sets a password", async () => {
    const paths = makeTempPaths();
    expect(() =>
      startReachApp({
        paths,
        hostname: "0.0.0.0",
        publicUrl: "https://mac-mini.tail12345.ts.net",
      }),
    ).toThrow("Refusing to listen on 0.0.0.0 without a password");

    // Set the owner's password locally first.
    const localApp = startReachApp({ paths, hostname: "127.0.0.1" });
    const setPw = await fetch(`${localApp.url.origin}/api/auth/me`, {
      method: "PATCH",
      headers: { "content-type": "application/json", "x-skishes-client": "test" },
      body: JSON.stringify({ newPassword: "owner-strong-password" }),
    });
    expect(setPw.status).toBe(200);
    await localApp.stop();
    apps.pop();

    // Now binding 0.0.0.0 succeeds cleanly.
    const remoteApp = startReachApp({
      paths,
      hostname: "0.0.0.0",
      publicUrl: "https://mac-mini.tail12345.ts.net",
    });
    expect(remoteApp.publicUrl).toBe("https://mac-mini.tail12345.ts.net");
  });

  test("blocks remote and proxied requests before a password is set, then allows HTTPS proxy auth after setup", async () => {
    const app = startReachApp({
      publicUrl: "https://mac-mini.tail12345.ts.net",
    });

    // Local loopback works so the owner can set a password.
    const localStatus = await fetch(`${app.url.origin}/api/auth/status`);
    expect(localStatus.status).toBe(200);

    // Remote Tailscale Serve request before password setup is rejected with 403.
    const remoteBeforePw = await fetch(`${app.url.origin}/api/auth/status`, {
      headers: {
        host: "mac-mini.tail12345.ts.net",
        "x-forwarded-proto": "https",
        "x-forwarded-for": "100.64.0.12",
      },
    });
    expect(remoteBeforePw.status).toBe(403);
    expect(((await remoteBeforePw.json()) as { error: string }).error).toContain("Set a password");

    // Even a proxied request keeping Host: 127.0.0.1 is rejected before password setup.
    const proxiedLoopbackBeforePw = await fetch(`${app.url.origin}/api/auth/status`, {
      headers: {
        "x-forwarded-proto": "https",
        "x-forwarded-host": "mac-mini.tail12345.ts.net",
        "x-forwarded-for": "100.64.0.12",
      },
    });
    expect(proxiedLoopbackBeforePw.status).toBe(403);

    // Owner sets password locally.
    const setPw = await fetch(`${app.url.origin}/api/auth/me`, {
      method: "PATCH",
      headers: { "content-type": "application/json", "x-skishes-client": "test" },
      body: JSON.stringify({ newPassword: "owner-strong-password" }),
    });
    expect(setPw.status).toBe(200);

    // Now remote requests reach the sign-in flow and require authentication.
    const remoteAuthStatus = await fetch(`${app.url.origin}/api/auth/status`, {
      headers: {
        host: "mac-mini.tail12345.ts.net",
        "x-forwarded-proto": "https",
        "x-forwarded-for": "100.64.0.12",
      },
    });
    expect(remoteAuthStatus.status).toBe(200);
    const statusBody = (await remoteAuthStatus.json()) as { authRequired: boolean; authenticated: boolean };
    expect(statusBody.authRequired).toBe(true);
    expect(statusBody.authenticated).toBe(false);

    // Unauthenticated API access over remote host gets 401.
    const unauthThreads = await fetch(`${app.url.origin}/api/threads`, {
      headers: {
        host: "mac-mini.tail12345.ts.net",
        "x-forwarded-proto": "https",
      },
    });
    expect(unauthThreads.status).toBe(401);

    // Login over HTTPS proxy issues a Secure HttpOnly cookie.
    const loginRes = await fetch(`${app.url.origin}/api/auth/login`, {
      method: "POST",
      headers: {
        host: "mac-mini.tail12345.ts.net",
        origin: "https://mac-mini.tail12345.ts.net",
        "x-forwarded-proto": "https",
        "content-type": "application/json",
        "x-skishes-client": "web",
      },
      body: JSON.stringify({ username: "owner", password: "owner-strong-password" }),
    });
    expect(loginRes.status).toBe(200);
    const setCookie = loginRes.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain("skishes_session=");
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("Secure");
    const cookiePair = setCookie.split(";")[0]!;

    // Authenticated request with that cookie succeeds.
    const authedThreads = await fetch(`${app.url.origin}/api/threads`, {
      headers: {
        host: "mac-mini.tail12345.ts.net",
        "x-forwarded-proto": "https",
        cookie: cookiePair,
      },
    });
    expect(authedThreads.status).toBe(200);

    // A browser that signed in before Staf became Skishes still sends the old cookie name.
    const legacyThreads = await fetch(`${app.url.origin}/api/threads`, {
      headers: {
        host: "mac-mini.tail12345.ts.net",
        "x-forwarded-proto": "https",
        cookie: cookiePair.replace(/^skishes_session=/, "staf_session="),
      },
    });
    expect(legacyThreads.status).toBe(200);

    // Creating an invite locally still uses SKISHES_PUBLIC_URL so the link works on another device.
    const createMember = await fetch(`${app.url.origin}/api/people`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-skishes-client": "web",
        cookie: cookiePair,
      },
      body: JSON.stringify({ name: "Alex", username: "alex" }),
    });
    expect(createMember.status).toBe(201);
    const created = (await createMember.json()) as { inviteUrl?: string };
    expect(created.inviteUrl).toStartWith("https://mac-mini.tail12345.ts.net/?invite=");
  });

  test("rejects unlisted Host, unlisted X-Forwarded-Host, and cross-site Origin headers", async () => {
    const app = startReachApp({
      publicUrl: "https://mac-mini.tail12345.ts.net",
    });

    // Enable password so requests pass the password guard and test host/origin checks.
    const setPw = await fetch(`${app.url.origin}/api/auth/me`, {
      method: "PATCH",
      headers: { "content-type": "application/json", "x-skishes-client": "test" },
      body: JSON.stringify({ newPassword: "owner-strong-password" }),
    });
    const cookiePair = (setPw.headers.get("set-cookie") ?? "").split(";")[0]!;

    const badHost = await fetch(`${app.url.origin}/api/auth/status`, {
      headers: { host: "evil.example.com" },
    });
    expect(badHost.status).toBe(403);

    const badForwardedHost = await fetch(`${app.url.origin}/api/auth/status`, {
      headers: { "x-forwarded-host": "evil.example.com" },
    });
    expect(badForwardedHost.status).toBe(403);

    const badOrigin = await fetch(`${app.url.origin}/api/threads`, {
      method: "POST",
      headers: {
        host: "mac-mini.tail12345.ts.net",
        origin: "https://evil.example.com",
        "x-forwarded-proto": "https",
        "x-skishes-client": "web",
        "content-type": "application/json",
        cookie: cookiePair,
      },
      body: JSON.stringify({}),
    });
    expect(badOrigin.status).toBe(403);
    expect(((await badOrigin.json()) as { error: string }).error).toContain("Cross-site");
  });
});

describe("Slice 6a: installable PWA endpoints", () => {
  test("serves manifest.webmanifest, sw.js, and bundled local icons", async () => {
    const app = startReachApp();

    const manifestRes = await fetch(`${app.url.origin}/manifest.webmanifest`);
    expect(manifestRes.status).toBe(200);
    expect(manifestRes.headers.get("content-type")).toContain("application/manifest+json");
    const manifest = (await manifestRes.json()) as {
      name: string;
      display: string;
      start_url: string;
      icons: Array<{ src: string; sizes: string; type: string; purpose?: string }>;
    };
    expect(manifest.name).toBe("Skishes");
    expect(manifest.display).toBe("standalone");
    expect(manifest.start_url).toBe("/");
    expect(manifest.icons.some((i) => i.sizes === "192x192" && i.type === "image/png")).toBe(true);
    expect(manifest.icons.some((i) => i.sizes === "512x512" && i.type === "image/png")).toBe(true);
    expect(manifest.icons.some((i) => i.purpose === "maskable")).toBe(true);

    const swRes = await fetch(`${app.url.origin}/sw.js`);
    expect(swRes.status).toBe(200);
    expect(swRes.headers.get("content-type")).toContain("javascript");
    expect(swRes.headers.get("service-worker-allowed")).toBe("/");
    expect(swRes.headers.get("cache-control")).toContain("no-cache");
    const swText = await swRes.text();
    expect(swText).toContain('url.pathname.startsWith("/api/")');

    const iconUrls = [
      ["/icons/icon.svg", "image/svg+xml"],
      ["/icons/icon-192.png", "image/png"],
      ["/icons/icon-512.png", "image/png"],
      ["/icons/icon-maskable-512.png", "image/png"],
      ["/icons/apple-touch-icon.png", "image/png"],
      ["/apple-touch-icon.png", "image/png"],
    ] as const;
    for (const [path, expectedType] of iconUrls) {
      const res = await fetch(`${app.url.origin}${path}`);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toContain(expectedType);
      const bytes = new Uint8Array(await res.arrayBuffer());
      expect(bytes.length).toBeGreaterThan(200);
      if (expectedType === "image/png") {
        // Verify PNG magic header.
        expect(Array.from(bytes.slice(0, 4))).toEqual([0x89, 0x50, 0x4e, 0x47]);
      }
    }
  });

  test("serves every bundled font, and index.html declares each one", async () => {
    const app = startReachApp();
    const web = join(import.meta.dir, "../../web");
    const html = readFileSync(join(web, "index.html"), "utf8");
    const paths = [...html.matchAll(/url\("(\/fonts\/[^"]+\.woff2)"\)/g)].map((match) => match[1]!);
    const files = readdirSync(join(web, "public/fonts")).filter((name) => name.endsWith(".woff2"));
    expect(paths.toSorted()).toEqual(files.map((name) => `/fonts/${name}`).toSorted());

    for (const path of paths) {
      const res = await fetch(`${app.url.origin}${path}`);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("font/woff2");
      const bytes = new Uint8Array(await res.arrayBuffer());
      expect(new TextDecoder().decode(bytes.slice(0, 4))).toBe("wOF2");
    }
  });
});
