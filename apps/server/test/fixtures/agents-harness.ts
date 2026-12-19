import type { AgentSummary } from "@skishes/protocol";
import type { HarnessAdapter, TurnOutcome, TurnRequest } from "../../src/harness/types.ts";
import { CODEX, type testHosts } from "./test-app.ts";

export type Handler = (request: TurnRequest) => Promise<string>;

/**
 * A harness that answers each agent's turns with that agent's handler, keyed by "agentId:trigger".
 * Without a handler, a turn answers "Reply from <agent>". It records every input and summary request.
 */
export class AgentsHarness implements HarnessAdapter {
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

/** A promise that a test opens when a turn may go on. */
export function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, opened };
}

/** Returns a function that starts a host with the named agents, whose turns a test scripts. */
export function agentHosts(start: ReturnType<typeof testHosts>["start"]) {
  return async function setup(names: string[]) {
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
  };
}
