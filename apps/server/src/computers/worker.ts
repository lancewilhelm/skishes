import { existsSync, mkdirSync, rmSync } from "node:fs";
import { startCommandRelay } from "../command-relay.ts";
import type { ComputerInput, ComputerInputResult } from "@skishes/protocol";
import { cdp, waitFor } from "./cdp.ts";
import { hostGone, MAC_CHROMIUM_FLAGS, readMacArgs, waitForDevtools } from "./mac-worker.ts";
import { readComputerAction, readComputerInput, readComputerTarget, type AgentKey, type ComputerAction, type ComputerTarget } from "./actions.ts";

const CONTROL = "/run/skishes-computer";
const HOME = "/home/skishes";
const DISPLAY = ":99";
const PROXY_PORT = 3128;
const TEXT_LENGTH = 8_000;
const CONTROLS_LENGTH = 60;
/** The most options that inspect lists for one select element. Fill accepts the others too. */
const MAX_OPTIONS = 50;
/** How many pages inside pages inspect enters, and how many levels deep. */
const MAX_DOCUMENTS = 30;
const MAX_FRAME_DEPTH = 3;
/** The most frames that inspect lists because it cannot read them. */
const MAX_FRAMES = 10;
/** The JPEG qualities that a screenshot tries, until the picture is small enough. */
const SCREENSHOT_QUALITIES = [75, 40];
const MAX_SCREENSHOT_BYTES = 1024 * 1024;
const WIDTH = 1280;
const HEIGHT = 800;
/** The narrowest window that Chromium makes, which sites show in their layout for phones. */
const NARROW_WIDTH = 500;

const INTERACTIVE_ELEMENTS = String.raw`
  // The page and the pages inside it that it may read, each with its distance from the top of the window.
  const documents = (blocked = []) => {
    const found = [{ doc: document, top: 0, depth: 0 }];
    for (let index = 0; index < found.length; index++) {
      const { doc, top, depth } = found[index];
      for (const frame of doc.querySelectorAll('iframe, frame')) {
        const box = frame.getBoundingClientRect();
        // A frame that nobody can see is often a tracker.
        if (!frame.getClientRects().length || frame.clientWidth < 2 || frame.clientHeight < 2) continue;
        let inner = null;
        try { inner = frame.contentDocument; } catch {}
        if (inner && depth < ${MAX_FRAME_DEPTH} && found.length < ${MAX_DOCUMENTS}) found.push({ doc: inner, top: top + box.top + frame.clientTop, depth: depth + 1 });
        else blocked.push({ src: String(frame.src || '').slice(0, 500), title: (frame.title || frame.name || '').trim().slice(0, 160) });
      }
    }
    return found;
  };
  const controls = (pages) => pages.flatMap(({ doc, top }) =>
    [...doc.querySelectorAll('a[href], button, input:not([type=file]):not([type=password]), textarea, select, [role=button]')]
      .filter(element => element.getClientRects().length && !element.disabled && top + element.getBoundingClientRect().bottom > 0));
  // Each page inside the page has its own classes, such as HTMLInputElement. A page that is gone has no window.
  const viewOf = (element) => element.ownerDocument.defaultView;
  const siteOf = (element) => viewOf(element)?.location.host || location.host;
  const lastInspection = Symbol.for('skishes.computer.inspection');
  // The text of a select element, and of a label around it, would include every option.
  const words = (element) => element.tagName !== 'SELECT' ? element.labels?.[0]?.innerText || element.innerText
    : [...element.labels?.[0]?.childNodes ?? []].filter(node => !node.contains(element)).map(node => node.textContent).join(' ').replace(/\s+/g, ' ').trim();
  const label = (element) => (element.getAttribute('aria-label') || words(element) || (['submit', 'button', 'reset'].includes(element.type) && element.value) || element.getAttribute('placeholder') || element.getAttribute('title') || element.name || '').trim().slice(0, 160);
  const optionLabel = (option) => (option.label || option.value).trim().slice(0, 160);
  const choices = (element) => {
    if (element.tagName !== 'SELECT') return {};
    const options = [...element.options].filter(option => !option.matches(':disabled'));
    return { value: [...element.selectedOptions].map(optionLabel).join(', '), options: options.slice(0, ${MAX_OPTIONS}).map(optionLabel),
      ...(options.length > ${MAX_OPTIONS} ? { totalOptions: options.length } : {}) };
  };
  const link = (element) => element instanceof viewOf(element).HTMLAnchorElement && /^https?:$/.test(element.protocol) ? element.href : null;
`;

/** Finds the element that has the focus, also inside a site's own components. */
const FIND_FOCUS = `
  let focused = document.activeElement;
  for (;;) {
    let inside = focused?.shadowRoot?.activeElement;
    try { inside ??= focused?.contentDocument?.activeElement; } catch {}
    if (!inside) break;
    focused = inside;
  }
`;

/** Stops a script that has no approval yet, or whose approval was for something else. The script sets `target`. */
const checkApproval = (approved: ComputerTarget | null) => `
  const approved = ${JSON.stringify(approved)};
  if (!approved) return { needsApproval: target };
  if (approved.site !== target.site || approved.label !== target.label) return {error: 'The page changed. Inspect it again.'};
`;

/** The script for one action. A press or typing without `approved` changes nothing and names its target instead. */
function evaluateAction(action: Exclude<ComputerAction, { action: "open" | "tabs" | "select_tab" | "screenshot" | "downloads" | "save_download" }>, approved: ComputerTarget | null): string {
  switch (action.action) {
    case "inspect":
      return `(async () => {
        ${INTERACTIVE_ELEMENTS}
        if (document.readyState === 'loading') {
          await Promise.race([new Promise(resolve => document.addEventListener('DOMContentLoaded', resolve, { once: true })),
            new Promise(resolve => setTimeout(resolve, 2000))]);
        }
        const blocked = [];
        const pages = documents(blocked);
        const all = controls(pages);
        const from = ${action.controlsFrom};
        const elements = all.slice(from, from + ${CONTROLS_LENGTH});
        // A number keeps the element that it was last shown for, so reading on does not change the earlier ones.
        const shown = from > 0 && globalThis[lastInspection] || new Map();
        elements.forEach((element, index) => shown.set(from + index + 1, element));
        globalThis[lastInspection] = shown;
        const text = pages.map(({ doc }) => doc.body?.innerText || '').filter(part => part.trim()).join('\\n\\n');
        const end = ${action.from + TEXT_LENGTH};
        return { url: location.href, title: document.title, text: text.slice(${action.from}, end), ...(text.length > end ? { moreTextFrom: end } : {}),
          elements: elements.map((element, index) => ({ element: from + index + 1, tag: element.tagName, label: label(element), ...choices(element) })),
          ...(blocked.length ? { frames: blocked.slice(0, ${MAX_FRAMES}) } : {}),
          ...(all.length > ${CONTROLS_LENGTH} ? { totalElements: all.length } : {}),
          ...(all.length > from + ${CONTROLS_LENGTH} ? { moreElementsFrom: from + ${CONTROLS_LENGTH} } : {}) };
      })()`;
    case "scroll":
      return `(() => { scrollBy(0, ${action.direction === "up" ? "-" : ""}innerHeight * 0.8); return { changed: true }; })()`;
    case "key":
      return `(() => {
        ${INTERACTIVE_ELEMENTS}
        ${FIND_FOCUS}
        if (['IFRAME', 'FRAME', 'OBJECT', 'EMBED'].includes(focused?.tagName)) {
          return {error: 'Another page inside this one has the focus. Click or fill a control from inspect first.'};
        }
        if (['password', 'file'].includes(focused?.type)) {
          return {error: 'A password or file field has the focus. Click or fill a control from inspect first.'};
        }
        const onPage = !focused || ['BODY', 'HTML'].includes(focused.tagName);
        const target = { site: focused ? siteOf(focused) : location.host, label: onPage ? 'The page' : label(focused) || focused.tagName.toLowerCase() };
        ${checkApproval(approved)}
        return {press: true};
      })()`;
    case "click":
    case "fill": {
      const prepare = action.action === "click"
        ? `if (link(element)) return { link: link(element) };
           if (element.tagName === 'SELECT') return {error: 'Choose an option with fill.'};`
        : `const wanted = ${JSON.stringify(action.text)};
           let option;
           if (element.tagName === 'SELECT') {
             const options = [...element.options].filter(option => !option.matches(':disabled'));
             const same = (option) => optionLabel(option).toLowerCase() === wanted.trim().toLowerCase();
             option = options.find(option => optionLabel(option) === wanted.trim()) ?? options.find(option => option.value === wanted) ?? options.find(same);
             if (!option) return {error: 'This control has no such option. Use one from inspect.'};
           } else if (!(element instanceof view.HTMLInputElement || element instanceof view.HTMLTextAreaElement) ||
              !['text','search','url','email','tel','number','textarea'].includes(element.type)) return {error: 'Choose a text field or a select from inspect.'};`;
      const operation = action.action === "click"
        // A real press moves the focus too, which a key after it needs.
        ? "element.focus(); element.click();"
        : `element.focus();
            if (option) element.selectedIndex = option.index;
            else Object.getOwnPropertyDescriptor(element instanceof view.HTMLInputElement ? view.HTMLInputElement.prototype : view.HTMLTextAreaElement.prototype,
              'value')?.set?.call(element, wanted);
            element.dispatchEvent(new view.Event('input', { bubbles: true }));
            element.dispatchEvent(new view.Event('change', { bubbles: true }));`;
      // The person approves the option by the label that the page shows, whichever way the agent named it.
      const name = action.action === "fill" ? "option ? label(element) + ' → ' + optionLabel(option) : label(element)" : "label(element)";
      return `(() => {
        ${INTERACTIVE_ELEMENTS}
        const element = globalThis[lastInspection]?.get(${action.element});
        const view = element && viewOf(element);
        if (!view || !element.isConnected || element.disabled || !element.getClientRects().length) {
          return {error: 'Inspect the page again to find its current controls.'};
        }
        ${prepare}
        element.scrollIntoView({block:'center'});
        const target = { site: siteOf(element), label: ${name} };
        ${checkApproval(approved)}
        ${operation}
        return {changed: true};
      })()`;
    }
  }
}

interface PageTarget {
  id: string;
  title: string;
  url: string;
}

/** The browser's tabs and windows, and the one that actions, input, and pictures use. */
export class BrowserTabs {
  /** The tabs as the agent last saw them, because Chromium changes their order when one comes to the front. */
  private listed: string[] = [];
  /** The tab that the agent chose, and the tabs that were open then. */
  private chosen: { id: string; open: Set<string> } | null = null;

  constructor(private readonly port: number) {}

  private async pages(signal: AbortSignal): Promise<PageTarget[]> {
    const response = await fetch(`http://127.0.0.1:${this.port}/json/list`, { signal });
    const entries = await response.json() as Array<PageTarget & { type: string }>;
    const pages = Array.isArray(entries) ? entries.filter((entry) => entry?.type === "page" && /^[a-f0-9]+$/i.test(entry.id)) : [];
    if (!pages.length) throw new Error("Chromium has no open page.");
    return pages;
  }

  /** The chosen tab, until it closes or a site opens a new one. Otherwise the one that Chromium lists first, the latest. */
  private active(pages: PageTarget[]): PageTarget {
    const { chosen } = this;
    const page = chosen && pages.every(({ id }) => chosen.open.has(id)) ? pages.find(({ id }) => id === chosen.id) : undefined;
    if (!page) this.chosen = null;
    return page ?? pages[0]!;
  }

  private endpointOf(id: string): string {
    return `ws://127.0.0.1:${this.port}/devtools/page/${id}`;
  }

  async endpoint(signal: AbortSignal): Promise<string> {
    return this.endpointOf(this.active(await this.pages(signal)).id);
  }

  async list(signal: AbortSignal) {
    const pages = await this.pages(signal);
    const active = this.active(pages);
    this.listed = pages.map(({ id }) => id);
    return { tabs: pages.map(({ id, title, url }, index) => ({ tab: index + 1, title, url, active: id === active.id })) };
  }

  async select(tab: number, signal: AbortSignal) {
    const pages = await this.pages(signal);
    const page = pages.find(({ id }) => id === this.listed[tab - 1]);
    if (!page) throw new Error("List the tabs again to find the open ones.");
    await cdp(this.endpointOf(page.id), "Page.bringToFront", {}, signal);
    this.chosen = { id: page.id, open: new Set(pages.map(({ id }) => id)) };
    return { tab, title: page.title, url: page.url };
  }
}

async function navigate(endpoint: string, url: string, signal: AbortSignal): Promise<{ url: string; download?: string }> {
  const result = await cdp(endpoint, "Page.navigate", { url }, signal);
  // Chromium reports a file that it downloads as a page that it did not open.
  if (result.isDownload === true) return { url, download: "This address is a file, so the page did not change. Use downloads to find the file." };
  if (result.errorText) throw new Error(String(result.errorText));
  return { url };
}

/** A picture of what the window shows, as base64, with its size in CSS pixels. */
async function screenshot(endpoint: string, signal: AbortSignal) {
  const { result } = await cdp(endpoint, "Runtime.evaluate", {
    expression: "({ url: location.href, title: document.title, width: innerWidth, height: innerHeight })", returnByValue: true,
  }, signal) as { result?: { value?: Record<string, unknown> } };
  for (const quality of SCREENSHOT_QUALITIES) {
    const { data } = await cdp(endpoint, "Page.captureScreenshot", { format: "jpeg", quality, captureBeyondViewport: false }, signal);
    if (typeof data !== "string" || !data) throw new Error("Chromium could not capture the screen.");
    if (Buffer.byteLength(data, "base64") <= MAX_SCREENSHOT_BYTES) return { ...result?.value, image: { mimeType: "image/jpeg", data } };
  }
  throw new Error("The picture of this page is too large. Use inspect instead.");
}

/**
 * Puts the browser's downloads in `folder`. Chromium forgets the folder when the connection that
 * chose it closes, so this one stays open as long as the browser.
 */
export async function keepDownloads(port: number, folder: string): Promise<WebSocket> {
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const signal = AbortSignal.timeout(5_000);
  const { webSocketDebuggerUrl } = await (await fetch(`http://127.0.0.1:${port}/json/version`, { signal })).json() as { webSocketDebuggerUrl: string };
  const ws = new WebSocket(webSocketDebuggerUrl);
  try {
    await new Promise<void>((resolve, reject) => {
      const fail = () => reject(new Error("Chromium did not accept the downloads folder."));
      signal.addEventListener("abort", fail, { once: true });
      ws.addEventListener("error", fail, { once: true });
      ws.addEventListener("close", fail, { once: true });
      ws.addEventListener("open", () => ws.send(JSON.stringify({ id: 1, method: "Browser.setDownloadBehavior", params: { behavior: "allow", downloadPath: folder } })), { once: true });
      ws.addEventListener("message", (event) => {
        const message = JSON.parse(String(event.data));
        if (message.id === 1) message.error ? fail() : resolve();
      });
    });
    return ws;
  } catch (error) {
    ws.close();
    throw error;
  }
}

export async function runAction(tabs: BrowserTabs, action: ComputerAction, approved: ComputerTarget | null, signal: AbortSignal): Promise<unknown> {
  if (action.action === "tabs") return tabs.list(signal);
  if (action.action === "select_tab") return tabs.select(action.tab, signal);
  // The host reads the downloads folder itself, so these never need the browser.
  if (action.action === "downloads" || action.action === "save_download") throw new Error("The host handles downloads.");
  const endpoint = await tabs.endpoint(signal);
  if (action.action === "screenshot") return screenshot(endpoint, signal);
  if (action.action === "open") return navigate(endpoint, action.url, signal);
  const result = await cdp(endpoint, "Runtime.evaluate", {
    expression: evaluateAction(action, approved), returnByValue: true, awaitPromise: action.action === "inspect",
  }, signal);
  if (result.exceptionDetails) throw new Error("The page changed. Inspect it again.");
  const value = (result.result as { value?: Record<string, unknown> } | undefined)?.value;
  if (typeof value?.error === "string") throw new Error(value.error);
  // Opening the address, instead of clicking, keeps the page from running something else under the name of a link.
  if (typeof value?.link === "string") return navigate(endpoint, value.link, signal);
  if (action.action === "key" && value?.press === true) {
    await pressKey(endpoint, action.key, action.shift, signal);
    return { changed: true };
  }
  return value ?? {};
}

const KEY_CODES: Record<Exclude<AgentKey, "SelectAll">, number> = {
  Backspace: 8, Tab: 9, Enter: 13, PageUp: 33, PageDown: 34, End: 35, Home: 36, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Delete: 46, Escape: 27,
};

async function pressKey(endpoint: string, name: AgentKey, shift: boolean, signal: AbortSignal): Promise<void> {
  const all = name === "SelectAll";
  const key = all ? "a" : name;
  const keys = { key, code: all ? "KeyA" : key, windowsVirtualKeyCode: name === "SelectAll" ? 65 : KEY_CODES[name], modifiers: all ? 2 : shift ? 8 : 0 };
  await cdp(endpoint, "Input.dispatchKeyEvent", { type: "keyDown", ...keys, ...(key === "Enter" ? { text: "\r" } : {}), ...(all ? { commands: ["selectAll"] } : {}) }, signal);
  await cdp(endpoint, "Input.dispatchKeyEvent", { type: "keyUp", ...keys }, signal);
}

async function runInput(endpoint: string, event: ComputerInput, signal: AbortSignal): Promise<void> {
  const send = (method: string, params: Record<string, unknown> = {}) => cdp(endpoint, method, params, signal);
  switch (event.type) {
    case "text":
      await send("Input.insertText", { text: event.text });
      return;
    case "key":
      await pressKey(endpoint, event.key, event.shift === true, signal);
      return;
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
  ${FIND_FOCUS}
  return { url: location.href, password: focused?.type === 'password' };
})()`;

async function describeFocus(endpoint: string, signal: AbortSignal): Promise<ComputerInputResult> {
  const { result } = await cdp(endpoint, "Runtime.evaluate", { expression: DESCRIBE_FOCUS, returnByValue: true }, signal) as { result?: { value?: ComputerInputResult } };
  return result?.value ?? { url: "", password: false };
}

/**
 * Runs the browser and answers the host. On Linux, bubblewrap gives the worker fixed paths and its own network,
 * and Xvfb gives it a screen. On macOS, the arguments name the paths and ports that the Seatbelt profile allows.
 */
export async function runComputerWorker(args: string[]): Promise<number> {
  const mac = readMacArgs(args);
  const [xvfb, linuxChromium] = args;
  if (!mac && (!xvfb || !linuxChromium)) return 2;
  const control = mac?.control ?? CONTROL;
  const home = mac?.home ?? HOME;
  const profile = `${home}/chromium`;
  const portFile = `${profile}/DevToolsActivePort`;
  const relay = mac ? null : await startCommandRelay(`${CONTROL}/proxy.sock`, PROXY_PORT);
  mkdirSync(profile, { recursive: true, mode: 0o700 });
  let display: Bun.Subprocess | undefined;
  if (!mac) {
    mkdirSync("/tmp/.X11-unix", { mode: 0o1777 });
    mkdirSync("/tmp/skishes-runtime", { mode: 0o700 });
    // GLX would load the graphics driver, and NVIDIA's crashes Xvfb when the sandbox hides its devices.
    display = Bun.spawn([xvfb!, DISPLAY, "-screen", "0", `${WIDTH}x${HEIGHT}x24`, "-nolisten", "tcp", "-extension", "GLX"], {
      stdin: "ignore", stdout: "ignore", stderr: "inherit",
    });
  }
  rmSync(portFile, { force: true });
  let browser: Bun.Subprocess | undefined;
  let server: Bun.Server<undefined> | undefined;
  let downloads: WebSocket | undefined;
  try {
    if (display) await waitFor(async () => existsSync("/tmp/.X11-unix/X99") ? "ready" : "", () => display.exitCode !== null);
    browser = Bun.spawn([
      mac?.chromium ?? linuxChromium!, `--user-data-dir=${profile}`, `--remote-debugging-port=${mac?.devtoolsPort ?? 0}`,
      ...(mac ? ["--headless=new", ...MAC_CHROMIUM_FLAGS] : ["--disable-setuid-sandbox"]),
      "--no-first-run", "--no-default-browser-check", "--disable-background-networking",
      "--disable-sync", "--disable-extensions", "--disable-component-update", "--disable-dev-shm-usage", "--disable-gpu",
      `--window-size=${WIDTH},${HEIGHT}`, "--disable-quic", `--proxy-server=http://127.0.0.1:${mac?.proxyPort ?? PROXY_PORT}`,
      "--proxy-bypass-list=<-loopback>", "about:blank",
    ], {
      env: mac ? process.env : { ...process.env, DISPLAY, XDG_RUNTIME_DIR: "/tmp/skishes-runtime" },
      stdin: "ignore", stdout: "ignore", stderr: "inherit",
    });
    const exited = () => browser?.exitCode !== null;
    const port = mac ? await waitForDevtools(mac.devtoolsPort, exited)
      : Number((await waitFor(() => Bun.file(portFile).text(), exited)).split("\n")[0]);
    if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error("Chromium did not provide its control port.");
    downloads = await keepDownloads(port, `${home}/downloads`);
    const tabs = new BrowserTabs(port);

    let busy = false;
    let inputs: Promise<unknown> = Promise.resolve();
    server = Bun.serve({
      unix: `${control}/worker.sock`,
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
            const endpoint = await tabs.endpoint(signal);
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
              return Response.json(await runAction(tabs, readComputerAction(action), readComputerTarget(approved), signal));
            } finally {
              busy = false;
            }
          }
          if (req.method === "POST" && path === "/input") {
            const events = readComputerInput(await req.json());
            const turn = inputs.then(async () => {
              // Each event looks for the page again, because the one before it can open or close a window.
              for (const event of events) await runInput(await tabs.endpoint(signal), event, signal);
              return describeFocus(await tabs.endpoint(signal), signal);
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
    await Promise.race([browser.exited, ...(display ? [display.exited] : []), ...(mac ? [hostGone()] : [])]);
    return 0;
  } finally {
    server?.stop(true);
    downloads?.close();
    browser?.kill();
    display?.kill();
    relay?.close();
  }
}

if (import.meta.main) process.exit(await runComputerWorker(process.argv.slice(2)));
