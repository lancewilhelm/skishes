import { describe, expect, test } from "bun:test";
import type { Message, MessageCard, ThreadSummary } from "@skishes/protocol";
import {
  canPinThread,
  cardsWithProposals,
  formatElapsedVerbose,
  formatThreadAge,
  formatWorkingDuration,
  otherAgentIds,
  rowId,
  previewText,
  movePinned,
  pinDropIndex,
  sidebarModel,
  threadGroups,
  threadGroupsCount,
  threadOriginLabel,
  threadTimeLabel,
  shownAgents,
  withoutHidden,
} from "../src/sidebar.ts";
import { makeAgent, makeThread } from "./fixtures/records.ts";

const AGENTS = [makeAgent("skishes", "Skishes"), makeAgent("travel", "Travel"), makeAgent("homework", "Homework")];
const ids = (threads: ThreadSummary[]) => threads.map((thread) => thread.id);

describe("the private space", () => {
  const diary = { ...makeAgent("diary", "Diary"), locked: true as const, unlocked: false };
  const ledger = { ...makeAgent("ledger", "Ledger"), locked: true as const, unlocked: true };
  const agents = [makeAgent("skishes", "Skishes"), diary, ledger];
  const ids = (list: { id: string }[]) => list.map((agent) => agent.id);

  test("its Skishes show only inside it, and none show while it is locked", () => {
    expect(ids(shownAgents(agents, false))).toEqual(["skishes"]);
    expect(ids(shownAgents(agents, true))).toEqual(["ledger"]);
    expect(ids(shownAgents([agents[0]!, diary], true))).toEqual([]);
  });

  test("leaves out the threads of a hidden Skish, and keeps those of no known one", () => {
    const threads = [makeThread({ id: "a" }), makeThread({ id: "b", agentId: "ledger" }), makeThread({ id: "c", agentId: "gone" })];
    expect(ids(withoutHidden(threads, agents, shownAgents(agents, false)))).toEqual(["a", "c"]);
    expect(withoutHidden(threads, agents, agents)).toBe(threads);
  });
});

describe("sidebar model", () => {
  test("puts pinned agents first in the order they were pinned, and skips agents that are gone", () => {
    const model = sidebarModel([], AGENTS, "skishes", ["homework", "gone", "travel"]);
    expect(model.agents.map((row) => [row.agent.id, row.pinned])).toEqual([
      ["homework", true],
      ["travel", true],
      ["skishes", false],
    ]);
  });

  test("movePinned moves one pinned agent and leaves the others in order", () => {
    expect(movePinned(["a", "b", "c"], "a", 2)).toEqual(["b", "c", "a"]);
    expect(movePinned(["a", "b", "c"], "c", 0)).toEqual(["c", "a", "b"]);
    expect(movePinned(["a", "b", "c"], "b", 9)).toEqual(["a", "c", "b"]);
    expect(movePinned(["a", "b", "c"], "b", -3)).toEqual(["b", "a", "c"]);
    expect(movePinned(["a", "b"], "z", 0)).toEqual(["a", "b"]);
  });

  test("pinDropIndex counts the rows whose middle is above the pointer", () => {
    expect(pinDropIndex([20, 60, 100], 10)).toBe(0);
    expect(pinDropIndex([20, 60, 100], 70)).toBe(2);
    expect(pinDropIndex([20, 60, 100], 140)).toBe(3);
  });

  test("leaves out a temporary chat, which neither lists nor moves its agent up", () => {
    const threads = [
      makeThread({ id: "travel thread", agentId: "travel", activeAt: 10, updatedAt: 10 }),
      makeThread({ id: "temporary", agentId: "homework", temporary: true, status: "running", activeAt: 50, updatedAt: 50 }),
    ];
    const model = sidebarModel(threads, AGENTS, "homework");
    expect(model.agents.map((row) => row.agent.id)).toEqual(["travel", "skishes", "homework"]);
    expect(model.openThreads).toEqual([]);
    expect(model.threadCount).toBe(0);
    expect(model.agents.find((row) => row.agent.id === "homework")?.dot).toBe(sidebarModel([], AGENTS, "homework").agents[0]!.dot);
    expect(threadGroupsCount(threadGroups(threads, "homework"))).toBe(0);
    expect(canPinThread(threads[1]!)).toBe(false);
  });

  test("keeps the agents' own order when nothing is pinned and nothing has happened", () => {
    expect(sidebarModel([], AGENTS, "skishes").agents.map((row) => row.agent.id)).toEqual(["skishes", "travel", "homework"]);
  });

  test("lists the unpinned agents with the latest activity first, after the pinned ones", () => {
    const threads = [
      makeThread({ id: "skishes feed", source: "feed", activeAt: 10, updatedAt: 40 }),
      makeThread({ id: "travel feed", agentId: "travel", source: "feed", activeAt: 20, updatedAt: 20 }),
      makeThread({ id: "travel thread", agentId: "travel", activeAt: 30, updatedAt: 30 }),
      makeThread({ id: "travel run", agentId: "travel", source: "schedule", status: "running", updatedAt: 50 }),
      makeThread({ id: "homework feed", agentId: "homework", source: "feed", activeAt: 5, updatedAt: 5 }),
      makeThread({ id: "garden feed", agentId: "garden", source: "feed", updatedAt: 60 }),
    ];
    const agents = [...AGENTS, makeAgent("garden", "Garden")];
    const order = (pinned: string[] = []) =>
      sidebarModel(threads, agents, "skishes", pinned).agents.map((row) => [row.agent.id, row.latest?.id ?? null]);
    expect(order()).toEqual([
      ["travel", "travel thread"],
      ["skishes", "skishes feed"],
      ["homework", "homework feed"],
      ["garden", null],
    ]);
    expect(order(["homework"]).map(([id]) => id)).toEqual(["homework", "travel", "skishes", "garden"]);
  });

  test("gives a conversation between two agents its own row once the person wrote in it", () => {
    const pair = makeThread({
      id: "pair",
      agentId: "travel",
      memberIds: ["homework", "travel"],
      source: "agent",
      activeAt: 50,
      updatedAt: 50,
      unread: 1,
      lastMessage: { role: "assistant", text: "**Yes**, it fits.", fromAgentId: "homework" },
    });
    const threads = [pair, makeThread({ id: "skishes feed", source: "feed", activeAt: 20, updatedAt: 20 })];
    // Until then, its state shows on its agent.
    expect(sidebarModel(threads, AGENTS, "travel")).toMatchObject({ groups: [] });
    expect(sidebarModel(threads, AGENTS, "travel").agents[0]).toMatchObject({ agent: { id: "travel" }, dot: "new" });

    const joined = { ...pair, repliedAt: 40 };
    const model = sidebarModel([joined, threads[1]!], AGENTS, "travel");
    expect(model.groups).toHaveLength(1);
    expect(model.groups[0]).toMatchObject({ name: "Homework and Travel", preview: "Homework: Yes, it fits.", dot: "new" });
    expect(model.agents.map(rowId)).toEqual(["skishes", "travel", "homework"]);
    expect(model.agents.find((row) => row.agent.id === "travel")).toMatchObject({ latest: null, dot: null });
    expect(model.openThreads).toEqual([]);

    const mine = { ...joined, lastMessage: { role: "user" as const, text: "Keep it low" } };
    expect(sidebarModel([mine], AGENTS, "travel").groups[0]).toMatchObject({ preview: "You: Keep it low" });
    expect(sidebarModel([{ ...joined, settledAt: 60 }], AGENTS, "travel").groups).toEqual([]);
    // A row needs both of its agents.
    expect(sidebarModel([joined], AGENTS.slice(0, 2), "travel").groups).toEqual([]);

    const newer = makeThread({ ...joined, id: "newer", agentId: "skishes", activeAt: 90 });
    expect(sidebarModel([joined, newer], AGENTS, "travel").groups.map(rowId)).toEqual(["newer", "pair"]);
  });

  test("lists every open group below the agents, also before its first message", () => {
    const group = makeThread({
      id: "group",
      title: "Portland trip",
      agentId: "travel",
      memberIds: ["travel", "homework", "skishes"],
      source: "group",
      activeAt: 90,
      updatedAt: 90,
    });
    const feed = makeThread({ id: "skishes feed", source: "feed", activeAt: 20, updatedAt: 20 });
    const model = sidebarModel([group, feed], AGENTS, "travel");
    expect(model.groups[0]).toMatchObject({ name: "Portland trip", preview: "No messages yet" });
    expect(model.groups[0]!.members.map((agent) => agent.id)).toEqual(["travel", "homework", "skishes"]);
    // Its activity does not move its lead.
    expect(model.agents[0]!.agent.id).toBe("skishes");
    expect(sidebarModel([{ ...group, settledAt: 95 }], AGENTS, "travel").groups).toEqual([]);

    // Each member's Threads tab lists it, and the other members' names find it.
    const names = new Map(AGENTS.map((agent) => [agent.id, agent.name]));
    for (const id of group.memberIds!) {
      expect(threadGroups([group], id).withAgents).toEqual([group]);
      expect(sidebarModel([group], AGENTS, id).threadCount).toBe(1);
    }
    expect(threadGroups([group], "skishes", "homew", new Map(), names).withAgents).toEqual([group]);
    expect(threadGroups([group], "garden").withAgents).toEqual([]);
  });

  test("lists the current agent's open threads newest first, without the feed or settled threads", () => {
    const threads = [
      makeThread({ id: "older", updatedAt: 10 }),
      makeThread({ id: "feed", source: "feed", updatedAt: 90 }),
      makeThread({ id: "newer", updatedAt: 50 }),
      makeThread({ id: "settled", settledAt: 60, updatedAt: 60 }),
      makeThread({ id: "discord", source: "discord", updatedAt: 30 }),
      makeThread({ id: "other agent", agentId: "travel", updatedAt: 80 }),
    ];
    expect(ids(sidebarModel(threads, AGENTS, "skishes").openThreads)).toEqual(["newer", "discord", "older"]);
    expect(ids(sidebarModel(threads, AGENTS, "travel").openThreads)).toEqual(["other agent"]);
  });

  test("lists pinned threads under every agent in the order they were pinned, and not again among the open ones", () => {
    const threads = [
      makeThread({ id: "open", updatedAt: 10 }),
      makeThread({ id: "pinned second", pinnedAt: 20, updatedAt: 90 }),
      makeThread({ id: "pinned first", pinnedAt: 10, updatedAt: 5 }),
      makeThread({ id: "pinned run", agentId: "travel", source: "schedule", pinnedAt: 30 }),
    ];
    const model = sidebarModel(threads, AGENTS, "skishes");
    expect(model.agents.map((row) => [row.agent.id, ids(row.pinnedThreads)])).toEqual([
      ["skishes", ["pinned first", "pinned second"]],
      ["travel", ["pinned run"]],
      ["homework", []],
    ]);
    expect(ids(model.openThreads)).toEqual(["open"]);
  });

  test("pinned threads do not use up the places of the open ones", () => {
    const threads = Array.from({ length: 11 }, (_, i) => makeThread({ id: `t${i}`, updatedAt: i, ...(i > 8 ? { pinnedAt: i } : {}) }));
    expect(ids(sidebarModel(threads, AGENTS, "skishes").openThreads)).toEqual(["t8", "t7", "t6", "t5", "t4", "t3", "t2", "t1"]);
  });

  test("only an agent's own threads can be pinned", () => {
    expect(canPinThread(makeThread({ id: "chat" }))).toBe(true);
    expect(canPinThread(makeThread({ id: "run", source: "schedule" }))).toBe(true);
    expect(canPinThread(makeThread({ id: "feed", source: "feed" }))).toBe(false);
    expect(canPinThread(makeThread({ id: "group", source: "group", memberIds: ["skishes", "travel", "homework"] }))).toBe(false);
    expect(canPinThread(makeThread({ id: "pair", source: "agent", memberIds: ["skishes", "travel"] }))).toBe(false);
  });

  test("shows a scheduled run among open threads only while it waits for the person", () => {
    const threads = [
      makeThread({ id: "quiet run", source: "schedule", updatedAt: 20 }),
      makeThread({ id: "run with a proposal", source: "schedule", pendingProposals: 2, updatedAt: 30 }),
      makeThread({ id: "waiting run", source: "schedule", pendingRequests: 1, updatedAt: 10 }),
      makeThread({ id: "agent delegation", source: "agent", updatedAt: 40 }),
      makeThread({ id: "waiting delegation", source: "agent", pendingRequests: 1, updatedAt: 5 }),
    ];
    expect(ids(sidebarModel(threads, AGENTS, "skishes").openThreads)).toEqual(["waiting run", "waiting delegation"]);
    expect(threadOriginLabel("agent")).toBe("From another Skish");
  });

  test("lists at most 8 open threads under the agent", () => {
    const threads = Array.from({ length: 11 }, (_, i) => makeThread({ id: `t${i}`, updatedAt: i }));
    const { openThreads } = sidebarModel(threads, AGENTS, "skishes");
    expect(ids(openThreads)).toEqual(["t10", "t9", "t8", "t7", "t6", "t5", "t4", "t3"]);
  });

  test("counts every thread of the current agent for All threads, but not its feed", () => {
    const threads = [
      makeThread({ id: "feed", source: "feed" }),
      makeThread({ id: "open" }),
      makeThread({ id: "settled", settledAt: 5 }),
      makeThread({ id: "run", source: "schedule" }),
      makeThread({ id: "elsewhere", agentId: "travel" }),
    ];
    expect(sidebarModel(threads, AGENTS, "skishes").threadCount).toBe(3);
    expect(sidebarModel(threads, AGENTS, "homework").threadCount).toBe(0);
  });

  test("gives each agent an amber dot when any thread waits, otherwise a blue dot when something is new", () => {
    const threads = [
      makeThread({ id: "skishes news", unread: 2 }),
      makeThread({ id: "skishes feed approval", source: "feed", pendingRequests: 1 }),
      makeThread({ id: "travel proposals", agentId: "travel", pendingProposals: 3, unseenProposals: 1 }),
      makeThread({ id: "settled travel thread", agentId: "travel", settledAt: 1 }),
      makeThread({ id: "seen proposals", agentId: "homework", pendingProposals: 1 }),
    ];
    const dots = sidebarModel(threads, AGENTS, "skishes").agents.map((row) => [row.agent.id, row.dot]);
    expect(dots).toEqual([
      ["skishes", "waiting"],
      ["travel", "new"],
      ["homework", null],
    ]);
  });

  test("previews each agent's latest feed message, or its newest thread while the feed is empty", () => {
    const threads = [
      makeThread({ id: "skishes thread", title: "Plumber quote", activeAt: 50, updatedAt: 50 }),
      makeThread({
        id: "skishes feed",
        source: "feed",
        activeAt: 40,
        updatedAt: 40,
        lastMessage: { role: "assistant", text: "The **plumber** can come\non Tuesday." },
      }),
      makeThread({ id: "travel feed", agentId: "travel", source: "feed", updatedAt: 5, lastMessage: null }),
      makeThread({ id: "travel thread", agentId: "travel", title: "Asheville cabin", activeAt: 50, updatedAt: 50 }),
      makeThread({
        id: "homework feed",
        agentId: "homework",
        source: "feed",
        activeAt: 5,
        updatedAt: 5,
        lastMessage: { role: "user", text: "Check my essay" },
      }),
    ];
    const rows = sidebarModel(threads, [...AGENTS, makeAgent("garden", "Garden")], "skishes").agents;
    expect(rows.map((row) => [row.agent.name, row.preview, row.latest?.id ?? null])).toEqual([
      ["Skishes", "The plumber can come on Tuesday.", "skishes thread"],
      ["Travel", "Asheville cabin", "travel thread"],
      ["Homework", "You: Check my essay", "homework feed"],
      ["Garden", "No messages yet", null],
    ]);
  });

  test("turns a Markdown message into one plain line", () => {
    expect(previewText("## Weekly report\n\n- **Paid** the [water bill](https://example.com)\n- Use `npm`")).toBe(
      "Weekly report Paid the water bill Use npm",
    );
    expect(previewText("> quoted _note_ about snake_case")).toBe("quoted note about snake_case");
    expect(previewText("```ts\nconst x = 1;\n```")).toBe("const x = 1;");
  });
});

describe("Threads tab", () => {
  const threads = [
    makeThread({ id: "feed", source: "feed", title: "Feed", updatedAt: 99 }),
    makeThread({ id: "plumber", title: "Plumber quote for the sink", updatedAt: 50 }),
    makeThread({ id: "gmail", title: "Gmail filter cleanup", settledAt: 1, updatedAt: 30 }),
    makeThread({ id: "brief", title: "Morning brief · Dec 9", source: "schedule", taskId: "t1", updatedAt: 40 }),
    makeThread({ id: "printer", title: "Fix the printer", settledAt: 1, updatedAt: 45 }),
    makeThread({ id: "travel", agentId: "travel", title: "Plumber in Asheville", updatedAt: 60 }),
  ];
  const runIds = (groups: ReturnType<typeof threadGroups>) =>
    groups.scheduled.map((group) => [group.name, ids(group.threads)]);

  test("groups the agent's threads into open, scheduled, and settled, newest first, without the feed", () => {
    const groups = threadGroups(threads, "skishes");
    expect(ids(groups.open)).toEqual(["plumber"]);
    expect(runIds(groups)).toEqual([["Morning brief", ["brief"]]]);
    expect(ids(groups.settled)).toEqual(["printer", "gmail"]);
    expect(threadGroupsCount(groups)).toBe(4);
  });

  test("lists pinned threads apart from the others, in the order that they were pinned", () => {
    const list = [
      ...threads,
      makeThread({ id: "pinned second", title: "Plumber notes", pinnedAt: 20, updatedAt: 90 }),
      makeThread({ id: "pinned first", pinnedAt: 10, updatedAt: 5 }),
      makeThread({ id: "pinned run", title: "Morning brief · Dec 10", source: "schedule", taskId: "t1", pinnedAt: 30 }),
      makeThread({ id: "pinned elsewhere", agentId: "travel", pinnedAt: 1 }),
    ];
    const groups = threadGroups(list, "skishes");
    expect(ids(groups.pinned)).toEqual(["pinned first", "pinned second", "pinned run"]);
    expect(ids(groups.open)).toEqual(["plumber"]);
    expect(runIds(groups)).toEqual([["Morning brief", ["brief"]]]);
    expect(threadGroupsCount(groups)).toBe(7);
    expect(ids(threadGroups(list, "skishes", "plumber").pinned)).toEqual(["pinned second"]);
  });

  test("groups scheduled runs by task, with the task's current name when it is known", () => {
    const runs = [
      makeThread({ id: "mail 1", title: "Important email · Dec 9", source: "schedule", taskId: "mail", updatedAt: 10 }),
      makeThread({ id: "brief 1", title: "Morning brief · Dec 9", source: "schedule", taskId: "brief", updatedAt: 20 }),
      makeThread({ id: "mail 2", title: "Important email · Dec 10", source: "schedule", taskId: "mail", updatedAt: 30 }),
      makeThread({ id: "gone", title: "Old task · Dec 1", source: "schedule", taskId: null, updatedAt: 5 }),
    ];
    const groups = threadGroups(runs, "skishes", "", new Map([["mail", "Email check"]]));
    expect(runIds(groups)).toEqual([
      ["Email check", ["mail 2", "mail 1"]],
      ["Morning brief", ["brief 1"]],
      ["Old task", ["gone"]],
    ]);
    expect(groups.open).toEqual([]);
  });

  test("moves a run to open once the person replies or it waits", () => {
    const list = [
      makeThread({ id: "replied run", source: "schedule", taskId: "mail", repliedAt: 5, updatedAt: 40 }),
      makeThread({ id: "waiting run", source: "schedule", taskId: "mail", pendingRequests: 1, updatedAt: 30 }),
      makeThread({ id: "quiet run", source: "schedule", taskId: "mail", updatedAt: 20 }),
    ];
    const groups = threadGroups(list, "skishes");
    expect(ids(groups.open)).toEqual(["replied run", "waiting run"]);
    expect(runIds(groups)).toEqual([["quiet run", ["quiet run"]]]);
    expect(ids(sidebarModel(list, AGENTS, "skishes").openThreads)).toEqual(["replied run", "waiting run"]);
  });

  test("lists an old thread from another agent as one row with the conversations between agents", () => {
    const list = [
      makeThread({ id: "with walter", agentId: "skishes", memberIds: ["walter", "skishes"], source: "agent", updatedAt: 30 }),
      makeThread({ id: "from margo", title: "From Margo: Passport photos", source: "agent", updatedAt: 20 }),
      makeThread({ id: "answered margo", source: "agent", repliedAt: 9, updatedAt: 10 }),
    ];
    const groups = threadGroups(list, "skishes");
    expect(ids(groups.withAgents)).toEqual(["with walter", "from margo", "answered margo"]);
    expect(groups.open).toEqual([]);
    expect(groups.scheduled).toEqual([]);
  });

  test("lists a conversation between two agents under both of them, and finds it by the other agent's name", () => {
    const list = [
      makeThread({ id: "with walter", agentId: "skishes", memberIds: ["walter", "skishes"], source: "agent", fromAgentId: "walter", updatedAt: 30 }),
      makeThread({ id: "nora and walter", agentId: "nora", memberIds: ["walter", "nora"], source: "agent", updatedAt: 20 }),
      makeThread({ id: "with nora", agentId: "nora", memberIds: ["skishes", "nora"], source: "agent", pendingRequests: 1, updatedAt: 10 }),
    ];
    const groups = threadGroups(list, "skishes");
    expect(ids(groups.withAgents)).toEqual(["with walter", "with nora"]);
    expect(groups.open).toEqual([]);
    expect(threadGroupsCount(groups)).toBe(2);
    const names = new Map([["walter", "Walter Haines"], ["nora", "Nora Quinn"]]);
    expect(ids(threadGroups(list, "skishes", "nora", new Map(), names).withAgents)).toEqual(["with nora"]);
    expect(otherAgentIds(list[0]!, "skishes")).toEqual(["walter"]);
    expect(otherAgentIds(list[2]!, "skishes")).toEqual(["nora"]);
    expect(otherAgentIds(threads[0]!, "skishes")).toEqual([]);
  });

  test("filters by title, ignoring case and surrounding spaces", () => {
    const groups = threadGroups(threads, "skishes", "  PLUMBER ");
    expect(ids(groups.open)).toEqual(["plumber"]);
    expect(groups.settled).toEqual([]);
    expect(ids(threadGroups(threads, "skishes", "i").settled)).toEqual(["printer", "gmail"]);
    expect(runIds(threadGroups(threads, "skishes", "brief"))).toEqual([["Morning brief", ["brief"]]]);
    expect(threadGroups(threads, "skishes", "feed")).toEqual({ pinned: [], open: [], scheduled: [], withAgents: [], settled: [] });
  });

  test("says where each thread started", () => {
    expect(threadOriginLabel("chat")).toBe("Started in Skishes");
    expect(threadOriginLabel("discord")).toBe("Started on Discord");
    expect(threadOriginLabel("slack")).toBe("Started on Slack");
    expect(threadOriginLabel("schedule")).toBe("Scheduled run");
  });
});

describe("sidebar labels", () => {
  test("time formatters give compact and verbose durations", () => {
    expect(formatWorkingDuration(24_000)).toBe("24s");
    expect(formatWorkingDuration(3 * 60_000 + 5_000)).toBe("3m");
    expect(formatWorkingDuration(2 * 3_600_000)).toBe("2h");
    const now = 10 * 24 * 3_600_000;
    expect(formatThreadAge(now - 10_000, now)).toBe("now");
    expect(formatThreadAge(now - 4 * 60_000, now)).toBe("4m");
    expect(formatThreadAge(now - 3 * 24 * 3_600_000, now)).toBe("3d");
    expect(formatThreadAge(now - 9 * 24 * 3_600_000, now)).toBe("1w");
    expect(formatElapsedVerbose(18_000)).toBe("18s");
    expect(formatElapsedVerbose(134_000)).toBe("2m 14s");
    expect(formatElapsedVerbose(3_600_000 + 60_000)).toBe("1h 1m");
  });

  test("finds the feed cards whose run or agent thread has memory proposals", () => {
    const card = (id: string, value: MessageCard): Message => ({
      id,
      threadId: "feed",
      role: "card",
      text: "",
      card: value,
      activities: [],
      attachments: [],
      status: "complete",
      createdAt: 0,
    });
    const agentCard = (threadId: string): MessageCard => ({
      kind: "agent-message",
      threadId,
      callerAgentId: "edgar",
      callerAgentName: "Edgar",
      prompt: "Rowan is set up.",
      status: "done",
      startedAt: 0,
    });
    const messages = [
      card("report", { kind: "report", threadId: "run", taskId: "mail", outcome: "reported" }),
      card("quiet report", { kind: "report", threadId: "quiet run", taskId: "mail", outcome: "reported" }),
      card("from edgar", agentCard("from edgar thread")),
      card("discord", { kind: "thread-started", threadId: "discord thread", platform: "discord" }),
    ];
    const threads = [
      makeThread({ id: "run", source: "schedule", pendingProposals: 1 }),
      makeThread({ id: "quiet run", source: "schedule" }),
      makeThread({ id: "from edgar thread", source: "agent", pendingProposals: 2 }),
      makeThread({ id: "discord thread", source: "discord", pendingProposals: 1 }),
    ];
    expect(cardsWithProposals(messages, threads)).toEqual([
      { messageId: "report", threadId: "run" },
      { messageId: "from edgar", threadId: "from edgar thread" },
    ]);
  });

  test("threadTimeLabel shows working time for running threads and age for idle ones", () => {
    const now = 1_000_000;
    expect(threadTimeLabel(makeThread({ id: "r", status: "running", runningSince: now - 90_000 }), now)).toBe("1m");
    expect(threadTimeLabel(makeThread({ id: "i", updatedAt: now - 2 * 3_600_000 }), now)).toBe("2h");
  });
});
