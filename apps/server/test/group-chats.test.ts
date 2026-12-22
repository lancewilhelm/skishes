import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { GROUP_TURN_LIMIT, MAX_GROUP_MEMBERS, type AgentSummary } from "@skishes/protocol";
import { join } from "node:path";
import { measureRequest } from "../src/context-composition.ts";
import { SCHEMA_VERSION, Store } from "../src/store.ts";
import { agentHosts, gate } from "./fixtures/agents-harness.ts";
import { callTool } from "./fixtures/skishes-tools.ts";
import { testHosts } from "./fixtures/test-app.ts";

const { start, tempHome } = testHosts();
const setup = agentHosts(start);

/** Atlas, Paper, and Otter in one group, with Atlas as the lead. */
async function withGroup() {
  const context = await setup(["Atlas", "Paper", "Otter"]);
  const [atlas, paper, otter] = context.agents as [AgentSummary, AgentSummary, AgentSummary];
  const group = await context.client.createGroup({ memberIds: [atlas.id, paper.id, otter.id], title: "Portland trip" });
  const names = new Map(context.agents.map((agent) => [agent.id, agent.name]));
  /** Who wrote each message, in order. */
  const writers = async () =>
    (await context.client.getThread(group.id)).messages.map((message) => (message.fromAgentId ? names.get(message.fromAgentId)! : "you"));
  const say = async (text: string) => {
    await context.client.sendMessage(group.id, text);
    await context.app.chat.idle();
  };
  const thread = async () => (await context.client.getThread(group.id)).thread;
  return { ...context, atlas, paper, otter, group, writers, say, thread };
}

describe("Group chats", () => {
  test("a group has its members, a lead, and a name", async () => {
    const { client, agents, atlas, paper, otter, group } = await withGroup();
    expect(group).toMatchObject({ source: "group", title: "Portland trip", agentId: atlas.id, memberIds: [atlas.id, paper.id, otter.id] });
    expect((await client.listThreads()).find((thread) => thread.id === group.id)).toMatchObject({ memberIds: group.memberIds });

    const unnamed = await client.createGroup({ memberIds: agents.map((agent) => agent.id) });
    expect(unnamed.title).toBe("Atlas, Paper, and Otter");
    await client.updateAgent(otter.id, { name: "Olive" });
    expect((await client.getThread(unnamed.id)).thread.title).toBe("Atlas, Paper, and Olive");
    // A name that the person chose stays.
    expect((await client.getThread(group.id)).thread.title).toBe("Portland trip");
  });

  test("a group needs two to six agents of the person's own", async () => {
    const { client, atlas, agents } = await withGroup();
    await expect(client.createGroup({ memberIds: [atlas.id, atlas.id] })).rejects.toThrow("at least two");
    await expect(client.createGroup({ memberIds: [atlas.id, "nobody"] })).rejects.toThrow('no agent named "nobody"');
    const more = [];
    for (let count = agents.length; count <= MAX_GROUP_MEMBERS; count++) {
      more.push(await client.createAgent({ name: `Extra ${count}`, harness: "codex", model: null, effort: null, fast: false, instructions: "" }));
    }
    await expect(client.createGroup({ memberIds: [...agents, ...more].map((agent) => agent.id) })).rejects.toThrow("at most 6");
  });

  test("two agents open the conversation that they already share", async () => {
    const { app, client, atlas, paper } = await withGroup();
    const first = await client.createGroup({ memberIds: [atlas.id, paper.id], title: "Ignored" });
    expect(first).toMatchObject({ source: "agent", memberIds: [atlas.id, paper.id] });
    expect(first.repliedAt).toBeNumber();
    await client.updateThread(first.id, { settled: true });
    const again = await client.createGroup({ memberIds: [paper.id, atlas.id] });
    expect(again).toMatchObject({ id: first.id, settledAt: null });
    expect(app.store.findAgentPair("default", paper.id, atlas.id)!.id).toBe(first.id);
  });

  test("only the agents that were asked take a turn", async () => {
    const { harness, otter, writers, say } = await withGroup();
    await say("Where should we stay?");
    expect(await writers()).toEqual(["you", "Atlas"]);
    await say("@Otter what does it cost?");
    expect(await writers()).toEqual(["you", "Atlas", "you", "Otter"]);
    // A message that mentions nobody goes back to the lead.
    await say("Thanks");
    expect((await writers()).slice(4)).toEqual(["you", "Atlas"]);

    const input = harness.inputs.find((turn) => turn.agentId === otter.id)!.input;
    expect(input).toContain('this is the group chat "Portland trip" that you share with Atlas and Paper');
    expect(input).toContain("Where should we stay?");
    expect(input).toContain('<message from="Atlas"');
    // The context stats count the group's earlier messages apart from the new one.
    const item = { type: "message", role: "user", content: [{ type: "input_text", text: input }] };
    const { parts } = measureRequest({ instructions: "x", tools: [], items: [item], submittedInput: item }).composition!;
    expect(parts.map((part) => part.kind)).toEqual(["instructions", "messages", "message"]);
    expect(parts[1]!.bytes).toBeGreaterThan(parts[2]!.bytes);
  });

  test("@everyone asks each agent, and none sees the others' answers", async () => {
    const { harness, writers, say } = await withGroup();
    await say("@everyone what worries you?");
    expect(await writers()).toEqual(["you", "Atlas", "Paper", "Otter"]);
    expect(harness.inputs).toHaveLength(3);
    for (const turn of harness.inputs) {
      expect(turn.trigger).toBe("chat");
      expect(turn.input).toContain("They asked several of you");
      expect(turn.input).not.toContain("Reply from");
      expect(turn.input.split("what worries you?")).toHaveLength(2);
    }
  });

  test("an agent's mention gives that agent the next turn, by the rules for messages from agents", async () => {
    const { harness, client, atlas, paper, otter, writers, say, thread } = await withGroup();
    await client.setMcpHostEnabled(true);
    await client.setMcpPersonEnabled("default", true);
    const offered: Record<string, boolean> = {};
    harness.handlers.set(`${atlas.id}:chat`, async (req) => {
      offered.lead = req.skishesTools!.list().some((tool) => tool.name === "mcp_connect");
      return "**@Paper**, what is the budget? `@Otter` is only an example.\n\n> @Otter quoted";
    });
    harness.handlers.set(`${paper.id}:agent`, async (req) => {
      offered.mentioned = req.skishesTools!.list().some((tool) => tool.name === "mcp_connect");
      return "It is $1,200.";
    });
    await say("Plan the trip");
    expect(await writers()).toEqual(["you", "Atlas", "Paper"]);
    expect(offered).toEqual({ lead: true, mentioned: false });
    const turn = harness.inputs.at(-1)!;
    expect(turn).toMatchObject({ agentId: paper.id, trigger: "agent" });
    expect(turn.input).toContain("Atlas asked you in a message there");
    expect(turn.input.endsWith("[It is your turn to answer Atlas.]")).toBe(true);
    expect(turn.instructions).toContain("mentioned you in a conversation that you share");
    expect(harness.inputs.some((entry) => entry.agentId === otter.id)).toBe(false);
    expect((await thread()).pausedAgentIds).toBeUndefined();
  });

  test("an agent that has nothing to add stays quiet", async () => {
    const { harness, client, atlas, paper, group, say } = await withGroup();
    harness.handlers.set(`${atlas.id}:chat`, async () => "@Paper FYI, the hotel is booked.");
    harness.handlers.set(`${paper.id}:agent`, async () => "SKISHES_NO_REPLY");
    await say("Book it");
    const { messages } = await client.getThread(group.id);
    expect(messages.at(-1)).toMatchObject({ fromAgentId: paper.id, text: "", status: "complete" });
  });

  test("the seventh agent turn in a row waits for the person", async () => {
    const { harness, app, client, atlas, paper, group, writers, say, thread } = await withGroup();
    for (const trigger of ["chat", "agent"]) {
      harness.handlers.set(`${atlas.id}:${trigger}`, async () => "@Paper your turn");
      harness.handlers.set(`${paper.id}:${trigger}`, async () => "@Atlas your turn");
    }
    await say("Talk it over");
    expect(GROUP_TURN_LIMIT).toBe(6);
    expect(harness.inputs).toHaveLength(6);
    expect(await writers()).toEqual(["you", "Atlas", "Paper", "Atlas", "Paper", "Atlas", "Paper"]);
    expect(await thread()).toMatchObject({ status: "idle", pausedAgentIds: [atlas.id] });

    // Keep going allows six more turns, starting with the agent that was asked last.
    const hold = gate();
    harness.handlers.set(`${atlas.id}:agent`, async () => {
      await hold.opened;
      return "@Paper your turn";
    });
    const resumed = await client.continueGroup(group.id);
    expect(resumed).toMatchObject({ status: "running", answeringAgentId: atlas.id });
    expect(resumed.pausedAgentIds).toBeUndefined();
    await expect(client.continueGroup(group.id)).rejects.toThrow("not paused");
    hold.open();
    await app.chat.idle();
    expect(harness.inputs).toHaveLength(12);
    expect((await thread()).pausedAgentIds).toEqual([atlas.id]);

    // The person's message ends the pause too, and drops the turn that waited.
    harness.handlers.clear();
    await say("@Otter sum it up");
    expect((await writers()).slice(-2)).toEqual(["you", "Otter"]);
    expect((await thread()).pausedAgentIds).toBeUndefined();
  });

  test("the pause survives a restart of the host", async () => {
    const { harness, app, atlas, paper, group, say } = await withGroup();
    harness.handlers.set(`${atlas.id}:chat`, async () => "@Paper your turn");
    harness.handlers.set(`${atlas.id}:agent`, async () => "@Paper your turn");
    harness.handlers.set(`${paper.id}:agent`, async () => "@Atlas your turn");
    await say("Talk it over");
    const reopened = new Store(app.store.db.filename);
    expect(reopened.getThread(group.id)).toMatchObject({ pausedAgentIds: [atlas.id], memberIds: group.memberIds });
    expect(reopened.listOldAgentThreads()).toEqual([]);
    reopened.close();
  });

  test("the person's waiting message goes before the turns that agents asked for", async () => {
    const { harness, app, client, atlas, group, writers } = await withGroup();
    const hold = gate();
    harness.handlers.set(`${atlas.id}:chat`, async () => {
      await hold.opened;
      return "@Paper what do you think?";
    });
    await client.sendMessage(group.id, "Plan the trip");
    await client.sendFollowUp(group.id, "@Otter is it cheap?", "steer");
    hold.open();
    await app.chat.idle();
    expect(await writers()).toEqual(["you", "Atlas", "you", "Otter"]);
  });

  test("stopping an answer also stops the turns that wait for it", async () => {
    const { harness, app, client, atlas, group } = await withGroup();
    const started = gate();
    harness.handlers.set(`${atlas.id}:chat`, async (req) => {
      started.open();
      await new Promise<void>((resolve) => req.signal.addEventListener("abort", () => resolve(), { once: true }));
      return "@Paper go on";
    });
    await client.sendMessage(group.id, "@everyone hello");
    await started.opened;
    await client.interrupt(group.id);
    await app.chat.idle();
    expect(harness.inputs).toHaveLength(1);
  });

  test("every member can read the group, and it counts as their open conversation", async () => {
    const { harness, app, client, atlas, otter, group, say, chat } = await withGroup();
    await say("The hotel is the Ace");
    expect(app.store.listOpenThreads("default", otter.id, 10).map((thread) => thread.id)).toEqual([group.id]);
    let read!: Awaited<ReturnType<typeof callTool>>;
    let found!: Awaited<ReturnType<typeof callTool>>;
    harness.handlers.set(`${otter.id}:chat`, async (req) => {
      read = await callTool(req, "read_thread", { threadId: group.id });
      found = await callTool(req, "conversation_search", { query: "hotel Ace" });
      return "Done.";
    });
    await chat(otter, "Which place did we pick?");
    await app.chat.idle();
    expect(read.isError).toBe(false);
    expect(read.data.messages.at(-1)).toMatchObject({ fromAgentId: atlas.id });
    expect(found.data.results.map((hit: { threadId: string }) => hit.threadId)).toContain(group.id);
    const outsider = await client.createAgent({ name: "Nora", harness: "codex", model: null, effort: null, fast: false, instructions: "" });
    expect(app.store.listOpenThreads("default", outsider.id, 10)).toEqual([]);
  });

  test("deleting an agent takes it out of the group, and the next one becomes the lead", async () => {
    const { client, atlas, paper, otter, group, agents, writers, say, thread } = await withGroup();
    const unnamed = await client.createGroup({ memberIds: agents.map((agent) => agent.id) });
    await say("Hello");
    await client.deleteAgent(atlas.id);
    expect(await thread()).toMatchObject({ agentId: paper.id, memberIds: [paper.id, otter.id], title: "Portland trip" });
    expect((await client.getThread(unnamed.id)).thread.title).toBe("Paper and Otter");
    await say("Who leads now?");
    // The messages of the deleted agent stay.
    expect(await writers()).toEqual(["you", "Atlas", "you", "Paper"]);

    await client.deleteAgent(paper.id);
    await say("Just us");
    expect((await writers()).slice(-2)).toEqual(["you", "Otter"]);
    await client.deleteAgent(otter.id);
    await expect(client.getThread(group.id)).rejects.toThrow("does not exist");
  });

  test("an older database keeps every conversation", () => {
    const path = join(tempHome(), "skishes.db");
    const before = new Store(path);
    const base = { harness: "fake", model: null, effort: null, fast: false };
    const chat = before.createThread({ ...base, agentId: "atlas", title: "Chat" });
    const { thread: pair } = before.createAgentPair({ ...base, agentId: "paper", peerAgentId: "atlas", title: "Pair" });
    for (const thread of [chat, pair]) before.addMessage({ threadId: thread.id, role: "user", text: `Hi ${thread.title}`, status: "complete" });
    before.close();
    const old = new Database(path);
    old.run("DROP TABLE thread_members");
    old.run("ALTER TABLE threads DROP COLUMN paused_turns");
    old.run("PRAGMA user_version = 44");
    old.close();

    const store = new Store(path);
    expect(store.db.query("PRAGMA user_version").get()).toEqual({ user_version: SCHEMA_VERSION });
    expect(store.listThreads().map((thread) => thread.title).sort()).toEqual(["Chat", "Pair"]);
    expect(store.getThread(chat.id)!.memberIds).toBeUndefined();
    expect(store.getThread(pair.id)).toMatchObject({ memberIds: ["atlas", "paper"], lastMessage: { text: "Hi Pair" } });
    store.close();
  });
});
