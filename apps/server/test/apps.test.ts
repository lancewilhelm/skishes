import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { Database } from "bun:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StafClient, type StreamEvent } from "@staf/protocol";
import { type App } from "../src/app.ts";
import { resolvePaths } from "../src/config.ts";
import { SCHEMA_VERSION, Store } from "../src/store.ts";
import { FakeHarness } from "../src/harness/fake.ts";
import { browserClient } from "./fixtures/browser-client.ts";
import { createTestApp, seedDefaultAgent } from "./fixtures/test-app.ts";

const running: App[] = [];

afterEach(async () => {
  await Promise.all(running.splice(0).map((app) => app.stop()));
});

function start() {
  const home = mkdtempSync(join(tmpdir(), "staf-apps-"));
  const paths = resolvePaths({ STAF_HOME: home });
  const harness = new FakeHarness();
  const app = createTestApp({ paths, hostname: "127.0.0.1", port: 0, harnessOverride: "fake", harnesses: [harness] });
  running.push(app);
  const url = app.url.href.replace(/\/$/, "");
  const workspace = join(paths.people, "default", "agents", "default", "workspace");
  return { app, url, workspace, harness, client: new StafClient(url) };
}

function writeApp(workspace: string, slug: string, html: string): string {
  const folder = join(workspace, "apps", slug);
  mkdirSync(folder, { recursive: true });
  const path = join(folder, "index.html");
  writeFileSync(path, html);
  return path;
}

async function turn(app: App, client: StafClient, text: string): Promise<void> {
  const feed = await client.getFeed("default");
  await client.sendMessage(feed.thread.id, text);
  await app.chat.idle();
}

/** Runs `action` and waits for the `apps.changed` event that it causes. */
async function appsChangedBy(client: StafClient, action: () => Promise<unknown>): Promise<StreamEvent> {
  const controller = new AbortController();
  const stream = client.events(controller.signal)[Symbol.asyncIterator]();
  await stream.next();
  await action();
  try {
    for (;;) {
      const { value } = await stream.next();
      if (value?.type === "apps.changed") return value;
    }
  } finally {
    controller.abort();
  }
}

function expectSandboxed(res: Response) {
  expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
  expect(res.headers.get("cache-control")).toBe("private, no-store");
  const csp = res.headers.get("content-security-policy") ?? "";
  expect(csp).toStartWith("sandbox allow-scripts;");
  expect(csp).toContain("default-src 'none'");
  expect(csp).not.toContain("allow-same-origin");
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

  test("a turn after an app's folder is removed tells clients that the apps changed", async () => {
    const { app, client, workspace } = start();
    writeApp(workspace, "budget", BUDGET_1);
    await turn(app, client, "Build a budget");
    rmSync(join(workspace, "apps", "budget"), { recursive: true });

    const event = await appsChangedBy(client, () => turn(app, client, "Remove the budget"));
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

  test("restore writes the old page back and saves it as a new version by the person", async () => {
    const { app, client, workspace } = start();
    const file = writeApp(workspace, "budget", BUDGET_1);
    await turn(app, client, "Build a budget");
    writeApp(workspace, "budget", BUDGET_2);
    await turn(app, client, "Make it blue");

    let restored: unknown;
    const event = await appsChangedBy(client, async () => {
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
    const { app, client, workspace } = start();
    writeApp(workspace, "budget", BUDGET_1);
    await turn(app, client, "Build a budget");
    writeApp(workspace, "budget", BUDGET_2);

    await client.restoreAppVersion("default", "budget", 1);
    const versions = await client.listAppVersions("default", "budget");
    expect(versions.map((v) => [v.version, v.author])).toEqual([[3, "person"], [2, "agent"], [1, "agent"]]);
    expect(await (await fetch(client.appUrl("default", "budget", 2))).text()).toStartWith(BUDGET_2);
  });

  test("the app page and each version are served in the widget sandbox", async () => {
    const { app, client, workspace } = start();
    writeApp(workspace, "budget", BUDGET_1);
    await turn(app, client, "Build a budget");
    writeApp(workspace, "budget", BUDGET_2);

    const page = await fetch(client.appUrl("default", "budget"));
    expect(page.status).toBe(200);
    expectSandboxed(page);
    expect(await page.text()).toStartWith(BUDGET_2);

    const old = await fetch(client.appUrl("default", "budget", 1));
    expect(old.status).toBe(200);
    expectSandboxed(old);
    expect(await old.text()).toStartWith(BUDGET_1);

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
  });

  test("deleting an agent deletes its versions", async () => {
    const { app, client, workspace } = start();
    writeApp(workspace, "budget", BUDGET_1);
    await turn(app, client, "Build a budget");
    writeApp(workspace, "budget", BUDGET_2);
    await turn(app, client, "Change it");
    expect((await client.listApps("default"))[0]!.version).toBe(2);

    await client.deleteAgent("default");
    seedDefaultAgent(app);
    writeApp(workspace, "budget", BUDGET_2);
    expect(await client.listAppVersions("default", "budget")).toMatchObject([{ version: 1 }]);
  });

  test("a restore without the client header is refused", async () => {
    const { app, client, workspace, url } = start();
    writeApp(workspace, "budget", BUDGET_1);
    await turn(app, client, "Build a budget");
    const res = await fetch(`${url}/api/agents/default/apps/budget/versions/1/restore`, { method: "POST" });
    expect(res.status).toBe(403);
  });
});

/** A reply in a new thread with the default agent, with `html` attached to it as `name`. */
async function replyWithPage(app: App, client: StafClient, html: string, name: string, type = "text/html") {
  const thread = await client.createThread({ agentId: "default" });
  await client.sendMessage(thread.id, "Make me a chart");
  await app.chat.idle();
  const reply = (await client.getThread(thread.id)).messages.find((message) => message.role === "assistant")!;
  return client.uploadAttachment(thread.id, new Blob([html], { type }), name, reply.id);
}

describe("editing apps", () => {
  test("a thread about an app keeps its slug, and its turns tell the agent where the app is", async () => {
    const { app, client, harness, workspace } = start();
    writeApp(workspace, "budget", BUDGET_1);

    const thread = await client.createThread({ agentId: "default", app: "budget" });
    expect(thread).toMatchObject({ app: "budget", source: "chat" });
    expect((await client.listThreads()).find((t) => t.id === thread.id)?.app).toBe("budget");
    await client.sendMessage(thread.id, "Make it blue");
    await app.chat.idle();
    expect(harness.requests.at(-1)!.instructions).toContain('the person\'s app "Monthly budget" at apps/budget/index.html');

    const plain = await client.createThread({ agentId: "default" });
    expect(plain.app).toBeNull();
    await client.sendMessage(plain.id, "Hello");
    await app.chat.idle();
    expect(harness.requests.at(-1)!.instructions).not.toContain("apps/budget/index.html");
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
    const { app, client, workspace } = start();
    const file = writeApp(workspace, "budget", BUDGET_1);
    await turn(app, client, "Build a budget");

    expect(await client.getAppSource("default", "budget")).toEqual({ html: BUDGET_1, version: 1 });
    let saved: unknown;
    const event = await appsChangedBy(client, async () => {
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
    const { app, client, workspace } = start();
    writeApp(workspace, "budget", BUDGET_1);
    await turn(app, client, "Build a budget");
    writeApp(workspace, "budget", BUDGET_2);
    expect(await client.getAppSource("default", "budget")).toEqual({ html: BUDGET_2, version: 2 });
  });

  test("a source edit that started before the agent's change is refused and leaves the page alone", async () => {
    const { app, client, workspace } = start();
    const file = writeApp(workspace, "budget", BUDGET_1);
    await turn(app, client, "Build a budget");
    const { version } = await client.getAppSource("default", "budget");
    writeApp(workspace, "budget", BUDGET_2);
    await turn(app, client, "Make it blue");

    await expect(
      client.saveAppSource("default", "budget", { html: "<title>Mine</title>", baseVersion: version }),
    ).rejects.toMatchObject({ status: 409, message: expect.stringContaining("The agent changed this app") });
    expect(readFileSync(file, "utf8")).toBe(BUDGET_2);
    expect((await client.listAppVersions("default", "budget")).map((v) => v.version)).toEqual([2, 1]);

    writeApp(workspace, "budget", BUDGET_1);
    await expect(
      client.saveAppSource("default", "budget", { html: "<title>Mine</title>", baseVersion: 2 }),
    ).rejects.toMatchObject({ status: 409 });
    expect(readFileSync(file, "utf8")).toBe(BUDGET_1);
  });

  test("a source edit must be a page of at most 5 MB for an app that exists", async () => {
    const { app, client, workspace, url } = start();
    writeApp(workspace, "budget", BUDGET_1);
    await turn(app, client, "Build a budget");
    for (const html of ["", "  \n", "x".repeat(5 * 1024 * 1024 + 1)]) {
      await expect(client.saveAppSource("default", "budget", { html, baseVersion: 1 })).rejects.toMatchObject({ status: 400 });
    }
    await expect(client.saveAppSource("default", "tasks", { html: BUDGET_2, baseVersion: 1 })).rejects.toMatchObject({ status: 404 });
    await expect(client.getAppSource("default", "tasks")).rejects.toMatchObject({ status: 404 });
    const bad = await fetch(`${url}/api/agents/default/apps/budget/source`, {
      method: "PUT",
      headers: { "x-staf-client": "1", "content-type": "application/json" },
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
    const event = await appsChangedBy(client, async () => {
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
    const path = join(mkdtempSync(join(tmpdir(), "staf-migrate-")), "staf.db");
    const before = new Store(path);
    const thread = before.createThread({ title: "Old", agentId: "default", harness: "fake", model: null, effort: null, fast: false });
    before.close();
    const v24 = new Database(path);
    v24.run("ALTER TABLE threads DROP COLUMN app");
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
