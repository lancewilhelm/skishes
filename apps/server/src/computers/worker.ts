import { existsSync, mkdirSync, rmSync } from "node:fs";
import { startCommandRelay } from "../command-relay.ts";
import { readComputerAction, type ComputerAction } from "./actions.ts";

const CONTROL = "/run/skishes-computer";
const PROFILE = "/home/skishes/chromium";
const DISPLAY = ":99";
const PORT_FILE = `${PROFILE}/DevToolsActivePort`;
const PROXY_PORT = 3128;

async function waitFor(read: () => Promise<string>, exited: () => boolean): Promise<string> {
  const until = Date.now() + 12_000;
  while (!exited() && Date.now() < until) {
    const result = await read().catch(() => "");
    if (result) return result;
    await Bun.sleep(80);
  }
  throw new Error("The virtual display or Chromium could not start.");
}

/** Talks only to the Chromium CDP endpoint inside this computer's network namespace. */
async function cdp(
  endpoint: string, method: string, params: Record<string, unknown>, signal: AbortSignal,
): Promise<Record<string, unknown>> {
  signal.throwIfAborted();
  const ws = new WebSocket(endpoint);
  const lifetime = new AbortController();
  return await new Promise<Record<string, unknown>>((resolve, reject) => {
    const fail = () => reject(new Error("Chromium did not answer the computer action."));
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true, signal: lifetime.signal });
    ws.addEventListener("open", () => ws.send(JSON.stringify({ id: 1, method, params })), { once: true });
    ws.addEventListener("error", fail, { once: true });
    ws.addEventListener("close", fail, { once: true });
    ws.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data));
      if (message.id !== 1) return;
      if (message.error) reject(new Error(String(message.error.message ?? "Chromium could not perform the action.")));
      else resolve(message.result ?? {});
    });
  }).finally(() => { lifetime.abort(); ws.close(); });
}

const INTERACTIVE_ELEMENTS = String.raw`
  const controls = () => [...document.querySelectorAll('a[href], button, input:not([type=file]):not([type=password]), textarea, [role=button]')]
    .filter(element => element.getClientRects().length && !element.disabled).slice(0, 60);
  const lastInspection = Symbol.for('skishes.computer.inspection');
  const label = (element) => (element.getAttribute('aria-label') || element.labels?.[0]?.innerText ||
    element.innerText || element.getAttribute('placeholder') || element.getAttribute('title') || element.name || '').trim().slice(0, 160);
`;

function evaluateAction(action: Exclude<ComputerAction, { action: "open" }>): string {
  switch (action.action) {
    case "inspect":
      return `(async () => {
        ${INTERACTIVE_ELEMENTS}
        if (document.readyState === 'loading') {
          await Promise.race([new Promise(resolve => document.addEventListener('DOMContentLoaded', resolve, { once: true })),
            new Promise(resolve => setTimeout(resolve, 2000))]);
        }
        const elements = controls();
        globalThis[lastInspection] = elements;
        return { url: location.href, title: document.title, text: (document.body?.innerText || '').slice(0, 8000),
          elements: elements.map((element, index) => ({ element: index+1, tag: element.tagName, label: label(element) })) };
      })()`;
    case "scroll":
      return `(() => { scrollBy(0, ${action.direction === "up" ? "-" : ""}innerHeight * 0.8); return { changed: true }; })()`;
    case "click":
    case "fill": {
      const operation = action.action === "click"
        ? "element.scrollIntoView({block:'center'}); element.click();"
        : `if (!(element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) ||
              !['text','search','url','email','tel','number','textarea'].includes(element.type)) return {error: 'Choose a text field from inspect.'};
            element.focus();
            Object.getOwnPropertyDescriptor(element instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype,
              'value')?.set?.call(element, ${JSON.stringify(action.text)});
            element.dispatchEvent(new Event('input', { bubbles: true }));
            element.dispatchEvent(new Event('change', { bubbles: true }));`;
      return `(() => {
        ${INTERACTIVE_ELEMENTS}
        const element = globalThis[lastInspection]?.[${action.element - 1}];
        if (!element?.isConnected || element.disabled || !element.getClientRects().length) {
          return {error: 'Inspect the page again to find its current controls.'};
        }
        ${operation}
        return {changed: true};
      })()`;
    }
  }
}

async function runAction(endpoint: string, action: ComputerAction, signal: AbortSignal): Promise<unknown> {
  if (action.action === "open") {
    const result = await cdp(endpoint, "Page.navigate", { url: action.url }, signal);
    if (result.errorText) throw new Error(String(result.errorText));
    return { url: action.url };
  }
  const result = await cdp(endpoint, "Runtime.evaluate", {
    expression: evaluateAction(action), returnByValue: true, awaitPromise: action.action === "inspect",
  }, signal);
  if (result.exceptionDetails) throw new Error("The page changed. Inspect it again.");
  const value = (result.result as { value?: Record<string, unknown> } | undefined)?.value;
  if (typeof value?.error === "string") throw new Error(value.error);
  return value ?? {};
}

export async function runComputerWorker(args: string[]): Promise<number> {
  const [xvfb, chromium] = args;
  if (!xvfb || !chromium) return 2;
  const relay = await startCommandRelay(`${CONTROL}/proxy.sock`, PROXY_PORT);
  mkdirSync(PROFILE, { recursive: true, mode: 0o700 });
  mkdirSync("/tmp/.X11-unix", { mode: 0o1777 });
  mkdirSync("/tmp/skishes-runtime", { mode: 0o700 });
  rmSync(PORT_FILE, { force: true });
  const display = Bun.spawn([xvfb, DISPLAY, "-screen", "0", "1280x800x24", "-nolisten", "tcp"], {
    stdin: "ignore", stdout: "ignore", stderr: "inherit",
  });
  let browser: Bun.Subprocess | undefined;
  let server: Bun.Server<undefined> | undefined;
  try {
    await waitFor(async () => existsSync("/tmp/.X11-unix/X99") ? "ready" : "", () => display.exitCode !== null);
    browser = Bun.spawn([
      chromium, `--user-data-dir=${PROFILE}`, "--remote-debugging-port=0", "--disable-setuid-sandbox",
      "--no-first-run", "--no-default-browser-check", "--disable-background-networking",
      "--disable-sync", "--disable-extensions", "--disable-component-update", "--disable-dev-shm-usage", "--disable-gpu",
      "--window-size=1280,800", "--disable-quic", `--proxy-server=http://127.0.0.1:${PROXY_PORT}`,
      "--proxy-bypass-list=<-loopback>", "about:blank",
    ], {
      env: { ...process.env, DISPLAY, XDG_RUNTIME_DIR: "/tmp/skishes-runtime" },
      stdin: "ignore", stdout: "ignore", stderr: "inherit",
    });
    const portFile = await waitFor(() => Bun.file(PORT_FILE).text(), () => browser?.exitCode !== null);
    const port = Number(portFile.split("\n")[0]);
    if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error("Chromium did not provide its control port.");
    const target = async (signal: AbortSignal): Promise<string> => {
      const response = await fetch(`http://127.0.0.1:${port}/json/list`, { signal });
      const pages = await response.json();
      const page = Array.isArray(pages) && pages.find((entry) => entry?.type === "page" && /^[a-f0-9]+$/i.test(entry.id));
      if (!page) throw new Error("Chromium has no open page.");
      return `ws://127.0.0.1:${port}/devtools/page/${page.id}`;
    };

    let busy = false;
    server = Bun.serve({
      unix: `${CONTROL}/worker.sock`,
      async fetch(req) {
        const path = new URL(req.url).pathname;
        if (req.method === "GET" && path === "/ready") return new Response(null, { status: 204 });
        if (req.method === "POST" && path === "/stop") {
          browser?.kill("SIGTERM");
          return new Response(null, { status: 204 });
        }
        try {
          const signal = AbortSignal.any([req.signal, AbortSignal.timeout(8_000)]);
          if (req.method === "GET" && path === "/frame") {
            const endpoint = await target(signal);
            const { data } = await cdp(endpoint, "Page.captureScreenshot", {
              format: "jpeg", quality: 60, captureBeyondViewport: false,
            }, signal);
            if (typeof data !== "string") throw new Error("Chromium could not capture the screen.");
            return new Response(Buffer.from(data, "base64"), { headers: { "content-type": "image/jpeg" } });
          }
          if (req.method === "POST" && path === "/action") {
            if (busy) return Response.json({ error: "The computer is already performing an action." }, { status: 409 });
            busy = true;
            try {
              const action = readComputerAction(await req.json());
              return Response.json(await runAction(await target(signal), action, signal));
            } finally {
              busy = false;
            }
          }
          return new Response(null, { status: 404 });
        } catch (error) {
          return Response.json({ error: error instanceof Error ? error.message : "The computer action failed." }, { status: 502 });
        }
      },
    });
    await Promise.race([browser.exited, display.exited]);
    return 0;
  } finally {
    server?.stop(true);
    browser?.kill();
    display.kill();
    relay.close();
  }
}

if (import.meta.main) process.exit(await runComputerWorker(process.argv.slice(2)));
