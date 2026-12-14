import type { HarnessInfo, ModelInfo } from "@skishes/protocol";
import type { HarnessAdapter, TurnOutcome, TurnRequest } from "./types.ts";

/**
 * A harness that answers without a model. Tests use it, and `SKISHES_HARNESS=fake`
 * uses it for offline work on the web app. A message that ends with `fake react <emoji>`
 * gets only that reaction, or the react tool's error as text when Skishes refuses it. One that
 * ends with `fake message_agent {...}` calls message_agent with those arguments, one that
 * ends with `fake memory {...}` calls the memory tool with those arguments, and one that ends
 * with `fake ask_questions {...}` asks the person those questions and answers with the result.
 */
export class FakeHarness implements HarnessAdapter {
  readonly id: string;
  readonly label: string;
  readonly requests: TurnRequest[] = [];
  /** Sessions that Skishes asked this harness to delete. */
  readonly deleted: string[] = [];
  /** The requests that `complete` received, such as summaries. */
  readonly completions: Array<{ model: string | null; instructions: string; input: string }> = [];
  /** What `complete` answers. An error makes it fail. */
  completion: (input: string) => string | Error = (input) =>
    `**Fake summary** of ${input.length.toLocaleString("en-US")} characters of conversation.`;
  /** Characters that each session has sent and received, which stand in for its context tokens. */
  private readonly context = new Map<string, number>();

  constructor(
    private readonly options: { id?: string; delayMs?: number; fail?: string; commentary?: boolean } = {},
  ) {
    this.id = options.id ?? "fake";
    this.label = options.id ? `Fake ${options.id}` : "Fake harness";
  }

  async status(): Promise<HarnessInfo> {
    return { id: this.id, label: this.label, program: "Fake", signIn: "machine", ready: true };
  }

  async listModels(): Promise<ModelInfo[]> {
    return [
      { id: "fake-small", name: "Fake Small", isDefault: true },
      { id: "fake-large", name: "Fake Large", efforts: ["low", "high"], defaultEffort: "low", fast: true },
    ];
  }

  async deleteSession(sessionId: string): Promise<void> {
    this.deleted.push(sessionId);
    this.context.delete(sessionId);
  }

  async complete(request: { model: string | null; instructions: string; input: string; signal: AbortSignal }): Promise<string> {
    this.completions.push({ model: request.model, instructions: request.instructions, input: request.input });
    const answer = this.completion(request.input);
    if (answer instanceof Error) throw answer;
    return answer;
  }

  async runTurn(request: TurnRequest): Promise<TurnOutcome> {
    this.requests.push(request);
    const delay = this.options.delayMs ?? 0;
    const sessionId = request.sessionId ?? `fake-${crypto.randomUUID()}`;
    if (!request.sessionId) request.emit({ type: "session", sessionId });

    const reaction = /fake react (\S+)\s*$/u.exec(request.input)?.[1];
    if (reaction && request.skishesTools) {
      const result = await request.skishesTools.call("react", { emoji: reaction });
      if (result.kind !== "success") request.emit({ type: "text", text: result.message });
      return { status: "completed" };
    }

    const [, mcpName, mcpArgs] = /(?:^|\n)fake mcp (\S+) (\{[^\n]*\})\s*$/u.exec(request.input) ?? [];
    const memory = /(?:^|\n)fake memory (\{[^\n]*\})\s*$/u.exec(request.input)?.[1];
    const direct = mcpName === "mcp_connect" || mcpName === "mcp_grant_tools" || mcpName?.startsWith("mcp_remote_")
      ? [mcpName!, mcpArgs!] as const
      : memory ? ["memory", memory] as const : null;
    if (direct && request.skishesTools) {
      const result = await request.skishesTools.call(direct[0], JSON.parse(direct[1]));
      request.emit({ type: "text", text: result.kind === "success" ? JSON.stringify(result.data) : result.message });
      return { status: "completed" };
    }

    // Questions show as a step while the turn waits for the person's answers.
    const questions = /(?:^|\n)fake ask_questions (\{[^\n]*\})\s*$/u.exec(request.input)?.[1];
    if (questions && request.skishesTools) {
      const step = { id: "ask-questions-1", kind: "tool" as const, title: "Waiting for your answers", startedAt: Date.now() };
      request.emit({ type: "activity", activity: { ...step, status: "running" } });
      const result = await request.skishesTools.call("ask_questions", JSON.parse(questions));
      const succeeded = result.kind === "success";
      request.emit({
        type: "activity",
        activity: { ...step, title: "Asked you questions", status: succeeded ? "done" : "failed", completedAt: Date.now() },
      });
      request.emit({ type: "text", text: succeeded ? JSON.stringify(result.data) : result.message });
      return { status: "completed" };
    }

    // Like the loop's tool calls, a message to another agent shows as a step while it runs.
    const delegate = /(?:^|\n)fake message_agent (\{[^\n]*\})\s*$/u.exec(request.input)?.[1];
    if (delegate && request.skishesTools) {
      const args = JSON.parse(delegate) as Record<string, unknown>;
      const step = {
        id: "message-agent-1",
        kind: "agent" as const,
        title: "Messaging another agent",
        ...(request.skishesTools.prepareActivity?.("message_agent", args) ?? {}),
        status: "running" as const,
        startedAt: Date.now(),
      };
      request.emit({ type: "activity", activity: step });
      const result = await request.skishesTools.call("message_agent", args);
      const finished = result.activity?.delegation;
      request.emit({
        type: "activity",
        activity: {
          ...step,
          ...(result.activity ?? {}),
          ...(finished ? { delegation: { ...step.delegation!, ...finished } } : {}),
          status: result.kind === "success" ? "done" : "failed",
          completedAt: Date.now(),
        },
      });
      const text =
        result.kind === "success"
          ? String(result.data.note ?? result.data.reply ?? "No reply.")
          : result.message;
      request.emit({ type: "text", text });
      return { status: "completed" };
    }

    const computerUrl = /fake computer (https?:\/\/\S+)\s*$/u.exec(request.input)?.[1];
    if (computerUrl && request.skishesTools) {
      if (!request.skishesTools.list().some((tool) => tool.name === "computer")) {
        request.emit({ type: "text", text: "This agent’s computer is unavailable." });
        return { status: "completed" };
      }
      const activity = { id: "computer-1", kind: "tool" as const, title: "Using the computer", startedAt: Date.now() };
      request.emit({ type: "activity", activity: { ...activity, status: "running" } });
      const opened = await request.skishesTools.call("computer", { action: "open", url: computerUrl });
      const result = opened.kind === "success" ? await request.skishesTools.call("computer", { action: "inspect" }) : opened;
      const succeeded = result.kind === "success";
      request.emit({ type: "activity", activity: { ...activity, status: succeeded ? "done" : "failed", completedAt: Date.now() } });
      request.emit({ type: "text", text: succeeded ? JSON.stringify(result.data) : result.message });
      return { status: "completed" };
    }

    if (this.options.commentary) {
      // Match the loop when text before a tool call moves into a step.
      request.emit({ type: "text", text: "Let me look." });
      request.emit({ type: "text.set", text: "" });
      request.emit({
        type: "activity",
        activity: { id: "note-1", kind: "note", title: "Let me look.", status: "done", startedAt: Date.now() },
      });
    }
    // Like the loop, the fake takes steering messages after its step and before it ends. Each one
    // starts a new answer that echoes it.
    let input = request.input;
    let answer = "";
    let words: string[] = [];
    for (let round = 1; ; round++) {
      const startedAt = Date.now();
      const query = input.slice(0, 60);
      const activity = {
        id: `search-${round}`,
        kind: "search" as const,
        title: `Searching: ${query}`,
        status: "running" as const,
        startedAt,
      };
      request.emit({ type: "activity", activity });
      if (await this.wait(delay, request.signal)) return { status: "interrupted" };
      request.emit({
        type: "activity",
        activity: { ...activity, title: `Searched: ${query}`, status: "done", completedAt: Date.now() },
      });

      if (this.options.fail) return { status: "failed", error: this.options.fail };
      const steered = request.takeSteering?.() ?? [];
      if (steered.length) {
        input = steered.map((message) => message.input).join("\n");
        continue;
      }

      // An agent whose answer goes to the person ends it with a note to the agent that asked.
      const note = request.instructions.includes("SKISHES_NOTE_TO_AGENT") ? "\n\nSKISHES_NOTE_TO_AGENT\nSent the person my answer." : "";
      answer = `You said: **${input}**${note}`;
      words = answer.split(/(?<= )/);
      for (const word of words) {
        if (await this.wait(delay, request.signal)) return { status: "interrupted" };
        request.emit({ type: "text", text: word });
      }
      const late = request.takeSteering?.() ?? [];
      if (late.length === 0) break;
      input = late.map((message) => message.input).join("\n");
    }
    // Like a real session, the context holds every earlier turn, one token per character here.
    const priorContext = this.context.get(sessionId) ?? 0;
    const contextTokens = priorContext + request.input.length + answer.length;
    this.context.set(sessionId, contextTokens);
    return {
      status: "completed",
      report: {
        resolvedModel: request.model ?? "fake-small",
        stopReason: "end_turn",
        usage: { inputTokens: request.input.length, outputTokens: words.length, totalTokens: request.input.length + words.length, contextTokens },
        lastModelRequest: {
          usage: {
            inputTokens: priorContext + request.input.length,
            cachedInputTokens: priorContext,
            cacheCreationTokens: request.input.length,
            outputTokens: answer.length,
            reasoningTokens: 0,
            totalTokens: contextTokens,
          },
          contextWindow: 2_048,
          bodyBytes: {
            instructions: Buffer.byteLength(JSON.stringify(request.instructions)),
            turnInput: Buffer.byteLength(JSON.stringify(request.input)),
            conversation: priorContext,
            tools: Buffer.byteLength(JSON.stringify(request.skishesTools?.list() ?? [])),
          },
        },
        providerMeta: { fake: true },
      },
    };
  }

  async close(): Promise<void> {}

  /** Waits, and returns true if the signal aborted. */
  private async wait(ms: number, signal: AbortSignal): Promise<boolean> {
    if (signal.aborted) return true;
    if (ms <= 0) return false;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        signal.removeEventListener("abort", onAbort);
        resolve(false);
      }, ms);
      const onAbort = () => {
        clearTimeout(timer);
        resolve(true);
      };
      signal.addEventListener("abort", onAbort, { once: true });
    });
  }
}
