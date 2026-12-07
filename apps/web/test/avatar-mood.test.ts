import { describe, expect, test } from "bun:test";
import type { Message, ThreadSummary } from "@staf/protocol";
import { agentMood, ASLEEP_AFTER_MS, phaseFromEvent, recordPhase, WAITING_AFTER_MS } from "../src/avatar/mood.ts";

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
    source: "staf",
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
