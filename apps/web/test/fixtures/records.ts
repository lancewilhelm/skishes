import type { AgentSummary, ThreadSummary } from "@skishes/protocol";

/** An open, idle thread of the agent "skishes", with `overrides` on top. */
export function makeThread(overrides: Partial<ThreadSummary> & { id: string }): ThreadSummary {
  return {
    title: overrides.id,
    agentId: "skishes",
    harness: "codex",
    model: null,
    effort: null,
    fast: false,
    source: "chat",
    taskId: null,
    app: null,
    settledAt: null,
    status: "idle",
    runningSince: null,
    createdAt: 0,
    updatedAt: 0,
    ...overrides,
  };
}

export function makeAgent(id: string, name = id): AgentSummary {
  return { id, name } as AgentSummary;
}
