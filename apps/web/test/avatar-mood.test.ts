import { describe, expect, test } from "bun:test";
import type { Message, PendingRequest, ThreadSummary } from "@skishes/protocol";
import {
  agentMood,
  gesturesFromEvent,
  ASLEEP_AFTER_MS,
  describeComposerStatus,
  phaseFromEvent,
  recordPhase,
  WAITING_AFTER_MS,
  withEllipsis,
} from "../src/avatar/mood.ts";

const NOW = 1_000_000_000;

function thread(patch: Partial<ThreadSummary> = {}): ThreadSummary {
  return {
    id: "t1",
    title: "Thread",
    agentId: "paper",
    harness: "fake",
    model: null,
    effort: null,
    fast: false,
    source: "skishes",
    taskId: null,
    app: null,
    settledAt: null,
    status: "idle",
    runningSince: null,
    createdAt: NOW - 1000,
    updatedAt: NOW - 1000,
    ...patch,
  };
}

function message(patch: Partial<Message>): Message {
  return { id: "m1", threadId: "t1", role: "assistant", text: "", activities: [], attachments: [], status: "complete", createdAt: NOW, ...patch };
}

describe("phaseFromEvent", () => {
  test("follows a reply from thinking to working, speaking, and done", () => {
    expect(phaseFromEvent({ type: "message.created", message: message({ status: "streaming" }) })).toEqual({ threadId: "t1", phase: "thinking" });
    const step = { id: "a", kind: "command" as const, title: "ls", startedAt: NOW };
    expect(phaseFromEvent({ type: "message.activity", threadId: "t1", messageId: "m1", activity: { ...step, status: "running" } })?.phase).toBe("working");
    expect(phaseFromEvent({ type: "message.activity", threadId: "t1", messageId: "m1", activity: { ...step, kind: "reasoning", status: "running" } })?.phase).toBe("thinking");
    expect(phaseFromEvent({ type: "message.delta", threadId: "t1", messageId: "m1", text: "Hi" })?.phase).toBe("speaking");
    expect(phaseFromEvent({ type: "message.completed", message: message({}) })?.phase).toBe("done");
    expect(phaseFromEvent({ type: "message.completed", message: message({ status: "failed" }) })?.phase).toBe("error");
    expect(phaseFromEvent({ type: "message.completed", message: message({ status: "interrupted" }) })?.phase).toBeNull();
    expect(phaseFromEvent({ type: "message.completed", message: message({ role: "card" }) })).toBeUndefined();
    expect(phaseFromEvent({ type: "message.created", message: message({ role: "user" }) })).toBeUndefined();
  });

  test("keeps the same object when the phase does not change", () => {
    const signals = recordPhase({}, "t1", "speaking", NOW);
    expect(recordPhase(signals, "t1", "speaking", NOW + 50)).toBe(signals);
    expect(recordPhase(signals, "t1", null, NOW)).toEqual({});
  });
});

describe("agentMood", () => {
  test("is idle with nothing going on, and asleep after a quiet day", () => {
    expect(agentMood("paper", [thread()], {}, NOW)).toBe("idle");
    expect(agentMood("paper", [], {}, NOW)).toBe("idle");
    expect(agentMood("paper", [thread({ updatedAt: NOW - ASLEEP_AFTER_MS - 1 })], {}, NOW)).toBe("asleep");
  });

  test("stays idle after a quiet day when sleep is turned off", () => {
    const quiet = [thread({ updatedAt: NOW - ASLEEP_AFTER_MS - 1 })];
    expect(agentMood("paper", quiet, {}, NOW, { sleep: false })).toBe("idle");
    expect(agentMood("paper", quiet, {}, NOW, { sleep: true })).toBe("asleep");
  });

  test("shows the newest phase of a running reply, and waits on a long step", () => {
    const running = thread({ status: "running", runningSince: NOW - 500 });
    expect(agentMood("paper", [running], {}, NOW)).toBe("thinking");
    expect(agentMood("paper", [running], { t1: { phase: "speaking", at: NOW - 10 } }, NOW)).toBe("speaking");
    expect(agentMood("paper", [running], { t1: { phase: "working", at: NOW - WAITING_AFTER_MS - 1 } }, NOW)).toBe("waiting");
  });

  test("puts a request for the person first, and typing before a finished reply", () => {
    const running = thread({ status: "running", pendingRequests: 1 });
    expect(agentMood("paper", [running], {}, NOW)).toBe("blocked");
    const done = { t1: { phase: "done" as const, at: NOW - 100 } };
    expect(agentMood("paper", [thread()], done, NOW)).toBe("done");
    expect(agentMood("paper", [thread()], done, NOW, { composing: true })).toBe("listening");
    expect(agentMood("paper", [thread()], { t1: { phase: "done", at: NOW - 60_000 } }, NOW)).toBe("idle");
    expect(agentMood("paper", [thread()], { t1: { phase: "error", at: NOW - 100 } }, NOW)).toBe("error");
  });

  test("ignores other agents' threads", () => {
    expect(agentMood("mail", [thread({ status: "running" })], {}, NOW)).toBe("idle");
  });
});

function pendingRequest(patch: Partial<PendingRequest> = {}): PendingRequest {
  return {
    id: "req_1",
    kind: "approval",
    threadId: "t1",
    agentId: "paper",
    messageId: "m1",
    title: "Send email to Alex",
    reason: "Confirm sending.",
    status: "pending",
    createdAt: NOW - 500,
    ...patch,
  } as PendingRequest;
}

describe("describeComposerStatus in a conversation between two agents", () => {
  const label = (overrides: Partial<Message>, shared: { answerer: string; asker?: string; work?: boolean } = { answerer: "Penny", asker: "Atlas" }) =>
    describeComposerStatus({
      latestAnswer: message({ status: "streaming", ...overrides }),
      pendingRequests: [],
      pendingCount: 0,
      now: NOW,
      shared,
    });

  test("names the agent that answers and whom it answers", () => {
    expect(label({ text: "" })).toMatchObject({ state: "thinking", label: "Penny is answering Atlas" });
    expect(label({ text: "It fits" })).toMatchObject({ state: "speaking", label: "Penny is answering Atlas" });
  });

  test("says that a group works something out, where the lead's own turn answers no one", () => {
    expect(label({ text: "" }, { answerer: "Penny", asker: "Atlas", work: true })).toMatchObject({ label: "Working it out · Penny is answering Atlas" });
    expect(label({ text: "" }, { answerer: "Atlas", work: true })).toMatchObject({ label: "Working it out · Atlas" });
  });
});

describe("describeComposerStatus", () => {
  test("appends a single ellipsis without doubling", () => {
    expect(withEllipsis("Reading plan.md")).toBe("Reading plan.md…");
    expect(withEllipsis("Reading a very long name…")).toBe("Reading a very long name…");
  });

  test("returns null when there is no assistant message", () => {
    expect(describeComposerStatus({ latestAnswer: undefined, pendingRequests: [], pendingCount: 0, now: NOW })).toBeNull();
  });

  test("tracks thinking, live reasoning headings, working, waiting, blocked, and speaking while streaming", () => {
    const base = { pendingRequests: [], pendingCount: 0, now: NOW };

    expect(describeComposerStatus({ ...base, latestAnswer: message({ status: "streaming", createdAt: NOW - 500 }) })).toEqual({
      state: "thinking",
      label: "Thinking…",
      startedAt: NOW - 500,
    });

    expect(describeComposerStatus({
      ...base,
      latestAnswer: message({
        status: "streaming",
        createdAt: NOW - 1500,
        activities: [{ id: "rs_1", kind: "reasoning", title: "Checking the pantry", status: "running", startedAt: NOW - 1000 }],
      }),
    })).toEqual({
      state: "thinking",
      label: "Checking the pantry…",
      startedAt: NOW - 1500,
    });

    expect(describeComposerStatus({
      ...base,
      latestAnswer: message({
        status: "streaming",
        createdAt: NOW - 2000,
        activities: [{ id: "c1", kind: "file", title: "Reading plan.md", status: "running", startedAt: NOW - 1000 }],
      }),
    })).toEqual({
      state: "working",
      label: "Reading plan.md…",
      startedAt: NOW - 2000,
    });

    expect(describeComposerStatus({
      ...base,
      latestAnswer: message({
        status: "streaming",
        createdAt: NOW - WAITING_AFTER_MS - 5000,
        activities: [{ id: "c2", kind: "command", title: "Running bun test", status: "running", startedAt: NOW - WAITING_AFTER_MS - 1 }],
      }),
    })).toEqual({
      state: "waiting",
      label: "Running bun test…",
      startedAt: NOW - WAITING_AFTER_MS - 5000,
    });

    expect(describeComposerStatus({
      latestAnswer: message({
        status: "streaming",
        createdAt: NOW - 3000,
        activities: [{ id: "c3", kind: "tool", title: "Requesting approval to email Alex", status: "running", startedAt: NOW - 1000 }],
      }),
      pendingRequests: [
        pendingRequest({ id: "old", title: "Old request", status: "approved" }),
        pendingRequest({ id: "r1", title: "First approval" }),
        pendingRequest({ id: "r2", title: "Send email to Alex" }),
      ],
      pendingCount: 2,
      now: NOW,
    })).toEqual({
      state: "blocked",
      label: "Waiting for you · Send email to Alex",
      startedAt: NOW - 3000,
    });

    expect(describeComposerStatus({
      latestAnswer: message({ status: "streaming", createdAt: NOW - 3000 }),
      pendingRequests: [],
      pendingCount: 1,
      now: NOW,
    })).toEqual({
      state: "blocked",
      label: "Waiting for you",
      startedAt: NOW - 3000,
    });

    const question: PendingRequest = {
      id: "q",
      kind: "question",
      threadId: "t1",
      messageId: null,
      agentId: "paper",
      toolName: "ask_questions",
      title: "2 questions",
      status: "pending",
      createdAt: NOW - 1000,
      resolvedAt: null,
      questions: [
        { id: "q1", header: "Time", question: "What time?", multiSelect: false, options: [{ label: "5:30" }, { label: "7:00" }] },
        { id: "q2", header: "Place", question: "Where?", multiSelect: false, options: [{ label: "Home" }, { label: "Out" }] },
      ],
    };
    expect(describeComposerStatus({
      latestAnswer: message({ status: "streaming", createdAt: NOW - 3000 }),
      pendingRequests: [question],
      pendingCount: 1,
      now: NOW,
    })).toEqual({ state: "question", label: "Waiting for your answers", startedAt: NOW - 3000 });

    expect(describeComposerStatus({
      ...base,
      latestAnswer: message({ status: "streaming", createdAt: NOW - 2000, text: "Here is the answer" }),
    })).toEqual({
      state: "speaking",
      label: "Typing…",
      startedAt: NOW - 2000,
    });
  });

  test("names the other agent while a message to it runs", () => {
    const avatar = { kind: "letters", text: "NQ", color: "blue" } as const;
    expect(describeComposerStatus({
      latestAnswer: message({
        status: "streaming",
        createdAt: NOW - 3000,
        activities: [{
          id: "a1",
          kind: "agent",
          title: "Messaging Nora",
          status: "running",
          startedAt: NOW - 1000,
          delegation: { targetAgentId: "nora", targetAgentName: "Nora", targetAvatar: avatar, prompt: "Hi" },
        }],
      }),
      pendingRequests: [],
      pendingCount: 0,
      now: NOW,
    })).toEqual({
      state: "working",
      label: "Messaging Nora…",
      startedAt: NOW - 3000,
      peer: { id: "nora", name: "Nora", avatar },
    });
  });

  test.each(["complete", "failed", "interrupted"] as const)(
    "clears immediately when a reply is %s",
    (status) => {
      expect(describeComposerStatus({
        latestAnswer: message({ status, createdAt: NOW - 1000, completedAt: NOW }),
        pendingRequests: [],
        pendingCount: 0,
        now: NOW,
      })).toBeNull();
    },
  );
});

describe("avatar gestures", () => {
  test("pairs the sender with the recipient only for a delivered agent message", () => {
    const threads = [thread({ source: "agent", fromAgentId: "mail" })];
    const sent = message({ role: "user", fromAgentId: "mail" });
    expect(gesturesFromEvent({ type: "message.created", message: sent }, threads)).toEqual([
      ["mail", "sending"], ["paper", "receiving"],
    ]);
    expect(gesturesFromEvent({ type: "message.created", message: message({ role: "user" }) }, threads)).toEqual([]);
    expect(gesturesFromEvent({ type: "message.completed", message: sent }, threads)).toEqual([]);
  });

  test("in a conversation between two agents, the agent that did not send receives, and the answering one works", () => {
    const pair = thread({ source: "agent", agentId: "paper", memberIds: ["mail", "paper"] });
    const fromOwner = message({ role: "user", fromAgentId: "paper" });
    expect(gesturesFromEvent({ type: "message.created", message: fromOwner }, [pair])).toEqual([
      ["paper", "sending"], ["mail", "receiving"],
    ]);
    const running = { ...pair, status: "running" as const, runningSince: NOW - 1000, answeringAgentId: "mail" };
    expect(agentMood("mail", [running], {}, NOW)).toBe("thinking");
    expect(agentMood("paper", [running], {}, NOW)).toBe("idle");
  });

  test("distinguishes saved memory and task starts from proposals and task edits", () => {
    const memory = { type: "memories.changed", agentId: "paper" } as const;
    const task = { type: "tasks.changed", agentId: "mail" } as const;
    expect(gesturesFromEvent({ ...memory, activeChanged: true }, [])).toEqual([["paper", "filed"]]);
    expect(gesturesFromEvent({ ...memory, activeChanged: false }, [])).toEqual([]);
    expect(gesturesFromEvent({ ...task, runStarted: true }, [])).toEqual([["mail", "scheduled"]]);
    expect(gesturesFromEvent(task, [])).toEqual([]);
  });

  test("keeps questions and approvals visible ahead of short gestures", () => {
    const options = { gesture: "filed" as const };
    const busy = thread({ status: "running" });
    expect(agentMood("paper", [busy], {}, NOW, options)).toBe("filed");
    expect(agentMood("paper", [{ ...busy, pendingRequests: 1 }], {}, NOW, options)).toBe("blocked");
    expect(agentMood("paper", [{ ...busy, pendingRequests: 1, pendingQuestion: true }], {}, NOW, options)).toBe("question");
  });
});
