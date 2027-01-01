import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readComputerAction, type ComputerTarget } from "../src/computers/actions.ts";
import { PipeDevtools, startChromium, waitFor, type Devtools } from "../src/computers/cdp.ts";
import { writeMacArgs } from "../src/computers/mac-worker.ts";
import { BrowserTabs, runAction } from "../src/computers/worker.ts";

const signal = () => AbortSignal.timeout(8_000);

/** A Chromium with tabs that only record the commands that reach them. */
function fakeChromium(ids: string[]) {
  const sent: Array<{ id: string; method: string; params: Record<string, unknown> }> = [];
  const open = [...ids];
  const tabs = new BrowserTabs({
    pages: async () => open.map((id) => ({ id, title: `Tab ${id}`, url: `https://${id}.example/` })),
    send: async (id, method, params) => {
      sent.push({ id, method, params });
      return method === "Runtime.evaluate" ? { result: { value: { press: true } } } : {};
    },
    openPage: async () => "new",
    saveDownloads: async () => {},
    close: () => {},
  });
  return { sent, open, tabs };
}

/** The other end of Chromium's two pipes, which answers as the test tells it to. */
function fakePipe() {
  const written: Uint8Array[] = [];
  const output = new TransformStream<Uint8Array, Uint8Array>();
  const writer = output.writable.getWriter();
  return {
    output: output.readable,
    write: (bytes: Uint8Array) => void written.push(bytes),
    /** The commands so far. Each one has to end with a zero byte. */
    commands: () => {
      const parts = Buffer.concat(written).toString().split("\0");
      expect(parts.pop()).toBe("");
      return parts.map((part) => JSON.parse(part) as Record<string, any>);
    },
    emit: (...messages: unknown[]) => void writer.write(Buffer.from(messages.map((message) => `${JSON.stringify(message)}\0`).join(""))),
    raw: (bytes: Uint8Array) => void writer.write(bytes),
    end: () => void writer.close(),
  };
}

async function connectPipe() {
  const pipe = fakePipe();
  const connecting = PipeDevtools.connect(pipe.output, pipe.write, signal());
  pipe.emit({ id: 1, result: {} });
  return { pipe, devtools: await connecting };
}

test("the pipe carries messages that end with a zero byte, in any number of parts", async () => {
  const { pipe, devtools } = await connectPipe();
  const created = (targetId: string, type = "page") => ({ method: "Target.targetCreated", params: { targetInfo: { targetId, type } } });
  pipe.emit(created("A"), created("W", "service_worker"), created("B"));
  const pages = devtools.pages(signal());
  const info = (targetId: string, type: string) => ({ targetId, type, title: `Café ${targetId}`, url: "about:blank" });
  const answer = Buffer.from(`${JSON.stringify({ id: 2, result: { targetInfos: [info("A", "page"), info("W", "service_worker"), info("B", "page")] } })}\0`);
  // The cut is inside the two bytes of "é".
  const cut = answer.indexOf(0xc3) + 1;
  pipe.raw(answer.subarray(0, cut));
  await Bun.sleep(5);
  pipe.raw(answer.subarray(cut));
  // The latest page comes first.
  expect(await pages).toEqual([{ id: "B", title: "Café B", url: "about:blank" }, { id: "A", title: "Café A", url: "about:blank" }]);
  expect(pipe.commands()).toEqual([{ id: 1, method: "Target.setDiscoverTargets", params: { discover: true } }, { id: 2, method: "Target.getTargets", params: {} }]);
});

test("the pipe sends a page's commands in one session, and answers go to the command that they belong to", async () => {
  const { pipe, devtools } = await connectPipe();
  const first = devtools.send("A", "Runtime.evaluate", { expression: "1" }, signal());
  const second = devtools.send("A", "Page.navigate", { url: "https://a.example/" }, signal());
  expect(pipe.commands().slice(1)).toEqual([{ id: 2, method: "Target.attachToTarget", params: { targetId: "A", flatten: true } }]);
  pipe.emit({ id: 2, result: { sessionId: "S" } });
  await Bun.sleep(5);
  expect(pipe.commands().slice(2)).toEqual([
    { id: 3, method: "Runtime.evaluate", params: { expression: "1" }, sessionId: "S" },
    { id: 4, method: "Page.navigate", params: { url: "https://a.example/" }, sessionId: "S" },
  ]);
  pipe.emit({ id: 4, sessionId: "S", error: { message: "Cannot navigate" } }, { method: "Page.loadEventFired", sessionId: "S", params: {} }, { id: 3, sessionId: "S", result: { value: 1 } });
  await expect(second).rejects.toThrow("Cannot navigate");
  expect(await first).toEqual({ value: 1 });

  const stopped = new AbortController();
  const aborted = devtools.send("A", "Runtime.evaluate", {}, stopped.signal);
  await Bun.sleep(1);
  stopped.abort(new Error("Stopped"));
  await expect(aborted).rejects.toThrow("Stopped");

  // A page that closes ends its commands, and the next command makes a new session.
  const lost = devtools.send("A", "Runtime.evaluate", {}, signal());
  await Bun.sleep(1);
  pipe.emit({ method: "Target.detachedFromTarget", params: { sessionId: "S", targetId: "A" } });
  await expect(lost).rejects.toThrow("did not answer");
  const again = devtools.send("A", "Runtime.evaluate", {}, signal());
  await Bun.sleep(1);
  expect(pipe.commands().at(-1)).toMatchObject({ method: "Target.attachToTarget" });
  // So does a browser that ends.
  pipe.end();
  await expect(again).rejects.toThrow("did not answer");
  await expect(devtools.pages(signal())).rejects.toThrow("did not answer");
});

test("the chosen tab stays active until it closes or a site opens another one", async () => {
  const { open, sent, tabs } = fakeChromium(["a1", "b2"]);
  const active = async () => (await tabs.list(signal())).tabs.find((tab) => tab.active)!.title.slice(4);
  await expect(tabs.select(1, signal())).rejects.toThrow("List the tabs again");
  expect(await tabs.list(signal())).toEqual({ tabs: [
    { tab: 1, title: "Tab a1", url: "https://a1.example/", active: true },
    { tab: 2, title: "Tab b2", url: "https://b2.example/", active: false },
  ] });
  // The number means the tab that the agent saw, also after Chromium changed the order.
  open.reverse();
  expect(await tabs.select(1, signal())).toEqual({ tab: 1, title: "Tab a1", url: "https://a1.example/" });
  expect(sent).toEqual([{ id: "a1", method: "Page.bringToFront", params: {} }]);
  expect(await active()).toBe("a1");
  open.unshift("c3");
  expect(await active()).toBe("c3");
  await tabs.list(signal());
  await tabs.select(3, signal());
  expect(await active()).toBe("a1");
  open.pop();
  expect(await active()).toBe("c3");
  await expect(tabs.select(3, signal())).rejects.toThrow("List the tabs again");
});

test("an approved key reaches the page as a key press and release", async () => {
  const { sent, tabs } = fakeChromium(["a1"]);
  await runAction(tabs, { action: "key", key: "Escape", shift: false }, null, signal());
  await runAction(tabs, { action: "key", key: "Tab", shift: true }, null, signal());
  expect(sent.filter(({ method }) => method === "Input.dispatchKeyEvent").map(({ params }) => params)).toEqual([
    { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27, modifiers: 0 },
    { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27, modifiers: 0 },
    { type: "keyDown", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9, modifiers: 8 },
    { type: "keyUp", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9, modifiers: 8 },
  ]);
});

const PAGE = `<!doctype html><title>Form</title>
  <label>Country <select id=country><option value="">Choose one<option value=de>Germany<option value=fr>France<option value=xx disabled>Nowhere</select></label>
  <input id=name aria-label=Name><input id=secret type=password><input id=file type=file><iframe id=frame src="http://localhost:PORT/frame"></iframe>
  <script>
    for (let i = 1; i <= 130; i++) document.write('<button>Button ' + i + '</button>');
    window.events = [];
    for (const type of ['input', 'change']) country.addEventListener(type, () => events.push(type));
    document.addEventListener('keydown', (event) => events.push(event.key + ':' + event.isTrusted));
    addEventListener('message', (event) => events.push(event.data));
  </script>`;

const FRAMES = `<!doctype html><title>Frames</title><button>Outside</button>
  <iframe id=same src="/inner" width=400 height=300></iframe>
  <iframe title="Payment form" src="http://localhost:PORT/other" width=200 height=100></iframe>
  <iframe src="http://localhost:PORT/tracker" width=1 height=1></iframe>
  <iframe src="/inner" style="display:none"></iframe>`;
const INNER = `<!doctype html><p>Inner text</p><input aria-label="Inner name"><select aria-label=Size><option>Small<option>Large</select>
  <button onclick="this.textContent = 'Pressed'">Inner button</button><a href="/linked">Inner link</a><iframe src="/nested?1" width=200 height=100></iframe>`;
/** Each page holds the next one, and the fifth is one level too deep. */
const nested = (level: number) => `<!doctype html><button>Level ${level}</button>${level < 5 ? `<iframe src="/nested?${level + 1}" width=150 height=80></iframe>` : ""}`;

const chromium = Bun.which("chromium") ?? Bun.which("google-chrome");

// The scripts need a page with a layout, so these run where Chromium is installed.
// Linux controls Chromium through its port, and macOS through a pipe.
for (const pipe of [false, true]) describe.skipIf(!chromium)(`in Chromium, through ${pipe ? "a pipe" : "its port"}`, () => {
  let browser: Bun.Subprocess;
  let site: Bun.Server<undefined>;
  let profile: string;
  let devtools: Devtools;
  let tabs: BrowserTabs;

  const act = (action: Record<string, unknown>, approved: ComputerTarget | null = null) =>
    runAction(tabs, readComputerAction(action), approved, signal()) as Promise<Record<string, any>>;
  /** Does an action as the person would after approving it. */
  const approve = async (action: Record<string, unknown>) => {
    const { needsApproval } = await act(action);
    return { target: needsApproval as ComputerTarget, result: await act(action, needsApproval) };
  };
  const evaluate = async (expression: string) => {
    const { result } = await (await tabs.page(signal()))("Runtime.evaluate", { expression, returnByValue: true, userGesture: true }) as { result: { value?: any } };
    return result.value;
  };
  const load = async (path = "/") => {
    await act({ action: "open", url: `http://127.0.0.1:${site.port}${path}` });
    await waitFor(async () => await evaluate(`location.pathname === '${path}' && document.readyState === 'complete'`) ? "ready" : "", () => false);
  };

  beforeAll(async () => {
    site = Bun.serve({
      port: 0, hostname: "127.0.0.1",
      fetch: (req) => {
        const { pathname, search } = new URL(req.url);
        if (pathname === "/report") return new Response("a,b\n1,2\n", { headers: { "content-disposition": 'attachment; filename="report.csv"' } });
        const page = pathname === "/" ? PAGE : pathname === "/frames" ? FRAMES : pathname === "/inner" ? INNER
          : pathname === "/nested" ? nested(Number(search.slice(1))) : "<title>Other</title><input aria-label=Inside><script>onkeydown = (event) => parent.postMessage('frame:' + event.key, '*')</script>";
        return new Response(page.replaceAll("PORT", String(site.port)), { headers: { "content-type": "text/html" } });
      },
    });
    profile = mkdtempSync(join(tmpdir(), "skishes-chromium-"));
    ({ browser, devtools } = await startChromium({
      chromium: chromium!, profile, pipe, stderr: "ignore",
      flags: ["--headless=new", "--no-sandbox", "--no-first-run", "--disable-background-networking", "--disable-sync", "--disable-extensions",
        "--disable-component-update", "--disable-gpu", "about:blank"],
    }));
    tabs = new BrowserTabs(devtools);
  }, 20_000);

  afterAll(async () => {
    devtools?.close();
    browser?.kill("SIGKILL");
    await browser?.exited;
    site?.stop(true);
    if (profile) rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  test("inspect reads every control in pages, and the earlier numbers keep working", async () => {
    await load();
    const first = await act({ action: "inspect" });
    expect(first).toMatchObject({ totalElements: 132, moreElementsFrom: 60 });
    expect(first.elements).toHaveLength(60);
    expect(first.elements[0]).toEqual({ element: 1, tag: "SELECT", label: "Country", value: "Choose one", options: ["Choose one", "Germany", "France"] });
    const second = await act({ action: "inspect", controlsFrom: 60 });
    expect(second.elements[0]).toEqual({ element: 61, tag: "BUTTON", label: "Button 59" });
    const last = await act({ action: "inspect", controlsFrom: second.moreElementsFrom });
    expect(last.elements).toHaveLength(12);
    expect(last.moreElementsFrom).toBeUndefined();
    expect((await act({ action: "click", element: 132 })).needsApproval.label).toBe("Button 130");
    expect((await act({ action: "click", element: 3 })).needsApproval.label).toBe("Button 1");
    await act({ action: "inspect" });
    await expect(act({ action: "click", element: 132 })).rejects.toThrow("Inspect the page again");
  });

  test("fill chooses an option by its label or value, after approval of that option", async () => {
    await load();
    await act({ action: "inspect" });
    await expect(act({ action: "fill", element: 1, text: "Nowhere" })).rejects.toThrow("no such option");
    await expect(act({ action: "click", element: 1 })).rejects.toThrow("with fill");
    const { target, result } = await approve({ action: "fill", element: 1, text: "fr" });
    expect(target.label).toBe("Country → France");
    expect(result).toEqual({ changed: true });
    expect(await evaluate("[country.value, ...events]")).toEqual(["fr", "input", "change"]);
    await expect(act({ action: "fill", element: 1, text: "Germany" }, target)).rejects.toThrow("The page changed");
    await approve({ action: "fill", element: 1, text: "germany" });
    expect(await evaluate("country.value")).toBe("de");
  });

  test("a key goes to the focused control, but not to a password, a file, or another site's frame", async () => {
    await load();
    await act({ action: "inspect" });
    expect((await act({ action: "key", key: "Escape" })).needsApproval.label).toBe("The page");
    await approve({ action: "fill", element: 2, text: "Ada" });
    const { target } = await approve({ action: "key", key: "Backspace" });
    expect(target.label).toBe("Name");
    expect(await evaluate("[document.getElementById('name').value, ...events]")).toEqual(["Ad", "Backspace:true"]);
    for (const [id, problem] of [["secret", "password or file"], ["file", "password or file"], ["frame", "Another page"]]) {
      await evaluate(`document.getElementById('${id}').focus()`);
      await expect(act({ action: "key", key: "Enter" }, target)).rejects.toThrow(problem);
    }
    // A press moves the focus, so that a key can follow it.
    await approve({ action: "click", element: 3 });
    expect((await act({ action: "key", key: "Enter" })).needsApproval.label).toBe("Button 1");
  });

  /** Runs a script in the page right before the worker sends the named command for the next time. */
  const before = (command: string, script: string) => {
    let done = false;
    return new BrowserTabs({
      pages: (abort) => devtools.pages(abort), openPage: (abort) => devtools.openPage(abort), saveDownloads: async () => {}, close: () => {},
      send: async (page, method, params, abort) => {
        if (!done && (method === command || String(params.expression).endsWith(command))) {
          done = true;
          await devtools.send(page, "Runtime.evaluate", { expression: script }, abort);
        }
        return devtools.send(page, method, params, abort);
      },
    });
  };

  test("a key stops when the page moves the focus or renames the control after the check", async () => {
    await load();
    await act({ action: "inspect" });
    await approve({ action: "click", element: 3 });
    const key = readComputerAction({ action: "key", key: "Enter" });
    const { needsApproval } = await act({ action: "key", key: "Enter" });
    expect(needsApproval.label).toBe("Button 1");
    await evaluate(`{
      window.button = document.activeElement;
      button.onclick = () => events.push('pressed');
      for (const id of ['secret', 'file']) document.getElementById(id).addEventListener('click', () => events.push('opened'));
    }`);
    const moves: Array<[string, string]> = [
      ...[["secret", "password or file"], ["file", "password or file"], ["frame", "Another page"]]
        .map(([id, problem]): [string, string] => [`document.getElementById('${id}').focus()`, problem!]),
      ["document.getElementById('name').focus()", "The page changed"],
      ["button.textContent = 'Delete all'", "The page changed"],
    ];
    // Once before the last check, and once between that check and the key.
    for (const command of ["?.check()", "Input.dispatchKeyEvent"]) {
      for (const [script, problem] of moves) {
        await evaluate("button.textContent = 'Button 1'; button.focus(); events.length = 0");
        await expect(runAction(before(command, script), key, needsApproval, signal())).rejects.toThrow(problem);
        // The frame's page says when a key reached it.
        if (problem === "Another page") await Bun.sleep(100);
        expect(await evaluate("events")).toEqual([]);
      }
    }
    // The guard is gone afterwards, so the person can use every field.
    await evaluate("document.getElementById('secret').focus()");
    expect(await evaluate("document.activeElement.id")).toBe("secret");

    // A page that moves the focus while it handles the key does not get the press in the other field.
    await evaluate(`button.textContent = 'Button 1'; button.focus(); events.length = 0;
      button.addEventListener('keydown', () => document.getElementById('secret').focus(), { once: true });
      document.addEventListener('keypress', () => events.push('keypress'))`);
    expect(await act({ action: "key", key: "Enter" }, needsApproval)).toEqual({ changed: true });
    expect(await evaluate("events")).toEqual(["Enter:true"]);

    // An approved key still works, and Tab may move to a password.
    await evaluate("button.focus(); events.length = 0");
    await act({ action: "key", key: "Enter" }, needsApproval);
    expect(await evaluate("events")).toEqual(["Enter:true", "keypress", "pressed"]);
    await evaluate("document.getElementById('name').focus()");
    await approve({ action: "key", key: "Tab" });
    expect(await evaluate("document.activeElement.id")).toBe("secret");
  });

  test("inspect reads same-origin frames, and click and fill work in them", async () => {
    await load("/frames");
    const page = await act({ action: "inspect" });
    expect(page.elements.map(({ label }: { label: string }) => label))
      .toEqual(["Outside", "Inner name", "Size", "Inner button", "Inner link", "Level 1", "Level 2"]);
    expect(page.text).toContain("Inner text");
    // Another site's frame and one that is too deep are named. Hidden frames and trackers are not.
    expect(page.frames).toEqual([
      { src: `http://localhost:${site.port}/other`, title: "Payment form" },
      { src: `http://127.0.0.1:${site.port}/nested?3`, title: "" },
    ]);
    const inner = "document.getElementById('same').contentDocument";
    const filled = await approve({ action: "fill", element: 2, text: "Ada" });
    expect(filled).toEqual({ target: { site: `127.0.0.1:${site.port}`, label: "Inner name" }, result: { changed: true } });
    expect(await evaluate(`${inner}.querySelector('input').value`)).toBe("Ada");
    await approve({ action: "fill", element: 3, text: "Large" });
    expect(await evaluate(`${inner}.querySelector('select').value`)).toBe("Large");
    await approve({ action: "click", element: 4 });
    expect(await evaluate(`${inner}.querySelector('button').textContent`)).toBe("Pressed");
    expect((await act({ action: "key", key: "Enter" })).needsApproval.label).toBe("Pressed");
    // A control of a frame that is gone does not work any more.
    await evaluate("document.getElementById('same').remove()");
    await expect(act({ action: "click", element: 4 })).rejects.toThrow("Inspect the page again");
    await load("/frames");
    await act({ action: "inspect" });
    expect(await act({ action: "click", element: 5 })).toEqual({ url: `http://127.0.0.1:${site.port}/linked` });
  });

  test("a screenshot is a JPEG of the window", async () => {
    await load();
    const { image, ...shot } = await act({ action: "screenshot" });
    expect(shot).toMatchObject({ url: `http://127.0.0.1:${site.port}/`, title: "Form" });
    expect(image.mimeType).toBe("image/jpeg");
    const { width, height, format } = await new Bun.Image(Buffer.from(image.data, "base64")).metadata();
    expect({ width, height, format: String(format) }).toEqual({ width: shot.width, height: shot.height, format: "jpeg" });
  });

  test("downloads go to the folder that the worker chose", async () => {
    const folder = join(profile, "kept");
    mkdirSync(folder);
    await devtools.saveDownloads(folder, signal());
    await load();
    expect((await act({ action: "open", url: `http://127.0.0.1:${site.port}/report` })).download).toContain("Use downloads");
    await waitFor(async () => existsSync(join(folder, "report.csv")) ? "ready" : "", () => false);
    expect(readdirSync(folder)).toEqual(["report.csv"]);
    expect(readFileSync(join(folder, "report.csv"), "utf8")).toBe("a,b\n1,2\n");
    expect(await evaluate("location.pathname")).toBe("/");
  });

  test("the agent moves between tabs, and a new one becomes active", async () => {
    await load();
    await evaluate("void window.open('/other')");
    await waitFor(async () => (await act({ action: "tabs" })).tabs.some(({ title }: { title: string }) => title === "Other") ? "ready" : "", () => false);
    const { tabs: list } = await act({ action: "tabs" });
    expect(list).toHaveLength(2);
    expect(list.find(({ active }: { active: boolean }) => active).title).toBe("Other");
    await act({ action: "select_tab", tab: list.find(({ title }: { title: string }) => title === "Form").tab });
    expect((await act({ action: "inspect" })).title).toBe("Form");
    await act({ action: "select_tab", tab: list.find(({ title }: { title: string }) => title === "Other").tab });
    expect((await act({ action: "inspect" })).title).toBe("Other");
    // A tab that opens after a choice becomes active too.
    await evaluate("void window.open('/third')");
    await waitFor(async () => await evaluate("location.pathname") === "/third" ? "ready" : "", () => false);
    await evaluate("window.close()");
  });
});

describe.skipIf(!chromium || process.platform !== "linux")("the workers as macOS starts them, without Seatbelt", () => {
  /** A Chromium that records how it was started, and folders for a worker. */
  function setup() {
    const folder = mkdtempSync(join(tmpdir(), "skishes-mac-"));
    const log = join(folder, "arguments");
    const program = join(folder, "program");
    writeFileSync(program, `#!/bin/sh\nprintf '%s\\n' "$@" > '${log}'\nexec '${chromium}' "$@"\n`, { mode: 0o755 });
    const args = writeMacArgs({ chromium: program, home: folder, control: folder, proxyPort: 9 });
    const expectPipe = () => {
      const flags = readFileSync(log, "utf8").split("\n");
      expect(flags).toContain("--remote-debugging-pipe");
      expect(flags.filter((flag) => flag.startsWith("--remote-debugging-port"))).toEqual([]);
      expect(existsSync(join(folder, "chromium/DevToolsActivePort"))).toBe(false);
    };
    return { folder, args, expectPipe };
  }
  const source = (path: string) => join(import.meta.dir, "../src", path);

  test("the computer answers through the pipe, and ends when the host is gone", async () => {
    const { folder, args, expectPipe } = setup();
    const worker = Bun.spawn([process.execPath, source("computers/worker.ts"), ...args], { stdin: "pipe", stdout: "ignore", stderr: "ignore" });
    try {
      const request = (path: string, body?: unknown) =>
        fetch(`http://localhost${path}`, { unix: join(folder, "worker.sock"), ...(body ? { method: "POST", body: JSON.stringify(body) } : {}), signal: signal() });
      await waitFor(async () => (await request("/ready")).ok ? "ready" : "", () => worker.exitCode !== null);
      expect(await (await request("/action", { action: { action: "tabs" } })).json()).toMatchObject({ tabs: [{ url: "about:blank", active: true }] });
      expect((await request("/frame")).headers.get("content-type")).toBe("image/jpeg");
      for (const event of [{ type: "shape", narrow: true }, { type: "back" }, { type: "down", x: 0.5, y: 0.5 }, { type: "up", x: 0.5, y: 0.5 }, { type: "text", text: "a" }]) {
        expect(await (await request("/input", [event])).json()).toEqual({ url: "about:blank", password: false });
      }
      expectPipe();
      worker.stdin.end();
      expect(await worker.exited).toBe(0);
    } finally {
      worker.kill("SIGKILL");
      await Bun.sleep(200);
      rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  }, 30_000);

  test("the page browser reads a page through the pipe", async () => {
    const { folder, args, expectPipe } = setup();
    const worker = Bun.spawn([process.execPath, source("web/page-browser-worker.ts"), ...args, `data:text/html,<p>${"Jukebox ".repeat(40)}</p>`], { stdin: "pipe", stdout: "pipe", stderr: "ignore" });
    try {
      const page = JSON.parse(await new Response(worker.stdout).text());
      expect(page).toMatchObject({ status: 200, html: expect.stringContaining("<p>Jukebox ") });
      expect(await worker.exited).toBe(0);
      expectPipe();
    } finally {
      worker.kill("SIGKILL");
      await Bun.sleep(200);
      rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  }, 30_000);
});
