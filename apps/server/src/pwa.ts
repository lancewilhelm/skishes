import appleTouchIconPath from "../../web/public/icons/apple-touch-icon.png" with { type: "file" };
import icon192Path from "../../web/public/icons/icon-192.png" with { type: "file" };
import icon512Path from "../../web/public/icons/icon-512.png" with { type: "file" };
import iconMaskable512Path from "../../web/public/icons/icon-maskable-512.png" with { type: "file" };
import iconSvgPath from "../../web/public/icons/icon.svg" with { type: "file" };
import manifestPath from "../../web/public/manifest.webmanifest" with { type: "file" };

const OFFLINE_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <title>Staf is offline</title>
  <style>
    :root { color-scheme: light dark; }
    body {
      margin: 0;
      min-height: 100dvh;
      display: grid;
      place-items: center;
      padding: 24px;
      font-family: ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
      background: #f7f7f5;
      color: #1b1b1a;
    }
    @media (prefers-color-scheme: dark) {
      body { background: #151515; color: #ececea; }
      main { background: #1f1f1f; border-color: #2c2c2b; }
      p { color: #a3a39f; }
      button { background: #ececea; color: #151515; }
    }
    main {
      max-width: 380px;
      width: 100%;
      padding: 24px;
      border-radius: 18px;
      border: 1px solid #e2e2de;
      background: #ffffff;
    }
    h1 { margin: 0 0 8px; font-size: 18px; font-weight: 600; }
    p { margin: 0 0 18px; font-size: 14.5px; line-height: 1.5; color: #6d6d69; }
    button {
      border: 0;
      border-radius: 10px;
      padding: 10px 16px;
      font: inherit;
      font-size: 14px;
      font-weight: 500;
      cursor: pointer;
      background: #1b1b1a;
      color: #ffffff;
    }
  </style>
</head>
<body>
  <main>
    <h1>Cannot reach Staf</h1>
    <p>Check your connection or Tailscale, or wait a moment if Staf is restarting.</p>
    <button type="button" onclick="location.reload()">Try again</button>
  </main>
</body>
</html>`;

const SERVICE_WORKER_JS = `// Staf service worker: handles PWA installability, clean offline navigation fallback,
// and self-hosted Web Push notifications. Never caches /api/ responses.
const OFFLINE_HTML = ${JSON.stringify(OFFLINE_HTML)};

self.addEventListener("install", (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "SKIP_WAITING") {
    self.skipWaiting();
  }
});

self.addEventListener("push", (event) => {
  let payload = { title: "Staf", body: "You have a new update.", url: "/" };
  if (event.data) {
    try {
      const parsed = event.data.json();
      if (parsed && typeof parsed === "object") {
        payload = {
          title: typeof parsed.title === "string" && parsed.title ? parsed.title : "Staf",
          body: typeof parsed.body === "string" ? parsed.body : "",
          url: typeof parsed.url === "string" && parsed.url.startsWith("/") ? parsed.url : "/",
          threadId: typeof parsed.threadId === "string" ? parsed.threadId : undefined,
          tag: typeof parsed.tag === "string" ? parsed.tag : undefined,
        };
      }
    } catch {
      const text = event.data.text();
      if (text) payload.body = text;
    }
  }

  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clientList) => {
      if (payload.threadId) {
        const expectedPath = "/t/" + encodeURIComponent(payload.threadId);
        const alreadyViewing = clientList.some((client) => {
          try {
            return client.focused && new URL(client.url).pathname === expectedPath;
          } catch {
            return false;
          }
        });
        if (alreadyViewing) return;
      }
      return self.registration.showNotification(payload.title, {
        body: payload.body,
        icon: "/icons/icon-192.png",
        badge: "/icons/icon-192.png",
        tag: payload.tag,
        data: { url: payload.url, threadId: payload.threadId },
      });
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const data = (event.notification && event.notification.data) || {};
  const targetUrl = typeof data.url === "string" && data.url.startsWith("/") ? data.url : "/";
  const threadId = typeof data.threadId === "string" ? data.threadId : null;

  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        try {
          if (new URL(client.url).origin === self.location.origin) {
            return client.focus().then(() => {
              if (threadId) {
                client.postMessage({ type: "open-thread", threadId });
              } else if (new URL(client.url).pathname !== targetUrl && typeof client.navigate === "function") {
                return client.navigate(targetUrl);
              }
            });
          }
        } catch {
          // Ignore malformed client URLs.
        }
      }
      return self.clients.openWindow(targetUrl);
    }),
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/api/")) return;
  if (req.mode !== "navigate") return;

  event.respondWith(
    fetch(req).catch(
      () =>
        new Response(OFFLINE_HTML, {
          status: 503,
          headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
        }),
    ),
  );
});
`;

function iconResponse(filePath: string, contentType: string): Response {
  return new Response(Bun.file(filePath), {
    headers: {
      "content-type": contentType,
      "cache-control": "public, max-age=86400",
    },
  });
}

/** Root routes that make Staf an installable PWA in both dev mode and the compiled binary. */
export function pwaRoutes(): Record<string, { GET: () => Response }> {
  return {
    "/manifest.webmanifest": {
      GET: () =>
        new Response(Bun.file(manifestPath), {
          headers: {
            "content-type": "application/manifest+json; charset=utf-8",
            "cache-control": "no-cache",
          },
        }),
    },
    "/sw.js": {
      GET: () =>
        new Response(SERVICE_WORKER_JS, {
          headers: {
            "content-type": "application/javascript; charset=utf-8",
            "cache-control": "no-cache",
            "service-worker-allowed": "/",
          },
        }),
    },
    "/icons/icon.svg": {
      GET: () => iconResponse(iconSvgPath, "image/svg+xml; charset=utf-8"),
    },
    "/icons/icon-192.png": {
      GET: () => iconResponse(icon192Path, "image/png"),
    },
    "/icons/icon-512.png": {
      GET: () => iconResponse(icon512Path, "image/png"),
    },
    "/icons/icon-maskable-512.png": {
      GET: () => iconResponse(iconMaskable512Path, "image/png"),
    },
    "/icons/apple-touch-icon.png": {
      GET: () => iconResponse(appleTouchIconPath, "image/png"),
    },
    "/apple-touch-icon.png": {
      GET: () => iconResponse(appleTouchIconPath, "image/png"),
    },
  };
}
