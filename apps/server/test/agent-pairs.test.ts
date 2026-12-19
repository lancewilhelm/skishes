import { describe, expect, test } from "bun:test";
import type { AgentSummary } from "@skishes/protocol";
import { CODEX, testHosts } from "./fixtures/test-app.ts";
import { callTool } from "./fixtures/skishes-tools.ts";
import type { HarnessAdapter, TurnOutcome, TurnRequest } from "../src/harness/types.ts";

const { start } = testHosts();

type Handler = (request: TurnRequest) => Promise<string>;

/**
 * A harness that answers each agent's turns with that agent's handler, keyed by "agentId:trigger".
 * Without a handler, a turn answers "Reply from <agent>". It records every input and summary request.
 */
class AgentsHarness implements HarnessAdapter {
  readonly id = "codex";
  readonly label = "ChatGPT";
  readonly handlers = new Map<string, Handler>();
  readonly inputs: Array<{ agentId: string; trigger: string; input: string; instructions: string }> = [];
  readonly summaries: string[] = [];

  async status() {
    return { id: this.id, label: this.label, program: "Fake", signIn: "machine" as const, ready: true };
  }
  async listModels() {
    return [{ id: "fake-1", name: "Fake 1", isDefault: true }];
  }
  async deleteSession() {}
  async close() {}
  async complete(request: { input: string }) {
    this.summaries.push(request.input);
    return "Walter asked Nora to stop the work emails.";
  }
  async runTurn(request: TurnRequest): Promise<TurnOutcome> {
    const { agentId, trigger } = request.skishesTools!.run;
    this.inputs.push({ agentId, trigger, input: request.input, instructions: request.instructions });
    if (!request.sessionId) request.emit({ type: "session", sessionId: crypto.randomUUID() });
    const handler = this.handlers.get(`${agentId}:${trigger}`);
    request.emit({ type: "text", text: handler ? await handler(request) : `Reply from ${agentId}` });
    return { status: "completed" };
  }

  /** The inputs of one agent's turns that another agent started. */
  agentTurns(agentId: string): string[] {
    return this.inputs.filter((entry) => entry.agentId === agentId && entry.trigger === "agent").map((entry) => entry.input);
  }
}

function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, opened };
}

async function setup(names: string[]) {
  const harness = new AgentsHarness();
  const { app, client } = start({ harnesses: [harness] });
  const agents: AgentSummary[] = [];
  for (const name of names) agents.push(await client.createAgent({ name, ...CODEX, instructions: `# ${name}` }));
  /** Starts a chat turn with an agent, as the person. */
  const chat = async (agent: AgentSummary, text: string) => {
    const thread = await client.createThread({ agentId: agent.id });
    await client.sendMessage(thread.id, text);
    return thread.id;
  };
  return { harness, app, client, agents, chat };
}

describe("Conversations between two agents", () => {
  test("both agents write in one shared thread, which each reads", async () => {
    const { harness, app, client, agents, chat } = await setup(["Walter Haines", "Nora Quinn"]);
    const [walter, nora] = agents as [AgentSummary, AgentSummary];
    const results: Array<Awaited<ReturnType<typeof callTool>>> = [];
    harness.handlers.set(`${walter.id}:chat`, async (req) => {
      results.push(await callTool(req, "message_agent", { agentId: nora.id, message: "Please stop the work emails." }));
      return "Asked Nora.";
    });
    harness.handlers.set(`${nora.id}:agent`, async () => "Done. The routine no longer sends email.");
    harness.handlers.set(`${nora.id}:chat`, async (req) => {
      results.push(await callTool(req, "message_agent", { agentId: walter.id, message: "Should email stay off on weekends too?" }));
      return "Asked Walter.";
    });
    harness.handlers.set(`${walter.id}:agent`, async () => "Yes, until Lance says otherwise.");

    await chat(walter, "Tell Nora to stop the emails");
    await app.chat.idle();
    await chat(nora, "Check with Walter about weekends");
    await app.chat.idle();

    expect(results.map((result) => result.isError)).toEqual([false, false]);
    const pairId = results[0]!.data.threadId as string;
    expect(results[1]!.data.threadId).toBe(pairId);
    expect(results[1]!.data.reply).toBe("Yes, until Lance says otherwise.");

    const pair = await client.getThread(pairId);
    expect(pair.thread).toMatchObject({ source: "agent", agentId: nora.id, peerAgentId: walter.id });
    expect(pair.messages.map((message) => [message.role, message.fromAgentId, message.text])).toEqual([
      ["user", walter.id, "Please stop the work emails."],
      ["assistant", nora.id, "Done. The routine no longer sends email."],
      ["user", nora.id, "Should email stay off on weekends too?"],
      ["assistant", walter.id, "Yes, until Lance says otherwise."],
    ]);

    // Walter answers on his own model and reads the earlier messages, with his own marked as his.
    const walterInput = harness.agentTurns(walter.id)[0]!;
    expect(walterInput).toContain("this is your ongoing conversation with Nora Quinn");
    expect(walterInput).toContain('<message from="you"');
    expect(walterInput).toContain("Please stop the work emails.");
    expect(walterInput).toContain('<message from="Nora Quinn"');
    expect(walterInput).toContain("[Message from agent Nora Quinn");
    expect(walterInput.endsWith("Should email stay off on weekends too?")).toBe(true);
    // The first message has no earlier conversation.
    expect(harness.agentTurns(nora.id)[0]).toContain("This is its first message.");

    // Each agent reads the thread with read_thread, and its feed lists the message from the other.
    harness.handlers.set(`${walter.id}:chat`, async (req) => {
      const read = await callTool(req, "read_thread", { threadId: pairId });
      expect(read.isError).toBe(false);
      expect(read.data.messages.map((message: { fromAgentId?: string }) => message.fromAgentId)).toEqual([
        walter.id,
        nora.id,
        nora.id,
        walter.id,
      ]);
      return "Read it.";
    });
    await chat(walter, "What did you and Nora agree?");
    await app.chat.idle();
    const walterFeed = await client.getFeed(walter.id);
    expect(walterFeed.messages.find((message) => message.card?.kind === "agent-message")?.card).toMatchObject({
      threadId: pairId,
      callerAgentId: nora.id,
      status: "done",
    });
  });

  test("a message to a busy conversation waits for the turn before it", async () => {
    const { harness, app, agents, chat } = await setup(["Walter Haines", "Nora Quinn"]);
    const [walter, nora] = agents as [AgentSummary, AgentSummary];
    const first = gate();
    const replies: string[] = [];
    harness.handlers.set(`${walter.id}:chat`, async (req) => {
      const message = req.input.includes("first") ? "First request" : "Second request";
      const result = await callTool(req, "message_agent", { agentId: nora.id, message });
      expect(result.isError).toBe(false);
      replies.push(result.data.reply as string);
      return "Done.";
    });
    harness.handlers.set(`${nora.id}:agent`, async (req) => {
      if (req.input.endsWith("First request")) await first.opened;
      return `Answered: ${req.input.split("\n").at(-1)}`;
    });

    await chat(walter, "Send the first request");
    await Bun.sleep(30);
    await chat(walter, "Send the second request");
    await Bun.sleep(60);
    // Nora is still on the first request, so the second waits, and the thread says that Nora answers.
    expect(harness.agentTurns(nora.id)).toHaveLength(1);
    const pair = app.store.findAgentPair("default", walter.id, nora.id)!;
    expect(pair.answeringAgentId).toBe(nora.id);
    first.open();
    await app.chat.idle();

    expect(replies).toEqual(["Answered: First request", "Answered: Second request"]);
    // The second turn read the first exchange.
    expect(harness.agentTurns(nora.id)[1]).toContain("Answered: First request");
  });

  test("a message that would wait on its own caller fails at once instead", async () => {
    const { harness, app, agents, chat } = await setup(["Walter Haines", "Nora Quinn", "Carl Ortiz"]);
    const [walter, nora, carl] = agents as [AgentSummary, AgentSummary, AgentSummary];
    const holdFromWalter = gate();
    const results: Record<string, Awaited<ReturnType<typeof callTool>>> = {};
    harness.handlers.set(`${walter.id}:chat`, async (req) => {
      results.walterToNora = await callTool(req, "message_agent", { agentId: nora.id, message: "From Walter" });
      return "Done.";
    });
    harness.handlers.set(`${carl.id}:chat`, async (req) => {
      results.carlToNora = await callTool(req, "message_agent", { agentId: nora.id, message: "From Carl" });
      return "Done.";
    });
    harness.handlers.set(`${nora.id}:agent`, async (req) => {
      if (req.input.endsWith("From Walter")) {
        // Holds the conversation with Walter, then asks Carl, whose conversation with Nora waits on Walter's.
        await holdFromWalter.opened;
        results.noraToCarl = await callTool(req, "message_agent", { agentId: carl.id, message: "Question for Carl" });
        return "Answered Walter.";
      }
      results.noraToWalter = await callTool(req, "message_agent", { agentId: walter.id, message: "Question for Walter" });
      return "Answered Carl.";
    });

    await chat(walter, "Message Nora");
    await Bun.sleep(30);
    await chat(carl, "Message Nora");
    await Bun.sleep(60);
    holdFromWalter.open();
    await app.chat.idle();

    expect(results.noraToCarl?.isError).toBe(true);
    expect(results.noraToCarl?.text).toContain("would never be answered");
    expect(results.noraToWalter?.isError).toBe(false);
    expect(results.walterToNora?.data.reply).toBe("Answered Walter.");
    expect(results.carlToNora?.data.reply).toBe("Answered Carl.");
  });

  test("a contacted agent tells the person about a change in its own chat and gives the caller a note", async () => {
    const { harness, app, client, agents, chat } = await setup(["Walter Haines", "Nora Quinn"]);
    const [walter, nora] = agents as [AgentSummary, AgentSummary];
    let result!: Awaited<ReturnType<typeof callTool>>;
    harness.handlers.set(`${walter.id}:chat`, async (req) => {
      result = await callTool(req, "message_agent", { agentId: nora.id, message: "Lance wants the emails off." });
      return "Told Nora.";
    });
    harness.handlers.set(`${nora.id}:agent`, async (req) => {
      expect(req.instructions).toContain("also tell the person yourself");
      return "From tomorrow, the Morning Intel stays in this chat and no longer goes to your email.\n\nSKISHES_NOTE_TO_AGENT\nDone. I updated the routine and told Lance.";
    });

    await chat(walter, "Have Nora stop the emails");
    await app.chat.idle();

    expect(result.isError).toBe(false);
    expect(result.data).toMatchObject({ reply: "Done. I updated the routine and told Lance.", postedToUser: true });
    expect(result.data.note).toContain("also told the person");
    const noraFeed = await client.getFeed(nora.id);
    const posted = noraFeed.messages.find((message) => message.role === "assistant");
    expect(posted?.text).toBe("From tomorrow, the Morning Intel stays in this chat and no longer goes to your email.");
    expect(noraFeed.messages.find((message) => message.card?.kind === "agent-message")?.card).toMatchObject({
      postedMessageId: posted!.id,
    });
    // The conversation between the agents keeps the note, as Nora's answer to Walter.
    const pair = await client.getThread(result.data.threadId as string);
    expect(pair.messages.at(-1)?.text).toBe("Done. I updated the routine and told Lance.");

    // Without the marker, the whole answer goes to the caller, and nothing is posted.
    harness.handlers.set(`${nora.id}:agent`, async () => "Noted.");
    await chat(walter, "Ping Nora");
    await app.chat.idle();
    expect(result.data.reply).toBe("Noted.");
    expect(result.data.postedToUser).toBeUndefined();
    expect((await client.getFeed(nora.id)).messages.filter((message) => message.role === "assistant")).toHaveLength(1);
  });

  test("a long conversation gets a summary, which later turns read", async () => {
    const { harness, app, client, agents, chat } = await setup(["Walter Haines", "Nora Quinn"]);
    const [walter, nora] = agents as [AgentSummary, AgentSummary];
    let pairId = "";
    let sent = 0;
    harness.handlers.set(`${walter.id}:chat`, async (req) => {
      const result = await callTool(req, "message_agent", { agentId: nora.id, message: `Request ${++sent}` });
      pairId = result.data.threadId as string;
      return "Done.";
    });
    harness.handlers.set(`${nora.id}:agent`, async () => `Report: ${"x".repeat(25_000)}`);

    await chat(walter, "One");
    await app.chat.idle();
    expect(harness.summaries).toHaveLength(0);
    await chat(walter, "Two");
    await app.chat.idle();

    // The two answers passed what one turn carries, so Skishes summarized the conversation in it.
    expect(harness.summaries).toHaveLength(1);
    expect(harness.summaries[0]).toContain('<message from="Walter Haines"');
    expect(harness.summaries[0]).toContain('<message from="Nora Quinn"');
    const pair = await client.getThread(pairId);
    expect(pair.messages.at(-1)?.card?.kind).toBe("summary");
    expect((await client.getFeed(nora.id)).messages.some((message) => message.card?.kind === "summary")).toBe(false);

    await chat(walter, "Three");
    await app.chat.idle();
    const third = harness.agentTurns(nora.id)[2]!;
    expect(third).toContain("<summary>\nWalter asked Nora to stop the work emails.\n</summary>");
    expect(third.length).toBeLessThan(15_000);
  });

  test("deletes the threads that agents started before each pair shared one conversation", async () => {
    const { harness, app, client, agents, chat } = await setup(["Walter Haines", "Nora Quinn"]);
    const [walter, nora] = agents as [AgentSummary, AgentSummary];
    harness.handlers.set(`${walter.id}:chat`, async (req) => {
      await callTool(req, "message_agent", { agentId: nora.id, message: "Please stop the work emails." });
      return "Asked Nora.";
    });
    await chat(walter, "Ask Nora to stop the work emails.");
    await app.chat.idle();
    const old = app.store.createThread({
      title: "From Walter Haines: Old question",
      agentId: nora.id,
      harness: "codex",
      model: "fake-1",
      effort: null,
      fast: false,
      source: "agent",
    });
    expect(await app.chat.deleteOldAgentThreads()).toBe(1);
    const left = (await client.listThreads()).filter((thread) => thread.source === "agent");
    expect(left.map((thread) => thread.id)).not.toContain(old.id);
    expect(left).toHaveLength(1);
    expect(left[0]).toMatchObject({ agentId: nora.id, peerAgentId: walter.id });
    expect(await app.chat.deleteOldAgentThreads()).toBe(0);
  });

  test("deleting the conversation also deletes its notice in the other agent's feed", async () => {
    const { harness, app, client, agents, chat } = await setup(["Walter Haines", "Nora Quinn"]);
    const [walter, nora] = agents as [AgentSummary, AgentSummary];
    harness.handlers.set(`${walter.id}:chat`, async (req) => {
      await callTool(req, "message_agent", { agentId: nora.id, message: "Please stop the work emails." });
      return "Asked Nora.";
    });
    await chat(walter, "Ask Nora to stop the work emails.");
    await app.chat.idle();
    const notice = (await client.getFeed(nora.id)).messages.find((message) => message.card?.kind === "agent-message");
    expect(notice?.card).toMatchObject({ kind: "agent-message" });
    const pair = notice!.card!.kind === "agent-message" ? notice!.card!.threadId : "";
    await client.deleteThread(pair);
    expect((await client.getFeed(nora.id)).messages.some((message) => message.card?.kind === "agent-message")).toBe(false);
  });

  /** Walter and Nora, with one exchange in their conversation, which Nora answered. */
  async function withPair() {
    const context = await setup(["Walter Haines", "Nora Quinn"]);
    const [walter, nora] = context.agents as [AgentSummary, AgentSummary];
    context.harness.handlers.set(`${walter.id}:chat`, async (req) => {
      await callTool(req, "message_agent", { agentId: nora.id, message: "Is the insurance paid?" });
      return "Asked Nora.";
    });
    await context.chat(walter, "Ask Nora about the insurance");
    await context.app.chat.idle();
    context.harness.handlers.delete(`${walter.id}:chat`);
    const pairId = context.app.store.findAgentPair("default", walter.id, nora.id)!.id;
    const personTurns = () => context.harness.inputs.filter((turn) => turn.trigger === "chat").slice(1);
    return { ...context, walter, nora, pairId, personTurns };
  }

  test("the person writes there, and the agent that wrote last or the mentioned one answers", async () => {
    const { app, client, walter, nora, pairId, personTurns } = await withPair();
    expect((await client.getThread(pairId)).thread.repliedAt).toBeUndefined();

    await client.sendMessage(pairId, "When is it due?");
    await app.chat.idle();
    await client.sendMessage(pairId, "@Walter Haines does that fit the trip?");
    await app.chat.idle();

    expect(personTurns().map((turn) => turn.agentId)).toEqual([nora.id, walter.id]);
    const [first, second] = personTurns();
    expect(first!.input).toContain("you share with Walter Haines");
    expect(first!.input).toContain("[The new message from the person follows.]");
    expect(second!.input).toContain('<message from="the person"');
    expect(second!.input).toContain('<message from="Nora Quinn"');
    // Neither turn is told that another agent sent the message.
    expect(first!.instructions).not.toContain("This message came from another Skishes agent");

    const { thread, messages } = await client.getThread(pairId);
    expect(thread.repliedAt).toBeNumber();
    expect(thread.lastMessage).toEqual({ role: "assistant", text: `Reply from ${walter.id}`, fromAgentId: walter.id });
    expect(messages.slice(2).map((message) => [message.role, message.fromAgentId])).toEqual([
      ["user", undefined],
      ["assistant", nora.id],
      ["user", undefined],
      ["assistant", walter.id],
    ]);
  });

  test("a message that mentions both agents gets an answer from each, and neither sees the other's", async () => {
    const { app, client, walter, nora, pairId, personTurns } = await withPair();
    await client.sendMessage(pairId, "@Walter Haines and @Nora Quinn, what worries you?");
    await app.chat.idle();

    expect(personTurns().map((turn) => turn.agentId)).toEqual([walter.id, nora.id]);
    const second = personTurns()[1]!.input;
    expect(second).toContain("They asked both of you");
    expect(second).not.toContain(`Reply from ${walter.id}`);
    expect(second).toContain("Is the insurance paid?");
    // The question is sent once, after the conversation so far.
    expect(second.split("what worries you?")).toHaveLength(2);
    const { messages } = await client.getThread(pairId);
    expect(messages.slice(2).map((message) => message.role)).toEqual(["user", "assistant", "assistant"]);
  });

  test("stopping the first of two answers also stops the second", async () => {
    const { harness, app, client, walter, pairId, personTurns } = await withPair();
    const started = gate();
    harness.handlers.set(`${walter.id}:chat`, async (req) => {
      started.open();
      await new Promise<void>((resolve) => req.signal.addEventListener("abort", () => resolve(), { once: true }));
      return "Stopped.";
    });
    await client.sendMessage(pairId, "@Walter Haines and @Nora Quinn, what worries you?");
    await started.opened;
    app.chat.interrupt(pairId);
    await app.chat.idle();
    expect(personTurns()).toHaveLength(1);
  });

  test("a message sent during an exchange is answered next, before an agent's waiting message", async () => {
    const { harness, app, chat, walter, nora, pairId } = await withPair();
    const first = gate();
    const order: string[] = [];
    let sent = 0;
    harness.handlers.set(`${walter.id}:chat`, async (req) => {
      const result = await callTool(req, "message_agent", { agentId: nora.id, message: `Request ${++sent}` });
      expect(result.isError).toBe(false);
      return "Done.";
    });
    harness.handlers.set(`${nora.id}:agent`, async (req) => {
      order.push(req.input.split("\n").at(-1)!);
      if (req.input.endsWith("Request 1")) await first.opened;
      return "Noted.";
    });
    harness.handlers.set(`${nora.id}:chat`, async (req) => {
      order.push(req.input.includes("follows.]\n\nKeep it under $1,200") ? "Keep it under $1,200" : req.input);
      return "Answered you.";
    });
    const until = async (done: () => boolean) => {
      while (!done()) await Bun.sleep(1);
    };

    await chat(walter, "One");
    await until(() => order.length === 1);
    await chat(walter, "Two");
    await until(() => sent === 2);
    const queued = app.chat.sendFollowUp(pairId, "Keep it under $1,200", [], "steer");
    // The person's message may be for either agent, so it waits instead of steering.
    expect(queued).toMatchObject({ followUp: { mode: "queue" } });
    if (!("followUp" in queued)) throw new Error("Expected a waiting message");
    expect(() => app.chat.updateFollowUp(pairId, queued.followUp.id, "steer")).toThrow("waits for the current answer");
    first.open();
    await app.chat.idle();
    expect(order).toEqual(["Request 1", "Keep it under $1,200", "Request 2"]);
  });

  test("an agent that answers the person there cannot message the other agent in the same conversation", async () => {
    const { harness, app, client, walter, nora, pairId } = await withPair();
    let result!: Awaited<ReturnType<typeof callTool>>;
    harness.handlers.set(`${nora.id}:chat`, async (req) => {
      result = await callTool(req, "message_agent", { agentId: walter.id, message: "Can you check?" });
      return "Ask Walter.";
    });
    await client.sendMessage(pairId, "Ask Walter to check");
    await app.chat.idle();
    expect(result.isError).toBe(true);
    expect(result.text).toContain("@Walter Haines");
  });

  test("settling the conversation takes it off the person's list until they write again", async () => {
    const { harness, app, client, chat, walter, nora, pairId } = await withPair();
    await client.sendMessage(pairId, "When is it due?");
    await app.chat.idle();
    expect(app.store.listOpenThreads("default", walter.id, 10).map((thread) => thread.id)).toContain(pairId);
    expect(app.store.listOpenThreads("default", nora.id, 10).map((thread) => thread.id)).toContain(pairId);

    const settled = await client.updateThread(pairId, { settled: true });
    expect(settled.repliedAt).toBeUndefined();
    harness.handlers.set(`${walter.id}:chat`, async (req) => {
      await callTool(req, "message_agent", { agentId: nora.id, message: "One more thing" });
      return "Done.";
    });
    await chat(walter, "Ask again");
    await app.chat.idle();
    const { thread } = await client.getThread(pairId);
    expect(thread).toMatchObject({ settledAt: null });
    expect(thread.repliedAt).toBeUndefined();
    expect(app.store.listOpenThreads("default", nora.id, 10).map((item) => item.id)).not.toContain(pairId);

    await client.sendMessage(pairId, "One more from me");
    await app.chat.idle();
    expect((await client.getThread(pairId)).thread.repliedAt).toBeNumber();
  });

  test("its agents can use the person's MCP connections there only to answer the person", async () => {
    const { harness, app, client, chat, walter, nora, pairId } = await withPair();
    await client.setMcpHostEnabled(true);
    await client.setMcpPersonEnabled("default", true);
    const offered: Array<[string, boolean]> = [];
    const record = (label: string): Handler => async (req) => {
      offered.push([label, req.skishesTools!.list().some((tool) => tool.name === "mcp_connect")]);
      return "Done.";
    };
    harness.handlers.set(`${walter.id}:chat`, record("Walter answers the person"));
    harness.handlers.set(`${nora.id}:chat`, record("Nora answers the person"));
    await client.sendMessage(pairId, "@Walter Haines and @Nora Quinn, can you look?");
    await app.chat.idle();

    harness.handlers.set(`${nora.id}:agent`, record("Nora answers Walter"));
    harness.handlers.set(`${walter.id}:chat`, async (req) => {
      await callTool(req, "message_agent", { agentId: nora.id, message: "Can you look?" });
      return "Asked.";
    });
    await chat(walter, "Ask Nora to look");
    await app.chat.idle();
    expect(offered).toEqual([
      ["Walter answers the person", true],
      ["Nora answers the person", true],
      ["Nora answers Walter", false],
    ]);
  });
});
