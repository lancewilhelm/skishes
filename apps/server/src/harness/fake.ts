import type { HarnessInfo, ModelInfo } from "@skishes/protocol";
import { measureRequest } from "../context-composition.ts";
import { routeTools } from "./chatgpt/tool-router.ts";
import type { HarnessAdapter, TurnOutcome, TurnRequest } from "./types.ts";

/**
 * A harness that answers without a model. Tests use it, and `SKISHES_HARNESS=fake`
 * uses it for offline work on the web app. A message that ends with `fake react <emoji>`
 * gets only that reaction, or the react tool's error as text when Skishes refuses it. One that
 * ends with `fake message_agent {...}` calls message_agent with those arguments, one that
 * ends with `fake memory {...}` calls the memory tool with those arguments and shows the call
 * as a step, and one that ends with `fake suggest_group {...}` suggests that group and says
 * so, one that ends with `fake check_in {...}` plans that check-in, one that ends with
 * `fake start_thread {...}` starts that thread and links to it, and one that ends with
 * `fake ask_questions {...}` asks the person those questions and answers with the result.
 *
 * An agent whose instructions hold a fake script follows it instead, as a recorded model would.
 * The benchmark's fixtures use it. See `readFakeScript` for the format.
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
    private readonly options: {
      id?: string;
      delayMs?: number;
      /** Holds each turn at its first step until this settles, for a test that acts during an answer. */
      hold?: Promise<void>;
      fail?: string;
      commentary?: boolean;
    } = {},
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

    const scripted = readFakeScript(request.instructions, request.input);
    if (scripted) return this.runScript(request, scripted);

    const reaction = /fake react (\S+)\s*$/u.exec(request.input)?.[1];
    if (reaction && request.skishesTools) {
      const result = await request.skishesTools.call("react", { emoji: reaction });
      if (result.kind !== "success") request.emit({ type: "text", text: result.message });
      return { status: "completed" };
    }

    const [, mcpName, mcpArgs] = /(?:^|\n)fake mcp (\S+) (\{[^\n]*\})\s*$/u.exec(request.input) ?? [];
    const memory = /(?:^|\n)fake memory (\{[^\n]*\})\s*$/u.exec(request.input)?.[1];
    const direct = mcpName === "mcp_connect" || mcpName === "mcp_add_server" || mcpName === "mcp_grant_tools" || mcpName === "skill_manage" || mcpName === "request_host_access" || mcpName === "create_agent" || mcpName?.startsWith("mcp_remote_")
      ? [mcpName!, mcpArgs!] as const
      : memory ? ["memory", memory] as const : null;
    if (direct && request.skishesTools) {
      const args = JSON.parse(direct[1]);
      // A memory call shows as a step, as it does with a real model.
      const step = direct[0] === "memory"
        ? { id: "memory-1", kind: "note" as const, title: "Using memory", ...request.skishesTools.prepareActivity?.("memory", args), startedAt: Date.now() }
        : null;
      if (step) request.emit({ type: "activity", activity: { ...step, status: "running" } });
      const result = await request.skishesTools.call(direct[0], args);
      if (step) {
        request.emit({
          type: "activity",
          activity: { ...step, ...result.activity, status: result.kind === "success" ? "done" : "failed", completedAt: Date.now() },
        });
      }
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

    // A group that the agent starts works on its own, so the fake only says that it started.
    const groupArgs = /(?:^|\n)fake start_group (\{[^\n]*\})\s*$/u.exec(request.input)?.[1];
    if (groupArgs && request.skishesTools) {
      const step = { id: "start-group-1", kind: "agent" as const, title: "Starting a group chat", startedAt: Date.now() };
      request.emit({ type: "activity", activity: { ...step, status: "running" } });
      const result = await request.skishesTools.call("start_group", JSON.parse(groupArgs));
      const succeeded = result.kind === "success";
      request.emit({
        type: "activity",
        activity: { ...step, ...(result.activity ?? {}), status: succeeded ? "done" : "failed", completedAt: Date.now() },
      });
      request.emit({ type: "text", text: succeeded ? `The group "${String(result.data.name)}" is working on it.` : result.message });
      return { status: "completed" };
    }

    const threadArgs = /(?:^|\n)fake start_thread (\{[^\n]*\})\s*$/u.exec(request.input)?.[1];
    if (threadArgs && request.skishesTools) {
      const result = await request.skishesTools.call("start_thread", JSON.parse(threadArgs));
      request.emit({ type: "text", text: result.kind === "success" ? `The thread is ready: ${String(result.data.link)}` : result.message });
      return { status: "completed" };
    }

    const checkIn = /(?:^|\n)fake check_in (\{[^\n]*\})\s*$/u.exec(request.input)?.[1];
    if (checkIn && request.skishesTools) {
      const result = await request.skishesTools.call("check_in", JSON.parse(checkIn));
      request.emit({ type: "text", text: result.kind === "success" ? "Talk later." : result.message });
      return { status: "completed" };
    }

    const suggestion = /(?:^|\n)fake suggest_group (\{[^\n]*\})\s*$/u.exec(request.input)?.[1];
    if (suggestion && request.skishesTools) {
      const result = await request.skishesTools.call("suggest_group", JSON.parse(suggestion));
      request.emit({ type: "text", text: result.kind === "success" ? "Here is my own answer." : result.message });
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
    // A turn between two agents carries their conversation so far. The fake answers only the new message.
    if (input.startsWith("[Skishes: this is your ongoing conversation with")) {
      const header = [...input.matchAll(/\[(?:Message|FYI) from agent [^\n]*\]\n\n/g)].at(-1);
      if (header) input = input.slice(header.index + header[0].length);
    }
    // In a conversation that the person writes in too, it answers the person's message, or the
    // message that mentioned it.
    if (/^\[Skishes: this is the (?:group chat|conversation that you share)/u.test(input)) {
      const next = input.lastIndexOf("\n\n[The new message from ");
      const goal = /\[[^\n]*lead the work on the goal, which follows\.\]\n\n([\s\S]*)$/u.exec(input)?.[1] ?? /\n\n<goal>\n([\s\S]*)\n<\/goal>\n\n\[[^\n]*(?:lead the work|last turn)[^\n]*\]$/u.exec(input)?.[1];
      const asked = /<message [^\n]*>\n((?:(?!<message )[\s\S])*)\n<\/message>\n<\/conversation>/u.exec(input)?.[1];
      // The lead repeats the goal, which asks the agents that it mentions until the work's last turn.
      if (goal) input = goal;
      else if (next !== -1) input = input.slice(input.indexOf("]\n\n", next) + 3);
      else if (asked && /\n\n\[It is your turn to answer [^\n]*\]$/u.test(input)) input = asked;
      else input = input.slice(input.indexOf("]\n\n") + 3);
    }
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
      if (await this.held(request.signal)) return { status: "interrupted" };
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
      const note = request.instructions.includes("Skishes will post your message to the person")
        ? "\n\nSKISHES_NOTE_TO_AGENT\nSent the person my answer."
        : "";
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
    const submittedInput = fakeMessage(request.input);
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
          ...measureRequest({
            instructions: request.instructions,
            ...(request.instructionParts ? { instructionParts: request.instructionParts } : {}),
            tools: routeTools(request.skishesTools?.list() ?? []).offered,
            items: [...(priorContext > 0 ? [fakeMessage("x".repeat(priorContext))] : []), submittedInput],
            submittedInput,
            inputTokens: priorContext + request.input.length,
          }),
        },
        providerMeta: { fake: true },
      },
    };
  }

  /** Follows one entry of a fake script: each tool call shows as a step, and each `say` adds text. */
  private async runScript(request: TurnRequest, steps: readonly FakeScriptStep[]): Promise<TurnOutcome> {
    let text = "";
    let calls = 0;
    for (const [index, step] of steps.entries()) {
      if (request.signal.aborted) return { status: "interrupted" };
      if ("say" in step) {
        text += step.say;
        request.emit({ type: "text", text: step.say });
      } else if ("fail" in step) {
        return { status: "failed", error: step.fail };
      } else if ("wait" in step) {
        if (await this.wait(step.wait, request.signal)) return { status: "interrupted" };
      } else if (request.skishesTools) {
        calls++;
        const activity = { id: `script-${index}`, kind: "tool" as const, title: step.tool, startedAt: Date.now() };
        request.emit({ type: "activity", activity: { ...activity, status: "running" } });
        let failed: boolean;
        try {
          failed = (await request.skishesTools.call(step.tool, step.args ?? {})).kind !== "success";
        } catch {
          failed = true;
        }
        request.emit({ type: "activity", activity: { ...activity, status: failed ? "failed" : "done", completedAt: Date.now() } });
      }
    }
    if (request.signal.aborted) return { status: "interrupted" };
    // Stand-in usage, one token per character, so that the benchmark can sum it across agents.
    const inputTokens = request.instructions.length + request.input.length;
    return {
      status: "completed",
      report: {
        resolvedModel: request.model ?? "fake-small",
        stopReason: "end_turn",
        turns: calls + 1,
        usage: { inputTokens, outputTokens: text.length, totalTokens: inputTokens + text.length },
        providerMeta: { fake: true, scripted: true },
      },
    };
  }

  async close(): Promise<void> {}

  /** Waits, and returns true if the signal aborted. */
  /** Waits for `hold`. Returns whether the turn was interrupted first. */
  private async held(signal: AbortSignal): Promise<boolean> {
    if (!this.options.hold || signal.aborted) return signal.aborted;
    await new Promise<void>((resolve) => {
      signal.addEventListener("abort", () => resolve(), { once: true });
      void this.options.hold!.then(resolve);
    });
    return signal.aborted;
  }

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

/** One step of a fake script: call a Skishes tool, add text to the answer, wait, or fail the turn. */
export type FakeScriptStep =
  | { tool: string; args?: Record<string, unknown> }
  | { say: string }
  | { wait: number }
  | { fail: string };

/** One entry of a fake script. The first entry whose `when` matches the turn's input runs. */
export interface FakeScriptEntry {
  /** A case-insensitive regular expression for the input. Leave it out to match every turn. */
  when?: string;
  steps: FakeScriptStep[];
}

const SCRIPT_START = "<<<skishes-fake-script";
const SCRIPT_END = "skishes-fake-script>>>";

/** Wraps a fake script so that an agent's instructions can carry it. */
export function fakeScriptBlock(entries: readonly FakeScriptEntry[]): string {
  return `${SCRIPT_START}\n${JSON.stringify(entries)}\n${SCRIPT_END}`;
}

/**
 * The steps that a fake script in the instructions gives for this input, or null when the
 * instructions hold no script or no entry matches. The script is JSON between
 * `<<<skishes-fake-script` and `skishes-fake-script>>>`, as `fakeScriptBlock` writes it.
 */
export function readFakeScript(instructions: string, input: string): FakeScriptStep[] | null {
  const start = instructions.indexOf(SCRIPT_START);
  if (start < 0) return null;
  const end = instructions.indexOf(SCRIPT_END, start);
  if (end < 0) return null;
  const entries = JSON.parse(instructions.slice(start + SCRIPT_START.length, end)) as FakeScriptEntry[];
  return entries.find((entry) => entry.when === undefined || new RegExp(entry.when, "i").test(input))?.steps ?? null;
}

function fakeMessage(text: string) {
  return { type: "message", role: "user", content: [{ type: "input_text", text }] };
}
