import { describe, expect, test } from "bun:test";
import { EMOJI_IMAGE_MAX_BYTES, SkishesApiError, SkishesClient, customEmojiPath } from "@skishes/protocol";
import { customEmojiInstructions, explainReaction } from "../src/emoji.ts";
import { FakeHarness } from "../src/harness/fake.ts";
import type { TurnOutcome, TurnRequest } from "../src/harness/types.ts";
import { callTool, type ToolReply } from "./fixtures/skishes-tools.ts";
import { seedDefaultAgent, testHosts } from "./fixtures/test-app.ts";

const hosts = testHosts();
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const picture = (bytes: Uint8Array<ArrayBuffer> = PNG) => new Blob([bytes]);
const MEANING = "A child at a computer gives a slow thumbs up: sarcastic approval";

/** The fake harness, which first reacts with `reaction` when it is set. */
class ReactingHarness extends FakeHarness {
  reaction: string | null = null;
  readonly replies: ToolReply[] = [];
  override async runTurn(request: TurnRequest, ...rest: unknown[]): Promise<TurnOutcome> {
    if (this.reaction) this.replies.push(await callTool(request, "react", { emoji: this.reaction }));
    return (super.runTurn as (...args: unknown[]) => Promise<TurnOutcome>)(request, ...rest);
  }
}

function startHost() {
  const harness = new ReactingHarness();
  return { harness, ...hosts.start({ harnesses: [harness], harnessOverride: harness.id }) };
}

async function statusOf(promise: Promise<unknown>): Promise<number> {
  try {
    await promise;
    return 200;
  } catch (error) {
    if (error instanceof SkishesApiError) return error.status;
    throw error;
  }
}

describe("Custom emoji", () => {
  test("a person adds an emoji, changes its meaning, and deletes it", async () => {
    const { app, client } = startHost();
    const added = await client.addEmoji({ name: "thumbs-up-kid", description: `  ${MEANING}\n`, image: picture() });
    expect(added).toMatchObject({ name: "thumbs-up-kid", description: MEANING, canEdit: true });
    expect(await client.listEmoji()).toEqual([added]);

    const response = await fetch(new URL(customEmojiPath(added), app.url));
    expect(response.headers.get("content-type")).toBe("image/png");
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(PNG);

    expect((await client.describeEmoji("thumbs-up-kid", "Grudging approval")).description).toBe("Grudging approval");
    await client.deleteEmoji("thumbs-up-kid");
    expect(await client.listEmoji()).toEqual([]);
    expect(await statusOf(client.deleteEmoji("thumbs-up-kid"))).toBe(404);
  });

  test("the host refuses a bad name, a taken name, another kind of file, and a large picture", async () => {
    const { client } = startHost();
    const add = (name: string, image = picture()) => statusOf(client.addEmoji({ name, description: "", image }));
    expect(await add("Thumbs Up")).toBe(400);
    expect(await add("cat:dog")).toBe(400);
    expect(await add("parrot")).toBe(200);
    expect(await add("parrot")).toBe(409);
    expect(await add("drawing", new Blob(["<svg xmlns='http://www.w3.org/2000/svg'/>"]))).toBe(400);
    const large = new Uint8Array(EMOJI_IMAGE_MAX_BYTES + 1);
    large.set(PNG);
    expect(await add("large", picture(large))).toBe(413);
    expect(await statusOf(client.addEmoji({ name: "long", description: "x".repeat(201), image: picture() }))).toBe(400);
  });

  test("everyone on the host uses an emoji, and only its owner or the host owner changes it", async () => {
    const { app, client: owner } = startHost();
    await owner.updateAccount({ newPassword: "owner-strong-password" });
    owner.setToken((await owner.login({ username: "owner", password: "owner-strong-password", mode: "cli" })).token!);
    const sam = await owner.createPerson({ name: "Sam", username: "sam", password: "sam-strong-password" });
    seedDefaultAgent(app, sam.person.id);
    const member = new SkishesClient(app.url.origin);
    member.setToken((await member.login({ username: "sam", password: "sam-strong-password", mode: "cli" })).token!);

    await owner.addEmoji({ name: "parrot", description: "", image: picture() });
    await member.addEmoji({ name: "sams-cat", description: "", image: picture() });
    expect((await member.listEmoji()).map(({ name, canEdit }) => [name, canEdit])).toEqual([["parrot", false], ["sams-cat", true]]);
    expect(await statusOf(member.deleteEmoji("parrot"))).toBe(403);
    expect(await statusOf(member.describeEmoji("parrot", "Mine"))).toBe(403);
    expect(await statusOf(owner.describeEmoji("sams-cat", "Sam's cat, judging you"))).toBe(200);
    expect(await statusOf(new SkishesClient(app.url.origin).listEmoji())).toBe(401);
  });

  test("the agent reads what the person's custom reaction means, and it can react with one", async () => {
    const { app, client, harness } = startHost();
    await client.addEmoji({ name: "thumbs-up-kid", description: MEANING, image: picture() });
    const thread = await client.createThread();
    const say = async (text: string) => {
      await client.sendMessage(thread.id, text);
      await app.chat.idle();
      return (await client.getThread(thread.id)).messages;
    };
    const [, answer] = await say("Suggest a film");
    await client.setReaction(thread.id, answer!.id, ":thumbs-up-kid:", true);
    expect(await statusOf(client.setReaction(thread.id, answer!.id, ":nobody:", true))).toBe(400);

    harness.reaction = ":thumbs-up-kid:";
    const messages = await say("Another one?");
    expect(harness.requests.at(-1)!.input).toContain(`the person reacted :thumbs-up-kid: (${MEANING}) to your message`);
    expect(harness.requests.at(-1)!.instructions).toContain(`- :thumbs-up-kid: ${MEANING}`);
    expect(messages[2]!.reactions).toEqual([{ emoji: ":thumbs-up-kid:", agentId: "default" }]);

    harness.reaction = ":thumbs-down-kid:";
    await say("And now?");
    expect(harness.replies.at(-1)).toMatchObject({ isError: true, text: expect.stringContaining("no custom emoji called :thumbs-down-kid:") });

    // A deleted emoji stays on its messages by name, and the person can still take it off.
    await client.deleteEmoji("thumbs-up-kid");
    expect((await client.setReaction(thread.id, answer!.id, ":thumbs-up-kid:", false)).reactions).toBeUndefined();
  });

  test("a very large set keeps the newest meanings and lists the rest by name", () => {
    const emoji = Array.from({ length: 60 }, (_, index) => ({ name: `emoji-${index}`, description: "m".repeat(200), createdAt: index, addedBy: "sam" }));
    const text = customEmojiInstructions(emoji, "sam");
    expect(text.length).toBeLessThan(7_500);
    expect(text).toContain("- :emoji-59: m");
    expect(text).toContain(":emoji-0:");
    expect(text).not.toContain("- :emoji-0:");
    expect(customEmojiInstructions([], "sam")).toBe("");

    const many = Array.from({ length: 300 }, (_, index) => ({ name: `e${index}`.padEnd(40, "x"), description: "", createdAt: index, addedBy: "sam" }));
    const names = customEmojiInstructions(many, "sam");
    expect(names.length).toBeLessThan(3_600);
    expect(names).toMatch(/, and \d+ more$/);
  });

  test("an agent reads only the meanings that its own person or the host owner wrote", () => {
    const emoji = ["default", "sam", "kim"].map((addedBy, createdAt) => ({ name: `by-${addedBy}`, description: `meaning of ${addedBy}`, createdAt, addedBy }));
    const text = customEmojiInstructions(emoji, "sam");
    expect(text).toContain("- :by-default: meaning of default");
    expect(text).toContain("- :by-sam: meaning of sam");
    expect(text).toContain(":by-kim:");
    expect(text).not.toContain("meaning of kim");

    const { app } = startHost();
    const picture = { mimeType: "image/png", image: new Uint8Array([1]) };
    app.store.addEmoji({ name: "by-kim", description: "meaning of kim", addedBy: "kim", ...picture });
    expect(explainReaction(app.store, ":by-kim:", "sam")).toBe(":by-kim:");
    expect(explainReaction(app.store, ":by-kim:", "kim")).toBe(":by-kim: (meaning of kim)");
  });

  test("a person and a host can add only so many emoji", async () => {
    const { app, client } = startHost();
    const fill = (from: number, to: number, addedBy: string) => {
      for (let n = from; n < to; n++) app.store.addEmoji({ name: `e-${n}`, description: "", mimeType: "image/png", image: new Uint8Array([1]), addedBy });
    };
    const add = () => statusOf(client.addEmoji({ name: "one-more", description: "", image: picture() }));
    fill(0, 100, "default");
    expect(await add()).toBe(409);
    await client.deleteEmoji("e-0");
    fill(100, 301, "sam");
    expect(await add()).toBe(409);
    await client.deleteEmoji("e-1");
    expect(await add()).toBe(200);
  });
});
