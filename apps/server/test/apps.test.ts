import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { Database } from "bun:sqlite";
import { removeMcpSchema } from "./fixtures/mcp-migration.ts";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MAX_APP_NAME_LENGTH, SkishesClient, type AppRecord, type StreamEvent } from "@skishes/protocol";
import { type App } from "../src/app.ts";
import { resolvePaths } from "../src/config.ts";
import { MAX_APP_VERSIONS, SCHEMA_VERSION, Store } from "../src/store.ts";
import { FakeHarness } from "../src/harness/fake.ts";
import { browserClient } from "./fixtures/browser-client.ts";
import { callTool } from "./fixtures/skishes-tools.ts";
import { seedDefaultAgent, testHosts } from "./fixtures/test-app.ts";
import { createMcpTransport } from "../src/mcp/client.ts";
import { mcpOutcomeKey } from "../src/store.ts";
import { MCP_FIXTURE_ENDPOINT, serveMcpAccountFixture } from "./fixtures/mcp-account.ts";
import { AppError, Apps } from "../src/apps.ts";
import { EventBus } from "../src/bus.ts";
import { lstatSync, renameSync, unlinkSync } from "node:fs";

const hosts = testHosts();

test("a flood of pages stays within the limits, and does not push out a page that Skishes knows", async () => {
  const { app, client, workspace } = start();
  writeApp(workspace, "zoo", "<title>Zoo</title>");
  await turn(app, client, "make a page");
  for (let n = 0; n < 250; n++) writeApp(workspace, `a-${n}`, `<title>${n}</title>`);
  const pages = await client.listApps("default");
  expect(pages).toHaveLength(200);
  expect(pages.map((page) => page.slug)).toContain("zoo");
});

test("large pages stop at a total size", async () => {
  const { client, workspace } = start();
  const big = "x".repeat(4.9 * 1024 * 1024);
  for (let n = 0; n < 12; n++) writeApp(workspace, `big-${n}`, `${n}${big}`);
  expect((await client.listApps("default")).length).toBe(10);
});

test("old versions of a page go once it has too many, and its latest one stays", () => {
  const store = new Store(":memory:");
  const add = (slug: string, html: string) => store.addAppVersion({ personId: "default", agentId: "a", slug, sha256: html.slice(0, 9), html, author: "agent", note: "" });
  add("still", "one version");
  for (let n = 1; n <= MAX_APP_VERSIONS + 5; n++) add("busy", `version ${n}`);
  const versions = store.listAppVersions("default", "a", "busy").map((item) => item.version);
  expect(versions).toHaveLength(MAX_APP_VERSIONS);
  expect([versions[0], versions.at(-1)]).toEqual([MAX_APP_VERSIONS + 5, 6]);

  // 60 versions of 5 MB pass the total for one agent. The old ones go before the page with one version.
  const big = "y".repeat(5 * 1024 * 1024);
  for (let n = 0; n < 60; n++) add("large", `${n}${big}`);
  expect(store.listAppVersions("default", "a", "large")).toHaveLength(49);
  expect(store.listAppVersions("default", "a", "still")).toHaveLength(1);
  expect(store.listAppVersions("default", "a", "busy")).toHaveLength(1);
  store.close();
}, 30_000);

function start(home?: string) {
  const harness = new FakeHarness();
  const host = hosts.start({ harnessOverride: "fake", harnesses: [harness] }, home);
  return { ...host, harness, workspace: join(host.paths.people, "default", "agents", "default", "workspace") };
}

function writeApp(workspace: string, slug: string, html: string): string {
  const folder = join(workspace, "apps", slug);
  mkdirSync(folder, { recursive: true });
  const path = join(folder, "index.html");
  writeFileSync(path, html);
  return path;
}

async function turn(app: App, client: SkishesClient, text: string): Promise<void> {
  const feed = await client.getFeed("default");
  await client.sendMessage(feed.thread.id, text);
  await app.chat.idle();
}

/** Starts a host whose agent saved the first budget app during a turn. */
async function startWithBudget() {
  const host = start();
  const file = writeApp(host.workspace, "budget", BUDGET_1);
  await turn(host.app, host.client, "Build a budget");
  return { ...host, file };
}

/** Runs `action` and waits for the first event of `type` that it causes. */
async function eventAfter(client: SkishesClient, type: StreamEvent["type"], action: () => Promise<unknown>): Promise<StreamEvent> {
  const controller = new AbortController();
  const stream = client.events(controller.signal)[Symbol.asyncIterator]();
  await stream.next();
  await action();
  try {
    for (;;) {
      const { value } = await stream.next();
      if (value?.type === type) return value;
    }
  } finally {
    controller.abort();
  }
}

function expectSandboxed(res: Response) {
  expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
  expect(res.headers.get("cache-control")).toBe("private, no-store");
  const csp = res.headers.get("content-security-policy") ?? "";
  expect(csp).toStartWith("sandbox allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox;");
  expect(csp).toContain("default-src 'none'");
  expect(csp).not.toContain("allow-same-origin");
}

/** An app's page as Skishes serves it: its doctype first, and the rest of the page after Skishes' bridge. */
function expectServed(text: string, page: string) {
  const doctype = "<!doctype html>";
  expect(text).toStartWith(doctype);
  expect(text).toContain(page.slice(doctype.length));
}

/**
 * Writes `html` to an app's page, as the agent would, in the middle of Skishes' next snapshot,
 * after Skishes has read the page. Returns whether the write happened.
 */
function writeDuringNextSnapshot(app: App, path: string, html: string): () => boolean {
  const store = app.store;
  const latest = store.latestAppVersions;
  let wrote = false;
  store.latestAppVersions = (personId, agentId) => {
    store.latestAppVersions = latest;
    writeFileSync(path, html);
    wrote = true;
    return latest.call(store, personId, agentId);
  };
  return () => wrote;
}

interface BridgePage {
  skishes: {
    callMcp(alias: string, args?: Record<string, unknown>): Promise<unknown>;
    records: {
      list(collection: string): Promise<unknown>;
      put(collection: string, data: unknown, id?: string): Promise<unknown>;
      onChange(listener: (collection: string) => void): () => void;
    };
  };
  /** What the page posted to its parent window. */
  posted: Array<{ message: unknown; targetOrigin: string; ports: MessagePort[] }>;
  /** Posts a message to the page's window from its parent, outside the bridge's channel. */
  forge(data: unknown): void;
}

/**
 * Runs the first script of a served app page, which is Skishes' bridge, with a stand-in for its
 * window and its parent. Without `inFrame`, the page is its own parent, as in a tab of its own.
 */
function runBridge(html: string, { inFrame = true } = {}): BridgePage {
  const script = /<script>([\s\S]*?)<\/script>/.exec(html)![1]!;
  const posted: BridgePage["posted"] = [];
  const listeners: Array<(event: unknown) => void> = [];
  const addEventListener = (type: string, listener: (event: unknown) => void) => {
    if (type === "message") listeners.push(listener);
  };
  const page: Record<string, unknown> = { addEventListener };
  const parent = inFrame
    ? { postMessage: (message: unknown, targetOrigin: string, ports: MessagePort[] = []) => posted.push({ message, targetOrigin, ports }) }
    : page;
  new Function("window", "self", "parent", "addEventListener", script)(page, page, parent, addEventListener);
  return {
    skishes: page.skishes as BridgePage["skishes"],
    posted,
    forge: (data) => {
      for (const listener of listeners) listener({ data, source: parent, origin: "null" });
    },
  };
}

const BUDGET_1 = "<!doctype html><title>\n  Monthly   budget </title><p>v1</p>";
const BUDGET_2 = "<!doctype html><title>Monthly budget</title><p>v2</p>";

describe("personal apps", () => {
  test("a turn saves version 1 of each app with the request as its note, and saves again only on change", async () => {
    const { app, client, workspace } = start();
    writeApp(workspace, "budget", BUDGET_1);

    await turn(app, client, "Build me a budget calculator\nwith categories");
    expect(await client.listApps("default")).toEqual([
      { agentId: "default", slug: "budget", name: "Monthly budget", version: 1, updatedAt: expect.any(Number) },
    ]);
    expect(await client.listAppVersions("default", "budget")).toEqual([
      { version: 1, author: "agent", note: "Build me a budget calculator", createdAt: expect.any(Number) },
    ]);

    await turn(app, client, "Thanks");
    expect((await client.listAppVersions("default", "budget")).map((v) => v.version)).toEqual([1]);

    writeApp(workspace, "budget", BUDGET_2);
    await turn(app, client, "x".repeat(200));
    const versions = await client.listAppVersions("default", "budget");
    expect(versions.map((v) => v.version)).toEqual([2, 1]);
    expect(versions[0]!.note).toHaveLength(80);
  });

  test("listing saves version 1 of an app that no turn has seen yet", async () => {
    const { client, workspace } = start();
    writeApp(workspace, "notes", "<p>No title</p>");
    expect(await client.listApps("default")).toMatchObject([{ slug: "notes", name: "notes", version: 1 }]);
    expect(await client.listApps("default")).toMatchObject([{ slug: "notes", version: 1 }]);
  });

  test("a page that repeats its title tag is listed quickly", async () => {
    const { client, workspace } = start();
    writeApp(workspace, "open", "<title>".repeat(150_000));
    writeApp(workspace, "closed", `${"<title".repeat(150_000)}>Plan</title>`);
    const started = performance.now();
    expect((await client.listApps("default")).map((app) => app.name).sort()).toEqual(["Plan", "open"]);
    expect(performance.now() - started).toBeLessThan(1000);
  });

  test("a thumbnail uses a saved revision and disables active content", async () => {
    const { client, workspace } = start();
    writeApp(workspace, "budget", BUDGET_1 +
      '<meta http-equiv="refresh" content="0;url=https://example.com">' +
      '<link rel="preconnect" href="https://example.com"><script>document.title = "Active"</script>');
    await client.listApps("default");
    writeApp(workspace, "budget", BUDGET_2);
    await client.listApps("default");

    const response = await fetch(client.appUrl("default", "budget", 1) + "?preview=1&bridge=valid_token_value_here");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-security-policy")).toStartWith("sandbox; default-src 'none';");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    const html = await response.text();
    expect(html).toContain("<p>v1</p>");
    expect(html).not.toContain("<p>v2</p>");
    expect(html).not.toContain("example.com");
    expect(html).not.toContain("<script");

    await client.deleteApp("default", "budget");
    expect((await fetch(client.appUrl("default", "budget", 1) + "?preview=1")).status).toBe(404);
  });

  test("a turn after an app's folder is removed tells clients that the apps changed", async () => {
    const { app, client, workspace } = await startWithBudget();
    rmSync(join(workspace, "apps", "budget"), { recursive: true });

    const event = await eventAfter(client, "apps.changed", () => turn(app, client, "Remove the budget"));
    expect(event).toEqual({ type: "apps.changed", agentId: "default" });
    expect(await client.listApps("default")).toEqual([]);
  });

  test("a scheduled run notes its task's name", async () => {
    const { app, client, workspace } = start();
    writeApp(workspace, "budget", BUDGET_1);
    const task = await client.createScheduledTask("default", {
      name: "Refresh budget",
      prompt: "Update the numbers",
      schedule: { type: "interval", everyMinutes: 60 },
    });
    await client.runScheduledTask(task.id);
    await app.chat.idle();
    expect(await client.listAppVersions("default", "budget")).toMatchObject([{ version: 1, note: "Refresh budget" }]);
  });

  test("only folders with a valid slug and a regular index.html are apps", async () => {
    const { app, client, workspace } = start();
    writeApp(workspace, "Budget", "<title>Bad slug</title>");
    writeApp(workspace, "-budget", "<title>Bad slug</title>");
    mkdirSync(join(workspace, "apps", "empty"), { recursive: true });
    mkdirSync(join(workspace, "apps", "linked"), { recursive: true });
    const secret = join(workspace, "secret.html");
    writeFileSync(secret, "<title>Secret</title>");
    symlinkSync(secret, join(workspace, "apps", "linked", "index.html"));
    mkdirSync(join(workspace, "apps", "folder", "index.html"), { recursive: true });
    writeApp(workspace, "tasks-2", "<title>Tasks</title>");

    await turn(app, client, "hello");
    expect((await client.listApps("default")).map((a) => a.slug)).toEqual(["tasks-2"]);
    await expect(client.listAppVersions("default", "linked")).rejects.toMatchObject({ status: 404 });
    await expect(client.listAppVersions("default", "empty")).rejects.toMatchObject({ status: 404 });
  });

  test("a named pipe or a page over 5 MB is not an app, and Skishes does not wait on the pipe", async () => {
    const { client, workspace } = start();
    writeApp(workspace, "board", BOARD);
    writeApp(workspace, "huge", `<title>Huge</title>${"x".repeat(5 * 1024 * 1024)}`);
    mkdirSync(join(workspace, "apps", "pipe"), { recursive: true });
    expect(Bun.spawnSync(["mkfifo", join(workspace, "apps", "pipe", "index.html")]).exitCode).toBe(0);

    expect((await client.listApps("default")).map((a) => a.slug)).toEqual(["board"]);
    for (const slug of ["pipe", "huge"]) {
      expect((await fetch(client.appUrl("default", slug))).status).toBe(404);
    }
  });

  test("restore writes the old page back and saves it as a new version by the person", async () => {
    const { app, client, workspace, file } = await startWithBudget();
    writeApp(workspace, "budget", BUDGET_2);
    await turn(app, client, "Make it blue");

    let restored: unknown;
    const event = await eventAfter(client, "apps.changed", async () => {
      restored = await client.restoreAppVersion("default", "budget", 1);
    });

    expect(restored).toMatchObject({ slug: "budget", version: 3 });
    expect(event).toEqual({ type: "apps.changed", agentId: "default" });
    expect(readFileSync(file, "utf8")).toBe(BUDGET_1);
    expect(await client.listAppVersions("default", "budget")).toMatchObject([
      { version: 3, author: "person", note: "Restored version 1" },
      { version: 2, author: "agent", note: "Make it blue" },
      { version: 1, author: "agent", note: "Build a budget" },
    ]);

    await turn(app, client, "hello");
    expect((await client.listAppVersions("default", "budget")).map((v) => v.version)).toEqual([3, 2, 1]);
    await expect(client.restoreAppVersion("default", "budget", 9)).rejects.toMatchObject({ status: 404 });
  });

  test("restore keeps an edit that no turn has saved yet as its own version", async () => {
    const { client, workspace } = await startWithBudget();
    writeApp(workspace, "budget", BUDGET_2);

    await client.restoreAppVersion("default", "budget", 1);
    const versions = await client.listAppVersions("default", "budget");
    expect(versions.map((v) => [v.version, v.author])).toEqual([[3, "person"], [2, "agent"], [1, "agent"]]);
    expectServed(await (await fetch(client.appUrl("default", "budget", 2))).text(), BUDGET_2);
  });

  test("the app page and each version are served in the widget sandbox", async () => {
    const { client, workspace } = await startWithBudget();
    writeApp(workspace, "budget", BUDGET_2);

    const page = await fetch(client.appUrl("default", "budget"));
    expect(page.status).toBe(200);
    expectSandboxed(page);
    expectServed(await page.text(), BUDGET_2);

    const old = await fetch(client.appUrl("default", "budget", 1));
    expect(old.status).toBe(200);
    expectSandboxed(old);
    expectServed(await old.text(), BUDGET_1);

    for (const path of ["missing", "budget/versions/7", "budget/versions/0", "budget/versions/one", "Budget"]) {
      expect((await fetch(`${client.baseUrl}/api/agents/default/apps/${path}`)).status).toBe(404);
    }
  });

  test("another person cannot see or restore an agent's apps", async () => {
    const { app, url, workspace } = start();
    writeApp(workspace, "budget", BUDGET_1);
    const owner = browserClient(url).client;
    await owner.updateAccount({ username: "owner", newPassword: "owner-password-1" });
    const alex = browserClient(url).client;
    const created = await owner.createPerson({ name: "Alex", username: "alex", password: "alex-password-1" });
    seedDefaultAgent(app, created.person.id);
    await alex.login({ username: "alex", password: "alex-password-1" });
    expect(await owner.listApps("default")).toHaveLength(1);

    await expect(owner.listApps("nobody")).rejects.toMatchObject({ status: 404 });
    expect(await alex.listApps("default")).toEqual([]);
    await expect(alex.listAppVersions("default", "budget")).rejects.toMatchObject({ status: 404 });
    await expect(alex.restoreAppVersion("default", "budget", 1)).rejects.toMatchObject({ status: 404 });
    await expect(alex.renameApp("default", "budget", { name: "Alex's budget" })).rejects.toMatchObject({ status: 404 });
    await expect(alex.deleteApp("default", "budget")).rejects.toMatchObject({ status: 404 });
    expect(await owner.listApps("default")).toMatchObject([{ name: "Monthly budget" }]);
  });

  test("deleting an agent deletes its versions", async () => {
    const { app, client, workspace } = await startWithBudget();
    writeApp(workspace, "budget", BUDGET_2);
    await turn(app, client, "Change it");
    expect((await client.listApps("default"))[0]!.version).toBe(2);

    await client.deleteAgent("default");
    seedDefaultAgent(app);
    writeApp(workspace, "budget", BUDGET_2);
    expect(await client.listAppVersions("default", "budget")).toMatchObject([{ version: 1 }]);
  });

  test("a restore without the client header is refused", async () => {
    const { url } = await startWithBudget();
    const res = await fetch(`${url}/api/agents/default/apps/budget/versions/1/restore`, { method: "POST" });
    expect(res.status).toBe(403);
  });
});

/** A reply in a new thread with the default agent, with `html` attached to it as `name`. */
async function replyWithPage(app: App, client: SkishesClient, html: string, name: string, type = "text/html") {
  const thread = await client.createThread({ agentId: "default" });
  await client.sendMessage(thread.id, "Make me a chart");
  await app.chat.idle();
  const reply = (await client.getThread(thread.id)).messages.find((message) => message.role === "assistant")!;
  return client.uploadAttachment(thread.id, new Blob([html], { type }), name, reply.id);
}

describe("app folders that change during a write", () => {
  /** Apps on their own store, with a hook that runs while a write holds the app's folder open. */
  function setup(duringWrite: (folder: string) => void) {
    const root = mkdtempSync(join(tmpdir(), "skishes-app-race-"));
    const workspace = join(root, "agent", "workspace");
    const outside = join(root, "outside");
    mkdirSync(workspace, { recursive: true });
    mkdirSync(outside);
    writeFileSync(join(outside, "index.html"), "precious");
    const store = new Store(join(root, "skishes.db"));
    const apps = new Apps(store, new EventBus(), { duringWrite });
    const agent = { id: "default", personId: "default", workspace };
    writeApp(workspace, "budget", BUDGET_1);
    apps.snapshot(agent, "Build a budget");
    writeApp(workspace, "budget", BUDGET_2);
    apps.snapshot(agent, "Make it blue");
    return { root, workspace, outside, apps, agent, close: () => { store.close(); rmSync(root, { recursive: true, force: true }); } };
  }

  test("a folder swapped for a link during a restore cannot move the page outside the workspace", () => {
    let outside = "";
    const host = setup((folder) => {
      renameSync(folder, `${folder}-moved`);
      symlinkSync(outside, folder);
    });
    outside = host.outside;
    try {
      host.apps.restore(host.agent, "budget", 1);
      expect(readFileSync(join(host.outside, "index.html"), "utf8")).toBe("precious");
      // The page went into the folder that Skishes opened, wherever the agent moved it.
      expect(readFileSync(join(host.workspace, "apps", "budget-moved", "index.html"), "utf8")).toBe(BUDGET_1);
    } finally {
      host.close();
    }
  });

  test("a link put in the page's place is refused, and the file that it names is unchanged", () => {
    let outside = "";
    const host = setup((folder) => {
      unlinkSync(join(folder, "index.html"));
      symlinkSync(join(outside, "index.html"), join(folder, "index.html"));
    });
    outside = host.outside;
    try {
      expect(() => host.apps.restore(host.agent, "budget", 1)).toThrow(AppError);
      expect(readFileSync(join(host.outside, "index.html"), "utf8")).toBe("precious");
      expect(lstatSync(join(host.workspace, "apps", "budget", "index.html")).isSymbolicLink()).toBe(true);
      // No temporary file is left beside the workspace.
      expect(readdirSync(join(host.root, "agent"))).toEqual(["workspace"]);
    } finally {
      host.close();
    }
  });

  test("a page that the agent deletes during a restore is written again", () => {
    const host = setup((folder) => unlinkSync(join(folder, "index.html")));
    try {
      expect(host.apps.restore(host.agent, "budget", 1)).toMatchObject({ slug: "budget", version: 3 });
      expect(readFileSync(join(host.workspace, "apps", "budget", "index.html"), "utf8")).toBe(BUDGET_1);
    } finally {
      host.close();
    }
  });

  test("a folder put in the page's place is refused", () => {
    const host = setup((folder) => {
      unlinkSync(join(folder, "index.html"));
      mkdirSync(join(folder, "index.html"));
    });
    try {
      expect(() => host.apps.restore(host.agent, "budget", 1)).toThrow(AppError);
    } finally {
      host.close();
    }
  });
});

describe("editing apps", () => {
  test("a thread about an app keeps its slug, and its turns tell the agent where the app is", async () => {
    const { app, client, harness, workspace } = start();
    writeApp(workspace, "budget", BUDGET_1);

    const thread = await client.createThread({ agentId: "default", app: "budget" });
    expect(thread).toMatchObject({ app: "budget", source: "chat" });
    expect((await client.listThreads()).find((t) => t.id === thread.id)?.app).toBe("budget");
    await client.sendMessage(thread.id, "Make it blue");
    await app.chat.idle();
    const appInstructions = harness.requests.at(-1)!.instructions;
    expect(appInstructions).toContain('the person\'s page "Monthly budget" at apps/budget/index.html');
    expect(appInstructions).toContain('await skishes.records.list("cards")');

    const plain = await client.createThread({ agentId: "default" });
    expect(plain.app).toBeNull();
    await client.sendMessage(plain.id, "Hello");
    await app.chat.idle();
    const plainInstructions = harness.requests.at(-1)!.instructions;
    expect(plainInstructions).not.toContain("apps/budget/index.html");
    expect(plainInstructions).toContain("lowercase letters, digits, and hyphens");
    expect(plainInstructions).toContain("prefers-color-scheme");
    expect(plainInstructions).toContain("[Page name](/a/default/pages/<slug>)");
    expect(plainInstructions).toContain('await skishes.records.list("cards")');
    expect(plainInstructions).toContain("createdAt, updatedAt");
  });

  test("a thread cannot name an app that is not a slug or that the agent does not have", async () => {
    const { client, workspace } = start();
    writeApp(workspace, "budget", BUDGET_1);
    await expect(client.createThread({ agentId: "default", app: "Budget!" })).rejects.toMatchObject({ status: 400 });
    await expect(client.createThread({ agentId: "default", app: "" })).rejects.toMatchObject({ status: 400 });
    await expect(client.createThread({ agentId: "default", app: "tasks" })).rejects.toMatchObject({ status: 404 });
    expect(await client.listThreads()).toEqual([]);
  });

  test("saving the source writes the page and saves a version by the person", async () => {
    const { client, file } = await startWithBudget();

    expect(await client.getAppSource("default", "budget")).toEqual({ html: BUDGET_1, version: 1 });
    let saved: unknown;
    const event = await eventAfter(client, "apps.changed", async () => {
      saved = await client.saveAppSource("default", "budget", { html: BUDGET_2, baseVersion: 1 });
    });

    expect(saved).toMatchObject({ slug: "budget", name: "Monthly budget", version: 2 });
    expect(event).toEqual({ type: "apps.changed", agentId: "default" });
    expect(readFileSync(file, "utf8")).toBe(BUDGET_2);
    expect(await client.getAppSource("default", "budget")).toEqual({ html: BUDGET_2, version: 2 });
    expect(await client.listAppVersions("default", "budget")).toMatchObject([
      { version: 2, author: "person", note: "Edited the source" },
      { version: 1, author: "agent" },
    ]);
  });

  test("the source shows an agent change that no turn has saved yet as the latest version", async () => {
    const { client, workspace } = await startWithBudget();
    writeApp(workspace, "budget", BUDGET_2);
    expect(await client.getAppSource("default", "budget")).toEqual({ html: BUDGET_2, version: 2 });
  });

  test("a source edit that started before the agent's change is refused and leaves the page alone", async () => {
    const { app, client, workspace, file } = await startWithBudget();
    const { version } = await client.getAppSource("default", "budget");
    writeApp(workspace, "budget", BUDGET_2);
    await turn(app, client, "Make it blue");

    await expect(
      client.saveAppSource("default", "budget", { html: "<title>Mine</title>", baseVersion: version }),
    ).rejects.toMatchObject({ status: 409, message: expect.stringContaining("The agent changed this page") });
    expect(readFileSync(file, "utf8")).toBe(BUDGET_2);
    expect((await client.listAppVersions("default", "budget")).map((v) => v.version)).toEqual([2, 1]);

    writeApp(workspace, "budget", BUDGET_1);
    await expect(
      client.saveAppSource("default", "budget", { html: "<title>Mine</title>", baseVersion: 2 }),
    ).rejects.toMatchObject({ status: 409 });
    expect(readFileSync(file, "utf8")).toBe(BUDGET_1);
  });

  test("an agent change that lands while the person saves the source becomes a version, and the save is refused", async () => {
    const { app, client, workspace, file } = await startWithBudget();
    const wrote = writeDuringNextSnapshot(app, file, BUDGET_2);

    await expect(
      client.saveAppSource("default", "budget", { html: "<title>Mine</title>", baseVersion: 1 }),
    ).rejects.toMatchObject({ status: 409, message: expect.stringContaining("The agent changed this page") });
    expect(wrote()).toBe(true);
    expect(readFileSync(file, "utf8")).toBe(BUDGET_2);
    expect(await client.listAppVersions("default", "budget")).toMatchObject([{ version: 2, author: "agent" }, { version: 1 }]);
    expect(readdirSync(join(workspace, "apps", "budget"))).toEqual(["index.html"]);
  });

  test("an agent change that lands during a restore is saved as a version before the restore", async () => {
    const { app, client, file } = await startWithBudget();
    const agentChange = "<!doctype html><title>Monthly budget</title><p>agent</p>";
    const wrote = writeDuringNextSnapshot(app, file, agentChange);

    expect(await client.restoreAppVersion("default", "budget", 1)).toMatchObject({ version: 3 });
    expect(wrote()).toBe(true);
    expect(readFileSync(file, "utf8")).toBe(BUDGET_1);
    expect(await client.listAppVersions("default", "budget")).toMatchObject([
      { version: 3, author: "person", note: "Restored version 1" },
      { version: 2, author: "agent" },
      { version: 1, author: "agent" },
    ]);
    expectServed(await (await fetch(client.appUrl("default", "budget", 2))).text(), agentChange);
  });

  test("a source edit must be a page of at most 5 MB for an app that exists", async () => {
    const { client, url } = await startWithBudget();
    for (const html of ["", "  \n", "x".repeat(5 * 1024 * 1024 + 1)]) {
      await expect(client.saveAppSource("default", "budget", { html, baseVersion: 1 })).rejects.toMatchObject({ status: 400 });
    }
    await expect(client.saveAppSource("default", "tasks", { html: BUDGET_2, baseVersion: 1 })).rejects.toMatchObject({ status: 404 });
    await expect(client.getAppSource("default", "tasks")).rejects.toMatchObject({ status: 404 });
    const bad = await fetch(`${url}/api/agents/default/apps/budget/source`, {
      method: "PUT",
      headers: { "x-skishes-client": "1", "content-type": "application/json" },
      body: JSON.stringify({ html: BUDGET_2 }),
    });
    expect(bad.status).toBe(400);
    expect((await client.listAppVersions("default", "budget")).map((v) => v.version)).toEqual([1]);
  });

  test("keeping a widget makes an app from its page as version 1", async () => {
    const { app, client, workspace } = start();
    const page = "<!doctype html><title>Spending — November</title><p>Chart</p>";
    const attachment = await replyWithPage(app, client, page, "chart.html");

    let kept: unknown;
    const event = await eventAfter(client, "apps.changed", async () => {
      kept = await client.keepAttachmentAsApp(attachment.id);
    });

    expect(kept).toMatchObject({ agentId: "default", slug: "spending-november", name: "Spending — November", version: 1 });
    expect(event).toEqual({ type: "apps.changed", agentId: "default" });
    expect(readFileSync(join(workspace, "apps", "spending-november", "index.html"), "utf8")).toBe(page);
    expect(await client.listAppVersions("default", "spending-november")).toMatchObject([
      { version: 1, author: "person", note: "Kept from a reply" },
    ]);
  });

  test("keeping a widget never reuses an app's folder or slug", async () => {
    const { app, client, workspace } = start();
    writeApp(workspace, "chart", "<title>Agent's chart</title>");
    mkdirSync(join(workspace, "apps", "chart-2"), { recursive: true });
    await turn(app, client, "hello");
    const untitled = await replyWithPage(app, client, "<p>No title</p>", "chart.html");

    expect(await client.keepAttachmentAsApp(untitled.id)).toMatchObject({ slug: "chart-3", name: "chart-3", version: 1 });
    expect(await client.keepAttachmentAsApp(untitled.id)).toMatchObject({ slug: "chart-4", version: 1 });
    expect(readFileSync(join(workspace, "apps", "chart", "index.html"), "utf8")).toBe("<title>Agent's chart</title>");

    rmSync(join(workspace, "apps", "chart"), { recursive: true });
    expect(await client.keepAttachmentAsApp(untitled.id)).toMatchObject({ slug: "chart-5", version: 1 });

    const symbols = await replyWithPage(app, client, "<title>!!!</title>", "???.html");
    expect(await client.keepAttachmentAsApp(symbols.id)).toMatchObject({ slug: "app", version: 1 });
  });

  test("keeping a widget never takes the slug of a removed app that still has records", async () => {
    const { app, client, workspace } = start();
    writeApp(workspace, "notes", "<title>Notes</title>");
    await client.putAppRecord("default", "notes", "items", { data: { text: "Old note" } });
    rmSync(join(workspace, "apps", "notes"), { recursive: true });
    const page = await replyWithPage(app, client, "<title>Notes</title>", "notes.html");
    expect(app.store.latestAppVersions("default", "default").has("notes")).toBe(false);

    expect(await client.keepAttachmentAsApp(page.id)).toMatchObject({ slug: "notes-2", version: 1 });
    expect(await client.listAppRecordCollections("default", "notes-2")).toEqual([]);
  });

  test("only an HTML attachment on the person's own thread can become an app", async () => {
    const { app, client, url, workspace } = start();
    const text = await replyWithPage(app, client, "<title>Notes</title>", "notes.txt", "text/plain");
    await expect(client.keepAttachmentAsApp(text.id)).rejects.toMatchObject({ status: 400 });
    expect(existsSync(join(workspace, "apps", "notes"))).toBe(false);

    const page = await replyWithPage(app, client, "<title>Chart</title>", "chart.html");
    const owner = browserClient(url).client;
    await owner.updateAccount({ username: "owner", newPassword: "owner-password-1" });
    const created = await owner.createPerson({ name: "Alex", username: "alex", password: "alex-password-1" });
    seedDefaultAgent(app, created.person.id);
    const alex = browserClient(url).client;
    await alex.login({ username: "alex", password: "alex-password-1" });
    await expect(alex.keepAttachmentAsApp(page.id)).rejects.toMatchObject({ status: 404 });
    expect(await alex.listApps("default")).toEqual([]);
    expect(await owner.listApps("default")).toEqual([]);
  });

  test("an existing database gains the app column, and its threads are about no app", () => {
    const path = join(mkdtempSync(join(tmpdir(), "skishes-migrate-")), "skishes.db");
    const before = new Store(path);
    const thread = before.createThread({ title: "Old", agentId: "default", harness: "fake", model: null, effort: null, fast: false });
    before.close();
    const v24 = new Database(path);
    v24.run("ALTER TABLE threads DROP COLUMN app");
    v24.run("DROP TABLE app_records");
    v24.run("DROP TABLE app_settings");
    v24.run("ALTER TABLE messages DROP COLUMN reactions");
    removeMcpSchema(v24);
    v24.run("PRAGMA user_version = 24");
    v24.close();

    const store = new Store(path);
    expect(store.db.query("PRAGMA user_version").get()).toEqual({ user_version: SCHEMA_VERSION });
    expect(store.getThread(thread.id)).toMatchObject({ title: "Old", app: null });
    const about = store.createThread({ title: "New", agentId: "default", harness: "fake", model: null, effort: null, fast: false, app: "budget" });
    expect(store.getThread(about.id)!.app).toBe("budget");
    store.close();
  });
});

describe("managing apps", () => {
  test("an older app keeps its page, versions, and records when renamed", async () => {
    const home = mkdtempSync(join(tmpdir(), "skishes-migrate-"));
    const path = resolvePaths({ SKISHES_HOME: home }).db;
    const before = new Store(path);
    const key = { personId: "default", agentId: "default", slug: "budget" };
    const sha256 = Bun.CryptoHasher.hash("sha256", BUDGET_1, "hex");
    const version = before.addAppVersion({ ...key, sha256, html: BUDGET_1, author: "agent", note: "Created the budget" });
    const record = before.putAppRecord(key, "expenses", "rent", '{"amount":1000}');
    before.close();
    const old = new Database(path);
    old.run("DROP TABLE app_settings");
    old.run("ALTER TABLE messages DROP COLUMN reactions");
    removeMcpSchema(old);
    old.run("PRAGMA user_version = 26");
    old.close();
    const { app, client, harness, workspace } = start(home);
    const file = writeApp(workspace, "budget", BUDGET_1);
    const original = (await client.listApps("default"))[0]!;
    expect(original).toMatchObject({ name: "Monthly budget", version: 1, updatedAt: version.createdAt });
    const versions = await client.listAppVersions("default", "budget");

    const event = await eventAfter(client, "apps.changed", async () => {
      const renamed = await client.renameApp("default", "budget", { name: "  Family budget  " });
      expect(renamed).toEqual({ ...original, name: "Family budget" });
    });
    expect(event).toEqual({ type: "apps.changed", agentId: "default" });
    expect(await client.listApps("default")).toMatchObject([{ slug: "budget", name: "Family budget", version: 1 }]);
    expect(readFileSync(file, "utf8")).toBe(BUDGET_1);
    expect(await client.listAppVersions("default", "budget")).toEqual(versions);
    expect(await client.listAppRecords("default", "budget", "expenses")).toEqual([record]);

    const thread = await client.createThread({ agentId: "default", app: "budget" });
    await client.sendMessage(thread.id, "Check the budget");
    await app.chat.idle();
    expect(harness.requests.at(-1)?.instructions).toContain('page "Family budget" at apps/budget/index.html');
    const saved = await client.saveAppSource("default", "budget", { html: BUDGET_2, baseVersion: 1 });
    expect(saved).toMatchObject({ slug: "budget", name: "Family budget", version: 2 });
    expect(await client.restoreAppVersion("default", "budget", 1)).toMatchObject({
      slug: "budget", name: "Family budget", version: 3,
    });
  });

  test("rename refuses blank, oversized, and non-string names", async () => {
    const { client, url, workspace } = start();
    writeApp(workspace, "budget", BUDGET_1);
    for (const name of [" ", "x".repeat(MAX_APP_NAME_LENGTH + 1), 7]) {
      const response = await fetch(`${url}/api/agents/default/apps/budget`, {
        method: "PATCH",
        headers: { "content-type": "application/json", "x-skishes-client": "test" },
        body: JSON.stringify({ name }),
      });
      expect(response.status).toBe(400);
    }
    expect(await client.listApps("default")).toMatchObject([{ name: "Monthly budget" }]);
  });

  test("delete retires the address and clears its saved data, leaving the conversation and workspace page", async () => {
    const { app, client, harness, workspace } = start();
    const key = { personId: "default", agentId: "default", slug: "monthly-budget" };
    const file = writeApp(workspace, key.slug, BUDGET_1);
    writeApp(workspace, "other", "<title>Other</title>");
    const otherRecord = await client.putAppRecord("default", "other", "expenses", { data: { amount: 5 } });
    await client.putAppRecord("default", key.slug, "expenses", { data: { amount: 1000 } });
    const renamed = await client.renameApp("default", key.slug, { name: "Family budget" });
    expect(renamed).toMatchObject({ slug: key.slug, name: "Family budget", version: 1 });
    expect(await client.listAppVersions("default", key.slug)).toMatchObject([{ version: 1, author: "agent" }]);
    const thread = await client.createThread({ agentId: "default", app: key.slug });
    const event = await eventAfter(client, "apps.changed", () => client.deleteApp("default", key.slug));
    expect(event).toEqual({ type: "apps.changed", agentId: "default" });
    await client.deleteApp("default", key.slug);
    await expect(client.deleteApp("default", "missing")).rejects.toMatchObject({ status: 404 });
    expect(await client.listApps("default")).toMatchObject([{ slug: "other" }]);
    expect(await client.listAppRecords("default", "other", "expenses")).toEqual([otherRecord]);
    expect(readFileSync(file, "utf8")).toBe(BUDGET_1);
    expect(app.store.listAppVersions(key.personId, key.agentId, key.slug)).toEqual([]);
    expect(app.store.listAppRecordCollections(key)).toEqual([]);
    expect((await fetch(client.appUrl("default", key.slug))).status).toBe(404);
    expect((await fetch(client.appUrl("default", key.slug, 1))).status).toBe(404);
    await expect(client.getAppSource("default", key.slug)).rejects.toMatchObject({ status: 404 });
    await expect(client.renameApp("default", key.slug, { name: "Restored" })).rejects.toMatchObject({ status: 404 });
    await expect(client.putAppRecord("default", key.slug, "expenses", { data: {} })).rejects.toMatchObject({ status: 404 });
    await expect(client.createThread({ agentId: "default", app: key.slug })).rejects.toMatchObject({ status: 404 });
    await client.sendMessage(thread.id, "What was I working on?");
    await app.chat.idle();
    expect((await client.getThread(thread.id)).thread.app).toBe(key.slug);
    expect(harness.requests.at(-1)?.instructions).not.toContain("apps/monthly-budget/index.html");

    rmSync(join(workspace, "apps", key.slug), { recursive: true });
    const page = await replyWithPage(app, client, BUDGET_1, "budget.html");
    const kept = await client.keepAttachmentAsApp(page.id);
    expect(kept).toMatchObject({ slug: "monthly-budget-2", name: "Monthly budget", version: 1 });
    expect(await client.listAppRecordCollections("default", kept.slug)).toEqual([]);
    writeApp(workspace, key.slug, BUDGET_2);
    expect(await client.listApps("default")).toMatchObject([{ slug: kept.slug }, { slug: "other" }]);
  });
});

const BOARD = "<!doctype html><title>Board</title><p>Cards</p>";

describe("app data", () => {
  test("records are written, replaced, listed oldest first, and deleted through the API", async () => {
    const { client, workspace } = start();
    writeApp(workspace, "board", BOARD);

    const taxes = await client.putAppRecord("default", "board", "cards", { data: { title: "Taxes", column: "todo" } });
    expect(taxes).toEqual({
      id: expect.any(String),
      data: { title: "Taxes", column: "todo" },
      createdAt: expect.any(Number),
      updatedAt: taxes.createdAt,
    });
    const dentist = await client.putAppRecord("default", "board", "cards", { data: { title: "Dentist" } }, "dentist");
    await client.putAppRecord("default", "board", "columns", { data: { name: "Done" } }, "done");
    await Bun.sleep(2);
    const moved = await client.putAppRecord("default", "board", "cards", { data: { title: "Taxes", column: "done" } }, taxes.id);
    expect(moved.createdAt).toBe(taxes.createdAt);
    expect(moved.updatedAt).toBeGreaterThan(taxes.updatedAt);

    expect(await client.listAppRecords("default", "board", "cards")).toEqual([moved, dentist]);
    expect(await client.listAppRecordCollections("default", "board")).toEqual([
      { collection: "cards", count: 2 },
      { collection: "columns", count: 1 },
    ]);

    await client.deleteAppRecord("default", "board", "cards", "dentist");
    expect((await client.listAppRecords("default", "board", "cards")).map((record) => record.id)).toEqual([taxes.id]);
    await expect(client.deleteAppRecord("default", "board", "cards", "dentist")).rejects.toMatchObject({ status: 404 });
    expect(await client.listAppRecords("default", "board", "empty")).toEqual([]);
  });

  test("an ID with any characters reaches its record", async () => {
    const { client, workspace } = start();
    writeApp(workspace, "board", BOARD);
    const id = "card 1/2?x=#é%";
    await client.putAppRecord("default", "board", "cards", { data: { title: "Odd" } }, id);
    expect((await client.listAppRecords("default", "board", "cards")).map((record) => record.id)).toEqual([id]);
    await client.deleteAppRecord("default", "board", "cards", id);
    expect(await client.listAppRecords("default", "board", "cards")).toEqual([]);
  });

  test("Skishes refuses a bad collection, ID, or data, and records of an app that does not exist", async () => {
    const { client, workspace } = start();
    writeApp(workspace, "board", BOARD);
    const put = (collection: string, data: unknown, id?: string) =>
      client.putAppRecord("default", "board", collection, { data } as { data: Record<string, unknown> }, id);

    for (const collection of ["Cards", "_cards", "c".repeat(41)]) {
      await expect(put(collection, { title: "x" })).rejects.toMatchObject({ status: 400 });
      await expect(client.listAppRecords("default", "board", collection)).rejects.toMatchObject({ status: 400 });
    }
    for (const data of [null, "card", 7, ["card"], undefined]) {
      await expect(put("cards", data)).rejects.toMatchObject({ status: 400 });
    }
    await expect(put("cards", { title: "x".repeat(64 * 1024) })).rejects.toMatchObject({ status: 400 });
    await expect(put("cards", { title: "x" }, "i".repeat(101))).rejects.toMatchObject({ status: 400 });
    expect(await put("cards", { title: "x" }, "i".repeat(100))).toMatchObject({ id: "i".repeat(100) });
    expect(await client.listAppRecordCollections("default", "board")).toEqual([{ collection: "cards", count: 1 }]);

    await expect(client.putAppRecord("default", "missing", "cards", { data: { title: "x" } })).rejects.toMatchObject({ status: 404 });
    await expect(client.listAppRecords("default", "missing", "cards")).rejects.toMatchObject({ status: 404 });
    await expect(client.listAppRecordCollections("default", "missing")).rejects.toMatchObject({ status: 404 });
  });

  test("an app holds at most 10,000 records, and a full app can still change the ones it has", async () => {
    const { app, client, workspace } = start();
    writeApp(workspace, "board", BOARD);
    const key = { personId: "default", agentId: "default", slug: "board" };
    app.store.db.transaction(() => {
      for (let i = 0; i < 10_000; i++) app.store.putAppRecord(key, i % 2 ? "cards" : "notes", `r${i}`, "{}");
    })();

    await expect(client.putAppRecord("default", "board", "cards", { data: { title: "One more" } })).rejects.toMatchObject({ status: 400 });
    expect(await client.putAppRecord("default", "board", "cards", { data: { title: "Changed" } }, "r1")).toMatchObject({ id: "r1" });
  });

  test("an app holds at most 20 MB of record data, and a rewrite counts only its change in size", async () => {
    const { app, client, workspace } = start();
    writeApp(workspace, "board", BOARD);
    const key = { personId: "default", agentId: "default", slug: "board" };
    const full = { t: "x".repeat(64 * 1024 - 8) };
    expect(JSON.stringify(full).length).toBe(64 * 1024);
    app.store.db.transaction(() => {
      for (let i = 0; i < 320; i++) app.store.putAppRecord(key, "notes", `n${i}`, JSON.stringify(full));
    })();
    const put = (data: Record<string, unknown>, id?: string) => client.putAppRecord("default", "board", "notes", { data }, id);

    await expect(put({})).rejects.toMatchObject({ status: 400, message: expect.stringContaining("20 MB") });
    expect(await put(full, "n0")).toMatchObject({ id: "n0" });
    expect(await put({ t: "small" }, "n1")).toMatchObject({ id: "n1" });
    const freed = 64 * 1024 - JSON.stringify({ t: "small" }).length;
    expect(await put({ t: "x".repeat(freed - 8) }, "new")).toMatchObject({ id: "new" });
    await expect(put({})).rejects.toMatchObject({ status: 400 });
    await expect(put({ t: "x".repeat(freed - 7) }, "new")).rejects.toMatchObject({ status: 400 });
  });

  test("a record ID must be well-formed text", async () => {
    const { app, client, harness, workspace } = start();
    writeApp(workspace, "board", BOARD);
    await turn(app, client, "Make me a board");
    const request = harness.requests.at(-1)!;
    for (const id of ["\uD800", "card \uDC00", "\uDC00\uD800"]) {
      expect((await callTool(request, "app_records_put", { app: "board", collection: "cards", id, data: {} })).isError).toBe(true);
      expect((await callTool(request, "app_records_delete", { app: "board", collection: "cards", id })).isError).toBe(true);
    }
    expect((await callTool(request, "app_records_put", { app: "board", collection: "cards", id: "card \uD83D\uDE00", data: {} })).isError).toBe(false);
    expect(await client.listAppRecordCollections("default", "board")).toEqual([{ collection: "cards", count: 1 }]);
  });

  test("a write without the client header is refused", async () => {
    const { url, workspace } = start();
    writeApp(workspace, "board", BOARD);
    const res = await fetch(`${url}/api/agents/default/apps/board/records/cards`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ data: { title: "x" } }),
    });
    expect(res.status).toBe(403);
  });

  test("another person cannot read or write an agent's records", async () => {
    const { app, url, workspace } = start();
    writeApp(workspace, "board", BOARD);
    const owner = browserClient(url).client;
    await owner.updateAccount({ username: "owner", newPassword: "owner-password-1" });
    await owner.putAppRecord("default", "board", "cards", { data: { title: "Taxes" } }, "taxes");
    const created = await owner.createPerson({ name: "Alex", username: "alex", password: "alex-password-1" });
    seedDefaultAgent(app, created.person.id);
    const alex = browserClient(url).client;
    await alex.login({ username: "alex", password: "alex-password-1" });

    await expect(alex.listAppRecords("default", "board", "cards")).rejects.toMatchObject({ status: 404 });
    await expect(alex.putAppRecord("default", "board", "cards", { data: { title: "Mine" } }, "taxes")).rejects.toMatchObject({
      status: 404,
    });
    await expect(alex.deleteAppRecord("default", "board", "cards", "taxes")).rejects.toMatchObject({ status: 404 });
    expect(await owner.listAppRecords("default", "board", "cards")).toMatchObject([{ id: "taxes", data: { title: "Taxes" } }]);
  });

  test("the agent's tools change the same records that the page reads, and clients hear about each change", async () => {
    const { app, client, harness, workspace } = start();
    writeApp(workspace, "board", BOARD);
    await turn(app, client, "Make me a board");
    const request = harness.requests.at(-1)!;
    expect(request.instructions).toContain("skishes.records");

    const putEvent = await eventAfter(client, "app.records.changed", () =>
      callTool(request, "app_records_put", {
        app: "board",
        collection: "cards",
        id: "dentist",
        data: { title: "Dentist", column: "todo" },
      }),
    );
    expect(putEvent).toEqual({ type: "app.records.changed", agentId: "default", slug: "board", collection: "cards" });
    expect(await client.listAppRecords("default", "board", "cards")).toMatchObject([{ id: "dentist", data: { column: "todo" } }]);

    await client.putAppRecord("default", "board", "cards", { data: { title: "Dentist", column: "done" } }, "dentist");
    const listed = await callTool(request, "app_records_list", { app: "board", collection: "cards" });
    expect((listed.data.records as AppRecord[]).map((record) => record.data)).toEqual([{ title: "Dentist", column: "done" }]);
    expect((await callTool(request, "app_records_list", { app: "board" })).data).toEqual({
      collections: [{ collection: "cards", count: 1 }],
    });

    const deleteEvent = await eventAfter(client, "app.records.changed", () =>
      callTool(request, "app_records_delete", { app: "board", collection: "cards", id: "dentist" }),
    );
    expect(deleteEvent).toMatchObject({ slug: "board", collection: "cards" });
    expect(await client.listAppRecords("default", "board", "cards")).toEqual([]);

    expect(await callTool(request, "app_records_put", { app: "nope", collection: "cards", data: {} })).toMatchObject({
      isError: true,
      text: "There is no such page.",
    });
    expect((await callTool(request, "app_records_put", { app: "board", collection: "cards", data: [1] })).isError).toBe(true);

    for (let index = 0; index < 205; index++) {
      await client.putAppRecord("default", "board", "notes", { data: { index } }, `n${index}`);
    }
    const first = await callTool(request, "app_records_list", { app: "board", collection: "notes" });
    expect(first.data.records).toHaveLength(200);
    expect(first.data).toMatchObject({ total: 205, nextOffset: 200 });
    const rest = await callTool(request, "app_records_list", { app: "board", collection: "notes", offset: 200 });
    expect((rest.data.records as AppRecord[]).map((record) => record.id)).toEqual(["n200", "n201", "n202", "n203", "n204"]);
    expect(rest.data.nextOffset).toBeUndefined();
  });

  test("deleting an agent or a person deletes their records", async () => {
    const { app, client, url, workspace } = start();
    writeApp(workspace, "board", BOARD);
    await client.putAppRecord("default", "board", "cards", { data: { title: "Taxes" } });
    await client.deleteAgent("default");
    seedDefaultAgent(app);
    writeApp(workspace, "board", BOARD);
    expect(await client.listAppRecordCollections("default", "board")).toEqual([]);

    const owner = browserClient(url).client;
    await owner.updateAccount({ username: "owner", newPassword: "owner-password-1" });
    const created = await owner.createPerson({ name: "Alex", username: "alex", password: "alex-password-1" });
    const alexBoard = { personId: created.person.id, agentId: "default", slug: "board" };
    app.store.putAppRecord(alexBoard, "cards", "taxes", "{}");
    await owner.deletePerson(created.person.id);
    expect(app.store.listAppRecordCollections(alexBoard)).toEqual([]);
  });

  test("an app's page and its versions get window.skishes before their own scripts", async () => {
    const { app, client, workspace } = start();
    writeApp(workspace, "board", BOARD);
    await turn(app, client, "Make me a board");
    for (const url of [client.appUrl("default", "board"), client.appUrl("default", "board", 1)]) {
      const html = await (await fetch(url)).text();
      expect(html).toStartWith("<!doctype html><script>");
      expect(html.indexOf("window.skishes=")).toBeGreaterThan(0);
      expect(html.indexOf("window.skishes=")).toBeLessThan(html.indexOf("<title>Board"));
    }
  });

  test("an app's bridge sends its load's token with a channel, and only that channel carries calls and notices", async () => {
    const { app, client, workspace } = start();
    writeApp(workspace, "board", BOARD);
    await turn(app, client, "Make me a board");
    const token = "Abc_def-0123456789xyzXYZ01234567";

    for (const url of [client.appUrl("default", "board"), client.appUrl("default", "board", 1)]) {
      const page = runBridge(await (await fetch(`${url}?bridge=${token}`)).text());
      expect(page.posted).toEqual([{ message: { type: "skishes:bridge", token }, targetOrigin: "*", ports: [expect.any(MessagePort)] }]);
      const web = page.posted[0]!.ports[0]!;
      const change = new Promise((resolve) => page.skishes.records.onChange(resolve));

      const listed = page.skishes.records.list("cards");
      page.forge({ type: "skishes:records-result", requestId: 1, ok: true, result: "forged" });
      page.forge({ type: "skishes:records-changed", collection: "forged" });
      const calls: unknown[] = [];
      web.onmessage = (event) => {
        calls.push(event.data);
        web.postMessage({ type: "skishes:records-result", requestId: event.data.requestId, ok: true, result: [{ id: "taxes" }] });
      };
      expect(await listed).toEqual([{ id: "taxes" }]);
      expect(calls).toMatchObject([{ type: "skishes:records", requestId: 1, op: "list", collection: "cards" }]);
      web.postMessage({ type: "skishes:records-changed", collection: "cards" });
      expect(await change).toBe("cards");
      expect(page.posted).toHaveLength(1);
      web.close();
    }
  });

  test("an app page without a well-formed token, or outside a frame, gets a bridge whose calls fail", async () => {
    const { client, workspace } = start();
    writeApp(workspace, "board", BOARD);
    const url = client.appUrl("default", "board");
    const bad = ["", "?bridge=", "?bridge=short", `?bridge=${"a".repeat(65)}`, `?bridge=${encodeURIComponent('abcdefghijklmnop"</script>')}`];

    for (const query of bad) {
      const html = await (await fetch(url + query)).text();
      expect(html).not.toContain("abcdefghijklmnop");
      const page = runBridge(html);
      await expect(page.skishes.records.list("cards")).rejects.toThrow("Open this page in Skishes to use its data.");
      expect(page.posted).toEqual([]);
    }
    const alone = runBridge(await (await fetch(`${url}?bridge=Abc_def-0123456789xyzXYZ01234567`)).text(), { inFrame: false });
    await expect(alone.skishes.records.put("cards", { title: "x" })).rejects.toThrow("Open this page in Skishes to use its data.");
  });

  test("the bridge goes after a doctype that follows whitespace and comments, and first in a page without one", async () => {
    const { client, workspace } = start();
    const cases = [
      ["\n<!-- Board, by the agent -->\n<!--\n  v2\n-->\n<!DOCTYPE html>", "<title>Board</title>"],
      ["", "<!-- no doctype --><title>Board</title>"],
      ["", `${"<!-- note -->".repeat(20_000)}<title>Board</title>`],
      ["", "<title>Board</title><!doctype html>"],
    ] as const;
    for (const [head, rest] of cases) {
      writeApp(workspace, "board", head + rest);
      const html = await (await fetch(client.appUrl("default", "board"))).text();
      expect(html.startsWith(`${head}<script>`)).toBe(true);
      expect(html.indexOf("window.skishes=")).toBeLessThan(html.indexOf("<title>Board"));
      expect(html).toContain(rest);
    }
  });

  test("an existing database gains the records table", () => {
    const path = join(mkdtempSync(join(tmpdir(), "skishes-migrate-")), "skishes.db");
    new Store(path).close();
    const v25 = new Database(path);
    v25.run("DROP TABLE app_records");
    v25.run("DROP TABLE app_settings");
    v25.run("ALTER TABLE messages DROP COLUMN reactions");
    removeMcpSchema(v25);
    v25.run("PRAGMA user_version = 25");
    v25.close();

    const store = new Store(path);
    expect(store.db.query("PRAGMA user_version").get()).toEqual({ user_version: SCHEMA_VERSION });
    const key = { personId: "default", agentId: "default", slug: "board" };
    store.putAppRecord(key, "cards", "taxes", JSON.stringify({ title: "Taxes" }));
    expect(store.listAppRecords(key, "cards")).toMatchObject([{ id: "taxes", data: { title: "Taxes" } }]);
    store.close();
  });
});

const LOAD_TOKEN = "Abc_def-0123456789xyzXYZ01234567";

const cspOf = async (url: string) => (await fetch(url)).headers.get("content-security-policy")!;

describe("what an app's page may reach", () => {
  test("a page has no network until the person allows an origin, and then only that origin", async () => {
    const { app, client, workspace } = start();
    writeApp(workspace, "board", BOARD);
    await turn(app, client, "Make me a board");
    const url = client.appUrl("default", "board");
    const before = await cspOf(url);
    expect(before).toContain("default-src 'none'");
    expect(before).toContain("img-src data: blob:;");
    expect(before).not.toContain("connect-src");
    expect(await client.getAppPermissions("default", "board")).toEqual({ allowedOrigins: [], allowedMcpTools: [] });
    expect((await client.listApps("default"))[0]).not.toHaveProperty("permissions");

    const event = await eventAfter(client, "apps.changed", async () => {
      expect(await client.setAppPermissions("default", "board", {
        allowedOrigins: ["https://API.example.com/", "https://api.example.com", "http://192.168.1.20:8080", "http://127.0.0.1:9"],
      })).toEqual({ allowedOrigins: ["https://api.example.com", "http://192.168.1.20:8080", "http://127.0.0.1:9"], allowedMcpTools: [] });
    });
    expect(event).toMatchObject({ agentId: "default" });
    const list = "https://api.example.com http://192.168.1.20:8080 http://127.0.0.1:9";
    const res = await fetch(url);
    expectSandboxed(res);
    const directives = res.headers.get("content-security-policy")!.split("; ");
    expect(directives).toContain(`connect-src ${list}`);
    expect(directives).toContain(`img-src data: blob: ${list}`);
    expect(directives).toContain("default-src 'none'");
    expect(directives).toContain("form-action 'none'");
    expect((await client.listApps("default"))[0]!.permissions?.allowedOrigins).toHaveLength(3);
    // An old version keeps the default.
    expect(await cspOf(client.appUrl("default", "board", 1))).toBe(before);

    await client.setAppPermissions("default", "board", {});
    expect(await cspOf(url)).toBe(before);
  });

  test("an address that is a pattern, another scheme, or Skishes itself is refused", async () => {
    const { app, client, workspace } = start();
    writeApp(workspace, "board", BOARD);
    await turn(app, client, "Make me a board");
    const port = app.url.port;
    for (const origin of [
      "*", "https://*", "https://*.example.com", "https:", "data:", "data:text/html,x", "javascript:alert(1)", "blob:https://example.com",
      "ws://example.com", "ftp://example.com", "http://example.com", "http://8.8.8.8", "http://169.254.169.254", "https://example.com/path", "https://example.com?x=1",
      "https://user@example.com", "https://example.com;script-src *", "https://example.com https://other.example", "https://example.com'", "https://example.com:0",
      "https://example.com:99999", "https://[::1]:80", "'self'", "", 5, null, `http://127.0.0.1:${port}`, `http://localhost:${port}`, `http://127.0.0.2:${port}`,
    ]) {
      await expect(client.setAppPermissions("default", "board", { allowedOrigins: [origin as string] })).rejects.toMatchObject({ status: 400 });
    }
    const many = Array.from({ length: 11 }, (_, n) => `https://a${n}.example.com`);
    await expect(client.setAppPermissions("default", "board", { allowedOrigins: many })).rejects.toMatchObject({ status: 400 });
    await expect(client.setAppPermissions("default", "missing", {})).rejects.toMatchObject({ status: 404 });
    expect(await client.getAppPermissions("default", "board")).toEqual({ allowedOrigins: [], allowedMcpTools: [] });
    const headless = await fetch(`${client.appUrl("default", "board")}/permissions`, { method: "PUT", body: "{}" });
    expect(headless.status).toBe(403);
  });

  test("an allowed address that Skishes now answers at is left out of the page's policy", async () => {
    const options = { harnessOverride: "fake", harnesses: [new FakeHarness()] };
    const before = await hosts.startSignedIn(options);
    writeApp(join(before.paths.people, "default", "agents", "default", "workspace"), "board", BOARD);
    await turn(before.app, before.client, "Make me a board");
    const allowedOrigins = ["https://skishes.example.com", "https://api.example.com"];
    await before.client.setAppPermissions("default", "board", { allowedOrigins });
    await before.app.stop();
    hosts.apps.splice(hosts.apps.indexOf(before.app), 1);

    // The owner now serves Skishes at the first address.
    const { app, client, url: base } = await hosts.startSignedIn({ ...options, allowedHosts: ["skishes.example.com"] }, before.home);
    const { token } = await client.login({ username: "owner", password: "owner-strong-password", mode: "cli" });
    const url = client.appUrl("default", "board");
    const through = async (headers: Record<string, string>, network = true) => {
      app.agents.update("default", { network });
      return (await fetch(url, { headers: { authorization: `Bearer ${token}`, ...headers } })).headers.get("content-security-policy")!;
    };
    expect(new URL(url).origin).toBe(new URL(base).origin);
    expect(await through({})).toContain("connect-src https://skishes.example.com https://api.example.com");
    for (const headers of [
      { host: "skishes.example.com", "x-forwarded-proto": "https" },
      // A proxy that ends TLS without saying so.
      { host: "skishes.example.com" },
      { "x-forwarded-host": "skishes.example.com", "x-forwarded-proto": "https" },
    ] as Array<Record<string, string>>) {
      for (const network of [true, false]) {
        const csp = await through(headers, network);
        expect(csp).toContain("connect-src https://api.example.com");
        expect(csp).toContain("img-src data: blob: https://api.example.com;");
        expect(csp).not.toContain("skishes.example.com");
        expect(csp).not.toContain("'self'");
      }
    }
    // The person's choice stays saved, and with no other address the page keeps the closed policy.
    expect((await client.getAppPermissions("default", "board")).allowedOrigins).toEqual(allowedOrigins);
    await client.setAppPermissions("default", "board", { allowedOrigins: ["https://skishes.example.com"] });
    expect(await through({ host: "skishes.example.com" })).not.toContain("connect-src");
  });

  test("a sealed page gets the same allowance, and deleting an app forgets only its own", async () => {
    const { app, client, workspace } = start();
    writeApp(workspace, "board", BOARD);
    writeApp(workspace, "board-2", BOARD);
    await turn(app, client, "Make me boards");
    app.agents.update("default", { network: false });
    for (const slug of ["board", "board-2"]) await client.setAppPermissions("default", slug, { allowedOrigins: ["https://api.example.com"] });
    const csp = await cspOf(client.appUrl("default", "board"));
    expect(csp).toContain("base-uri about:");
    expect(csp).toContain("connect-src https://api.example.com");

    const key = (slug: string) => `app-permissions:default/default/${slug}`;
    await client.deleteApp("default", "board");
    expect(app.store.hostSetting(key("board"))).toBeNull();
    expect(app.store.hostSetting(key("board-2"))).not.toBeNull();
    new Apps(app.store, new EventBus()).deleteForAgent("default", "default");
    expect(app.store.hostSetting(key("board-2"))).toBeNull();
  });
});

/**
 * A host with one app and one granted MCP tool. While `silent` is set, the server does the work and sends no answer.
 * `hold` stops the next request with that MCP method before it reaches the server.
 */
async function startWithMcp() {
  const fixture = serveMcpAccountFixture();
  hosts.defer(() => fixture.close());
  const server = { silent: false };
  let held: { method: string; reached: () => void; release: Promise<void> } | null = null;
  const hold = (method: string) => {
    const reached = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    held = { method, reached: reached.resolve, release: release.promise };
    hosts.defer(() => release.resolve());
    return { reached: reached.promise, release: release.resolve };
  };
  const mcpTransport = createMcpTransport({ fetch: async (_address, init) => {
    if (held && String(init?.body).includes(`"${held.method}"`)) {
      const { reached, release } = held;
      held = null;
      reached();
      await release;
    }
    const response = await fetch(fixture.url, init);
    if (!server.silent || !String(init?.body).includes('"tools/call"')) return response;
    await response.arrayBuffer();
    throw new TypeError("The connection closed.");
  } });
  const host = hosts.start({ harnessOverride: "fake", harnesses: [new FakeHarness()], mcpTransport });
  const { client, app } = host;
  writeApp(join(host.paths.people, "default", "agents", "default", "workspace"), "board", BOARD);
  await turn(app, client, "Make me a board");
  await client.setMcpHostEnabled(true);
  await client.setMcpPersonEnabled("default", true);
  const connected = await client.connectMcp({ name: "Account", endpoint: MCP_FIXTURE_ENDPOINT });
  if (connected.status !== "connected") throw new Error("The fixture asked for a sign-in.");
  const { alias, name } = connected.connection.tools[0]!;
  const grant = (always: boolean) => client.setMcpGrants("default", connected.connection.id, [name], always ? [name] : []);
  const load = (token = LOAD_TOKEN) => fetch(`${client.appUrl("default", "board")}?bridge=${token}`);
  const call = (token = LOAD_TOKEN, args: unknown = {}) =>
    client.callAppMcp("default", "board", { token, alias, args: args as Record<string, unknown> });
  const calls = () => fixture.requests.filter(({ method }) => method === "tools/call").length;
  return { ...host, server, hold, alias, grant, load, call, calls };
}

describe("an app page's MCP calls", () => {
  test("a page calls a tool that the person allowed for it and that the agent runs without asking", async () => {
    const { client, alias, grant, load, call, calls } = await startWithMcp();
    await expect(client.setAppPermissions("default", "board", { allowedMcpTools: [alias] })).rejects.toMatchObject({ status: 403 });
    await grant(true);
    await load();
    await expect(call()).rejects.toMatchObject({ status: 403, message: expect.stringContaining("not allowed this page") });
    await client.setAppPermissions("default", "board", { allowedMcpTools: [alias] });
    expect(await call()).toMatchObject({ isError: false, data: { structuredContent: { account: "Anonymous" } } });
    expect(calls()).toBe(1);

    await expect(call(LOAD_TOKEN, "text")).rejects.toMatchObject({ status: 400 });
    // The choice to ask first, the person's MCP switch, and a removal all apply to the next call.
    await grant(false);
    await expect(call()).rejects.toMatchObject({ status: 403, message: expect.stringContaining("asks for approval") });
    await grant(true);
    await client.setMcpPersonEnabled("default", false);
    await expect(call()).rejects.toMatchObject({ status: 403 });
    await client.setMcpPersonEnabled("default", true);
    await client.setAppPermissions("default", "board", {});
    await expect(call()).rejects.toMatchObject({ status: 403 });
    expect(calls()).toBe(1);
  });

  test("a call needs the token of a load of the app's current page", async () => {
    const { client, alias, grant, load, call, calls } = await startWithMcp();
    await grant(true);
    await client.setAppPermissions("default", "board", { allowedMcpTools: [alias] });
    await expect(call()).rejects.toMatchObject({ status: 403, message: expect.stringContaining("Reload") });
    await fetch(`${client.appUrl("default", "board", 1)}?bridge=${LOAD_TOKEN}`);
    await expect(call()).rejects.toMatchObject({ status: 403 });
    await load();
    await expect(call("another-token-0123456789")).rejects.toMatchObject({ status: 403 });
    expect(calls()).toBe(0);
    await call();
    expect(calls()).toBe(1);
  });

  test("after a call that may have run without an answer, no page can send another", async () => {
    const { app, client, server, alias, grant, load, call, calls } = await startWithMcp();
    await grant(true);
    await client.setAppPermissions("default", "board", { allowedMcpTools: [alias] });
    await load();
    server.silent = true;
    // The second call waits for the first, so it is refused as well and not sent.
    const both = await Promise.allSettled([call(), call()]);
    expect(both.map((item) => item.status)).toEqual(["rejected", "rejected"]);
    expect((both[0] as PromiseRejectedResult).reason).toMatchObject({ status: 504 });
    expect((both[1] as PromiseRejectedResult).reason).toMatchObject({ status: 403, message: expect.stringContaining("may have run") });
    expect(calls()).toBe(1);
    server.silent = false;
    await expect(call()).rejects.toMatchObject({ status: 403 });
    expect(calls()).toBe(1);

    const feed = (await client.getFeed("default")).thread.id;
    app.store.forgetMcpUnknownOutcome(mcpOutcomeKey("default", feed, alias));
    await call();
    expect(calls()).toBe(2);

    // An unanswered call in another of the agent's conversations counts too.
    const thread = app.store.createThread({ title: "Other", agentId: "default", harness: "fake", model: null, effort: null, fast: false });
    app.store.rememberMcpUnknownOutcome(mcpOutcomeKey("default", thread.id, alias), "{}", 200);
    await expect(call()).rejects.toMatchObject({ status: 403, message: expect.stringContaining("may have run") });
    app.store.deleteThread(thread.id);
    await call();
    expect(calls()).toBe(3);
  });

  test("access that the person takes away while a call connects stops the call before it is sent", async () => {
    const { app, client, hold, alias, grant, load, call, calls } = await startWithMcp();
    const feed = (await client.getFeed("default")).thread.id;
    const key = mcpOutcomeKey("default", feed, alias);
    const revocations: Array<[revoke: () => unknown, message: string]> = [
      [() => client.setAppPermissions("default", "board", {}), "not allowed this page"],
      [() => grant(false), "asks for approval"],
      [() => app.store.rememberMcpUnknownOutcome(key, "{}", 200), "may have run"],
    ];
    await load();
    for (const [revoke, message] of revocations) {
      await grant(true);
      await client.setAppPermissions("default", "board", { allowedMcpTools: [alias] });
      const setup = hold("server/discover");
      const outcome = call().then(() => null, (error: unknown) => error);
      await setup.reached;
      await revoke();
      setup.release();
      expect(await outcome).toMatchObject({ status: 403, message: expect.stringContaining(message) });
      expect(calls()).toBe(0);
      // Close the session that the refused call opened, so that the next call connects again.
      await client.setMcpHostEnabled(false);
      await client.setMcpHostEnabled(true);
    }
    app.store.forgetMcpUnknownOutcome(key);
    await call();
    expect(calls()).toBe(1);
  });

  test("calls of one tool from a chat and a page run one after another", async () => {
    const { app, client, server, hold, alias, grant, load, call, calls } = await startWithMcp();
    await grant(true);
    await client.setAppPermissions("default", "board", { allowedMcpTools: [alias] });
    await load();
    const feed = (await client.getFeed("default")).thread.id;

    const chatCall = hold("tools/call");
    await client.sendMessage(feed, `fake mcp ${alias} {}`);
    await chatCall.reached;
    const page = call();
    await Bun.sleep(100);
    expect(calls()).toBe(0);
    chatCall.release();
    expect(await page).toMatchObject({ isError: false });
    await app.chat.idle();
    expect(calls()).toBe(2);

    // The page's call waits, and then sees that the chat's call got no answer.
    server.silent = true;
    const unanswered = hold("tools/call");
    await client.sendMessage(feed, `fake mcp ${alias} {}`);
    await unanswered.reached;
    const refused = call().then(() => null, (error: unknown) => error);
    await Bun.sleep(50);
    unanswered.release();
    expect(await refused).toMatchObject({ status: 403, message: expect.stringContaining("may have run") });
    await app.chat.idle();
    expect(calls()).toBe(3);

    // The same the other way around: the person allowed the chat's call before the page's call got lost.
    app.store.forgetMcpUnknownOutcome(mcpOutcomeKey("default", feed, alias));
    const lost = hold("tools/call");
    const pageCall = call().then(() => null, (error: unknown) => error);
    await lost.reached;
    await client.sendMessage(feed, `fake mcp ${alias} {}`);
    await Bun.sleep(100);
    lost.release();
    expect(await pageCall).toMatchObject({ status: 504 });
    await app.chat.idle();
    expect(calls()).toBe(4);
  });

  test("a chat's call that is stopped while it waits is never sent, and the next call still runs", async () => {
    const { app, client, hold, alias, grant, load, call, calls } = await startWithMcp();
    await grant(true);
    await client.setAppPermissions("default", "board", { allowedMcpTools: [alias] });
    await load();
    const first = hold("tools/call");
    const page = call();
    await first.reached;
    const feed = (await client.getFeed("default")).thread.id;
    await client.sendMessage(feed, `fake mcp ${alias} {}`);
    await Bun.sleep(100);
    await app.chat.interrupt(feed);
    // The turn ends although the page's call still runs.
    await app.chat.idle();
    first.release();
    await page;
    expect(calls()).toBe(1);
    await call();
    expect(calls()).toBe(2);
  });

  test("the page's bridge sends a call over its channel and gets the answer there", async () => {
    const { load } = await startWithMcp();
    const page = runBridge(await (await load()).text());
    const web = page.posted[0]!.ports[0]!;
    const sent: unknown[] = [];
    web.onmessage = ({ data }) => {
      sent.push(data);
      web.postMessage({ type: "skishes:mcp-result", requestId: data.requestId, ...(data.alias === "good" ? { ok: true, result: { isError: false, data: {} } } : { ok: false, error: "Refused." }) });
    };
    expect(await page.skishes.callMcp("good", { a: 1 })).toEqual({ isError: false, data: {} });
    expect(await page.skishes.callMcp("bad").catch((error: Error) => error.message)).toBe("Refused.");
    expect(sent).toEqual([
      { type: "skishes:mcp", requestId: 1, alias: "good", args: { a: 1 } },
      { type: "skishes:mcp", requestId: 2, alias: "bad", args: {} },
    ]);
    web.close();
  });
});
