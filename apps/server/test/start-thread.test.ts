import { describe, expect, test } from "bun:test";
import type { AgentSummary, StreamEvent } from "@skishes/protocol";
import { agentHosts, gate } from "./fixtures/agents-harness.ts";
import { callTool } from "./fixtures/skishes-tools.ts";
import { testHosts } from "./fixtures/test-app.ts";

const { start } = testHosts();
const setup = agentHosts(start);

type Result = Awaited<ReturnType<typeof callTool>>;

/** Theo, whose turns in a chat start a thread with the given arguments. */
async function withTheo(args: Record<string, unknown>) {
  const context = await setup(["Theo"]);
  const [theo] = context.agents as [AgentSummary];
  const results: Result[] = [];
  context.harness.handlers.set(`${theo.id}:chat`, async (req) => {
    results.push(await callTool(req, "start_thread", args));
    return "It is ready.";
  });
  return { ...context, theo, results };
}

describe("A thread that an agent starts for the person", () => {
  test("opens with the agent's message, answers it, and gives a link", async () => {
    const { harness, app, client, theo, results } = await withTheo({ title: "Quantum [QM]", message: "Go on with question 3 of 5." });
    let offered = true;
    harness.handlers.set(`${theo.id}:agent`, async (req) => {
      offered = req.skishesTools!.list().some((tool) => tool.name === "start_thread");
      return "Question 3: what does a gate do?";
    });
    const feed = await client.getFeed(theo.id);
    await client.sendMessage(feed.thread.id, "Let's move this into a new thread");
    await app.chat.idle();

    const [started] = results as [Result];
    expect(started.isError).toBe(false);
    const id = started.data.threadId as string;
    expect(started.data.link).toBe(`[Quantum \\[QM\\]](/t/${id})`);
    const { thread, messages } = await client.getThread(id);
    expect(thread).toMatchObject({ source: "chat", agentId: theo.id, title: "Quantum [QM]", status: "idle" });
    expect(messages).toHaveLength(2);
    expect(messages[0]).toMatchObject({ role: "user", text: "Go on with question 3 of 5.", fromAgentId: theo.id });
    expect(messages[1]).toMatchObject({ role: "assistant", text: "Question 3: what does a gate do?", status: "complete" });
    // The turn that answers an agent's own message cannot start another thread.
    expect(offered).toBe(false);
    expect(harness.agentTurns(theo.id)[0]).toContain("the person asked you in another chat to start this thread");

    // From then on it is an ordinary chat with the person.
    harness.handlers.clear();
    await client.sendMessage(id, "It rotates the state");
    await app.chat.idle();
    const next = harness.inputs.at(-1)!;
    expect(next.trigger).toBe("chat");
    expect(next.input).toStartWith("It rotates the state");
  });

  test("answers while the first chat still runs, and tells the person when it ends", async () => {
    const { harness, app, client, theo } = await withTheo({ title: "Trains", message: "Compare the night trains." });
    const hold = gate();
    const inThread = gate();
    const startThread = harness.handlers.get(`${theo.id}:chat`)!;
    harness.handlers.set(`${theo.id}:chat`, async (req) => {
      const text = await startThread(req);
      await inThread.opened;
      return text;
    });
    harness.handlers.set(`${theo.id}:agent`, async () => {
      inThread.open();
      await hold.opened;
      return "Take the one through Vienna.";
    });
    const stream = new AbortController();
    const completed = (async () => {
      for await (const event of client.events(stream.signal) as AsyncIterable<StreamEvent>) {
        if (event.type === "message.completed" && event.message.text === "Take the one through Vienna.") return event;
      }
      throw new Error("The stream ended.");
    })();
    const feed = await client.getFeed(theo.id);
    await client.sendMessage(feed.thread.id, "Start a thread about trains");
    await app.chat.waitForThread(feed.thread.id);
    expect((await client.getFeed(theo.id)).messages.at(-1)).toMatchObject({ text: "It is ready.", status: "complete" });
    hold.open();
    expect((await completed).notify).not.toBe(false);
    stream.abort();
    await app.chat.idle();
  });

  test("a new session does not take the agent's message for the person's words", async () => {
    const { harness, app, client, theo, results } = await withTheo({ title: "Trains", message: "Compare the night trains." });
    const feed = await client.getFeed(theo.id);
    await client.sendMessage(feed.thread.id, "Start a thread about trains");
    await app.chat.idle();
    app.chat.resetSessionsForAgent(theo.id, "default");
    harness.handlers.clear();
    await client.sendMessage(results[0]!.data.threadId as string, "And prices?");
    await app.chat.idle();
    expect(harness.inputs.at(-1)!.input).toContain("<assistant>\nCompare the night trains.\n</assistant>");
  });

  test("needs a title and a message, and leaves no thread behind without them", async () => {
    const { app, client, theo, results } = await withTheo({ title: "Trains", message: "  " });
    const feed = await client.getFeed(theo.id);
    await client.sendMessage(feed.thread.id, "Start a thread");
    await app.chat.idle();
    expect(results[0]!.isError).toBe(true);
    expect((await client.listThreads()).filter((thread) => thread.source === "chat")).toEqual([]);
  });

  test("only an answer to the person in the app can start one", async () => {
    const { app, theo } = await withTheo({});
    const bot = app.chat.createThread(theo.id, { source: "discord" });
    expect(app.chat.threadProblem({ threadId: bot.id, trigger: "chat" })).toContain("in the Skishes app");
    const chat = app.chat.createThread(theo.id);
    expect(app.chat.threadProblem({ threadId: chat.id, trigger: "schedule" })).toBeDefined();
    expect(app.chat.threadProblem({ threadId: chat.id, trigger: "chat", surfaceThreadId: "other" })).toBeDefined();
    expect(app.chat.threadProblem({ threadId: chat.id, trigger: "chat" })).toBeUndefined();
  });
});
