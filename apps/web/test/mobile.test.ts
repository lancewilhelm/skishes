import { describe, expect, test } from "bun:test";
import type { AgentSummary, AppSummary, Message, ThreadSummary } from "@skishes/protocol";
import {
  agentRunningThread,
  allAppsList,
  appTileHue,
  initialMobileSurface,
  nextSettingsEntry,
  readMobileHistoryState,
  rosterAttentionCount,
  rosterRows,
  runningLabel,
  visibleConversationId,
} from "../src/mobile.ts";
import { hostMessageResults, localSearchResults, matchParts, messageResultLine, SEARCH_LIMIT, threadResultLine } from "../src/search.ts";
import { type AgentRow, formatThreadAge, sidebarModel } from "../src/sidebar.ts";
import { makeAgent, makeThread as baseThread } from "./fixtures/records.ts";

const makeThread = (overrides: Partial<ThreadSummary> & { id: string }) => baseThread({ agentId: "rio", ...overrides });

function makeApp(agentId: string, slug: string, updatedAt: number, name = slug): AppSummary {
  return { agentId, slug, name, version: 1, updatedAt };
}

function makeMessage(overrides: Partial<Message> & { id: string; threadId: string; text: string }): Message {
  return { role: "assistant", activities: [], attachments: [], status: "complete", createdAt: 0, ...overrides };
}

function row(agent: AgentSummary, overrides: Partial<AgentRow> = {}): AgentRow {
  return { agent, preview: "", latest: null, dot: null, ...overrides };
}

const RIO = makeAgent("rio", "Rio");
const LEDGER = makeAgent("ledger", "Ledger");
const MARGO = makeAgent("margo", "Margo");
const ids = (items: Array<{ id: string }>) => items.map((item) => item.id);

describe("initial mobile surface", () => {
  test("the root opens the roster", () => {
    expect(initialMobileSurface("/")).toEqual({ kind: "roster" });
  });

  test("a link to an agent page or a thread opens that page", () => {
    for (const path of ["/a/rio", "/a/rio/threads", "/a/rio/new", "/a/rio/apps", "/a/rio/apps/budget", "/a/rio/settings", "/a/rio/settings/memory", "/t/abc"]) {
      expect(initialMobileSurface(path)).toEqual({ kind: "agent" });
    }
  });

  test("the You page address opens the You page", () => {
    expect(initialMobileSurface("/you")).toEqual({ kind: "you" });
  });

  test("an address that names no page opens the roster", () => {
    expect(initialMobileSurface("/settings")).toEqual({ kind: "roster" });
    expect(initialMobileSurface("/a/rio/unknown")).toEqual({ kind: "roster" });
  });
});

describe("running threads", () => {
  test("finds the agent's newest running thread, including its feed", () => {
    const threads = [
      makeThread({ id: "older run", status: "running", updatedAt: 10 }),
      makeThread({ id: "feed", source: "feed", status: "running", updatedAt: 30 }),
      makeThread({ id: "idle", updatedAt: 50 }),
      makeThread({ id: "other agent", agentId: "ledger", status: "running", updatedAt: 90 }),
    ];
    expect(agentRunningThread(threads, "rio")?.id).toBe("feed");
    expect(agentRunningThread(threads, "ledger")?.id).toBe("other agent");
    expect(agentRunningThread(threads, "margo")).toBeNull();
  });

  test("a running thread shows its title, and a running feed says Working", () => {
    expect(runningLabel(makeThread({ id: "t", title: "Hold tickets" }))).toBe("Hold tickets");
    expect(runningLabel(makeThread({ id: "f", title: "Rio", source: "feed" }))).toBe("Working…");
    expect(runningLabel(makeThread({ id: "f", title: "Rio", source: "feed", pendingRequests: 1 }))).toBe("Waiting for you");
  });

  test("roster rows keep the sidebar row and add the running thread", () => {
    const threads = [makeThread({ id: "run", status: "running", updatedAt: 5 })];
    const rows = rosterRows([row(RIO, { preview: "Hi" }), row(LEDGER)], threads);
    expect(rows.map((item) => [item.agent.id, item.preview, item.running?.id ?? null])).toEqual([
      ["rio", "Hi", "run"],
      ["ledger", "", null],
    ]);
  });
});

describe("a conversation between two agents on the roster", () => {
  const pair = makeThread({
    id: "pair",
    agentId: "rio",
    memberIds: ["ledger", "rio"],
    source: "agent",
    repliedAt: 5,
    activeAt: 5,
    status: "running",
    answeringAgentId: "ledger",
  });

  test("shows its running answer on its own row, and not on an agent's", () => {
    const model = sidebarModel([pair], [RIO, LEDGER], "rio");
    const rows = rosterRows([...model.agents, ...model.groups], [pair]);
    expect(rows.map((item) => item.running?.id ?? null)).toEqual([null, null, "pair"]);
    expect(rosterAttentionCount(rows, "rio")).toBe(1);
    expect(runningLabel(pair, [RIO, LEDGER])).toBe("Ledger is answering…");
    expect(runningLabel({ ...pair, pendingRequests: 1 }, [RIO, LEDGER])).toBe("Waiting for you");
  });
});

describe("roster attention count", () => {
  test("counts other agents with a dot or a running thread", () => {
    const threads = [
      makeThread({ id: "running", agentId: "ledger", status: "running" }),
      makeThread({ id: "waiting", agentId: "margo", pendingRequests: 1 }),
      makeThread({ id: "proposal", agentId: "rio", pendingProposals: 2 }),
    ];
    const agents = [RIO, LEDGER, MARGO, makeAgent("quiet")];
    const rows = rosterRows(sidebarModel(threads, agents, "rio").agents, threads);
    expect(rosterAttentionCount(rows)).toBe(3);
    expect(rosterAttentionCount(rows, "rio")).toBe(2);
    expect(rosterAttentionCount(rows, "ledger")).toBe(2);
    expect(rosterAttentionCount(rows, "quiet")).toBe(3);
  });

  test("is zero when every agent is quiet", () => {
    expect(rosterAttentionCount(rosterRows([row(RIO), row(LEDGER)], []))).toBe(0);
  });
});

describe("all apps", () => {
  test("lists every agent's apps newest first, with the agent", () => {
    const apps = {
      rio: [makeApp("rio", "events", 20), makeApp("rio", "picks", 5)],
      ledger: [makeApp("ledger", "budget", 40)],
    };
    const list = allAppsList(apps, [RIO, LEDGER]);
    expect(list.map(({ app, agent }) => `${agent.name}/${app.slug}`)).toEqual(["Ledger/budget", "Rio/events", "Rio/picks"]);
  });

  test("leaves out apps whose agent is gone", () => {
    const apps = { rio: [makeApp("rio", "events", 1)], gone: [makeApp("gone", "old", 9)] };
    expect(allAppsList(apps, [RIO]).map(({ app }) => app.slug)).toEqual(["events"]);
  });

  test("an app keeps the same tile color", () => {
    expect(appTileHue("budget")).toBe(appTileHue("budget"));
    expect(appTileHue("budget")).toBeGreaterThanOrEqual(0);
    expect(appTileHue("budget")).toBeLessThan(360);
  });
});

describe("search over what the tab has loaded", () => {
  const threads = [
    makeThread({ id: "feed", agentId: "rio", source: "feed", title: "Rio", updatedAt: 1 }),
    makeThread({ id: "passports", agentId: "margo", title: "Renew Passports", updatedAt: 30 }),
    makeThread({ id: "photos", agentId: "margo", title: "Passport photos", settledAt: 5, updatedAt: 5 }),
    makeThread({ id: "dinner", agentId: "rio", title: "NYE dinner", updatedAt: 60 }),
  ];
  const rows = [
    row(RIO, { preview: "weekly picks are in" }),
    row(MARGO, { preview: "Booked passport appointments" }),
    row(LEDGER, { preview: "Reconciled" }),
  ];
  const messages = {
    feed: [
      makeMessage({ id: "m1", threadId: "feed", text: "Bring your **passport** to the clinic", createdAt: 10 }),
      makeMessage({ id: "m2", threadId: "feed", role: "user", text: "Thanks!", createdAt: 11 }),
    ],
    passports: [makeMessage({ id: "m3", threadId: "passports", role: "user", text: "Renew the PASSPORT now", createdAt: 20 })],
    cards: [makeMessage({ id: "card", threadId: "feed", role: "card", text: "passport card", createdAt: 30 })],
  };
  const apps = {
    margo: [makeApp("margo", "trip-countdown", 7, "Trip countdown")],
    rio: [makeApp("rio", "passport-checklist", 3, "Checklist")],
  };
  const search = (query: string) => localSearchResults({ query, rows, threads, messages, apps });

  test("an empty query finds nothing", () => {
    expect(search("  ")).toEqual({ agents: [], threads: [], messages: [], apps: [] });
  });

  test("finds agents by name or preview, ignoring case", () => {
    expect(search("rio").agents.map((item) => item.agent.id)).toEqual(["rio"]);
    expect(search("PASSPORT").agents.map((item) => item.agent.id)).toEqual(["margo"]);
  });

  test("finds threads by title, newest first, without feeds", () => {
    expect(ids(search("passport").threads)).toEqual(["passports", "photos"]);
    expect(ids(search("rio").threads)).toEqual([]);
  });

  test("finds loaded messages by their plain text, newest first, with where they are", () => {
    const found = search("passport").messages;
    expect(found.map((match) => match.messageId)).toEqual(["m3", "m1"]);
    expect(found[0]).toMatchObject({ threadId: "passports", agentId: "margo", inFeed: false, where: "Renew Passports" });
    expect(found[1]).toMatchObject({ threadId: "feed", agentId: "rio", inFeed: true, where: "Feed" });
    expect(found[1]!.snippet).toEqual([
      { text: "Bring your ", match: false },
      { text: "passport", match: true },
      { text: " to the clinic", match: false },
    ]);
  });

  test("leaves out a temporary chat and its messages", () => {
    const results = localSearchResults({
      query: "secret",
      rows,
      threads: [...threads, makeThread({ id: "temporary", agentId: "margo", title: "secret plans", temporary: true })],
      messages: { temporary: [makeMessage({ id: "t1", threadId: "temporary", text: "A secret plan" })] },
      apps: {},
    });
    expect(results.threads).toEqual([]);
    expect(results.messages).toEqual([]);
  });

  test("cuts a long message to the words around the match", () => {
    const long = `${"word ".repeat(40)}the passport is ready${" more".repeat(40)}`;
    const results = localSearchResults({
      query: "passport",
      rows,
      threads,
      messages: { feed: [makeMessage({ id: "long", threadId: "feed", text: long })] },
      apps: {},
    });
    const snippet = results.messages[0]!.snippet.map((part) => part.text).join("");
    expect(snippet.startsWith("…")).toBe(true);
    expect(snippet.endsWith("…")).toBe(true);
    expect(snippet).toContain("the passport is ready");
    expect(snippet.length).toBeLessThan(long.length);
  });

  test("finds loaded apps by name or slug", () => {
    expect(search("passport").apps.map(({ app }) => app.slug)).toEqual(["passport-checklist"]);
    expect(search("countdown").apps.map(({ app, agent }) => `${agent.id}/${app.slug}`)).toEqual(["margo/trip-countdown"]);
  });

  test("matches every word in any order, and takes some of them from an app's agent", () => {
    const slugs = (query: string) => search(query).apps.map(({ app }) => app.slug);
    expect(slugs("countdown trip")).toEqual(["trip-countdown"]);
    expect(slugs("margo countdown")).toEqual(["trip-countdown"]);
    expect(slugs("rio countdown")).toEqual([]);
    expect(slugs("margo")).toEqual([]);
    expect(ids(search("photos passport").threads)).toEqual(["photos"]);
    expect(search("clinic passport").messages.map((match) => match.messageId)).toEqual(["m1"]);
    expect(search("clinic dentist").messages).toEqual([]);
  });

  test("shows at most the limit in each section", () => {
    const many = Array.from({ length: SEARCH_LIMIT + 3 }, (_, index) =>
      makeThread({ id: `plan ${index}`, title: `Plan ${index}`, updatedAt: index }),
    );
    const results = localSearchResults({ query: "plan", rows, threads: many, messages: {}, apps: {} });
    expect(results.threads).toHaveLength(SEARCH_LIMIT);
    expect(results.threads[0]!.id).toBe(`plan ${SEARCH_LIMIT + 2}`);
    expect(localSearchResults({ query: "plan", rows, threads: many, messages: {}, apps: {} }, 2).threads).toHaveLength(2);
  });

  test("treats the query as text, not a pattern", () => {
    const results = localSearchResults({
      query: "(a+",
      rows: [row(makeAgent("odd", "Odd (a+b)"))],
      threads: [],
      messages: {},
      apps: {},
    });
    expect(results.agents.map((item) => item.agent.id)).toEqual(["odd"]);
  });
});

describe("message results", () => {
  test("shows host hits without Markdown marks and names the feed", () => {
    const [feed, thread] = hostMessageResults([
      {
        messageId: "m1",
        threadId: "feed-1",
        agentId: "rio",
        threadTitle: "Rio",
        threadSource: "feed",
        role: "assistant",
        snippet: [
          { text: "Bring your **", match: false },
          { text: "passport", match: true },
          { text: "**", match: false },
        ],
        createdAt: 10,
      },
      {
        messageId: "m2",
        threadId: "t1",
        agentId: "margo",
        threadTitle: "Renew passports",
        threadSource: "chat",
        role: "user",
        snippet: [{ text: "`passport`", match: true }],
        createdAt: 5,
      },
    ]);
    expect(feed).toMatchObject({ inFeed: true, where: "Feed", agentId: "rio" });
    expect(feed!.snippet).toEqual([
      { text: "Bring your ", match: false },
      { text: "passport", match: true },
    ]);
    expect(thread).toMatchObject({ inFeed: false, where: "Renew passports", snippet: [{ text: "passport", match: true }] });
  });
});

describe("result lines", () => {
  test("names a group or the agent, then whether the thread is settled", () => {
    expect(threadResultLine(makeThread({ source: "group", settledAt: 5 }), MARGO, 10)).toBe("Group · Settled");
    expect(threadResultLine(makeThread({ settledAt: 5 }), MARGO, 10)).toBe("Margo · Settled");
    expect(threadResultLine(makeThread({ settledAt: 5 }), undefined, 10)).toBe("Settled");
  });

  test("says who wrote a message: the person, or the agent that wrote it in a shared conversation", () => {
    const agents = new Map([MARGO, RIO].map((agent) => [agent.id, agent]));
    const base = { messageId: "m1", threadId: "t1", agentId: "margo", inFeed: false, where: "Trip", createdAt: 0, snippet: [] };
    const age = formatThreadAge(0, 10);
    expect(messageResultLine({ ...base, role: "user" }, agents, 10)).toEqual({ agent: MARGO, meta: `You · Trip · ${age}` });
    expect(messageResultLine({ ...base, role: "assistant" }, agents, 10).meta).toBe(`Margo · Trip · ${age}`);
    expect(messageResultLine({ ...base, role: "user", fromAgentId: "rio" }, agents, 10)).toEqual({ agent: RIO, meta: `Rio · Trip · ${age}` });
  });
});

describe("match highlighting", () => {
  test("splits text into matches and the text between, ignoring case", () => {
    expect(matchParts("Passport photos and passports", "passport")).toEqual([
      { text: "Passport", match: true },
      { text: " photos and ", match: false },
      { text: "passport", match: true },
      { text: "s", match: false },
    ]);
  });

  test("marks each word of the query", () => {
    expect(matchParts("Trip planner", "planner plan trip")).toEqual([
      { text: "Trip", match: true },
      { text: " ", match: false },
      { text: "planner", match: true },
    ]);
  });

  test("leaves text whole without a query or a match", () => {
    expect(matchParts("Renew", "")).toEqual([{ text: "Renew", match: false }]);
    expect(matchParts("Renew", "zz")).toEqual([{ text: "Renew", match: false }]);
  });
});

describe("mobile push presence and history state", () => {
  test("hides conversation presence on a phone at the root path, while desktop keeps it", () => {
    expect(visibleConversationId("feed-1", "/", true)).toBeNull();
    expect(visibleConversationId("feed-1", "/a/rio", true)).toBe("feed-1");
    expect(visibleConversationId("t-1", "/t/t-1", true)).toBe("t-1");
    expect(visibleConversationId("feed-1", "/", false)).toBe("feed-1");
    expect(visibleConversationId(null, "/a/rio", true)).toBeNull();
  });

  test("reads only valid mobile navigation metadata from history.state", () => {
    expect(readMobileHistoryState(null)).toEqual({});
    expect(readMobileHistoryState("invalid")).toEqual({});
    expect(readMobileHistoryState({ skishesFromRoot: true, skishesAppOrigin: "apps", extra: 1 })).toEqual({
      skishesFromRoot: true,
      skishesAppOrigin: "apps",
    });
    expect(readMobileHistoryState({ skishesFromRoot: "yes", skishesAppOrigin: "search" })).toEqual({
      skishesAppOrigin: "search",
    });
    expect(readMobileHistoryState({ skishesAppOrigin: "other" })).toEqual({});
  });
});

describe("Settings steps in the browser history", () => {
  test("a section opened from the list goes back to the list, and a link between sections goes back to the first", () => {
    const list = nextSettingsEntry(null, null);
    const mcp = nextSettingsEntry(list, "mcp");
    const access = nextSettingsEntry(mcp, "access");
    expect(list).toEqual({ section: null, from: null, depth: 1 });
    expect(mcp).toEqual({ section: "mcp", from: null, depth: 2 });
    expect(access).toEqual({ section: "access", from: "mcp", depth: 3 });
  });

  test("an entry keeps what it says about the page below Settings", () => {
    const skishesSettings = nextSettingsEntry(null, "usage");
    expect(readMobileHistoryState({ skishesFromRoot: true, skishesSettings })).toEqual({ skishesFromRoot: true, skishesSettings });
  });

  test("ignores an entry that names no section, such as one from a newer version", () => {
    for (const skishesSettings of [null, "usage", { section: "gone", depth: 1 }, { section: "toString", depth: 1 }, { section: "usage", depth: 0 }, { depth: 1 }]) {
      expect(readMobileHistoryState({ skishesSettings })).toEqual({});
    }
  });
});
