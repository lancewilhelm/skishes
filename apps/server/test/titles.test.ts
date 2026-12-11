import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SkishesClient } from "@skishes/protocol";
import { type App } from "../src/app.ts";
import { resolvePaths } from "../src/config.ts";
import { FakeHarness } from "../src/harness/fake.ts";
import { cleanTitle, titleInput } from "../src/titles.ts";
import { createTestApp } from "./fixtures/test-app.ts";

const apps: App[] = [];

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.stop()));
});

function start() {
  const fake = new FakeHarness();
  const app = createTestApp({
    paths: resolvePaths({ SKISHES_HOME: mkdtempSync(join(tmpdir(), "skishes-titles-")) }),
    hostname: "127.0.0.1",
    port: 0,
    harnessOverride: "fake",
    harnesses: [fake],
  });
  apps.push(app);
  return { app, fake, client: new SkishesClient(app.url.href.replace(/\/$/, "")) };
}

/** Sends the first message of a new thread and waits for its answer and its title. */
async function firstTurn(ctx: ReturnType<typeof start>, text: string) {
  const thread = await ctx.client.createThread();
  await ctx.client.sendMessage(thread.id, text);
  await ctx.app.chat.waitForThread(thread.id);
  // The title request runs after the answer finishes.
  await Bun.sleep(20);
  return (await ctx.client.getThread(thread.id)).thread;
}

describe("thread titles", () => {
  test("cleanTitle keeps the first line, without quotes, labels, marks, or a trailing period", () => {
    expect(cleanTitle('"Grocery list check-in."')).toBe("Grocery list check-in");
    expect(cleanTitle("Title: **Dentist appointment**\nBecause the person asked.")).toBe("Dentist appointment");
    expect(cleanTitle("“Plan the trip”")).toBe("Plan the trip");
    expect(cleanTitle("  \n")).toBeNull();
    expect(cleanTitle("x".repeat(80))).toHaveLength(60);
  });

  test("titleInput names who wrote the first message and cuts long text", () => {
    expect(titleInput({ from: "Krilla", text: "Hi Edgar" }, "Hello")).toBe("Krilla:\nHi Edgar\n\nReply:\nHello");
    expect(titleInput({ from: "Person", text: "Hi" }, "  ")).toBe("Person:\nHi");
    expect(titleInput({ from: "Person", text: "y".repeat(3_000) }, "").length).toBeLessThan(2_100);
  });

  test("without a title model, a thread keeps the start of its first message", async () => {
    const ctx = start();
    expect(await ctx.client.getTitleSettings()).toEqual({ harness: null, model: null });
    const thread = await firstTurn(ctx, "Can you check the grocery list for this week?");
    expect(thread.title).toBe("Can you check the grocery list for this week?");
    expect(ctx.fake.completions).toEqual([]);
  });

  test("a title model names a new thread after its first answer, once", async () => {
    const ctx = start();
    ctx.fake.completion = () => '"Weekly grocery list."';
    const settings = await ctx.client.updateTitleSettings({ harness: "fake", model: "fake-small" });
    expect(settings).toEqual({ harness: "fake", model: "fake-small" });
    expect((await ctx.client.listHarnesses()).find((harness) => harness.id === "fake")?.writesTitles).toBe(true);

    const thread = await firstTurn(ctx, "Can you check the grocery list for this week?");
    expect(thread.title).toBe("Weekly grocery list");
    expect(ctx.fake.completions).toHaveLength(1);
    expect(ctx.fake.completions[0]!.model).toBe("fake-small");
    expect(ctx.fake.completions[0]!.input).toContain("Person:\nCan you check the grocery list for this week?");
    expect(ctx.fake.completions[0]!.input).toContain("Reply:\nYou said:");

    // A later answer does not rename the thread.
    await ctx.client.sendMessage(thread.id, "Add milk");
    await ctx.app.chat.waitForThread(thread.id);
    await Bun.sleep(20);
    expect(ctx.fake.completions).toHaveLength(1);
  });

  test("a failed title request or a title that the person edited keeps the thread's title", async () => {
    const ctx = start();
    await ctx.client.updateTitleSettings({ harness: "fake" });
    ctx.fake.completion = () => new Error("The model is unavailable.");
    expect((await firstTurn(ctx, "Plan the trip to Denver")).title).toBe("Plan the trip to Denver");

    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    ctx.fake.completion = () => "Denver trip";
    const original = ctx.fake.complete.bind(ctx.fake);
    ctx.fake.complete = async (request) => {
      await gate;
      return original(request);
    };
    const thread = await ctx.client.createThread();
    await ctx.client.sendMessage(thread.id, "Plan the trip to Boulder");
    await ctx.app.chat.waitForThread(thread.id);
    await ctx.client.updateThread(thread.id, { title: "My trip" });
    release();
    await Bun.sleep(20);
    expect((await ctx.client.getThread(thread.id)).thread.title).toBe("My trip");
  });

  test("the title settings accept only a provider that can write titles", async () => {
    const ctx = start();
    await expect(ctx.client.updateTitleSettings({ harness: "missing" })).rejects.toThrow("can write titles");
    await ctx.client.updateTitleSettings({ harness: "fake", model: "fake-large" });
    expect(await ctx.client.updateTitleSettings({ harness: null })).toEqual({ harness: null, model: null });
  });
});
