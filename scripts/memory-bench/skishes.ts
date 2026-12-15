// Runs Skishes in this process on a throwaway data folder, for the memory benchmarks.
//
// The host uses the verification ChatGPT sign-in or the machine's Claude Subscription.
// Every turn goes through Skishes' real chat service, instructions, memory snapshot, and tools.

import { existsSync, mkdirSync, symlinkSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { SKISHES_TOOL_CATALOG, type Message, type SkishesToolId } from "../../packages/protocol/src/index.ts";
import { createApp, type App } from "../../apps/server/src/app.ts";
import { resolvePaths } from "../../apps/server/src/config.ts";
import { ChatGptLoopAdapter } from "../../apps/server/src/harness/chatgpt/adapter.ts";
import { ChatGptAuth } from "../../apps/server/src/harness/chatgpt/auth.ts";
import { ClaudeSubscription } from "../../apps/server/src/harness/chatgpt/claude-subscription.ts";

export type BenchProvider = "chatgpt" | "claude-subscription";

/** The instructions of the agent that verify-skishes and older hosts seed. */
const AGENT_INSTRUCTIONS = "# Skish\n\nYou are Skish, a personal assistant for a household.\n";

export interface Bench {
  app: App;
  provider: BenchProvider;
  /** Sends one request with no tools, for grading. */
  complete(instructions: string, input: string): Promise<string>;
  stop(): Promise<void>;
}

export function verificationAuthDir(): string {
  return process.env.SKISHES_VERIFY_REAL_HOME
    ? join(process.env.SKISHES_VERIFY_REAL_HOME, "auth")
    : join(homedir(), ".skishes-verify", "auth");
}

/**
 * Starts Skishes in a new folder. The grader uses the verification ChatGPT sign-in, or Claude
 * Subscription when `judgeProvider` says so.
 */
export async function startBench(
  home: string,
  judgeModel: string,
  provider: BenchProvider,
  log: (line: string) => void = console.error,
  judgeProvider: BenchProvider = "chatgpt",
): Promise<Bench> {
  const auth = verificationAuthDir();
  if (!existsSync(join(auth, "chatgpt.json"))) {
    throw new Error(`No ChatGPT sign-in in ${auth}. Run .claude/skills/verify-skishes/scripts/skishes-verify.sh login chatgpt first.`);
  }
  if (provider === "claude-subscription" || judgeProvider === "claude-subscription") {
    const status = await new ClaudeSubscription().status();
    if (!status.ready) throw new Error(status.detail ?? "Claude Subscription is unavailable.");
  }
  mkdirSync(home, { recursive: true, mode: 0o700 });
  symlinkSync(auth, join(home, "auth"));
  const paths = resolvePaths({ SKISHES_HOME: home });
  const app = createApp({ paths, hostname: "127.0.0.1", port: 0 });
  const judge = judgeProvider === "claude-subscription"
    ? new ChatGptLoopAdapter({ history: app.store, subscription: new ClaudeSubscription() })
    : new ChatGptLoopAdapter({ history: app.store, auth: new ChatGptAuth({ file: paths.chatgptAuth }) });
  return {
    app,
    provider,
    complete: (instructions, input) =>
      retryJudge(() => judge.complete({ model: judgeModel, instructions, input, signal: AbortSignal.timeout(180_000) }), log),
    stop: () => app.stop(),
  };
}

/** Lists the models for the selected provider. */
export async function listModels(bench: Bench): Promise<string[]> {
  if (bench.provider === "claude-subscription") return new ClaudeSubscription().listModels.map((model) => model.id);
  const judge = new ChatGptLoopAdapter({
    history: bench.app.store,
    auth: new ChatGptAuth({ file: join(verificationAuthDir(), "chatgpt.json") }),
  });
  return (await judge.listModels()).map((model) => model.id);
}

/** Every Skishes tool off except the ones named, so that other tools do not change the result. */
function onlyTools(enabled: SkishesToolId[]): Partial<Record<SkishesToolId, boolean>> {
  return Object.fromEntries(SKISHES_TOOL_CATALOG.map((tool) => [tool.id, enabled.includes(tool.id)]));
}

/**
 * The person that each benchmark agent belongs to. Every agent gets a person of its own, because
 * all of a person's agents share one About you block, and the benchmarks run questions side by side.
 */
const people = new Map<string, string>();

/** The person that a benchmark agent belongs to. */
export function personOf(agentId: string): string {
  const personId = people.get(agentId);
  if (!personId) throw new Error(`The agent ${agentId} was not made by createAgent.`);
  return personId;
}

export function createAgent(
  bench: Bench,
  input: {
    name: string;
    model: string;
    effort: string | null;
    tools: SkishesToolId[];
    /** Added to the agent's AGENTS.md. */
    extraInstructions?: string;
    /** Person messages between memory reminders. Skishes' default is 10. */
    nudgeInterval?: number;
    /** Character limits of the memory blocks. Skishes' defaults are 4,000 and 2,200. */
    profileLimit?: number;
    notesLimit?: number;
  },
): string {
  const personId = `bench-${crypto.randomUUID().slice(0, 8)}`;
  bench.app.store.createPerson({ id: personId, username: personId, name: input.name, role: "member" });
  if (input.profileLimit !== undefined) bench.app.memory.updateSettings({ profileLimit: input.profileLimit }, personId);
  const agentId = bench.app.agents.create({
    name: input.name,
    harness: bench.provider,
    model: input.model,
    effort: input.effort,
    fast: false,
    instructions: input.extraInstructions ? `${AGENT_INSTRUCTIONS}\n${input.extraInstructions.trim()}\n` : AGENT_INSTRUCTIONS,
    network: false,
    tools: onlyTools(input.tools),
    memory: {
      ...(input.nudgeInterval !== undefined ? { nudgeInterval: input.nudgeInterval } : {}),
      ...(input.notesLimit !== undefined ? { notesLimit: input.notesLimit } : {}),
    },
  }, personId).id;
  people.set(agentId, personId);
  return agentId;
}

export interface TurnResult {
  threadId: string;
  status: Message["status"];
  text: string;
  error?: string;
  /** The finished steps, such as "Searched past conversations: wedding". */
  steps: string[];
  /** Steps whose tool call failed, such as a memory save over the block's limit. */
  failedSteps: string[];
  inputTokens: number;
  outputTokens: number;
  /** Tokens in the model's context at the end of the turn, when the loop reports it. */
  contextTokens?: number;
  durationMs: number;
}

/** Sends a message in a thread through Skishes' chat service and waits for the answer. */
export async function sendAndWait(
  bench: Bench,
  threadId: string,
  text: string,
  timeoutMs = 600_000,
  options: { voiceCallId?: string } = {},
): Promise<TurnResult> {
  const started = Date.now();
  const personId = bench.app.store.getThread(threadId)?.personId;
  const { assistantMessage } = bench.app.chat.send(threadId, text, [], { personId, ...(options.voiceCallId ? { voiceCallId: options.voiceCallId } : {}) });
  let message: Message | null = assistantMessage;
  while (message?.status === "streaming") {
    if (Date.now() - started > timeoutMs) {
      bench.app.chat.interrupt(threadId);
      throw new Error(`The turn in thread ${threadId} took longer than ${timeoutMs / 1000} seconds.`);
    }
    await Bun.sleep(400);
    message = bench.app.store.getMessage(assistantMessage.id);
  }
  // The service saves the thread's state just after the message, so let it finish.
  while (bench.app.store.getThread(threadId)?.status === "running") await Bun.sleep(100);
  if (!message) throw new Error(`The answer in thread ${threadId} disappeared.`);
  const usage = message.stats?.usage;
  return {
    threadId,
    status: message.status,
    text: message.text,
    ...(message.error ? { error: message.error } : {}),
    steps: message.activities.map((activity) => activity.title),
    failedSteps: message.activities.filter((activity) => activity.status === "failed").map((activity) => activity.title),
    inputTokens: usage?.inputTokens ?? 0,
    outputTokens: usage?.outputTokens ?? 0,
    ...(usage?.contextTokens !== undefined ? { contextTokens: usage.contextTokens } : {}),
    durationMs: Date.now() - started,
  };
}

/** Claude's usage-window limit needs a later run. ChatGPT burst limits get retried. */
export function retryRateLimit(bench: Bench, turn: TurnResult): boolean {
  const limited = turn.status === "failed" && /usage limit|rate limit|429/i.test(turn.error ?? "");
  if (limited && bench.provider === "claude-subscription") {
    throw new Error(turn.error ?? "Claude Subscription reached its usage limit.");
  }
  return limited;
}

/** How long to wait before retry `attempt` (0-based) after a rate limit: 1, 2, 4, 8, then 10 minutes. */
export function backoffMs(attempt: number): number {
  return Math.min(600_000, 60_000 * 2 ** attempt);
}

/**
 * Starts a new chat thread with an agent and sends its first message. A turn that ChatGPT
 * rate-limits is deleted with its thread, so that search never finds it, and sent again.
 */
export async function newThreadTurn(
  bench: Bench,
  agentId: string,
  text: string,
  log: (line: string) => void = console.error,
): Promise<TurnResult> {
  for (let attempt = 0; ; attempt++) {
    const thread = bench.app.chat.createThread(agentId, {}, personOf(agentId));
    const turn = await sendAndWait(bench, thread.id, text);
    if (!retryRateLimit(bench, turn) || attempt >= 6) return turn;
    await bench.app.chat.deleteThread(thread.id, personOf(agentId));
    log(`  rate limited; waiting ${backoffMs(attempt) / 1000}s before trying again`);
    await Bun.sleep(backoffMs(attempt));
  }
}

/** Asks the grader a yes-or-no question. Like LongMemEval, any "yes" in the reply counts. */
export async function judgeYes(bench: Bench, prompt: string): Promise<{ label: boolean; raw: string }> {
  const raw = await bench.complete("You grade answers. Reply with yes or no only.", prompt);
  return { label: raw.toLowerCase().includes("yes"), raw };
}

/** Asks the grader whether an answer to a person's question satisfies a rubric. */
export function judgeRubric(bench: Bench, question: string, rubric: string, answer: string): Promise<{ label: boolean; raw: string }> {
  return judgeYes(
    bench,
    `I will give you a question that a person asked their personal assistant, a rubric, and the assistant's response. Answer yes if the response satisfies the rubric. Otherwise, answer no.\n\nQuestion: ${question}\n\nRubric: ${rubric}\n\nResponse: ${answer}\n\nDoes the response satisfy the rubric? Answer yes or no only.`,
  );
}

async function retryJudge(complete: () => Promise<string>, log: (line: string) => void): Promise<string> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await complete();
    } catch (error) {
      if (attempt >= 6) throw error;
      const limited = /usage limit|rate limit|429/i.test(String(error));
      const wait = limited ? backoffMs(attempt) : 2_000 * 2 ** attempt;
      log(`  judge ${limited ? "rate limited" : "request failed"}; waiting ${wait / 1000}s before trying again`);
      await Bun.sleep(wait);
    }
  }
}

/** Runs `fn` over `items` with at most `limit` running at once. */
export async function pool<T, R>(items: T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const index = next++;
        results[index] = await fn(items[index]!, index);
      }
    }),
  );
  return results;
}

export function pct(n: number, d: number): string {
  return d === 0 ? "–" : `${((100 * n) / d).toFixed(1)}%`;
}

/** A stable 32-bit hash, for orders that look random but repeat from run to run. */
export function hash(text: string): number {
  return Number(BigInt.asUintN(32, Bun.hash.xxHash64(text)));
}
