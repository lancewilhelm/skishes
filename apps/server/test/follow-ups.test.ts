import { describe, expect, test } from "bun:test";
import type { SendFollowUpResponse } from "@skishes/protocol";
import { collect, testHosts } from "./fixtures/test-app.ts";
import { FakeHarness } from "../src/harness/fake.ts";

const { start: startHost } = testHosts();

/** Starts a host whose answers wait at their first step until `finish` is called, however slow the machine is. */
function start() {
  const { promise, resolve: finish } = Promise.withResolvers<void>();
  const harness = new FakeHarness({ hold: promise });
  return { harness, finish, ...startHost({ harnessOverride: "fake", harnesses: [harness] }) };
}

function followUpOf(response: SendFollowUpResponse) {
  if (!("followUp" in response)) throw new Error("The message started a turn instead of waiting.");
  return response.followUp;
}

describe("messages sent during an answer", () => {
  test("starts a turn at once when the thread is idle", async () => {
    const { client, app, finish } = start();
    finish();
    const thread = await client.createThread();
    const sent = await client.sendFollowUp(thread.id, "Hello", "steer");
    expect("userMessage" in sent && sent.userMessage.text).toBe("Hello");
    await app.chat.idle();
    expect((await client.getThread(thread.id)).messages.map((message) => message.text)).toEqual(["Hello", "You said: **Hello**"]);
  });

  test("steers the running answer, which goes on in a new message after the person's", async () => {
    const { client, app, harness, finish } = start();
    const thread = await client.createThread();
    await client.sendMessage(thread.id, "Plan dinner");

    const events = await collect(
      client,
      (event) => event.type === "thread.followups" && event.followUps.length === 0,
      async () => {
        const followUp = followUpOf(await client.sendFollowUp(thread.id, "Make it vegetarian", "steer"));
        expect(followUp).toMatchObject({ text: "Make it vegetarian", mode: "steer", attachmentNames: [] });
        expect((await client.getThread(thread.id)).followUps).toEqual([followUp]);
        finish();
      },
    );
    expect(events.filter((event) => event.type === "thread.followups").map((event) => event.type === "thread.followups" && event.followUps.length))
      .toEqual([1, 0]);
    await app.chat.idle();

    // One turn answered both messages.
    expect(harness.requests).toHaveLength(1);
    const detail = await client.getThread(thread.id);
    expect(detail.followUps).toBeUndefined();
    expect(detail.messages.map((message) => [message.role, message.status, message.text])).toEqual([
      ["user", "complete", "Plan dinner"],
      ["assistant", "complete", ""],
      ["user", "complete", "Make it vegetarian"],
      ["assistant", "complete", "You said: **Make it vegetarian**"],
    ]);
    // The first answer keeps the step that ran before the steering, and the new one has its own.
    expect(detail.messages[1]!.activities.map((activity) => [activity.id, activity.status])).toEqual([["search-1", "done"]]);
    expect(detail.messages[3]!.activities.map((activity) => activity.id)).toEqual(["search-2"]);
    expect(detail.messages[3]!.stats).toMatchObject({ stopReason: "end_turn" });
    expect(detail.thread.status).toBe("idle");
  });

  test("queues a message until the answer ends, then sends it as its own turn", async () => {
    const { client, app, harness, finish } = start();
    const thread = await client.createThread();
    await client.sendMessage(thread.id, "First");
    followUpOf(await client.sendFollowUp(thread.id, "Second", "queue"));
    followUpOf(await client.sendFollowUp(thread.id, "Third", "queue"));
    finish();
    await app.chat.idle();

    expect(harness.requests.map((request) => request.input)).toEqual(["First", "Second", "Third"]);
    const detail = await client.getThread(thread.id);
    expect(detail.messages.map((message) => message.text)).toEqual([
      "First", "You said: **First**",
      "Second", "You said: **Second**",
      "Third", "You said: **Third**",
    ]);
  });

  test("changes a waiting message's mode, takes one back, and rejects unknown ones", async () => {
    const { client, app, harness, finish } = start();
    const thread = await client.createThread();
    await client.sendMessage(thread.id, "First");
    const kept = followUpOf(await client.sendFollowUp(thread.id, "Steer me", "queue"));
    const dropped = followUpOf(await client.sendFollowUp(thread.id, "Never mind", "queue"));

    expect(await client.updateFollowUp(thread.id, kept.id, "steer")).toMatchObject({ id: kept.id, mode: "steer" });
    await client.removeFollowUp(thread.id, dropped.id);
    await expect(client.removeFollowUp(thread.id, dropped.id)).rejects.toMatchObject({ status: 404 });
    await expect(client.updateFollowUp(thread.id, kept.id, "later" as never)).rejects.toMatchObject({ status: 400 });
    await expect(client.sendFollowUp(thread.id, "  ", "queue")).rejects.toMatchObject({ status: 400 });
    finish();
    await app.chat.idle();

    expect(harness.requests).toHaveLength(1);
    expect((await client.getThread(thread.id)).messages.map((message) => message.text)).toEqual([
      "First", "", "Steer me", "You said: **Steer me**",
    ]);
  });

  test("sends a steering message as the next turn when the person stops the answer", async () => {
    const { client, app, harness, finish } = start();
    const thread = await client.createThread();
    await client.sendMessage(thread.id, "First");
    followUpOf(await client.sendFollowUp(thread.id, "Do this instead", "steer"));
    await client.interrupt(thread.id);
    finish();
    await app.chat.idle();

    expect(harness.requests.map((request) => request.input)).toEqual(["First", "Do this instead"]);
    expect((await client.getThread(thread.id)).messages.map((message) => [message.text, message.status])).toEqual([
      ["First", "complete"],
      ["", "interrupted"],
      ["Do this instead", "complete"],
      ["You said: **Do this instead**", "complete"],
    ]);
  });

  test("keeps a waiting message's upload for it and copies the upload when the message is sent", async () => {
    const { client, app, harness, finish } = start();
    const thread = await client.createThread();
    await client.sendMessage(thread.id, "First");
    const upload = await client.uploadAttachment(thread.id, new Blob(["shopping list"], { type: "text/plain" }), "list.txt");
    const followUp = followUpOf(await client.sendFollowUp(thread.id, "", "steer", [upload.id]));
    expect(followUp.attachmentNames).toEqual(["list.txt"]);
    // One upload goes with one message.
    await expect(client.sendFollowUp(thread.id, "Again", "queue", [upload.id])).rejects.toMatchObject({ status: 409 });
    finish();
    await app.chat.idle();

    expect(harness.requests).toHaveLength(1);
    const messages = (await client.getThread(thread.id)).messages;
    expect(messages[2]!.attachments.map((attachment) => attachment.name)).toEqual(["list.txt"]);
    expect(messages[3]!.text).toContain("saved in your workspace");
  });

  test("drops waiting messages when the thread is deleted", async () => {
    const { client, app, harness } = start();
    const thread = await client.createThread();
    await client.sendMessage(thread.id, "First");
    followUpOf(await client.sendFollowUp(thread.id, "Later", "queue"));
    await client.deleteThread(thread.id);
    await app.chat.idle();
    expect(harness.requests).toHaveLength(1);
  });

  test("keeps the old answer to a message sent without a mode", async () => {
    const { client } = start();
    const thread = await client.createThread();
    await client.sendMessage(thread.id, "First");
    await expect(client.sendMessage(thread.id, "Second")).rejects.toMatchObject({ status: 409 });
    await client.interrupt(thread.id);
  });
});
