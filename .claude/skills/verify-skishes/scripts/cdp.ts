#!/usr/bin/env bun
// A small Chrome DevTools Protocol driver for verifying the Skishes web app. It needs only Bun
// and a Chrome or Chromium binary. Call it through `skishes-verify.sh browser <command>`, which
// sets RUN_DIR and SKISHES_BASE_URL.
//
// Commands:
//   start                                  launch headless Chrome for this run (idempotent)
//   open <path-or-url>                     navigate; a path such as / is joined to the run's URL
//   click --role <role> --name <name> [--nth N] [--dialog accept|dismiss]
//   fill --role <role> --name <name> --value <text> [--nth N]
//   select --role combobox --name <name> --value <option label or value> [--nth N]
//   press <Enter|Escape|Tab|ArrowLeft|ArrowRight>
//   wait --text <text> [--timeout ms]      wait until the page text contains <text>
//   wait-gone --text <text> [--timeout ms] wait until the page text no longer contains <text>
//   wait-role --role <role> --name <name> [--gone] [--timeout ms]
//                                          wait until an accessible node appears (or, with --gone, goes away)
//   find --role <role> --name <name>       print how many accessible nodes match (exit 1 if none)
//   text                                   print the page's visible text
//   snapshot --path <file>                 write the accessibility tree as indented "role: name" lines
//   screenshot --path <file>               write a PNG of the viewport
//   eval <js>                              evaluate an expression in the page and print the result
//   dialog <accept|dismiss>                answer a native confirm() or alert() that is already open
//   emulate <phone|desktop>                restart Chrome as a touch phone (390x844, no hover) or a desktop
//   tap --role <role> --name <name> [--nth N]
//                                          touch the element briefly, as a finger tap (needs emulate phone)
//   longpress --role <role> --name <name> [--nth N]
//                                          rest a finger on the element for 800 ms (needs emulate phone)
//   drag --role <role> --name <name> --dx <px> [--dy <px>] [--nth N]
//                                          press on the element, move by dx and dy in steps, and release
//   stop                                   close this run's Chrome
//
// A click that opens a native confirm() dialog fails and dismisses it unless you pass
// --dialog accept or --dialog dismiss. Every command gives up after 30 seconds, or 5 seconds
// after its --timeout when that is longer.
//
// Roles and names are accessibility roles and accessible names (aria-label or text), matched
// exactly, such as `--role button --name "New thread"` or `--role textbox --name Message`.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const RUN_DIR = process.env.RUN_DIR;
const BASE_URL = process.env.SKISHES_BASE_URL;
if (!RUN_DIR || !BASE_URL) fail("run this through skishes-verify.sh browser, which sets RUN_DIR and SKISHES_BASE_URL");
const PROFILE = join(RUN_DIR, "chrome-profile");
const PID_FILE = join(RUN_DIR, "chrome.pid");
const PHONE_FILE = join(RUN_DIR, "emulate-phone");

function fail(message: string): never {
  process.stderr.write(`cdp: ${message}\n`);
  process.exit(1);
}

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(`--${name}`);
  return i === -1 ? undefined : args[i + 1];
}

function requireFlag(args: string[], name: string): string {
  return flag(args, name) ?? fail(`--${name} is required`);
}

function findChrome(): string {
  const candidates = [
    process.env.CHROME,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    Bun.which("google-chrome"),
    Bun.which("google-chrome-stable"),
    Bun.which("chromium"),
    Bun.which("chromium-browser"),
  ];
  for (const path of candidates) if (path && existsSync(path)) return path;
  fail("no Chrome or Chromium found; set CHROME to a Chrome binary");
}

function devtoolsPort(): number | null {
  const file = join(PROFILE, "DevToolsActivePort");
  if (!existsSync(file)) return null;
  return Number(readFileSync(file, "utf8").split("\n")[0]);
}

function chromeAlive(): boolean {
  if (!existsSync(PID_FILE)) return false;
  try {
    process.kill(Number(readFileSync(PID_FILE, "utf8")), 0);
    return true;
  } catch {
    return false;
  }
}

function stopChrome(): void {
  if (chromeAlive()) process.kill(Number(readFileSync(PID_FILE, "utf8")));
  rmSync(PID_FILE, { force: true });
  rmSync(join(PROFILE, "DevToolsActivePort"), { force: true });
}

async function start(): Promise<void> {
  if (chromeAlive() && devtoolsPort()) return;
  mkdirSync(PROFILE, { recursive: true });
  // A port file left by an earlier Chrome would point at a closed port.
  rmSync(join(PROFILE, "DevToolsActivePort"), { force: true });
  const child = Bun.spawn(
    [
      findChrome(),
      "--headless=new",
      `--user-data-dir=${PROFILE}`,
      "--remote-debugging-port=0",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-extensions",
      "--disable-background-networking",
      "--disable-sync",
      "--metrics-recording-only",
      existsSync(PHONE_FILE) ? "--window-size=390,844" : "--window-size=1280,900",
      "about:blank",
    ],
    { stdout: "ignore", stderr: "ignore", stdin: "ignore" },
  );
  child.unref();
  writeFileSync(PID_FILE, `${child.pid}\n`);
  for (let i = 0; i < 100; i++) {
    if (devtoolsPort()) return;
    await Bun.sleep(100);
  }
  fail("Chrome did not open its DevTools port");
}

class Cdp {
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  /** Called for every CDP event, such as Page.javascriptDialogOpening. */
  onEvent: (method: string, params: any) => void = () => {};
  private constructor(private readonly ws: WebSocket) {
    ws.onmessage = (event) => {
      const message = JSON.parse(String(event.data));
      if (message.method) this.onEvent(message.method, message.params);
      const waiter = message.id ? this.pending.get(message.id) : undefined;
      if (!waiter) return;
      this.pending.delete(message.id);
      if (message.error) waiter.reject(new Error(message.error.message));
      else waiter.resolve(message.result);
    };
  }

  static async connect(): Promise<Cdp> {
    const port = devtoolsPort();
    if (!chromeAlive() || !port) fail("Chrome is not running for this run; run `browser start` first");
    const targets = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) as any[];
    // Chrome can open its own pages, such as chrome://settings/help after an update. Drive a web page.
    const pages = targets.filter((t) => t.type === "page");
    const page = pages.find((t) => /^https?:/.test(t.url)) ?? pages.find((t) => t.url === "about:blank") ?? pages[0];
    if (!page) fail("Chrome has no open page");
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise<void>((ok, bad) => {
      ws.onopen = () => ok();
      ws.onerror = () => bad(new Error("could not connect to Chrome"));
    });
    const cdp = new Cdp(ws);
    // A page behind another tab is throttled, and clicks on it can stall.
    await cdp.send("Page.bringToFront");
    // Chrome drops emulation when a session closes, so each command sets it again.
    if (existsSync(PHONE_FILE)) {
      await cdp.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
      await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
      // The new width can start CSS transitions, such as the sidebar sliding away. Let them finish.
      await Bun.sleep(400);
    }
    return cdp;
  }

  send(method: string, params: Record<string, unknown> = {}): Promise<any> {
    const id = this.nextId++;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
  }

  close(): void {
    this.ws.close();
  }
}

async function evaluate(cdp: Cdp, expression: string): Promise<unknown> {
  const result = await cdp.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? "evaluation failed");
  return result.result.value;
}

async function query(cdp: Cdp, role: string, name: string): Promise<number[]> {
  const { root } = await cdp.send("DOM.getDocument", { depth: 0 });
  const { nodes } = await cdp.send("Accessibility.queryAXTree", { nodeId: root.nodeId, role, accessibleName: name });
  return (nodes as any[]).filter((n) => !n.ignored && n.backendDOMNodeId).map((n) => n.backendDOMNodeId);
}

/** Waits up to five seconds for an accessible node, then returns the Nth match. */
async function locate(cdp: Cdp, args: string[]): Promise<number> {
  const role = requireFlag(args, "role");
  const name = requireFlag(args, "name");
  const nth = Number(flag(args, "nth") ?? 0);
  for (let i = 0; i < 50; i++) {
    const matches = await query(cdp, role, name);
    if (matches.length > nth) return matches[nth]!;
    await Bun.sleep(100);
  }
  fail(`no ${role} named "${name}"${nth ? ` at index ${nth}` : ""} on the page`);
}

/** The middle of an element's box, or of its parent's box when the element has no size. */
async function center(cdp: Cdp, backendNodeId: number): Promise<{ x: number; y: number; empty: boolean }> {
  const { object } = await cdp.send("DOM.resolveNode", { backendNodeId });
  const { result } = await cdp.send("Runtime.callFunctionOn", {
    objectId: object.objectId,
    returnByValue: true,
    functionDeclaration: `function () {
      // A text node has no box of its own, so measure the element that holds it.
      const element = this.nodeType === Node.ELEMENT_NODE ? this : this.parentElement;
      const own = element.getBoundingClientRect();
      const empty = own.width === 0 || own.height === 0;
      const box = empty && element.parentElement ? element.parentElement.getBoundingClientRect() : own;
      return { x: box.left + box.width / 2, y: box.top + box.height / 2, empty, seen: box.width > 0 && box.height > 0 };
    }`,
  });
  const box = result.value as { x: number; y: number; empty: boolean; seen: boolean };
  if (!box.seen) fail("the element has no visible box to click");
  return box;
}

async function click(cdp: Cdp, backendNodeId: number): Promise<void> {
  await cdp.send("DOM.scrollIntoViewIfNeeded", { backendNodeId });
  const first = await center(cdp, backendNodeId);
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: first.x, y: first.y });
  await Bun.sleep(200);
  const { x, y, empty } = await center(cdp, backendNodeId);
  if (empty) fail("the element is still hidden after hovering its row");
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
}

const KEYS: Record<string, { code: string; keyCode: number; text?: string }> = {
  Enter: { code: "Enter", keyCode: 13, text: "\r" },
  Escape: { code: "Escape", keyCode: 27 },
  Tab: { code: "Tab", keyCode: 9 },
  ArrowLeft: { code: "ArrowLeft", keyCode: 37 },
  ArrowRight: { code: "ArrowRight", keyCode: 39 },
};

async function waitForText(cdp: Cdp, text: string, present: boolean, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const body = String(await evaluate(cdp, "document.body ? document.body.innerText : ''"));
    if (body.includes(text) === present) return;
    await Bun.sleep(100);
  }
  fail(`timed out after ${timeoutMs} ms waiting for "${text}" to ${present ? "appear" : "disappear"}`);
}

async function axSnapshot(cdp: Cdp): Promise<string> {
  const { nodes } = (await cdp.send("Accessibility.getFullAXTree")) as { nodes: any[] };
  const byId = new Map(nodes.map((n) => [n.nodeId, n]));
  const lines: string[] = [];
  const walk = (node: any, depth: number, parentName = "") => {
    const role = node.role?.value ?? "";
    const name = String(node.name?.value ?? "").replace(/\s+/g, " ").trim();
    const shown =
      !node.ignored &&
      role !== "none" &&
      role !== "generic" &&
      role !== "InlineTextBox" &&
      !(role === "StaticText" && (!name || parentName.includes(name)));
    if (shown) {
      lines.push(`${"  ".repeat(depth)}${role}${name ? `: ${name}` : ""}`);
    }
    for (const childId of node.childIds ?? []) {
      const child = byId.get(childId);
      if (child) walk(child, shown ? depth + 1 : depth, shown ? name : parentName);
    }
  };
  const root = nodes.find((n) => !n.parentId);
  if (root) walk(root, 0);
  return `${lines.join("\n")}\n`;
}

function writeOut(path: string, data: string | Uint8Array): void {
  const full = resolve(path);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, data);
  process.stdout.write(`wrote ${full}\n`);
}

async function main(): Promise<void> {
  const [command, ...args] = process.argv.slice(2);
  if (command === "start") return start();
  if (command === "stop") return stopChrome();
  // A wait may ask for a longer timeout than the usual 30-second limit for one command.
  const limitMs = Math.max(30_000, Number(flag(args, "timeout") ?? 0) + 5_000);
  setTimeout(() => fail(`"${command}" did not finish within ${limitMs / 1000} seconds`), limitMs).unref();
  if (command === "emulate") {
    if (args[0] === "phone") writeFileSync(PHONE_FILE, "");
    else if (args[0] === "desktop") rmSync(PHONE_FILE, { force: true });
    else fail("emulate needs phone or desktop");
    // Chrome drops the override between commands, so restart it at this size. Otherwise the page
    // would see a desktop width for a moment before each command.
    stopChrome();
    await Bun.sleep(1000); // let the old Chrome release the profile
    await start();
    process.stdout.write(`emulating ${args[0]}\n`);
    return;
  }
  const cdp = await Cdp.connect();
  if (command === "dialog") {
    await cdp.send("Page.enable");
    const answer = args[0];
    if (answer !== "accept" && answer !== "dismiss") fail("dialog needs accept or dismiss");
    await cdp.send("Page.handleJavaScriptDialog", { accept: answer === "accept" });
    process.stdout.write(`dialog ${answer}ed\n`);
    cdp.close();
    return;
  }
  const dialogChoice = flag(args, "dialog");
  let unexpectedDialog: string | null = null;
  cdp.onEvent = (method, params) => {
    if (method !== "Page.javascriptDialogOpening") return;
    process.stdout.write(`dialog (${params.type}): ${params.message}\n`);
    if (!dialogChoice) unexpectedDialog = params.message;
    void cdp.send("Page.handleJavaScriptDialog", { accept: dialogChoice === "accept" });
  };
  await cdp.send("Page.enable");
  try {
    switch (command) {
      case "open": {
        const target = args[0] ?? "/";
        const url = /^https?:/.test(target) ? target : new URL(target, BASE_URL).toString();
        await cdp.send("Page.navigate", { url });
        for (let i = 0; i < 100; i++) {
          if ((await evaluate(cdp, "document.readyState")) === "complete") break;
          await Bun.sleep(100);
        }
        process.stdout.write(`opened ${url}\n`);
        break;
      }
      case "click":
        await click(cdp, await locate(cdp, args));
        await Bun.sleep(150);
        if (unexpectedDialog) {
          fail(`the click opened a dialog ("${unexpectedDialog}"), which was dismissed; pass --dialog accept to confirm it`);
        }
        break;
      case "hover": {
        // Move the pointer to the element's center without clicking, to show hover-only controls.
        const node = await locate(cdp, args);
        await cdp.send("DOM.scrollIntoViewIfNeeded", { backendNodeId: node });
        const { x, y } = await center(cdp, node);
        await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
        await Bun.sleep(250);
        break;
      }
      case "drag": {
        // Press the left button on the element, move in small steps, and release, so pointer
        // capture and pointermove handlers see a real drag.
        const node = await locate(cdp, args);
        await cdp.send("DOM.scrollIntoViewIfNeeded", { backendNodeId: node });
        const { x, y } = await center(cdp, node);
        const dx = Number(requireFlag(args, "dx"));
        const dy = Number(flag(args, "dy") ?? 0);
        if (!Number.isFinite(dx) || !Number.isFinite(dy)) fail("--dx and --dy must be numbers");
        await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
        await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", buttons: 1, clickCount: 1 });
        const steps = 12;
        for (let i = 1; i <= steps; i++) {
          const at = { x: x + (dx * i) / steps, y: y + (dy * i) / steps };
          await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...at, button: "left", buttons: 1 });
          await Bun.sleep(16);
        }
        await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: x + dx, y: y + dy, button: "left", buttons: 0, clickCount: 1 });
        await Bun.sleep(150);
        break;
      }
      case "tap": {
        if (!existsSync(PHONE_FILE)) fail("tap needs `browser emulate phone` first");
        const node = await locate(cdp, args);
        await cdp.send("DOM.scrollIntoViewIfNeeded", { backendNodeId: node });
        const { x, y } = await center(cdp, node);
        await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
        await Bun.sleep(60);
        await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        await Bun.sleep(150);
        break;
      }
      case "longpress": {
        if (!existsSync(PHONE_FILE)) fail("longpress needs `browser emulate phone` first");
        const node = await locate(cdp, args);
        await cdp.send("DOM.scrollIntoViewIfNeeded", { backendNodeId: node });
        const { x, y } = await center(cdp, node);
        await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
        await Bun.sleep(800);
        await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        await Bun.sleep(150);
        break;
      }
      case "fill": {
        const node = await locate(cdp, args);
        const value = requireFlag(args, "value");
        await cdp.send("DOM.focus", { backendNodeId: node });
        const { object } = await cdp.send("DOM.resolveNode", { backendNodeId: node });
        await cdp.send("Runtime.callFunctionOn", {
          objectId: object.objectId,
          functionDeclaration: `function () {
            if (this.select) this.select();
            else if (this.isContentEditable) this.ownerDocument.getSelection()?.selectAllChildren(this);
          }`,
        });
        await cdp.send("Input.insertText", { text: value });
        break;
      }
      case "select": {
        // Headless Chrome cannot show a <select> menu, so pick the option and fire the same
        // input and change events that the browser fires when a person picks it.
        const node = await locate(cdp, args);
        const label = requireFlag(args, "value");
        const { object } = await cdp.send("DOM.resolveNode", { backendNodeId: node });
        const { result } = await cdp.send("Runtime.callFunctionOn", {
          objectId: object.objectId,
          arguments: [{ value: label }],
          returnByValue: true,
          functionDeclaration: `function (label) {
            const option = [...(this.options ?? [])].find((o) => o.label === label || o.value === label);
            if (!option) return false;
            this.value = option.value;
            this.dispatchEvent(new Event("input", { bubbles: true }));
            this.dispatchEvent(new Event("change", { bubbles: true }));
            return true;
          }`,
        });
        if (result.value !== true) fail(`no option "${label}" in that list`);
        break;
      }
      case "press": {
        const key = args[0] ?? fail("press needs a key, such as Enter");
        const spec = KEYS[key] ?? fail(`unsupported key ${key}; use ${Object.keys(KEYS).join(", ")}`);
        const base = { key, code: spec.code, windowsVirtualKeyCode: spec.keyCode, nativeVirtualKeyCode: spec.keyCode };
        await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", ...base, ...(spec.text ? { text: spec.text } : {}) });
        await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", ...base });
        break;
      }
      case "wait":
      case "wait-gone":
        await waitForText(cdp, requireFlag(args, "text"), command === "wait", Number(flag(args, "timeout") ?? 10_000));
        break;
      case "wait-role": {
        const role = requireFlag(args, "role");
        const name = requireFlag(args, "name");
        const gone = args.includes("--gone");
        const timeoutMs = Number(flag(args, "timeout") ?? 10_000);
        const deadline = Date.now() + timeoutMs;
        while ((await query(cdp, role, name)).length > 0 === gone) {
          if (Date.now() > deadline) {
            fail(`timed out after ${timeoutMs} ms waiting for the ${role} "${name}" to ${gone ? "go away" : "appear"}`);
          }
          await Bun.sleep(150);
        }
        break;
      }
      case "find": {
        const matches = await query(cdp, requireFlag(args, "role"), requireFlag(args, "name"));
        process.stdout.write(`${matches.length}\n`);
        if (matches.length === 0) process.exitCode = 1;
        break;
      }
      case "text":
        process.stdout.write(`${await evaluate(cdp, "document.body.innerText")}\n`);
        break;
      case "snapshot":
        writeOut(requireFlag(args, "path"), await axSnapshot(cdp));
        break;
      case "screenshot": {
        const { data } = await cdp.send("Page.captureScreenshot", { format: "png" });
        writeOut(requireFlag(args, "path"), Buffer.from(data, "base64"));
        break;
      }
      case "eval":
        process.stdout.write(`${JSON.stringify(await evaluate(cdp, args.join(" ")), null, 2)}\n`);
        break;
      default:
        fail(`unknown command ${command ?? "(none)"}; see the header of cdp.ts`);
    }
  } finally {
    cdp.close();
  }
}

main().catch((error: unknown) => fail(error instanceof Error ? error.message : String(error)));
