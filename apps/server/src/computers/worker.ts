import { existsSync, mkdirSync, rmSync } from "node:fs";
import { startCommandRelay } from "../command-relay.ts";
import type { ComputerInput, ComputerInputResult, ComputerKey } from "@skishes/protocol";
import { cdp, waitFor } from "./cdp.ts";
import { readComputerAction, readComputerInput, readComputerTarget, type ComputerAction, type ComputerTarget } from "./actions.ts";

const CONTROL = "/run/skishes-computer";
const PROFILE = "/home/skishes/chromium";
const DISPLAY = ":99";
const PORT_FILE = `${PROFILE}/DevToolsActivePort`;
const PROXY_PORT = 3128;
const TEXT_LENGTH = 8_000;
const WIDTH = 1280;
const HEIGHT = 800;
/** The narrowest window that Chromium makes, which sites show in their layout for phones. */
const NARROW_WIDTH = 500;

const INTERACTIVE_ELEMENTS = String.raw`
  const controls = () => [...document.querySelectorAll('a[href], button, input:not([type=file]):not([type=password]), textarea, [role=button]')]
    .filter(element => element.getClientRects().length && !element.disabled && element.getBoundingClientRect().bottom > 0).slice(0, 60);
  const lastInspection = Symbol.for('skishes.computer.inspection');
  const label = (element) => (element.getAttribute('aria-label') || element.labels?.[0]?.innerText ||
    element.innerText || (['submit', 'button', 'reset'].includes(element.type) && element.value) || element.getAttribute('placeholder') || element.getAttribute('title') || element.name || '').trim().slice(0, 160);
  const link = (element) => element instanceof HTMLAnchorElement && /^https?:$/.test(element.protocol) ? element.href : null;
`;

/** The script for one action. A press or typing without `approved` changes nothing and names its target instead. */
function evaluateAction(action: Exclude<ComputerAction, { action: "open" }>, approved: ComputerTarget | null): string {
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
        const text = document.body?.innerText || '';
        const end = ${action.from + TEXT_LENGTH};
        return { url: location.href, title: document.title, text: text.slice(${action.from}, end), ...(text.length > end ? { moreTextFrom: end } : {}),
          elements: elements.map((element, index) => ({ element: index+1, tag: element.tagName, label: label(element) })) };
      })()`;
    case "scroll":
      return `(() => { scrollBy(0, ${action.direction === "up" ? "-" : ""}innerHeight * 0.8); return { changed: true }; })()`;
    case "click":
    case "fill": {
      const operation = action.action === "click"
        ? "element.click();"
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
        ${action.action === "click" ? "if (link(element)) return { link: link(element) };" : ""}
        element.scrollIntoView({block:'center'});
        const target = { site: location.host, label: label(element) };
        const approved = ${JSON.stringify(approved)};
        if (!approved) return { needsApproval: target };
        if (approved.site !== target.site || approved.label !== target.label) return {error: 'The page changed. Inspect it again.'};
        ${operation}
        return {changed: true};
      })()`;
    }
  }
}

async function navigate(endpoint: string, url: string, signal: AbortSignal): Promise<{ url: string }> {
  const result = await cdp(endpoint, "Page.navigate", { url }, signal);
  if (result.errorText) throw new Error(String(result.errorText));
  return { url };
}

async function runAction(endpoint: string, action: ComputerAction, approved: ComputerTarget | null, signal: AbortSignal): Promise<unknown> {
  if (action.action === "open") return navigate(endpoint, action.url, signal);
  const result = await cdp(endpoint, "Runtime.evaluate", {
    expression: evaluateAction(action, approved), returnByValue: true, awaitPromise: action.action === "inspect",
  }, signal);
  if (result.exceptionDetails) throw new Error("The page changed. Inspect it again.");
  const value = (result.result as { value?: Record<string, unknown> } | undefined)?.value;
  if (typeof value?.error === "string") throw new Error(value.error);
  // Opening the address, instead of clicking, keeps the page from running something else under the name of a link.
  if (typeof value?.link === "string") return navigate(endpoint, value.link, signal);
  return value ?? {};
}

const KEY_CODES: Record<Exclude<ComputerKey, "SelectAll">, number> = {
  Backspace: 8, Tab: 9, Enter: 13, PageUp: 33, PageDown: 34, End: 35, Home: 36, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Delete: 46,
};

async function runInput(endpoint: string, event: ComputerInput, signal: AbortSignal): Promise<void> {
  const send = (method: string, params: Record<string, unknown> = {}) => cdp(endpoint, method, params, signal);
  switch (event.type) {
    case "text":
      await send("Input.insertText", { text: event.text });
      return;
    case "key": {
      const all = event.key === "SelectAll";
      const key = all ? "a" : event.key;
      const keys = { key, code: all ? "KeyA" : key, windowsVirtualKeyCode: event.key === "SelectAll" ? 65 : KEY_CODES[event.key], modifiers: all ? 2 : event.shift ? 8 : 0 };
      await send("Input.dispatchKeyEvent", { type: "keyDown", ...keys, ...(key === "Enter" ? { text: "\r" } : {}), ...(all ? { commands: ["selectAll"] } : {}) });
      await send("Input.dispatchKeyEvent", { type: "keyUp", ...keys });
      return;
    }
    case "open":
      await navigate(endpoint, event.url, signal);
      return;
    case "back": {
      const { currentIndex, entries } = await send("Page.getNavigationHistory") as { currentIndex: number; entries: Array<{ id: number }> };
      if (currentIndex > 0) await send("Page.navigateToHistoryEntry", { entryId: entries[currentIndex - 1]!.id });
      // A window that a site opened has nothing to go back to, so Back closes it. The last window has to stay.
      else {
        const { targetInfos } = await send("Target.getTargets") as { targetInfos: Array<{ type: string }> };
        if (targetInfos.filter(({ type }) => type === "page").length > 1) await send("Page.close");
      }
      return;
    }
    case "shape": {
      const { windowId } = await send("Browser.getWindowForTarget");
      await send("Browser.setWindowBounds", { windowId, bounds: { width: event.narrow ? NARROW_WIDTH : WIDTH, height: HEIGHT } });
      return;
    }
    default: {
      // The picture includes the scroll bars, as the window's inner size does.
      const { result } = await send("Runtime.evaluate", { expression: "[innerWidth, innerHeight]", returnByValue: true }) as { result: { value: [number, number] } };
      const place = { x: event.x * result.value[0], y: event.y * result.value[1] };
      if (event.type === "wheel") await send("Input.dispatchMouseEvent", { type: "mouseWheel", ...place, deltaX: 0, deltaY: event.by });
      else {
        const type = { down: "mousePressed", move: "mouseMoved", up: "mouseReleased" }[event.type];
        await send("Input.dispatchMouseEvent", { type, ...place, button: "left", buttons: event.type === "up" ? 0 : 1, clickCount: event.type === "move" ? 0 : 1 });
      }
    }
  }
}

/** Where the page is, and whether its focused field takes a password, also inside a site's own components. */
const DESCRIBE_FOCUS = `(() => {
  let focused = document.activeElement;
  for (;;) {
    let inside = focused?.shadowRoot?.activeElement;
    try { inside ??= focused?.contentDocument?.activeElement; } catch {}
    if (!inside) break;
    focused = inside;
  }
  return { url: location.href, password: focused?.type === 'password' };
})()`;

async function describeFocus(endpoint: string, signal: AbortSignal): Promise<ComputerInputResult> {
  const { result } = await cdp(endpoint, "Runtime.evaluate", { expression: DESCRIBE_FOCUS, returnByValue: true }, signal) as { result?: { value?: ComputerInputResult } };
  return result?.value ?? { url: "", password: false };
}

export async function runComputerWorker(args: string[]): Promise<number> {
  const [xvfb, chromium] = args;
  if (!xvfb || !chromium) return 2;
  const relay = await startCommandRelay(`${CONTROL}/proxy.sock`, PROXY_PORT);
  mkdirSync(PROFILE, { recursive: true, mode: 0o700 });
  mkdirSync("/tmp/.X11-unix", { mode: 0o1777 });
  mkdirSync("/tmp/skishes-runtime", { mode: 0o700 });
  rmSync(PORT_FILE, { force: true });
  // GLX would load the graphics driver, and NVIDIA's crashes Xvfb when the sandbox hides its devices.
  const display = Bun.spawn([xvfb, DISPLAY, "-screen", "0", `${WIDTH}x${HEIGHT}x24`, "-nolisten", "tcp", "-extension", "GLX"], {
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
      `--window-size=${WIDTH},${HEIGHT}`, "--disable-quic", `--proxy-server=http://127.0.0.1:${PROXY_PORT}`,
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
    let inputs: Promise<unknown> = Promise.resolve();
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
              const { action, approved } = await req.json() as Record<string, unknown>;
              return Response.json(await runAction(await target(signal), readComputerAction(action), readComputerTarget(approved), signal));
            } finally {
              busy = false;
            }
          }
          if (req.method === "POST" && path === "/input") {
            const events = readComputerInput(await req.json());
            const turn = inputs.then(async () => {
              // Each event looks for the page again, because the one before it can open or close a window.
              for (const event of events) await runInput(await target(signal), event, signal);
              return describeFocus(await target(signal), signal);
            });
            inputs = turn.catch(() => {});
            return Response.json(await turn);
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
