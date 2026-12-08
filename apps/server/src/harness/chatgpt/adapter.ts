import { dirname, join } from "node:path";
import type { Activity, HarnessInfo, LoginStart, ModelInfo, TokenUsage } from "@staf/protocol";
import { AgentShell, type ShellPaths } from "../../agent-shell.ts";
import type { CommandAccess } from "../../command-proxy.ts";
import { VERSION } from "../../config.ts";
import { resolveScriptRunner, type ScriptRunner } from "../../script-runner.ts";
import { AnswerText, describeError, showsAsStep } from "../activities.ts";
import type { HarnessAdapter, HarnessEvent, TurnOutcome, TurnRequest, TurnUsageReport } from "../types.ts";
import type { StoredModelProvider } from "../../model-provider-settings.ts";
import type { ApiModelProvider, AvailableModel } from "./api-provider.ts";
import type { ChatGptAuth, Credentials } from "./auth.ts";
import type { ClaudeSubscription } from "./claude-subscription.ts";
import { EXA_TOOLS, isExaTool, type ExaWeb } from "./exa.ts";
import { imageReference, inputWithImages } from "./images.ts";
import type { FunctionCall, LoopItem as Item, ModelCallbacks, ModelCodec, ModelRequest, ModelRound } from "./model-codec.ts";
import { describeCall, parseArguments, runTool, TOOLS, type ToolContext, type ToolResult } from "./tools.ts";

// Staf's own agent loop on ChatGPT. It follows Hermes Agent's Codex backend: the Responses
// API at ChatGPT's Codex endpoint, with `store: false`, so Staf keeps the whole history.
const BASE_URL = "https://chatgpt.com/backend-api/codex";
/** The models endpoint hides models that need a newer Codex than `client_version`. */
const MODELS_CLIENT_VERSION = "99.0.0";
const MODELS_TTL_MS = 10 * 60_000;
const MODELS_TIMEOUT_MS = 10_000;
/** ChatGPT's service tier for fast mode. */
const FAST_TIER = "priority";
/** A turn stops after this many requests, in case the model keeps calling tools. */
const MAX_ROUNDS = 60;
const MAX_CONTINUATIONS = 3;
const MAX_PARALLEL_READS = 4;

/** Where the loop keeps each session's items. Staf's database implements it. */
export interface LoopHistory {
  loopItems(sessionId: string): unknown[];
  appendLoopItems(sessionId: string, items: unknown[], options?: { replace?: boolean }): void;
  deleteLoopItems(sessionId: string): void;
}

type LoopOptions = {
  history: LoopHistory;
  web?: ExaWeb;
  fetch?: typeof fetch;
  /** Called when a sign-in finishes, so the app can show the new status. */
  onStatusChange?: () => void;
  /** The sandbox for the agent's commands. By default, the one that scheduled scripts use. */
  sandbox?: ScriptRunner;
  commandAccess?: (personId: string) => CommandAccess | undefined;
  /** Maximum requests in a single turn. Defaults to 60. */
  maxRounds?: number;
} & (
  | { auth: ChatGptAuth; provider?: never; subscription?: never }
  | { provider: ApiModelProvider; auth?: never; subscription?: never }
  | { subscription: ClaudeSubscription; auth?: never; provider?: never }
);

/** The model that a request goes to, as `target()` resolves it. */
interface Target {
  model: string;
  modelInfo: CatalogModel | undefined;
  apiModel: AvailableModel | undefined;
  configuration: StoredModelProvider | undefined;
  codec: ModelCodec | null | undefined;
  contextWindow?: number;
}

interface CatalogModel {
  slug: string;
  display_name?: string;
  visibility?: string;
  priority?: number;
  supports_parallel_tool_calls?: boolean;
  input_modalities?: string[];
  context_window?: number;
  auto_compact_token_limit?: number | null;
  default_reasoning_level?: string;
  supported_reasoning_levels?: Array<{ effort: string }>;
  service_tiers?: Array<{ id: string; description?: string }>;
}

export class ChatGptLoopAdapter implements HarnessAdapter {
  readonly id: string;
  readonly label: string;
  readonly startLogin?: () => Promise<LoginStart>;

  private models: { list: ModelInfo[]; catalog: CatalogModel[]; at: number } | null = null;
  private runner: ScriptRunner | null = null;
  private readonly fetch: typeof fetch;
  private readonly maxRounds: number;

  constructor(private readonly options: LoopOptions) {
    this.fetch = options.fetch ?? fetch;
    this.maxRounds =
      typeof options.maxRounds === "number" && Number.isFinite(options.maxRounds)
        ? Math.max(1, Math.floor(options.maxRounds))
        : MAX_ROUNDS;
    const provider = options.provider ?? options.subscription;
    this.id = provider?.id ?? "chatgpt";
    this.label = provider?.label ?? "ChatGPT";
    const auth = options.auth;
    if (auth) this.startLogin = async () => {
      const { url, code, done } = await auth.startLogin();
      done.then(() => options.onStatusChange?.(), () => {});
      return { url, code };
    };
  }

  async status(): Promise<HarnessInfo> {
    const auth = this.options.auth;
    if (this.options.subscription) return this.options.subscription.status();
    if (!auth) return this.options.provider.status();
    const base: HarnessInfo = {
      id: this.id,
      label: this.label,
      program: "Staf's own agent loop",
      signIn: "staf",
      note: "Uses your ChatGPT plan.",
      ready: true,
    };
    if (!auth.signedIn()) {
      return { ...base, ready: false, signedIn: false, detail: "Not signed in. Sign in under Settings → Providers, or run `staf login chatgpt`." };
    }
    const account = auth.account();
    return { ...base, signedIn: true, ...(account ? { account } : {}) };
  }

  async listModels(signal?: AbortSignal): Promise<ModelInfo[]> {
    const subscription = this.options.subscription;
    if (subscription) {
      const status = await subscription.status();
      if (!status.ready) throw new Error(status.detail);
      return subscription.listModels;
    }
    const provider = this.options.provider;
    if (provider) return (await provider.models(provider.configuration(), signal)).map(({ info }) => info);
    if (this.models && Date.now() - this.models.at < MODELS_TTL_MS) return this.models.list;
    const timeout = AbortSignal.timeout(MODELS_TIMEOUT_MS);
    const res = await this.call("GET", `/models?client_version=${MODELS_CLIENT_VERSION}`, {
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (!res.ok) throw new Error(`ChatGPT answered HTTP ${res.status} for the list of models.`);
    const { models } = (await res.json()) as { models: CatalogModel[] };
    const visible = models.filter((model) => model.visibility === "list").sort((a, b) => (a.priority ?? 99) - (b.priority ?? 99));
    const list = visible.map((model, index) => toModelInfo(model, index === 0));
    this.models = { list, catalog: models, at: Date.now() };
    return list;
  }

  hasSession(sessionId: string): boolean {
    return this.options.history.loopItems(sessionId).length > 0;
  }

  async deleteSession(sessionId: string): Promise<void> {
    this.options.history.deleteLoopItems(sessionId);
  }

  async close(): Promise<void> {}

  async runTurn(request: TurnRequest): Promise<TurnOutcome> {
    let saved = request.sessionId ? this.options.history.loopItems(request.sessionId) : [];
    let replaceHistory = false;
    // A session with no saved items is gone, so start over with the conversation as text.
    const resumed = saved.length > 0;
    const sessionId = resumed ? request.sessionId! : crypto.randomUUID();
    if (!resumed) request.emit({ type: "session", sessionId });
    const lost = request.sessionId !== null && !resumed;
    const text = lost ? (request.inputWithHistory ?? request.input) : request.input;
    // This turn's items: the question, then each response and each tool result.
    const turn: Item[] = [{
      type: "message",
      role: "user",
      content: [{ type: "input_text", text }, ...(request.images?.ids.map(imageReference) ?? [])],
    }];
    let report: TurnUsageReport = lost ? { sessionAction: "recovered" } : {};
    let shell: AgentShell | undefined;
    try {
      const access = request.personId ? this.options.commandAccess?.(request.personId) : undefined;
      shell = new AgentShell(this.sandbox(), {
        workspace: request.cwd,
        home: join(dirname(request.cwd), "home"),
        writable: request.access.writableFolders,
        network: request.access.network,
      }, access);
      const target = await this.target(request.model, request.signal);
      const { modelInfo, apiModel } = target;
      const allowTools = apiModel?.tools ?? (this.options.provider?.id === "local" ? target.configuration?.tools === true : true);
      const images = apiModel?.images === false || modelInfo?.input_modalities?.includes("image") === false ? undefined : request.images;
      let contextTokens: number | undefined;
      const folders = shell.paths();
      const tools: ToolContext = {
        shell,
        roots: [folders.workspace, folders.home, ...folders.writable],
        home: folders.home,
        signal: request.signal,
      };
      const answer = new AnswerText(request.emit);
      const maxRounds = this.maxRounds;
      let continuations = 0;
      let continuingText = false;
      for (let round = 1; ; round++) {
        request.signal.throwIfAborted();
        if (round > maxRounds) throw new Error(`Staf stopped the turn after ${maxRounds} rounds.`);
        const stafTools = request.stafTools?.list() ?? [];
        const modelRequest: ModelRequest = {
          model: target.model,
          instructions: [
            request.instructions,
            environment(folders, access?.fullAccess === true && folders.network),
            ...(this.options.web ? [
              "Use web_search and web_fetch for public sources, and cite the pages you used. Keep private data and local addresses out of queries and URLs.",
            ] : []),
          ].join("\n\n"),
          input: await inputWithImages([...saved, ...turn], images),
          tools: [
            ...TOOLS,
            ...(this.options.web ? EXA_TOOLS : []),
            ...stafTools.map(({ name, description, inputSchema }) => ({
              type: "function",
              name,
              description,
              parameters: inputSchema,
              strict: false,
            })),
          ],
          allowTools,
          ...(target.apiModel?.maxOutputTokens ? { maxOutputTokens: target.apiModel.maxOutputTokens } : {}),
        };
        const callbacks: ModelCallbacks = {
          text: (delta) => answer.append(delta),
          toolStarted: (name) => answer.toolStarted(name),
          item: (item) => turn.push(item),
        };
        const response = await this.send(target, modelRequest, {
          sessionId,
          effort: request.effort,
          fast: request.fast,
          signal: request.signal,
          callbacks,
          stream: { emit: request.emit, answer, turn, continuingText },
        });
        continuingText = false;
        report = { ...report, resolvedModel: response.resolvedModel, ...addUsage(report.usage, response.usage) };
        if (response.usage?.inputTokens !== undefined) contextTokens = response.usage.inputTokens + (response.usage.outputTokens ?? 0);
        if (response.calls.length > 0) {
          continuations = 0;
          if (!allowTools) throw new Error(`${this.label} returned tool calls for a model that has tools disabled.`);
          const parallelReads = new Set([
            "read_file",
            "search_files",
            ...(this.options.web ? EXA_TOOLS.map((tool) => tool.name) : []),
            ...stafTools.filter((tool) => tool.annotations?.readOnlyHint).map((tool) => tool.name),
          ]);
          await runCalls({ calls: response.calls, turn, parallelReads, tools, request, web: this.options.web });
        }
        const checkpoint = compactionIndex(turn);
        if (checkpoint >= 0) {
          turn.splice(0, checkpoint);
          saved = [];
          replaceHistory = true;
        }
        if (response.calls.length > 0) {
          const warning = roundLimitWarning(round, maxRounds);
          if (warning) turn.push(userTextItem(warning));
          continue;
        }
        if (response.truncated) {
          if (continuations >= MAX_CONTINUATIONS) {
            throw new Error("The model repeatedly reached its output limit before finishing the response.");
          }
          continuations++;
          continuingText = response.truncated === "text";
          const prompt =
            response.truncated === "tool_call"
              ? "[Staf: your previous response reached the output length limit before finishing its tool call, so nothing was run. Retry using smaller writes or patches.]"
              : "[Staf: your previous response reached the output length limit. Continue directly from where you stopped without repeating earlier text.]";
          const warning = roundLimitWarning(round, maxRounds);
          turn.push(userTextItem(warning ? `${prompt}\n${warning}` : prompt));
          continue;
        }
        // The last request shows how full the model's context is, which decides when Staf compacts.
        if (report.usage && contextTokens !== undefined) {
          report.usage = { ...report.usage, contextTokens, ...(target.contextWindow ? { contextWindow: target.contextWindow } : {}) };
        }
        return { status: "completed", report };
      }
    } catch (error) {
      if (request.signal.aborted) return { status: "interrupted", report };
      return { status: "failed", error: error instanceof Error ? error.message : String(error), report };
    } finally {
      shell?.close();
      // Save the turn even after a failure, so the next turn still has it.
      this.options.history.appendLoopItems(sessionId, answerEveryCall(turn), { replace: replaceHistory });
    }
  }

  /**
   * Sends one request with no tools and returns the answer's text. Staf uses it for its own
   * work, such as summarizing a feed before it compacts. Nothing is saved to a session.
   */
  async complete(input: { model: string | null; instructions: string; input: string; signal: AbortSignal }): Promise<string> {
    const target = await this.target(input.model, input.signal);
    const answer = new AnswerText(() => {});
    const turn: Item[] = [];
    const round = await this.send(target, {
      model: target.model,
      instructions: input.instructions,
      input: [{ type: "message", role: "user", content: [{ type: "input_text", text: input.input }] }],
      tools: [],
      allowTools: false,
      ...(target.apiModel?.maxOutputTokens ? { maxOutputTokens: target.apiModel.maxOutputTokens } : {}),
    }, {
      sessionId: crypto.randomUUID(),
      effort: null,
      fast: false,
      signal: input.signal,
      callbacks: { text: (delta) => answer.append(delta), toolStarted: () => {}, item: () => {} },
      stream: { emit: () => {}, answer, turn, continuingText: false },
    });
    if (round.truncated) throw new Error("The model reached its output limit before finishing the response.");
    return answer.text.trim();
  }

  /** The model that a request uses, and what Staf knows about it from the provider. */
  private async target(requested: string | null, signal: AbortSignal): Promise<Target> {
    const api = this.options.provider;
    const subscription = this.options.subscription;
    const configuration = api?.configuration();
    const apiModels = api && configuration ? await api.models(configuration, signal) : undefined;
    const models = apiModels?.map(({ info }) => info) ?? await this.listModels(signal).catch((error: unknown) => {
      if (subscription || !requested || signal.aborted) throw error;
      return [];
    });
    const model = requested ?? models.find((entry) => entry.isDefault)?.id ?? models[0]?.id;
    if (!model) throw new Error(`${this.label} offered no models.`);
    const modelInfo = this.models?.catalog.find((entry) => entry.slug === model);
    const apiModel = apiModels?.find(({ info }) => info.id === model);
    const contextWindow = modelInfo?.context_window ?? apiModel?.contextWindow;
    return { model, modelInfo, apiModel, configuration, codec: await api?.codec(), ...(contextWindow ? { contextWindow } : {}) };
  }

  /** Sends one request to the model and reads its answer. Throws when the provider refuses it. */
  private async send(target: Target, modelRequest: ModelRequest, options: {
    sessionId: string;
    effort: string | null;
    fast: boolean;
    signal: AbortSignal;
    callbacks: ModelCallbacks;
    stream: { emit: (event: HarnessEvent) => void; answer: AnswerText; turn: Item[]; continuingText: boolean };
  }): Promise<ModelRound> {
    const { signal, callbacks } = options;
    const subscription = this.options.subscription;
    if (subscription) return subscription.respond(modelRequest, signal, callbacks);
    const api = this.options.provider;
    const { codec, configuration, modelInfo } = target;
    const compactThreshold = compactionThreshold(modelInfo);
    const fast = options.fast && modelInfo?.service_tiers?.some((tier) => tier.id === FAST_TIER);
    const { allowTools: _allowTools, maxOutputTokens: _maxOutputTokens, ...responsesRequest } = modelRequest;
    const body = codec ? codec.encode(modelRequest) : {
      ...responsesRequest,
      ...(modelRequest.tools.length ? {
        tool_choice: "auto",
        parallel_tool_calls: modelInfo?.supports_parallel_tool_calls !== false,
      } : {}),
      ...(compactThreshold ? { context_management: [{ type: "compaction", compact_threshold: compactThreshold }] } : {}),
      store: false,
      stream: true,
      include: ["reasoning.encrypted_content"],
      prompt_cache_key: options.sessionId,
      ...(!api ? { reasoning: { ...(options.effort ? { effort: options.effort } : {}), summary: "auto" } } : {}),
      ...(fast ? { service_tier: FAST_TIER } : {}),
    };
    const res = api && configuration
      ? await api.respond(configuration, signal, body)
      : await this.call("POST", "/responses", { body, sessionId: options.sessionId, signal });
    if (!res.ok) throw new Error(api ? `${this.label} returned HTTP ${res.status}.` : await describeFailure(res));
    const { emit, answer, turn, continuingText } = options.stream;
    return codec ? codec.read(res, callbacks) : streamResponse(res, emit, answer, turn, continuingText, api?.label);
  }

  private sandbox(): ScriptRunner {
    this.runner ??= this.options.sandbox ?? resolveScriptRunner();
    return this.runner;
  }

  /** Sends one request, with a fresh token once when ChatGPT says the token is stale. */
  private async call(
    method: "GET" | "POST",
    path: string,
    options: { body?: unknown; sessionId?: string; signal?: AbortSignal } = {},
  ): Promise<Response> {
    const send = (credentials: Credentials) =>
      this.fetch(`${BASE_URL}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${credentials.accessToken}`,
          // OpenAI asks other harnesses to name themselves instead of posing as Codex.
          originator: "staf",
          "user-agent": `Staf/${VERSION}`,
          ...(credentials.accountId ? { "ChatGPT-Account-ID": credentials.accountId } : {}),
          ...(credentials.residency ? { "x-openai-internal-codex-residency": credentials.residency } : {}),
          ...(options.sessionId ? { session_id: options.sessionId } : {}),
          ...(options.body ? { "content-type": "application/json", accept: "text/event-stream" } : {}),
        },
        ...(options.body ? { body: JSON.stringify(options.body) } : {}),
        ...(options.signal ? { signal: options.signal } : {}),
      });
    const auth = this.options.auth;
    if (!auth) throw new Error("ChatGPT sign-in is unavailable.");
    const res = await send(await auth.credentials());
    if (res.status !== 401) return res;
    return send(await auth.refresh());
  }
}

/** Leave headroom for new tool results and the next reply. */
function compactionThreshold(model: CatalogModel | undefined): number | undefined {
  const window = model?.context_window;
  const providerLimit = model?.auto_compact_token_limit;
  const headroom = window && window > 0 ? Math.floor(window * 0.8) : undefined;
  if (providerLimit && providerLimit > 0) return Math.min(headroom ?? providerLimit, providerLimit);
  return headroom;
}

function isCompaction(item: Item): boolean {
  return item.type === "compaction" && typeof item.encrypted_content === "string" && item.encrypted_content.length > 0;
}

/** A checkpoint is reusable only if every tool output after it still has its call. */
function compactionIndex(items: Item[]): number {
  const unmatchedOutputs = new Set<unknown>();
  for (let index = items.length - 1; index >= 0; index--) {
    const item = items[index]!;
    if (item.type === "function_call_output") unmatchedOutputs.add(item.call_id);
    if (item.type === "function_call") unmatchedOutputs.delete(item.call_id);
    if (unmatchedOutputs.size === 0 && isCompaction(item)) return index;
  }
  return -1;
}

async function runCalls(input: {
  calls: FunctionCall[];
  turn: Item[];
  parallelReads: ReadonlySet<string>;
  tools: ToolContext;
  request: TurnRequest;
  web: ExaWeb | undefined;
}): Promise<void> {
  const { calls, turn, parallelReads, tools, request, web } = input;
  for (let index = 0; index < calls.length; ) {
    request.signal.throwIfAborted();
    let end = index + 1;
    // A write, command, or interactive request must finish before the next call starts,
    // except consecutive message_agent calls targeting distinct agents which run in parallel.
    if (parallelReads.has(calls[index]!.name)) {
      while (end < calls.length && end - index < MAX_PARALLEL_READS && parallelReads.has(calls[end]!.name)) end++;
    } else if (calls[index]!.name === "message_agent") {
      const seenTargets = new Set<string>();
      const firstTarget = agentTargetOf(calls[index]!);
      if (firstTarget) {
        seenTargets.add(firstTarget);
        while (end < calls.length && end - index < MAX_PARALLEL_READS && calls[end]!.name === "message_agent") {
          const nextTarget = agentTargetOf(calls[end]!);
          if (!nextTarget || seenTargets.has(nextTarget)) break;
          seenTargets.add(nextTarget);
          end++;
        }
      }
    }
    const outputs = await Promise.all(calls.slice(index, end).map(async (call) => ({
      type: "function_call_output",
      call_id: call.call_id,
      output: await runCall(call, tools, request, web),
    })));
    turn.push(...outputs);
    index = end;
  }
}

/**
 * Reads the event stream of one response. It shows the answer and the steps as they arrive,
 * adds each output item to `turn`, and returns the tool calls that the model made.
 */
async function streamResponse(
  res: Response,
  emit: (event: HarnessEvent) => void,
  answer: AnswerText,
  turn: Item[],
  continuingText = false,
  label = "ChatGPT",
): Promise<ModelRound> {
  const summaries = new Map<string, string>();
  const calls: FunctionCall[] = [];
  const roundStart = turn.length;
  let sawToolCall = false;
  let suppressFirstSeparator = continuingText;
  for await (const event of readEvents(res)) {
    switch (event.type) {
      case "response.output_text.delta":
        answer.append(String(event.delta ?? ""));
        break;
      case "response.output_item.added": {
        const item = event.item as Item;
        if (item.type === "reasoning") emit({ type: "activity", activity: reasoningStep(item, "running", "") });
        if (item.type === "message") {
          if (suppressFirstSeparator) suppressFirstSeparator = false;
          else answer.separate();
        }
        // Text before a tool call was commentary, so it moves into a step.
        if (item.type === "function_call") {
          sawToolCall = true;
          answer.toolStarted(String(item.name ?? ""));
        }
        break;
      }
      case "response.reasoning_summary_text.delta": {
        const id = String(event.item_id);
        summaries.set(id, (summaries.get(id) ?? "") + String(event.delta ?? ""));
        break;
      }
      case "response.output_item.done": {
        const item = event.item as Item;
        turn.push(item);
        if (item.type === "reasoning") emit({ type: "activity", activity: reasoningStep(item, "done", summaries.get(String(item.id)) ?? "") });
        if (item.type === "function_call") calls.push(item as FunctionCall);
        if (isCompaction(item)) {
          const now = Date.now();
          emit({
            type: "activity",
            activity: { id: crypto.randomUUID(), kind: "note", title: "Compacted earlier context", status: "done", startedAt: now, completedAt: now },
          });
        }
        break;
      }
      case "response.completed": {
        const response = event.response as { model?: string; usage?: ResponseUsage };
        return { resolvedModel: response.model ?? null, usage: response.usage ? toUsage(response.usage) : undefined, calls };
      }
      case "response.incomplete": {
        const response = event.response as {
          model?: string;
          usage?: ResponseUsage;
          incomplete_details?: { reason?: string } | null;
        };
        const reason = response?.incomplete_details?.reason;
        if (reason === "max_output_tokens") {
          const truncatedToolCall = calls.length > 0 || sawToolCall;
          for (let index = turn.length - 1; index >= roundStart; index--) {
            if (turn[index]?.type === "function_call") turn.splice(index, 1);
          }
          let lastMessageIndex = -1;
          for (let index = turn.length - 1; index >= roundStart; index--) {
            if (turn[index]?.type === "message") {
              lastMessageIndex = index;
              break;
            }
          }
          for (let index = turn.length - 1; index >= roundStart; index--) {
            if (turn[index]?.type === "reasoning" && index > lastMessageIndex) turn.splice(index, 1);
          }
          return {
            resolvedModel: response.model ?? null,
            usage: response.usage ? toUsage(response.usage) : undefined,
            calls: [],
            truncated: truncatedToolCall ? "tool_call" : "text",
          };
        }
        throw new Error(`${label} stopped the answer: ${reason ?? "incomplete"}`);
      }
      case "response.failed":
      case "error": {
        const failure = (event.response as { error?: { message?: string } } | undefined)?.error ?? (event as { message?: string });
        throw new Error(`${label} stopped the answer: ${failure.message ?? "no reason given"}`);
      }
    }
  }
  throw new Error(`${label} ended the answer early.`);
}

function roundLimitWarning(round: number, maxRounds: number): string | null {
  const remaining = maxRounds - round;
  if (remaining === 1) {
    return "[Staf: 1 round remaining in this turn. Do not call more tools; write your final reply now.]";
  }
  const earlyWarning = Math.min(5, maxRounds - 1);
  if (remaining > 1 && remaining === earlyWarning) {
    return `[Staf: ${remaining} rounds remaining in this turn. Wrap up your work so you can give a clear final reply.]`;
  }
  return null;
}

function userTextItem(text: string): Item {
  return { type: "message", role: "user", content: [{ type: "input_text", text }] };
}

/** Runs one tool call and shows it as a step, unless it is a reaction. Returns what the model reads. */
async function runCall(call: FunctionCall, context: ToolContext, request: TurnRequest, web?: ExaWeb): Promise<string> {
  const args = parseArguments(call.arguments);
  const shown = showsAsStep(call.name);
  const prepared = typeof args === "string" ? null : request.stafTools?.prepareActivity?.(call.name, args) ?? null;
  const step: Activity = {
    id: call.call_id,
    ...describeCall(call.name, typeof args === "string" ? {} : args),
    ...(prepared ?? {}),
    status: "running",
    startedAt: Date.now(),
  };
  if (shown) request.emit({ type: "activity", activity: step });
  const result = typeof args === "string"
    ? { output: `Error: ${args}`, detail: args, failed: true }
    : await executeTool(call.name, args, context, request.stafTools, web);
  if (shown) {
    const finishedDelegation = result.activity?.delegation;
    const delegation = finishedDelegation ? { ...step.delegation, ...finishedDelegation } : step.delegation;
    request.emit({
      type: "activity",
      activity: {
        ...step,
        ...(result.activity ?? {}),
        ...(delegation ? { delegation } : {}),
        status: result.failed ? "failed" : "done",
        completedAt: Date.now(),
        ...(result.detail ? { detail: result.detail } : {}),
      },
    });
  }
  return result.output;
}

function agentTargetOf(call: FunctionCall): string | null {
  const args = parseArguments(call.arguments);
  if (typeof args === "string") return null;
  return typeof args.agentId === "string" && args.agentId.trim() ? args.agentId.trim() : null;
}

async function executeTool(
  name: string,
  args: Record<string, unknown>,
  context: ToolContext,
  stafTools: TurnRequest["stafTools"],
  web: ExaWeb | undefined,
): Promise<ToolResult & { activity?: Partial<Activity> }> {
  if (web && isExaTool(name)) {
    try {
      return { output: await web.call(name, args, context.signal), failed: false };
    } catch (error) {
      const detail = describeError(error);
      return { output: `Error: ${detail}`, detail, failed: true };
    }
  }
  if (!stafTools || TOOLS.some((tool) => tool.name === name)) return runTool(name, args, context);
  const result = await stafTools.call(name, args);
  return result.kind === "success"
    ? { output: JSON.stringify(result.data), failed: false, ...(result.activity ? { activity: result.activity } : {}) }
    : { output: `Error: ${result.message}`, failed: true, ...(result.activity ? { activity: result.activity } : {}) };
}

/**
 * Adds a result for each tool call that has none, such as after an interruption. ChatGPT
 * refuses a history with an unanswered call.
 */
function answerEveryCall(turn: Item[]): Item[] {
  const answered = new Set(turn.filter((item) => item.type === "function_call_output").map((item) => item.call_id));
  const unanswered = turn.filter((item) => item.type === "function_call" && !answered.has(item.call_id));
  return [...turn, ...unanswered.map((call) => ({ type: "function_call_output", call_id: call.call_id, output: "The turn stopped before this ran." }))];
}

/** The folders and limits of the agent's sandbox, as instructions for the model. */
function environment(folders: ShellPaths, fullAccess: boolean): string {
  const system = process.platform === "darwin" ? "macOS" : process.platform === "linux" ? "Linux" : process.platform;
  return [
    "# Your computer",
    "",
    `You can run commands and work with files on the host, a ${system} computer.`,
    "",
    `- Workspace, where commands start: ${folders.workspace}`,
    `- Home folder, where packages that you install stay (for example \`python3 -m venv ~/venv\`, \`pip install --user\`, \`npm install\`): ${folders.home}`,
    ...(folders.writable.length ? [`- Other folders that you may write: ${folders.writable.join(", ")}`] : []),
    `- Network: ${fullAccess ? "full host access" : folders.network ? "public HTTP and HTTPS through Staf's proxy" : "off"}.`,
    "- The temporary folder ($TMPDIR) and any processes end with this turn.",
    fullAccess
      ? "- Commands have the host user's full access. File tools are scoped to the workspace, home folder, and granted folders."
      : "- Commands and file tools are sandboxed. Other files on the host are outside your access.",
  ].join("\n");
}

/** Yields the JSON events of a server-sent event stream. */
export async function* readEvents(res: Response): AsyncGenerator<Record<string, unknown> & { type: string }> {
  const decoder = new TextDecoder();
  let buffer = "";
  for await (const chunk of res.body!) {
    buffer += decoder.decode(chunk, { stream: true }).replaceAll("\r\n", "\n");
    let end: number;
    while ((end = buffer.indexOf("\n\n")) >= 0) {
      const frame = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      const data = frame
        .split("\n")
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trimStart())
        .join("\n");
      if (data && data !== "[DONE]") yield JSON.parse(data);
    }
  }
}

function reasoningStep(item: Item, status: "running" | "done", summary: string): Activity {
  const now = Date.now();
  return {
    id: String(item.id),
    kind: "reasoning",
    title: status === "running" ? "Thinking" : "Thought it through",
    ...(summary.trim() ? { detail: summary.trim() } : {}),
    status,
    startedAt: now,
    ...(status === "done" ? { completedAt: now } : {}),
  };
}

interface ResponseUsage {
  input_tokens?: number;
  output_tokens?: number;
  total_tokens?: number;
  input_tokens_details?: { cached_tokens?: number };
  output_tokens_details?: { reasoning_tokens?: number };
}

function toUsage(usage: ResponseUsage): TokenUsage {
  return {
    ...(usage.input_tokens !== undefined ? { inputTokens: usage.input_tokens } : {}),
    ...(usage.output_tokens !== undefined ? { outputTokens: usage.output_tokens } : {}),
    ...(usage.total_tokens !== undefined ? { totalTokens: usage.total_tokens } : {}),
    ...(usage.input_tokens_details?.cached_tokens !== undefined ? { cachedInputTokens: usage.input_tokens_details.cached_tokens } : {}),
    ...(usage.output_tokens_details?.reasoning_tokens !== undefined ? { reasoningTokens: usage.output_tokens_details.reasoning_tokens } : {}),
  };
}

/** Adds one request's token counts to the turn's, since each round of tool calls is a request. */
function addUsage(total: TokenUsage | undefined, next: TokenUsage | undefined): { usage?: TokenUsage } {
  if (!total || !next) return next || total ? { usage: (next ?? total)! } : {};
  const sum: TokenUsage = { ...total };
  for (const key of Object.keys(next) as Array<keyof TokenUsage>) sum[key] = (sum[key] ?? 0) + (next[key] ?? 0);
  return { usage: sum };
}

function toModelInfo(model: CatalogModel, isDefault: boolean): ModelInfo {
  const efforts = (model.supported_reasoning_levels ?? []).map((level) => level.effort);
  const fast = model.service_tiers?.find((tier) => tier.id === FAST_TIER);
  return {
    id: model.slug,
    name: model.display_name ?? model.slug,
    ...(isDefault ? { isDefault: true } : {}),
    ...(efforts.length > 1 ? { efforts } : {}),
    ...(efforts.length > 1 && model.default_reasoning_level ? { defaultEffort: model.default_reasoning_level } : {}),
    ...(fast ? { fast: true, ...(fast.description ? { fastNote: fast.description } : {}) } : {}),
  };
}

async function describeFailure(res: Response): Promise<string> {
  const text = (await res.text()).slice(0, 500);
  let detail = text;
  try {
    const body = JSON.parse(text) as { detail?: unknown; error?: { message?: string } };
    detail = body.error?.message ?? (typeof body.detail === "string" ? body.detail : text);
  } catch {}
  if (res.status === 429) return `ChatGPT's usage limit is reached. ${detail}`.trim();
  return `ChatGPT answered HTTP ${res.status}. ${detail}`.trim();
}
