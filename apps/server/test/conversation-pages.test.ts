import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SkishesClient } from "@skishes/protocol";
import { type App } from "../src/app.ts";
import { MESSAGE_PAGE_SIZE } from "../src/chat.ts";
import { resolvePaths } from "../src/config.ts";
import { FakeHarness } from "../src/harness/fake.ts";
import type { TurnOutcome, TurnRequest } from "../src/harness/types.ts";
import { browserClient } from "./fixtures/browser-client.ts";
import { createTestApp, seedDefaultAgent } from "./fixtures/test-app.ts";

const apps: App[] = [];

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.stop()));
});

/** A fake model that writes part of its answer, then waits until the test lets it finish. */
class HalfwayHarness extends FakeHarness {
  readonly started = gate();
  readonly finish = gate();

  override async runTurn(request: TurnRequest): Promise<TurnOutcome> {
    request.emit({ type: "text", text: "Half an answer" });
    this.started.open();
    await this.finish.promise;
    return { status: "completed" };
  }
}

function start(harness = new FakeHarness()) {
  const home = mkdtempSync(join(tmpdir(), "skishes-pages-"));
  const app = createTestApp({ paths: resolvePaths({ SKISHES_HOME: home }), hostname: "127.0.0.1", port: 0, harnessOverride: "fake", harnesses: [harness] });
  apps.push(app);
  const url = app.url.href.replace(/\/$/, "");
  return { app, harness, url, client: new SkishesClient(url) };
}

/** Writes `count` finished messages into a thread, numbered from 1, oldest first. */
function seed(app: App, threadId: string, count: number): string[] {
  return Array.from({ length: count }, (_, i) =>
    app.store.addMessage({ threadId, role: i % 2 ? "assistant" : "user", text: `Message ${i + 1}`, status: "complete" }).text,
  );
}

describe("conversation pages", () => {
  test("a thread opens on its newest page, and earlier pages lead back to its first message", async () => {
    const { app, client } = start();
    const thread = await client.createThread();
    const texts = seed(app, thread.id, MESSAGE_PAGE_SIZE * 2 + 7);

    const detail = await client.getThread(thread.id);
    expect(detail.messages.map((m) => m.text)).toEqual(texts.slice(-MESSAGE_PAGE_SIZE));
    expect(detail.hasEarlier).toBe(true);

    const loaded = [...detail.messages];
    let hasEarlier = detail.hasEarlier;
    let pages = 0;
    while (hasEarlier) {
      const page = await client.listMessages(thread.id, { before: loaded[0]!.id });
      loaded.unshift(...page.messages);
      hasEarlier = page.hasEarlier;
      pages++;
    }
    expect(pages).toBe(2);
    expect(loaded.map((m) => m.text)).toEqual(texts);
    expect(await client.listMessages(thread.id, { before: loaded[0]!.id })).toEqual({ messages: [], hasEarlier: false, pendingRequests: [] });
  });

  test("the feed opens on its newest page too", async () => {
    const { app, client } = start();
    const { thread: feed } = await client.getFeed("default");
    const texts = seed(app, feed.id, MESSAGE_PAGE_SIZE + 1);
    const detail = await client.getFeed("default");
    expect(detail.messages.map((m) => m.text)).toEqual(texts.slice(1));
    expect(detail.hasEarlier).toBe(true);
  });

  test("a short thread has no earlier messages", async () => {
    const { app, client } = start();
    const thread = await client.createThread();
    seed(app, thread.id, 3);
    expect((await client.getThread(thread.id)).hasEarlier).toBe(false);
    expect((await client.listMessages(thread.id)).hasEarlier).toBe(false);
  });

  test("a page holds the asked-for number of messages, up to the largest page", async () => {
    const { app, client } = start();
    const thread = await client.createThread();
    const texts = seed(app, thread.id, 250);
    expect((await client.listMessages(thread.id, { limit: 5 })).messages.map((m) => m.text)).toEqual(texts.slice(-5));
    expect((await client.listMessages(thread.id, { limit: 1000 })).messages).toHaveLength(200);
    await expect(client.listMessages(thread.id, { limit: 0 })).rejects.toMatchObject({ status: 400 });
    await expect(client.listMessages(thread.id, { before: "missing" })).rejects.toMatchObject({ status: 404 });
  });

  test("an answer that is still streaming shows with the text that it has so far", async () => {
    const harness = new HalfwayHarness();
    const { app, client } = start(harness);
    const thread = await client.createThread();
    seed(app, thread.id, MESSAGE_PAGE_SIZE);
    await client.sendMessage(thread.id, "Keep going");
    await harness.started.promise;
    try {
      const detail = await client.getThread(thread.id);
      expect(detail.messages.at(-1)).toMatchObject({ role: "assistant", status: "streaming", text: "Half an answer" });
      expect(detail.messages.at(-2)).toMatchObject({ role: "user", text: "Keep going" });
      expect(detail.hasEarlier).toBe(true);
    } finally {
      harness.finish.open();
      await app.chat.idle();
    }
  });

  test("another person's thread and its pages are not found", async () => {
    const { app, url } = start();
    const owner = browserClient(url).client;
    await owner.updateAccount({ newPassword: "owner-password" });
    const thread = await owner.createThread();
    seed(app, thread.id, 2);
    const firstId = (await owner.getThread(thread.id)).messages[0]!.id;

    const { person } = await owner.createPerson({ name: "Member", username: "member", password: "member-password" });
    seedDefaultAgent(app, person.id);
    const member = browserClient(url).client;
    await member.login({ username: "member", password: "member-password" });
    await expect(member.getThread(thread.id)).rejects.toMatchObject({ status: 404 });
    await expect(member.listMessages(thread.id)).rejects.toMatchObject({ status: 404 });
    await expect(member.listMessages(thread.id, { before: firstId })).rejects.toMatchObject({ status: 404 });
  });
});

/** A promise that the test settles when it chooses. */
function gate() {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => (open = resolve));
  return { promise, open };
}
