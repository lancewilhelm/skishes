import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readComputerAction, type ComputerTarget } from "../src/computers/actions.ts";
import { cdp, waitFor } from "../src/computers/cdp.ts";
import { BrowserTabs, keepDownloads, runAction } from "../src/computers/worker.ts";

const signal = () => AbortSignal.timeout(8_000);

/** Chromium's control port with tabs that only record the commands that reach them. */
function fakeChromium(ids: string[]) {
  const sent: Array<{ id: string; method: string; params: Record<string, unknown> }> = [];
  const open = [...ids];
  const server = Bun.serve<{ id: string }>({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req, server) {
      const { pathname } = new URL(req.url);
      if (pathname !== "/json/list") return server.upgrade(req, { data: { id: pathname.split("/").at(-1)! } }) ? undefined : new Response(null, { status: 400 });
      return Response.json([{ id: "ff", type: "service_worker" }, ...open.map((id) => ({ id, type: "page", title: `Tab ${id}`, url: `https://${id}.example/` }))]);
    },
    websocket: {
      message(ws, text) {
        const { id, method, params } = JSON.parse(String(text));
        sent.push({ id: ws.data.id, method, params });
        ws.send(JSON.stringify({ id, result: method === "Runtime.evaluate" ? { result: { value: { press: true } } } : {} }));
      },
    },
  });
  return { sent, open, server, tabs: new BrowserTabs(server.port!) };
}

test("the chosen tab stays active until it closes or a site opens another one", async () => {
  const { open, server, sent, tabs } = fakeChromium(["a1", "b2"]);
  const active = async () => (await tabs.endpoint(signal())).split("/").at(-1);
  try {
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
  } finally {
    server.stop(true);
  }
});

test("an approved key reaches the page as a key press and release", async () => {
  const { server, sent, tabs } = fakeChromium(["a1"]);
  try {
    await runAction(tabs, { action: "key", key: "Escape", shift: false }, null, signal());
    await runAction(tabs, { action: "key", key: "Tab", shift: true }, null, signal());
    expect(sent.filter(({ method }) => method === "Input.dispatchKeyEvent").map(({ params }) => params)).toEqual([
      { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27, modifiers: 0 },
      { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27, modifiers: 0 },
      { type: "keyDown", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9, modifiers: 8 },
      { type: "keyUp", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9, modifiers: 8 },
    ]);
  } finally {
    server.stop(true);
  }
});

const PAGE = `<!doctype html><title>Form</title>
  <label>Country <select id=country><option value="">Choose one<option value=de>Germany<option value=fr>France<option value=xx disabled>Nowhere</select></label>
  <input id=name aria-label=Name><input id=secret type=password><input id=file type=file><iframe id=frame src="http://localhost:PORT/frame"></iframe>
  <script>
    for (let i = 1; i <= 130; i++) document.write('<button>Button ' + i + '</button>');
    window.events = [];
    for (const type of ['input', 'change']) country.addEventListener(type, () => events.push(type));
    document.addEventListener('keydown', (event) => events.push(event.key + ':' + event.isTrusted));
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
describe.skipIf(!chromium)("in Chromium", () => {
  let browser: Bun.Subprocess;
  let site: Bun.Server<undefined>;
  let profile: string;
  let port: number;
  let tabs: BrowserTabs;

  const act = (action: Record<string, unknown>, approved: ComputerTarget | null = null) =>
    runAction(tabs, readComputerAction(action), approved, signal()) as Promise<Record<string, any>>;
  /** Does an action as the person would after approving it. */
  const approve = async (action: Record<string, unknown>) => {
    const { needsApproval } = await act(action);
    return { target: needsApproval as ComputerTarget, result: await act(action, needsApproval) };
  };
  const evaluate = async (expression: string) => {
    const { result } = await cdp(await tabs.endpoint(signal()), "Runtime.evaluate", { expression, returnByValue: true, userGesture: true }, signal()) as { result: { value?: any } };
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
          : pathname === "/nested" ? nested(Number(search.slice(1))) : "<title>Other</title><input aria-label=Inside>";
        return new Response(page.replaceAll("PORT", String(site.port)), { headers: { "content-type": "text/html" } });
      },
    });
    profile = mkdtempSync(join(tmpdir(), "skishes-chromium-"));
    browser = Bun.spawn([chromium!, "--headless=new", "--no-sandbox", `--user-data-dir=${profile}`, "--remote-debugging-port=0", "--no-first-run",
      "--disable-background-networking", "--disable-sync", "--disable-extensions", "--disable-component-update", "--disable-gpu", "about:blank"],
    { stdin: "ignore", stdout: "ignore", stderr: "ignore" });
    const file = await waitFor(() => Bun.file(join(profile, "DevToolsActivePort")).text(), () => browser.exitCode !== null);
    port = Number(file.split("\n")[0]);
    tabs = new BrowserTabs(port);
  }, 20_000);

  afterAll(async () => {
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
    const held = await keepDownloads(port, folder);
    try {
      await load();
      expect((await act({ action: "open", url: `http://127.0.0.1:${site.port}/report` })).download).toContain("Use downloads");
      await waitFor(async () => existsSync(join(folder, "report.csv")) ? "ready" : "", () => false);
      expect(readdirSync(folder)).toEqual(["report.csv"]);
      expect(readFileSync(join(folder, "report.csv"), "utf8")).toBe("a,b\n1,2\n");
      expect(await evaluate("location.pathname")).toBe("/");
    } finally {
      held.close();
    }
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
