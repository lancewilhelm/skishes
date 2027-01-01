import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import type { App } from "../src/app.ts";
import { Store } from "../src/store.ts";
import { FileDeviceKeys } from "../src/vault.ts";
import type { SkishesClient } from "@skishes/protocol";
import { CODEX, GateHarness, collect, testHosts } from "./fixtures/test-app.ts";

const { defer, start: startHost, startSignedIn, tempHome } = testHosts();

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const QUIET = "SKISHES_NO_REPORT";

function start() {
  const harness = new GateHarness();
  return { harness, ...startHost({ harnessOverride: "codex", harnesses: [harness] }) };
}
type Host = { harness: GateHarness; app: App; client: SkishesClient };

const plan = (at: number, note = "Ask how sitting felt.") => ({ at: new Date(at).toISOString(), note });

/** Sends a message whose answer plans a check-in, and returns the thread and that answer. */
async function planned({ harness, app, client }: Host, at = Date.now() + 2 * HOUR, threadId?: string) {
  const id = threadId ?? (await client.createThread()).id;
  const turn = await harness.send(client, id, "I'll tell you tonight.");
  const result = await turn.skishesTools!.call("check_in", plan(at));
  expect(result.kind).toBe("success");
  harness.release();
  await app.chat.idle();
  const { messages } = await client.getThread(id);
  return { id, at, answer: messages.at(-1)! };
}

/** Runs what is due at `now`, with the agent answering `reply`. */
async function runDue({ harness, app }: Host, now: number, reply: string) {
  harness.reply = reply;
  const turn = harness.nextTurn();
  app.chat.startDueCheckIns(now);
  const request = await turn;
  harness.release();
  await app.chat.idle();
  return request;
}

describe("check-ins", () => {
  test("come back to the same conversation with an ordinary message, once", async () => {
    const host = start();
    const { id, at, answer } = await planned(host);
    expect(answer.checkIn).toEqual({ at, note: "Ask how sitting felt.", status: "waiting" });

    host.app.chat.startDueCheckIns(at - 1);
    expect(host.harness.requests).toHaveLength(1);

    let request;
    const events = await collect(host.client, (event) => event.type === "thread.upserted", async () => {
      request = await runDue(host, at, "How did the afternoon go?");
    });
    expect(request!.sessionId).toBe("sess-1");
    expect(request!.input).toContain("Ask how sitting felt.");
    expect(events.map((event) => event.type)).toEqual(["message.check-in", "message.created", "message.completed", "thread.upserted"]);
    expect(events.find((event) => event.type === "message.completed")).not.toHaveProperty("notify");

    const { messages, thread } = await host.client.getThread(id);
    expect(messages.map(({ role, text }) => [role, text])).toEqual([
      ["user", "I'll tell you tonight."], ["assistant", "Done."], ["assistant", "How did the afternoon go?"],
    ]);
    expect(messages[1]!.checkIn?.status).toBe("done");
    // The first answer is still unread too.
    expect(thread.unread).toBe(2);

    host.app.chat.startDueCheckIns(at + HOUR);
    expect(host.harness.requests).toHaveLength(2);
  });

  test("leave no trace when the agent has nothing to say", async () => {
    const host = start();
    const { id, at } = await planned(host);
    const before = await host.client.getThread(id);
    await runDue(host, at, QUIET);
    const after = await host.client.getThread(id);
    expect(after.messages.map(({ text }) => text)).toEqual(["I'll tell you tonight.", "Done."]);
    expect(after.thread).toEqual(before.thread);
    expect(after.messages[1]!.checkIn?.status).toBe("done");
  });

  test("can only read, and cannot plan another one", async () => {
    const host = start();
    const { at } = await planned(host);
    const turn = host.harness.nextTurn();
    host.app.chat.startDueCheckIns(at);
    const request = await turn;
    const names = request.skishesTools!.list().map((tool) => tool.name);
    expect(names).toContain("read_thread");
    for (const name of ["check_in", "memory", "save_scheduled_task", "message_agent", "react"]) {
      expect(names).not.toContain(name);
      expect((await request.skishesTools!.call(name, {})).kind).toBe("error");
    }
    expect(request.access.builtInTools).toMatchObject({ shell: false, files: false });
    host.harness.release();
  });

  test("wait while the conversation is active, and step aside when the person writes first", async () => {
    const host = start();
    const { id, at } = await planned(host);
    host.app.store.updateThread(id, { activeAt: at - MINUTE });
    host.app.chat.startDueCheckIns(at);
    expect(host.harness.requests).toHaveLength(1);

    const checkIn = host.harness.nextTurn();
    host.app.chat.startDueCheckIns(at + 10 * MINUTE);
    await checkIn;
    const answer = host.harness.nextTurn();
    await host.client.sendFollowUp(id, "It went quiet!", "steer");
    const request = await answer;
    expect(request.input).toContain("It went quiet!");
    // The check-in did not run to its end, so the agent hears about it and can drop it.
    expect(request.input).toContain("you plan to check in here");
    expect((await request.skishesTools!.call("check_in", { cancel: true })).kind).toBe("success");
    host.harness.release();
    await host.app.chat.idle();
    const { messages } = await host.client.getThread(id);
    expect(messages.map(({ text }) => text)).toEqual(["I'll tell you tonight.", "Done.", "It went quiet!", "Done."]);
    expect(messages[1]!.checkIn?.status).toBe("done");
  });

  test("the person can cancel one and bring it back, and the agent hears that it was cancelled", async () => {
    const host = start();
    const { id, at, answer } = await planned(host);
    expect((await host.client.setCheckIn(id, answer.id, false)).checkIn?.status).toBe("cancelled");
    host.app.chat.startDueCheckIns(at);
    expect(host.harness.requests).toHaveLength(1);
    expect((await host.client.setCheckIn(id, answer.id, true)).checkIn).toEqual({ at, note: "Ask how sitting felt.", status: "waiting" });
    await host.client.setCheckIn(id, answer.id, false);
    const turn = await host.harness.send(host.client, id, "Hi");
    expect(turn.input).toContain("the person cancelled the check-in");
    host.harness.release();
    await host.app.chat.idle();
  });

  test("a conversation waits for one at a time, between 10 minutes and 7 days ahead", async () => {
    const host = start();
    const first = await planned(host);
    const second = await planned(host, Date.now() + 3 * HOUR, first.id);
    const { messages } = await host.client.getThread(first.id);
    expect(messages.find(({ id }) => id === first.answer.id)!.checkIn?.status).toBe("done");
    expect(second.answer.checkIn?.status).toBe("waiting");

    const turn = await host.harness.send(host.client, first.id, "More");
    for (const at of [Date.now() + MINUTE, Date.now() + 8 * 24 * HOUR]) {
      expect((await turn.skishesTools!.call("check_in", plan(at))).kind).toBe("error");
    }
    host.harness.release();
    await host.app.chat.idle();
  });

  test("a failed one stays out of sight and is tried again, and a very late one is dropped", async () => {
    const host = start();
    const { id, at, answer } = await planned(host);
    const run = host.harness.runTurn.bind(host.harness);
    host.harness.runTurn = async () => ({ status: "failed", error: "The model is unavailable." });
    host.app.chat.startDueCheckIns(at);
    await host.app.chat.idle();
    let detail = await host.client.getThread(id);
    expect(detail.messages).toHaveLength(2);
    expect(detail.thread.unread).toBe(1);
    expect(detail.messages[1]!.checkIn).toMatchObject({ status: "waiting", failures: 1 });

    host.harness.runTurn = run;
    host.app.store.setCheckIn(answer.id, { ...answer.checkIn!, status: "waiting" });
    host.app.chat.startDueCheckIns(at + 25 * HOUR);
    detail = await host.client.getThread(id);
    expect(detail.messages[1]!.checkIn?.status).toBe("done");
    expect(host.harness.requests).toHaveLength(1);
  });

  test("turning the tool off removes it and drops what was planned", async () => {
    const host = start();
    const { id, at } = await planned(host);
    await host.client.updateAgent("default", { tools: { check_ins: false } });
    host.app.chat.startDueCheckIns(at);
    expect((await host.client.getThread(id)).messages[1]!.checkIn?.status).toBe("done");
    const turn = await host.harness.send(host.client, id, "Hi");
    expect(turn.skishesTools!.list().map((tool) => tool.name)).not.toContain("check_in");
    host.harness.release();
    await host.app.chat.idle();
  });

  test("one that a restart cut off runs again, and leaves nothing behind", async () => {
    const home = tempHome();
    const store = new Store(`${home}/test.db`);
    defer(() => store.close());
    const thread = store.createThread({ agentId: "default", title: "Chat", harness: "codex", model: null, effort: null, fast: false });
    const answer = store.addMessage({ threadId: thread.id, role: "assistant", text: "Talk tonight.", status: "complete" });
    store.setCheckIn(answer.id, { at: 5, note: "Ask.", status: "waiting" });
    store.addMessage({ threadId: thread.id, role: "assistant", text: "", status: "streaming", hidden: true });
    store.recoverInterrupted();
    expect(store.listMessages(thread.id).map(({ text }) => text)).toEqual(["Talk tonight."]);
    expect(store.pageMessages(thread.id, { limit: 10 })!.messages).toHaveLength(1);
    expect(store.listDueCheckIns(10).map(({ id }) => id)).toEqual([answer.id]);
  });

  test("a private Skish's check-in waits until its vault is open, and stays out of skishes.db", async () => {
    const harness = new GateHarness();
    const deviceKeys = new FileDeviceKeys(join(tempHome(), "device-key"));
    const host = { harness, ...(await startSignedIn({ harnessOverride: "codex", harnesses: [harness], deviceKeys })) };
    const { app, client } = host;
    await client.createPrivateSpace("correct horse battery staple");
    const agent = await client.createPrivateAgent({ name: "Journal", ...CODEX, instructions: "Keep it private." });
    const { id, at } = await planned(host, undefined, (await client.createThread({ agentId: agent.id })).id);
    expect(app.store.db.query("SELECT COUNT(*) AS n FROM messages WHERE check_in IS NOT NULL").get()).toEqual({ n: 0 });

    await client.lockPrivateSpace();
    app.chat.startDueCheckIns(at);
    expect(harness.requests).toHaveLength(1);

    await client.unlockPrivateSpace({ passcode: "correct horse battery staple" });
    await runDue(host, at, "How did it go?");
    expect((await client.getThread(id)).messages.at(-1)!.text).toBe("How did it go?");
  });
});
