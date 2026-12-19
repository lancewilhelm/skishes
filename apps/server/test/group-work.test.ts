import { afterEach, describe, expect, test } from "bun:test";
import { GROUP_SUGGESTION_PAUSE_MS, WORK_TURN_LIMIT, type AgentSummary, type StreamEvent } from "@skishes/protocol";
import { Store } from "../src/store.ts";
import { agentHosts, gate } from "./fixtures/agents-harness.ts";
import { callTool } from "./fixtures/skishes-tools.ts";
import { testHosts } from "./fixtures/test-app.ts";

const { start } = testHosts();
const setup = agentHosts(start);
const streams: AbortController[] = [];
afterEach(() => {
  for (const stream of streams.splice(0)) stream.abort();
});

async function until(ready: () => boolean): Promise<void> {
  while (!ready()) await Bun.sleep(5);
}

/** Atlas, Paper, and Otter in one group, with Atlas as the lead. */
async function withGroup() {
  const context = await setup(["Atlas", "Paper", "Otter"]);
  const { app, client, harness } = context;
  const [atlas, paper, otter] = context.agents as [AgentSummary, AgentSummary, AgentSummary];
  const group = await client.createGroup({ memberIds: [atlas.id, paper.id, otter.id], title: "Portland trip" });
  const events: StreamEvent[] = [];
  const stream = new AbortController();
  streams.push(stream);
  let seen = () => {};
  void (async () => {
    for await (const event of client.events(stream.signal)) {
      events.push(event);
      seen();
    }
  })().catch(() => {});
  /** Waits for an event that renames another thread, so that every event before it has arrived. */
  const sync = async () => {
    const title = `Sync ${crypto.randomUUID()}`;
    const arrived = () => events.some((event) => event.type === "thread.upserted" && event.thread.title === title);
    const done = new Promise<void>((resolve) => (seen = () => arrived() && resolve()));
    await client.updateThread(marker.id, { title });
    await done;
  };
  const marker = await client.createThread({ agentId: otter.id });
  // The stream has no event to wait for until it is open, so ask until one arrives.
  while (events.length === 0) {
    await client.updateThread(marker.id, { title: `Open ${events.length}` });
    await Bun.sleep(5);
  }
  /** The finished answers that send the person a notification: the chat and the text or error of each. */
  const notified = async () => {
    await sync();
    return events.flatMap((event): Array<[string, string]> =>
      event.type === "message.completed" && event.notify !== false ? [[event.message.threadId, event.message.error ?? event.message.text]] : [],
    );
  };
  const work = async (goal: string) => {
    await client.sendFollowUp(group.id, goal, "queue", undefined, true);
    await app.chat.idle();
  };
  const messages = async () => (await client.getThread(group.id)).messages;
  const writers = async () => (await messages()).map((message) => context.agents.find((agent) => agent.id === message.fromAgentId)?.name ?? "you");
  const thread = async () => (await client.getThread(group.id)).thread;
  /** Scripts the lead's turns in the group, in order. The last one repeats. */
  const lead = (...answers: string[]) => {
    const next = async () => (answers.length > 1 ? answers.shift()! : answers[0]!);
    harness.handlers.set(`${atlas.id}:chat`, next);
    harness.handlers.set(`${atlas.id}:agent`, next);
  };
  return { ...context, atlas, paper, otter, group, notified, work, messages, writers, thread, lead };
}

describe("What a group works out without the person", () => {
  test("the turn goes back to the lead until it asks nobody, and only the result notifies the person", async () => {
    const { harness, atlas, paper, group, notified, work, messages, writers, thread, lead } = await withGroup();
    lead("@Paper what is the budget?", "@Otter which weekend is free?", "Go on May 8 for $1,200.");
    // The goal goes to the lead, whoever it mentions.
    await work("Plan a trip with @Paper");
    expect(await writers()).toEqual(["you", "Atlas", "Paper", "Atlas", "Otter", "Atlas"]);
    const all = await messages();
    expect(all.map((message) => message.work?.kind)).toEqual(["goal", undefined, undefined, undefined, undefined, "result"]);
    expect(await notified()).toEqual([[group.id, "Go on May 8 for $1,200."]]);
    expect((await thread()).workingOut).toBeUndefined();

    const [first, member, second] = harness.inputs;
    expect(first).toMatchObject({ agentId: atlas.id, trigger: "chat" });
    expect(first!.input).toContain("lead the work on the goal, which follows.]\n\nPlan a trip with @Paper");
    expect(first!.input).toMatch(/Paper: ".+"; Otter: ".+"/);
    expect(first!.input.split("Plan a trip")).toHaveLength(2);
    expect(first!.instructions).toContain("you lead the work");
    expect(member).toMatchObject({ agentId: paper.id, trigger: "agent" });
    expect(member!.input).toContain("The turn goes back to the lead by itself");
    expect(member!.instructions).not.toContain("you lead the work");
    expect(second!.input).toContain("It is your turn to lead the work");
    expect(second!.input).toContain("Reply from paper");
    expect(second!.input).toContain("<goal>\nPlan a trip with @Paper\n</goal>");
  });

  test("the lead waits for everyone that it asked, also when one of them mentions it", async () => {
    const { harness, paper, work, writers, lead } = await withGroup();
    lead("@Paper what is the budget? @Otter which weekend is free?", "Go on May 8 for $1,200.");
    harness.handlers.set(`${paper.id}:agent`, async () => "@Atlas it is $1,200.");
    await work("Plan a trip");
    expect(await writers()).toEqual(["you", "Atlas", "Paper", "Otter", "Atlas"]);
  });

  test("a message after the result is an ordinary one again", async () => {
    const { client, app, group, work, writers, lead, messages } = await withGroup();
    lead("Done.", "You are welcome.");
    await work("Plan the trip");
    await client.sendMessage(group.id, "@Otter thanks");
    await app.chat.idle();
    expect(await writers()).toEqual(["you", "Atlas", "you", "Otter"]);
    expect((await messages()).at(-1)!.work).toBeUndefined();
  });

  test("at the limit, the lead has to write the result", async () => {
    const { harness, atlas, group, notified, work, messages, thread, lead } = await withGroup();
    lead("@Paper and then?");
    await work("Plan the trip");
    expect(harness.inputs).toHaveLength(WORK_TURN_LIMIT);
    expect(harness.inputs.at(-1)).toMatchObject({ agentId: atlas.id });
    expect(harness.inputs.at(-1)!.input).toContain("This is the last turn of this work");
    expect(harness.inputs.at(-2)!.input).not.toContain("This is the last turn of this work");
    expect((await messages()).at(-1)).toMatchObject({ fromAgentId: atlas.id, work: { kind: "result" } });
    expect(await notified()).toEqual([[group.id, "@Paper and then?"]]);
    expect(await thread()).toMatchObject({ status: "idle" });
    expect((await thread()).pausedAgentIds).toBeUndefined();
  });

  test("the person can write meanwhile, and the work goes on", async () => {
    const { harness, app, client, paper, group, notified, writers, messages, lead } = await withGroup();
    const asked = gate();
    const hold = gate();
    lead("@Paper what is the budget?", "The budget is $900 now.");
    harness.handlers.set(`${paper.id}:agent`, async () => {
      asked.open();
      await hold.opened;
      return "It is $1,200.";
    });
    await client.sendFollowUp(group.id, "Plan the trip", "queue", undefined, true);
    await asked.opened;
    await client.sendFollowUp(group.id, "@Otter is May busy?", "queue");
    hold.open();
    await app.chat.idle();
    // Otter answers the person, and then the lead goes on.
    expect(await writers()).toEqual(["you", "Atlas", "Paper", "you", "Otter", "Atlas"]);
    expect((await messages()).at(-1)!.work).toEqual({ kind: "result" });
    expect(await notified()).toHaveLength(1);
  });

  test("the lead hears why an agent gave no answer", async () => {
    const { harness, paper, notified, work, lead } = await withGroup();
    lead("@Paper what is the budget?", "The budget is unknown.");
    harness.handlers.set(`${paper.id}:agent`, async () => {
      throw new Error("No credits left");
    });
    await work("Plan the trip");
    expect(harness.inputs.at(-1)!.input).toContain("Paper could not answer: No credits left.");
    expect((await notified()).map(([, text]) => text)).toEqual(["The budget is unknown."]);
  });

  test("Stop ends the work", async () => {
    const { harness, app, client, atlas, group, notified, thread } = await withGroup();
    const started = gate();
    harness.handlers.set(`${atlas.id}:chat`, async (req) => {
      started.open();
      await new Promise<void>((resolve) => req.signal.addEventListener("abort", () => resolve(), { once: true }));
      throw new Error("stopped");
    });
    await client.sendFollowUp(group.id, "Plan the trip", "queue", undefined, true);
    expect(await thread()).toMatchObject({ workingOut: true });
    await started.opened;
    await client.interrupt(group.id);
    await app.chat.idle();
    expect(harness.inputs).toHaveLength(1);
    expect((await thread()).workingOut).toBeUndefined();
    expect((await notified()).filter(([, text]) => text.startsWith("Reply"))).toEqual([]);
  });

  test("after a restart, the person can continue the work from the lead's turn", async () => {
    const { app, atlas, group, harness, paper, client } = await withGroup();
    const asked = gate();
    const hold = gate();
    harness.handlers.set(`${atlas.id}:chat`, async () => "@Paper what is the budget?");
    harness.handlers.set(`${paper.id}:agent`, async () => {
      asked.open();
      await hold.opened;
      return "It is $1,200.";
    });
    await client.sendFollowUp(group.id, "Plan the trip", "queue", undefined, true);
    await asked.opened;
    const reopened = new Store(app.store.db.filename);
    reopened.recoverInterrupted();
    expect(reopened.getThread(group.id)).toMatchObject({ status: "idle", workingOut: true, pausedAgentIds: [atlas.id] });
    // A second start changes nothing.
    reopened.recoverInterrupted();
    expect(reopened.getThread(group.id)!.pausedTurns).toHaveLength(1);
    reopened.close();
    hold.open();
    await app.chat.idle();
  });

  test("only a group works something out", async () => {
    const { client, atlas } = await withGroup();
    const thread = await client.createThread({ agentId: atlas.id });
    await expect(client.sendFollowUp(thread.id, "Plan", "queue", undefined, true)).rejects.toThrow("Only a group");
  });
});

describe("A group that an agent starts for the person", () => {
  test("works out the goal and posts one result in the chat that asked", async () => {
    const { harness, app, client, atlas, paper, otter, notified, chat } = await withGroup();
    let started!: Awaited<ReturnType<typeof callTool>>;
    let again!: Awaited<ReturnType<typeof callTool>>;
    let offeredInGroup = true;
    harness.handlers.set(`${atlas.id}:chat`, async (req) => {
      started = await callTool(req, "start_group", { agentIds: [paper.id, otter.id], goal: "Plan a March trip for $1,200.", name: "March trip" });
      again = await callTool(req, "start_group", { agentIds: [paper.id, otter.id], goal: "Again" });
      return "Paper, Otter, and I are on it.";
    });
    const answers = ["@Paper does $1,200 cover it?", "Book the train for March 12."];
    harness.handlers.set(`${atlas.id}:agent`, async (req) => {
      offeredInGroup = req.skishesTools!.list().some((tool) => tool.name === "start_group");
      return answers.shift()!;
    });
    const threadId = await chat(atlas, "Get Paper and Otter together on a March trip");
    await app.chat.idle();

    expect(started.isError).toBe(false);
    expect(again.isError).toBe(true);
    expect(offeredInGroup).toBe(false);
    const groupId = started.data.threadId as string;
    const group = await client.getThread(groupId);
    expect(group.thread).toMatchObject({ source: "group", title: "March trip", memberIds: [atlas.id, paper.id, otter.id] });
    expect(group.messages[0]).toMatchObject({ role: "user", fromAgentId: atlas.id, work: { kind: "goal" } });
    expect(group.messages.at(-1)).toMatchObject({ text: "Book the train for March 12.", work: { kind: "result" } });

    const asked = (await client.getThread(threadId)).messages;
    expect(started.activity).toMatchObject({
      kind: "agent",
      group: { threadId: groupId, title: "March trip", members: [{ id: paper.id }, { id: otter.id }] },
    });
    const copy = asked.find((message) => message.work)!;
    expect(copy).toMatchObject({ role: "assistant", text: "Book the train for March 12.", work: { kind: "result", threadId: groupId } });
    expect((await notified()).filter(([, text]) => text === "Book the train for March 12.")).toEqual([[threadId, "Book the train for March 12."]]);
    expect((await notified()).filter(([thread]) => thread === groupId)).toEqual([]);

    // The next turn in that chat knows the result, once.
    harness.handlers.clear();
    await client.sendMessage(threadId, "Book it");
    await app.chat.idle();
    expect(harness.inputs.at(-1)!.input).toContain("<result>\nBook the train for March 12.\n</result>");
    await client.sendMessage(threadId, "Thanks");
    await app.chat.idle();
    expect(harness.inputs.at(-1)!.input).not.toContain("<result>");
  });

  test("a failure reaches the chat that asked too", async () => {
    const { harness, app, client, atlas, paper, otter, notified, chat } = await withGroup();
    harness.handlers.set(`${atlas.id}:chat`, async (req) => {
      await callTool(req, "start_group", { agentIds: [paper.id, otter.id], goal: "Plan", name: "March trip" });
      return "On it.";
    });
    harness.handlers.set(`${atlas.id}:agent`, async () => {
      throw new Error("No credits left");
    });
    const threadId = await chat(atlas, "Get them together");
    await app.chat.idle();
    const copy = (await client.getThread(threadId)).messages.find((message) => message.work)!;
    expect(copy).toMatchObject({ status: "failed", text: "" });
    expect(copy.error).toContain('"March trip" stopped before it had a result. No credits left');
    expect((await notified()).filter(([, text]) => text.includes("No credits left"))).toHaveLength(1);
  });

  test("the group keeps the result when the person deleted the chat that asked", async () => {
    const { harness, app, client, atlas, paper, otter, notified, chat } = await withGroup();
    const hold = gate();
    const working = gate();
    harness.handlers.set(`${atlas.id}:chat`, async (req) => {
      await callTool(req, "start_group", { agentIds: [paper.id, otter.id], goal: "Plan", name: "March trip" });
      return "On it.";
    });
    harness.handlers.set(`${atlas.id}:agent`, async () => {
      working.open();
      await hold.opened;
      return "Go in March.";
    });
    const threadId = await chat(atlas, "Get them together");
    await working.opened;
    await client.deleteThread(threadId);
    hold.open();
    await app.chat.idle();
    const group = (await client.listThreads()).find((thread) => thread.title === "March trip")!;
    expect((await notified()).filter(([, text]) => text === "Go in March.")).toEqual([[group.id, "Go in March."]]);
  });

  test("takes the list of agents as JSON text, which some models write", async () => {
    const { harness, app, client, atlas, paper, otter, chat } = await withGroup();
    harness.handlers.set(`${atlas.id}:chat`, async (req) => {
      const result = await callTool(req, "start_group", { agentIds: JSON.stringify([paper.id, otter.id]), goal: "Plan", name: "March trip" });
      return result.isError ? result.text : "Started.";
    });
    await chat(atlas, "Get them together");
    await app.chat.idle();
    expect((await client.listThreads()).find((thread) => thread.title === "March trip")!.memberIds).toEqual([atlas.id, paper.id, otter.id]);
  });

  test("an agent needs two others, and cannot start one from a shared conversation or a schedule", async () => {
    const { harness, app, client, atlas, paper, otter, group, chat } = await withGroup();
    const errors: string[] = [];
    harness.handlers.set(`${atlas.id}:chat`, async (req) => {
      const result = await callTool(req, "start_group", { agentIds: req.input.includes("just one") ? [paper.id, atlas.id] : [paper.id, otter.id], goal: "Plan" });
      errors.push(result.text);
      return "No.";
    });
    await chat(atlas, "just one");
    await app.chat.idle();
    await client.sendMessage(group.id, "Start another");
    await app.chat.idle();
    expect(errors[0]).toContain("at least two other agents");
    expect(errors[1]).toContain("already in a conversation with other agents");
    expect((await client.listThreads()).filter((thread) => thread.source === "group")).toHaveLength(1);
  });
});

describe("A group that an agent suggests", () => {
  /** Atlas suggests a group on each turn, and records what the tool said. */
  async function withSuggestions() {
    const context = await withGroup();
    const { harness, atlas, paper, otter } = context;
    const results: Array<Awaited<ReturnType<typeof callTool>>> = [];
    const offered: boolean[] = [];
    harness.handlers.set(`${atlas.id}:chat`, async (req) => {
      offered.push(req.skishesTools!.list().some((tool) => tool.name === "suggest_group"));
      results.push(await callTool(req, "suggest_group", { agentIds: [paper.id, otter.id], goal: "Plan a March trip for $1,200.", name: "March trip", reason: "Paper knows the budget." }));
      return "March looks good.";
    });
    const groups = async () => (await context.client.listThreads()).filter((thread) => thread.source === "group" && thread.title === "March trip");
    const answerIn = async (threadId: string) => (await context.client.getThread(threadId)).messages.findLast((message) => message.role === "assistant")!;
    return { ...context, results, offered, groups, answerIn };
  }

  test("starts only when the person starts it, once, and reports back to that chat", async () => {
    const { harness, app, client, atlas, paper, otter, chat, groups, answerIn, notified } = await withSuggestions();
    const threadId = await chat(atlas, "Where should we go in March?");
    await app.chat.idle();
    const answer = await answerIn(threadId);
    expect(answer).toMatchObject({
      text: "March looks good.",
      groupSuggestion: { name: "March trip", reason: "Paper knows the budget.", status: "open", members: [{ id: paper.id }, { id: otter.id }] },
    });
    expect(await groups()).toHaveLength(0);

    const hold = gate();
    harness.handlers.set(`${atlas.id}:agent`, async () => {
      await hold.opened;
      return "Go on March 12.";
    });
    const started = await client.answerGroupSuggestion(threadId, answer.id, true);
    const again = await client.answerGroupSuggestion(threadId, answer.id, true);
    // The agent hears that the group started while it works, and then only its result.
    harness.handlers.delete(`${atlas.id}:chat`);
    await client.sendMessage(threadId, "Thanks");
    await until(() => harness.inputs.some(({ input }) => input.includes("Thanks")));
    expect(harness.inputs.find(({ input }) => input.includes("Thanks"))!.input).toContain('the person started the group that you suggested, "March trip"');
    hold.open();
    await app.chat.idle();
    expect(again.groupSuggestion).toEqual(started.groupSuggestion!);
    const [group, ...more] = await groups();
    expect(more).toHaveLength(0);
    expect(started.groupSuggestion).toMatchObject({ status: "started", threadId: group!.id });
    expect(group!.memberIds).toEqual([atlas.id, paper.id, otter.id]);
    expect(await answerIn(threadId)).toMatchObject({ text: "Go on March 12.", work: { kind: "result", threadId: group!.id } });
    expect((await notified()).filter(([, text]) => text === "Go on March 12.")).toEqual([[threadId, "Go on March 12."]]);

    await client.sendMessage(threadId, "Bye");
    await app.chat.idle();
    expect(harness.inputs.at(-1)!.input).toContain("<result>\nGo on March 12.\n</result>");
    expect(harness.inputs.at(-1)!.input).not.toContain("that you suggested");
  });

  test("a suggestion that the person did not start keeps the agent from suggesting another for a week", async () => {
    const { harness, app, client, atlas, chat, results, offered, groups, answerIn } = await withSuggestions();
    const threadId = await chat(atlas, "Where should we go in March?");
    await app.chat.idle();
    const answer = await answerIn(threadId);
    const turnedDown = await client.answerGroupSuggestion(threadId, answer.id, false);
    expect(turnedDown.groupSuggestion!.status).toBe("dismissed");
    // It cannot start afterwards.
    expect((await client.answerGroupSuggestion(threadId, answer.id, true)).groupSuggestion!.status).toBe("dismissed");
    expect(await groups()).toHaveLength(0);

    await client.sendMessage(threadId, "And in April?");
    await app.chat.idle();
    expect(harness.inputs.at(-1)!.input).toContain('the person turned down the group that you suggested, "March trip"');
    expect(offered).toEqual([true, false]);
    expect(results[1]!.text).toContain("do not suggest another one yet");
    expect((await answerIn(threadId)).groupSuggestion).toBeUndefined();

    app.store.db.run("UPDATE messages SET created_at = created_at - ?", [GROUP_SUGGESTION_PAUSE_MS]);
    await client.sendMessage(threadId, "And in May?");
    await app.chat.idle();
    expect(offered[2]).toBe(true);
    expect((await answerIn(threadId)).groupSuggestion!.status).toBe("open");
  });

  test("a deleted agent keeps the group from starting, and the suggestion stays open", async () => {
    const { app, client, atlas, paper, chat, groups, answerIn } = await withSuggestions();
    const threadId = await chat(atlas, "Where should we go in March?");
    await app.chat.idle();
    const answer = await answerIn(threadId);
    await client.deleteAgent(paper.id);
    await expect(client.answerGroupSuggestion(threadId, answer.id, true)).rejects.toThrow("Paper no longer exists");
    expect((await answerIn(threadId)).groupSuggestion!.status).toBe("open");
    expect(await groups()).toHaveLength(0);
  });

  test("no group starts, and none is suggested, from Discord, Slack, or a conversation that agents share", async () => {
    const { harness, app, client, atlas, paper, otter, group, chat, results, offered } = await withSuggestions();
    await client.sendMessage(group.id, "Where should we go?");
    await app.chat.idle();
    const threadId = await chat(atlas, "Hello");
    await app.chat.idle();
    for (const source of ["discord", "slack"]) {
      app.store.db.run("UPDATE messages SET group_suggestion = NULL");
      app.store.db.run("UPDATE threads SET source = ? WHERE id = ?", [source, threadId]);
      await client.sendMessage(threadId, "Where should we go?");
      await app.chat.idle();
    }
    expect(offered).toEqual([false, true, false, false]);
    expect(results.map((result) => result.isError)).toEqual([true, false, true, true]);
    let direct = "";
    harness.handlers.set(`${atlas.id}:chat`, async (req) => {
      direct = (await callTool(req, "start_group", { agentIds: [paper.id, otter.id], goal: "Plan" })).text;
      return "No.";
    });
    await client.sendMessage(threadId, "Start one");
    await app.chat.idle();
    expect(direct).toContain("only from an answer to the person in the Skishes app");
  });
});
