import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { testHosts } from "./fixtures/test-app.ts";
import { FakeHarness } from "../src/harness/fake.ts";
import { buildTypedFtsQuery, snippetParts, Store } from "../src/store.ts";

const { start: startHost } = testHosts();

function tempStore(): Store {
  return new Store(join(mkdtempSync(join(tmpdir(), "skishes-message-search-")), "skishes.db"));
}

function thread(store: Store, input: { title?: string; personId?: string; agentId?: string } = {}) {
  return store.createThread({
    title: input.title ?? "Plans",
    agentId: input.agentId ?? "default",
    harness: "fake",
    model: null,
    effort: null,
    fast: false,
    ...(input.personId ? { personId: input.personId } : {}),
  });
}

describe("buildTypedFtsQuery", () => {
  test("needs every word and treats the last word as partly typed", () => {
    expect(buildTypedFtsQuery("jenna weddi")).toBe('"jenna" AND ("weddi"* OR "wedd"* OR "wed"*)');
    expect(buildTypedFtsQuery("we")).toBe('"we"*');
  });

  test("matches whole words once the query ends in a space", () => {
    expect(buildTypedFtsQuery("jenna wedding ")).toBe('"jenna" AND "wedding"');
  });

  test("keeps quoted phrases whole, even before the closing quote is typed", () => {
    expect(buildTypedFtsQuery('"heirloom tomatoes" seed')).toBe('"heirloom tomatoes" AND ("seed"* OR "see"*)');
    expect(buildTypedFtsQuery('"heirloom toma')).toBe('"heirloom toma"');
  });

  test("leaves out common words and punctuation, and quotes the rest safely", () => {
    expect(buildTypedFtsQuery("what is the plan ")).toBe('"plan"');
    expect(buildTypedFtsQuery("what is it ")).toBe('"what" AND "is" AND "it"');
    expect(buildTypedFtsQuery('the say"s')).toBe('("say""s"* OR "say"*)');
    expect(buildTypedFtsQuery("  ---  ")).toBe("");
  });
});

describe("snippetParts", () => {
  test("splits the marked words out and puts the snippet on one line", () => {
    expect(snippetParts("…the wedding is\n in June")).toEqual([
      { text: "…the ", match: false },
      { text: "wedding", match: true },
      { text: " is in ", match: false },
      { text: "June", match: true },
    ]);
  });
});

describe("findMessagesForPerson", () => {
  test("finds partly typed words, needs every word, and lists the newest first", () => {
    const store = tempStore();
    const plans = thread(store);
    const older = store.addMessage({ threadId: plans.id, role: "user", text: "Jenna's wedding is in June", status: "complete" });
    store.addMessage({ threadId: plans.id, role: "user", text: "A wedding without the name", status: "complete" });
    const newer = store.addMessage({ threadId: plans.id, role: "assistant", text: "Jenna loved the weddings", status: "complete" });

    const hits = store.findMessagesForPerson("default", "jenna weddi");
    expect(hits.map((hit) => hit.messageId)).toEqual([newer.id, older.id]);
    expect(hits[0]).toMatchObject({ threadId: plans.id, agentId: "default", threadTitle: "Plans", role: "assistant" });
    expect(hits[0]!.snippet.filter((part) => part.match).map((part) => part.text)).toEqual(["Jenna", "weddings"]);
    store.close();
  });

  test("shows the words of each result, in order, when one thread holds many matches", () => {
    const store = tempStore();
    const many = thread(store);
    for (let index = 0; index < 60; index++) store.addMessage({ threadId: many.id, role: "user", status: "complete", text: `the plan, part ${index}` });
    const hits = store.findMessagesForPerson("default", "the plan", { limit: 5 });
    expect(hits.map((hit) => hit.snippet.map((part) => part.text).join(""))).toEqual([59, 58, 57, 56, 55].map((index) => `the plan, part ${index}`));
    expect(hits[0]!.snippet.some((part) => part.match && part.text.includes("plan"))).toBe(true);
    store.close();
  });

  test("leaves out other people's threads, cards, unfinished answers, and draft reports", () => {
    const store = tempStore();
    const mine = thread(store);
    const found = store.addMessage({ threadId: mine.id, role: "user", text: "zucchini bread", status: "complete" });
    store.addMessage({ threadId: mine.id, role: "assistant", text: "zucchini soup", status: "streaming" });
    store.addMessage({ threadId: mine.id, role: "card", text: "zucchini card", status: "complete" });
    const theirs = thread(store, { personId: "someone-else" });
    store.addMessage({ threadId: theirs.id, role: "user", text: "zucchini pie", status: "complete" });
    const draft = store.createThread({ title: "Draft", agentId: "default", harness: "fake", model: null, effort: null, fast: false, reportDraft: true });
    store.addMessage({ threadId: draft.id, role: "assistant", text: "zucchini report", status: "complete" });

    expect(store.findMessagesForPerson("default", "zucchini").map((hit) => hit.messageId)).toEqual([found.id]);
    store.close();
  });

  test("never fails on quotes, operators, or punctuation", () => {
    const store = tempStore();
    const plans = thread(store);
    store.addMessage({ threadId: plans.id, role: "user", text: "NEAR the AND gate: it's \"quoted\"", status: "complete" });
    for (const query of ['"', '""', 'it\'s "quo', "AND", "NEAR(", "gate:", "-x", "a*b", "(", "^col", "it'"]) {
      expect(() => store.findMessagesForPerson("default", query)).not.toThrow();
    }
    expect(store.findMessagesForPerson("default", "gate: AND")).toHaveLength(1);
    store.close();
  });

  test("caps the number of hits", () => {
    const store = tempStore();
    const plans = thread(store);
    for (let index = 0; index < 60; index++) {
      store.addMessage({ threadId: plans.id, role: "user", text: `radish note ${index}`, status: "complete" });
    }
    expect(store.findMessagesForPerson("default", "radish")).toHaveLength(20);
    expect(store.findMessagesForPerson("default", "radish", { limit: 500 })).toHaveLength(50);
    store.close();
  });
});

describe("pageMessages through a message", () => {
  test("reaches back to the message with a few before it, in one page", () => {
    const store = tempStore();
    const plans = thread(store);
    const added = Array.from({ length: 120 }, (_, index) =>
      store.addMessage({ threadId: plans.id, role: "user", text: `note ${index}`, status: "complete" }).id,
    );
    const ids = (index: number) => added[index]!;
    const newest = store.pageMessages(plans.id, { limit: 50 })!;
    expect(newest.messages[0]!.id).toBe(ids(70));

    const page = store.pageMessages(plans.id, { beforeId: ids(70), throughId: ids(20), limit: 50 })!;
    expect(page.messages.map((message) => message.id)).toEqual(added.slice(10, 70));
    expect(page.hasEarlier).toBe(true);

    // A target near the start loads everything, and a target that is already loaded changes nothing.
    expect(store.pageMessages(plans.id, { beforeId: ids(70), throughId: ids(3), limit: 50 })!.hasEarlier).toBe(false);
    expect(store.pageMessages(plans.id, { beforeId: ids(70), throughId: ids(90), limit: 50 })!.messages).toHaveLength(50);
    expect(store.pageMessages(plans.id, { throughId: "missing", limit: 50 })).toBeNull();
    store.close();
  });
});

describe("GET /api/search/messages", () => {
  test("searches the signed-in person's messages", async () => {
    const { client, app } = startHost({ harnessOverride: "fake", harnesses: [new FakeHarness()] });
    const created = await client.createThread();
    await client.sendMessage(created.id, "Remind me about the parsnip harvest");
    await app.chat.idle();

    const result = await client.searchMessages("parsnip harv");
    expect(result.query).toBe("parsnip harv");
    expect(result.hits.map((hit) => [hit.threadId, hit.role])).toContainEqual([created.id, "user"]);
    expect((await client.searchMessages("   ")).hits).toEqual([]);
    await expect(client.searchMessages("parsnip", { limit: 0 })).rejects.toMatchObject({ status: 400 });

    const hit = result.hits.find((item) => item.role === "user")!;
    const { messages } = await client.listMessages(created.id, { through: hit.messageId });
    expect(messages.map((message) => message.id)).toContain(hit.messageId);
    await expect(client.listMessages(created.id, { through: "missing" })).rejects.toMatchObject({ status: 404 });
  });
});
