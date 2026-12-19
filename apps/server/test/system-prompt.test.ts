import { describe, expect, test } from "bun:test";
import { SkishesApiError, SkishesClient } from "@skishes/protocol";
import { CODEX, testHosts } from "./fixtures/test-app.ts";
import type { HarnessAdapter, TurnOutcome, TurnRequest } from "../src/harness/types.ts";
import { chatInstructions, PROMPT_SECTIONS } from "../src/agents.ts";

const { start } = testHosts();

/** Answers each turn at once and keeps every request. */
class RecordingHarness implements HarnessAdapter {
  readonly id = "codex";
  readonly label = "ChatGPT";
  readonly requests: TurnRequest[] = [];
  async status() {
    return { id: this.id, label: this.label, program: "Fake", signIn: "machine" as const, ready: true };
  }
  async listModels() {
    return [{ id: "fake-1", name: "Fake 1", isDefault: true }];
  }
  async deleteSession() {}
  async close() {}
  async runTurn(request: TurnRequest): Promise<TurnOutcome> {
    this.requests.push(request);
    request.emit({ type: "text", text: "Done." });
    return { status: "completed" };
  }
}

/** A host with a signed-in owner and a household member, Alice. */
async function household(harness: RecordingHarness) {
  const host = start({ harnesses: [harness] });
  await host.client.updateAccount({ newPassword: "owner-password" });
  const login = await host.client.login({ username: "owner", password: "owner-password", mode: "cli" });
  const owner = new SkishesClient(host.url, undefined, { token: login.token! });
  const alice = await owner.createPerson({ name: "Alice", username: "alice", password: "alice-password" });
  const aliceLogin = await host.client.login({ username: "alice", password: "alice-password", mode: "cli" });
  const aliceClient = new SkishesClient(host.url, undefined, { token: aliceLogin.token! });
  return { ...host, owner, alice: alice.person, aliceClient };
}

async function status(action: Promise<unknown>): Promise<number> {
  try {
    await action;
    return 200;
  } catch (error) {
    if (error instanceof SkishesApiError) return error.status;
    throw error;
  }
}

describe("system prompt overrides", () => {
  test("replace a section's text, leave out an empty section, and keep the page records line in the page paragraph", () => {
    const agent = { instructions: "", id: "abc" };
    const intro = PROMPT_SECTIONS.find((section) => section.id === "intro")!.text;
    const closing = PROMPT_SECTIONS.find((section) => section.id === "closing")!.text;
    const text = chatInstructions(agent, "", { overrides: { intro: "You are the Smith family's helper.", closing: "" } });
    expect(text).toStartWith("You are the Smith family's helper.\n\n");
    expect(text).not.toContain(intro);
    expect(text).not.toContain(closing);

    const pages = chatInstructions(agent, "", { overrides: { pages: "Build pages.", page_records: "Use records." } });
    expect(pages).toContain("\n\nBuild pages. Use records.\n\n");
    // Without the page lines, the records line stands on its own.
    expect(chatInstructions(agent, "", { overrides: { pages: "", page_records: "Use records." } })).toContain("\n\nUse records.\n\n");
    // The agent ID goes into the page link.
    expect(chatInstructions(agent, "", { overrides: { page_links: "Link pages at /a/{agentId}/pages." } })).toContain("/a/abc/pages.");
  });

  test("name the agent's own pages and every Settings section", () => {
    const text = chatInstructions({ instructions: "", id: "abc" });
    expect(text).toContain("/a/abc/settings/memory");
    expect(text).toContain("/settings/system-prompt");
    expect(text).not.toContain("{agentId}");
  });

  test("an override applies only where its section applies", () => {
    const text = chatInstructions({ instructions: "", tools: { memory: false } }, "", { overrides: { memory: "Remember everything." } });
    expect(text).not.toContain("Remember everything.");
  });
});

describe("Settings → System prompt", () => {
  test("only the owner reads and changes it, and the next turn uses the change", async () => {
    const harness = new RecordingHarness();
    const { app, owner, aliceClient, alice } = await household(harness);
    app.agents.create({ name: "Alice Helper", ...CODEX, instructions: "" }, alice.id, "helper");

    expect(await status(aliceClient.getSystemPrompt())).toBe(403);
    expect(await status(aliceClient.updateSystemPrompt({ sections: { intro: "Hi" } }))).toBe(403);
    expect(await status(aliceClient.previewSystemPrompt("helper"))).toBe(403);

    const before = await owner.getSystemPrompt();
    expect(before.sections.map((section) => section.id)).toEqual(PROMPT_SECTIONS.map((section) => section.id));
    expect(before.sections.every((section) => !section.edited && section.text === section.defaultText)).toBe(true);
    expect(before.sections.find((section) => section.id === "memory")!.when).toBe("When the Memory tool is on");

    const after = await owner.updateSystemPrompt({ sections: { intro: "  You help the Smith household.  ", closing: "" } });
    const intro = after.sections.find((section) => section.id === "intro")!;
    expect(intro).toMatchObject({ edited: true, text: "You help the Smith household." });
    expect(after.sections.find((section) => section.id === "closing")).toMatchObject({ edited: true, text: "" });

    await owner.sendMessage((await owner.createThread({ agentId: "default" })).id, "Hello");
    await app.chat.idle();
    const sent = harness.requests.at(-1)!.instructions;
    expect(sent).toStartWith("You help the Smith household.\n\n");
    expect(sent).not.toContain(intro.defaultText);
    expect(sent).not.toContain(after.sections.find((section) => section.id === "closing")!.defaultText);

    // The preview is what the next turn sends, before memory.
    expect((await owner.previewSystemPrompt("default")).text).toStartWith("You help the Smith household.\n\n");
    // The owner previews only their own Skishes.
    expect(await status(owner.previewSystemPrompt("helper"))).toBe(404);

    // Null, or the default text, puts a section back.
    const reset = await owner.updateSystemPrompt({ sections: { intro: null, closing: before.sections.at(-1)!.defaultText } });
    expect(reset.sections.every((section) => !section.edited)).toBe(true);

    expect(await status(owner.updateSystemPrompt({ sections: { nope: "x" } }))).toBe(400);
    expect(await status(owner.updateSystemPrompt({ sections: { intro: 5 as never } }))).toBe(400);
    expect(await status(owner.updateSystemPrompt({ sections: { intro: "x".repeat(8_001) } }))).toBe(400);
  });
});
