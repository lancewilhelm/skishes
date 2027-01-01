import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { builtInToolOf, compactionBudget, type Activity, type BuiltInTools, type CompactionSettings, type HarnessInfo, type LoginStart, type ModelInfo, type ProviderUsage, type TokenUsage, type UsageWindow } from "@skishes/protocol";
import { AgentShell, type ShellPaths } from "../../agent-shell.ts";
import type { CommandAccess } from "../../command-proxy.ts";
import { measureRequest, OVERFLOW_SUMMARY_PREFIX } from "../../context-composition.ts";
import type { RunScopes } from "../../run-scope.ts";
import {
  estimateItemsTokens,
  isOverflowErrorMessage,
  splitHistoryForCompaction,
  SUMMARY_INSTRUCTIONS,
  SUMMARY_TIMEOUT_MS,
  summaryInput,
  summaryPartsFromLoopItems,
} from "../../compaction.ts";
import { resolveScriptRunner, type ScriptRunner } from "../../script-runner.ts";
import type { ToolImage } from "../../skishes-tools.ts";
import { AnswerText, reasoningTitle, showsAsStep } from "../activities.ts";
import type { HarnessAdapter, HarnessEvent, TurnOutcome, TurnRequest, TurnUsageReport } from "../types.ts";
import type { StoredModelProvider } from "../../model-provider-settings.ts";
import type { ApiModelProvider, AvailableModel } from "./api-provider.ts";
import { sendSignedIn, type ChatGptAuth } from "./auth.ts";
import { claudeModelId, type ClaudeSubscription } from "./claude-subscription.ts";
import { isWebTool, WEB_TOOLS, type WebSearch } from "../../web/web.ts";
import {
  CLAUDE_SUBSCRIPTION_DOCUMENT_LIMITS,
  DEFAULT_DOCUMENT_LIMITS,
  documentReference,
  hasDocuments,
  inputWithDocuments,
  stripDocumentReferences,
  type PreparedDocuments,
} from "./documents.ts";
import {
  ANTHROPIC_IMAGE_LIMITS,
  CLAUDE_SUBSCRIPTION_IMAGE_LIMITS,
  DEFAULT_IMAGE_LIMITS,
  imageReference,
  inputWithImages,
  stripImageReferences,
  toolImageMessage,
  type PreparedImages,
} from "./images.ts";
import { readEvents, type FunctionCall, type LoopItem as Item, type ModelCallbacks, type ModelCodec, type ModelRequest, type ModelRound, type ModelSettings } from "./model-codec.ts";
import { describeCall, parseArguments, runTool, TOOLS, type ToolContext, type ToolResult, VAULT_TOOLS, vaultFileAccess } from "./tools.ts";
import { LOAD_TOOLS, routeTools, unwrapUseTool, USE_TOOL, type ToolRoute } from "./tool-router.ts";

// Skishes' own agent loop on ChatGPT. It follows Hermes Agent's Codex backend: the Responses
// API at ChatGPT's Codex endpoint, with `store: false`, so Skishes keeps the whole history.
const BASE_URL = "https://chatgpt.com/backend-api/codex";
/** Where Codex reads the plan's usage for a ChatGPT sign-in. */
const CHATGPT_USAGE_URL = "https://chatgpt.com/backend-api/wham/usage";
const USAGE_TTL_MS = 60_000;
const USAGE_TIMEOUT_MS = 15_000;
/** The models endpoint hides models that need a newer Codex than `client_version`. */
const MODELS_CLIENT_VERSION = "99.0.0";
const MODELS_TTL_MS = 10 * 60_000;
const MODELS_TIMEOUT_MS = 10_000;
/** ChatGPT's service tier for fast mode. */
const FAST_TIER = "priority";
/** A turn stops after this many requests, in case the model keeps calling tools. */
const MAX_ROUNDS = 120;
const MAX_CONTINUATIONS = 6;
const MAX_PARALLEL_READS = 4;
const MAX_REQUEST_RETRIES = 3;
const MAX_EMPTY_RETRIES = 2;
const MAX_OVERFLOW_COMPACTIONS = 2;
const DEFAULT_RETRY_BASE_MS = 500;
const MAX_BACKOFF_MS = 10_000;
const MAX_RETRY_AFTER_MS = 60_000;

const NON_RETRYABLE_CODES = new Set([
  "insufficient_quota",
  "quota_exceeded",
  "usage_limit_reached",
  "subscription_sharing_usage_limit_exceeded",
  "billing_hard_limit_reached",
  "invalid_api_key",
  "authentication_error",
  "permission_error",
  "invalid_request_error",
  "context_length_exceeded",
  "model_not_found",
  "content_policy_violation",
]);

const RETRYABLE_ERROR_CODES = new Set([
  "ECONNRESET",
  "ECONNREFUSED",
  "ECONNABORTED",
  "ETIMEDOUT",
  "EPIPE",
  "ENOTFOUND",
  "EAI_AGAIN",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "ESOCKETTIMEDOUT",
  "UND_ERR_SOCKET",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
  "ConnectionRefused",
  "ConnectionClosed",
  "FailedToOpenSocket",
]);

export class ProviderHttpError extends Error {
  readonly status: number;
  readonly body: string;
  readonly code: string | null;
  readonly retryAfterMs: number | null;

  constructor(
    message: string,
    options: { status: number; body: string; code: string | null; retryAfterMs: number | null },
  ) {
    super(message);
    this.name = "ProviderHttpError";
    this.status = options.status;
    this.body = options.body;
    this.code = options.code;
    this.retryAfterMs = options.retryAfterMs;
  }
}

/** Where the loop keeps each session's items. Skishes' database implements it. */
interface LoopHistory {
  loopItems(sessionId: string): unknown[];
  appendLoopItems(sessionId: string, items: unknown[], options?: { replace?: boolean }): void;
  deleteLoopItems(sessionId: string): void;
}

type LoopOptions = {
  history: LoopHistory;
  web?: WebSearch;
  fetch?: typeof fetch;
  /** Called when a sign-in finishes, so the app can show the new status. */
  onStatusChange?: () => void;
  /** The sandbox for the agent's commands. By default, the one that scheduled scripts use. */
  sandbox?: ScriptRunner;
  commandAccess?: (personId: string) => CommandAccess | undefined;
  /** Marks and sweeps the processes of each command. A temporary folder for the process by default. */
  runScopes?: RunScopes;
  /** Maximum requests in a single turn. Defaults to 60. */
  maxRounds?: number;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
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
  readonly acceptsSeedHistory = true;
  readonly startLogin?: () => Promise<LoginStart>;
  readonly finishLogin?: (code: string) => Promise<void>;

  private models: { list: ModelInfo[]; catalog: CatalogModel[]; at: number } | null = null;
  private usageRead: { at: number; read: Promise<ProviderUsage | null> } | null = null;
  private runner: ScriptRunner | null = null;
  private readonly fetch: typeof fetch;
  private readonly maxRounds: number;
  private readonly sleep: (ms: number, signal: AbortSignal) => Promise<void>;

  constructor(private readonly options: LoopOptions) {
    this.fetch = options.fetch ?? fetch;
    this.maxRounds =
      typeof options.maxRounds === "number" && Number.isFinite(options.maxRounds)
        ? Math.max(1, Math.floor(options.maxRounds))
        : MAX_ROUNDS;
    this.sleep = options.sleep ?? sleepAbortable;
    const provider = options.provider ?? options.subscription;
    this.id = provider?.id ?? "chatgpt";
    const auth = options.auth;
    if (auth) this.startLogin = async () => {
      const { url, code, done } = await auth.startLogin();
      done.then(() => options.onStatusChange?.(), () => {});
      return { url, code };
    };
    const subscription = options.subscription;
    if (subscription) {
      this.startLogin = () => subscription.startLogin();
      this.finishLogin = async (code) => {
        await subscription.finishLogin(code);
        options.onStatusChange?.();
      };
    }
  }

  /** Read each time, because an endpoint's name can change while Skishes runs. */
  get label(): string {
    return (this.options.provider ?? this.options.subscription)?.label ?? "ChatGPT";
  }

  async status(): Promise<HarnessInfo> {
    const auth = this.options.auth;
    if (this.options.subscription) return this.options.subscription.status();
    if (!auth) return this.options.provider.status();
    const base: HarnessInfo = {
      id: this.id,
      label: this.label,
      program: "Skishes' own agent loop",
      signIn: "skishes",
      note: "Uses your ChatGPT plan.",
      ready: true,
    };
    if (!auth.signedIn()) {
      return { ...base, ready: false, signedIn: false, detail: "Not signed in. Sign in under Settings → Providers, or run `skishes login chatgpt`." };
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

  exportHistory(sessionId: string): unknown[] {
    return this.options.history.loopItems(sessionId);
  }

  async deleteSession(sessionId: string): Promise<void> {
    this.options.history.deleteLoopItems(sessionId);
  }

  async close(): Promise<void> {
    this.options.subscription?.cancelLogin();
  }

  async runTurn(request: TurnRequest): Promise<TurnOutcome> {
    try {
      return await this.runTurnOnce(request);
    } finally {
      // A turn spends part of the plan, so the next read asks the provider again.
      this.usageRead = null;
    }
  }

  /**
   * How much of the plan's allowance is used, for ChatGPT and Claude Subscription. Reads are
   * kept for a minute, and `fresh` asks the provider again. Returns null for providers that
   * bill by the token.
   */
  async usage(options: { fresh?: boolean } = {}): Promise<ProviderUsage | null> {
    const subscription = this.options.subscription;
    if (!subscription && !this.options.auth) return null;
    if (options.fresh || !this.usageRead || Date.now() - this.usageRead.at >= USAGE_TTL_MS) {
      const read = subscription ? subscription.usage() : this.readChatGptUsage();
      this.usageRead = { at: Date.now(), read };
      // A failed read is not kept, so the next request tries again.
      read.catch(() => {
        if (this.usageRead?.read === read) this.usageRead = null;
      });
    }
    return this.usageRead.read;
  }

  /** Reads the allowance windows that Codex shows, from the ChatGPT account's usage. */
  private async readChatGptUsage(): Promise<ProviderUsage | null> {
    const res = await this.call("GET", CHATGPT_USAGE_URL, { signal: AbortSignal.timeout(USAGE_TIMEOUT_MS) });
    if (!res.ok) throw new Error(`ChatGPT answered HTTP ${res.status} for the plan's usage.`);
    return chatGptUsage(await res.json(), Date.now());
  }

  private async runTurnOnce(request: TurnRequest): Promise<TurnOutcome> {
    let saved = request.sessionId ? this.options.history.loopItems(request.sessionId) : [];
    let replaceHistory = false;
    const resumed = saved.length > 0;
    const seeded = !resumed && Array.isArray(request.seedHistory) && request.seedHistory.length > 0;
    if (seeded) {
      saved = [...request.seedHistory!];
      replaceHistory = true;
    }
    const sessionId = resumed ? request.sessionId! : crypto.randomUUID();
    if (!resumed) request.emit({ type: "session", sessionId });
    const lost = request.sessionId !== null && !resumed && !seeded;
    const text = lost ? (request.inputWithHistory ?? request.input) : request.input;
    // This turn's items: the question, then each response and each tool result.
    let submittedInput: Item = {
      type: "message",
      role: "user",
      content: [
        { type: "input_text", text },
        ...(request.sentAt ? [{ type: "input_text", text: request.sentAt }] : []),
        ...(request.images?.ids.map(imageReference) ?? []),
        ...(request.documents?.ids.map(documentReference) ?? []),
      ],
    };
    let turn: Item[] = [submittedInput];
    let report: TurnUsageReport = lost ? { sessionAction: "recovered" } : {};
    let shell: AgentShell | undefined;
    try {
      const access = request.personId ? this.options.commandAccess?.(request.personId) : undefined;
      shell = new AgentShell(this.sandbox(), {
        workspace: request.cwd,
        home: join(dirname(request.cwd), "home"),
        writable: request.access.writableFolders,
        readable: request.access.readableFolders ?? [],
        network: request.access.network,
        hostCommands: request.access.hostCommands,
        hostLimited: request.access.hostLimited,
      }, access, undefined, this.options.runScopes, (granted) => request.skishesTools?.hostLimits?.(granted) ?? null);
      const target = await this.target(request.model, request.signal, request.contextWindow);
      const { modelInfo, apiModel } = target;
      const allowTools = apiModel?.tools ?? (this.options.provider?.endpoint ? target.configuration?.tools === true : true);
      const allowImages = apiModel?.images ?? (this.options.provider?.endpoint ? target.configuration?.images === true : true);
      const images = !allowImages || modelInfo?.input_modalities?.includes("image") === false ? undefined : request.images;
      const imageLimits = this.options.subscription
        ? CLAUDE_SUBSCRIPTION_IMAGE_LIMITS
        : this.options.provider?.id === "anthropic" ? ANTHROPIC_IMAGE_LIMITS : DEFAULT_IMAGE_LIMITS;
      const preparedImages: PreparedImages = new Map();
      const allowDocuments = apiModel?.documents ?? (!this.options.provider?.endpoint && this.options.provider?.id !== "openrouter");
      // OpenAI's models read a PDF's pages as images too, so a model without image input gets no PDFs.
      const documents = !allowDocuments || modelInfo?.input_modalities?.includes("image") === false ? undefined : request.documents;
      const documentLimits = this.options.subscription ? CLAUDE_SUBSCRIPTION_DOCUMENT_LIMITS : DEFAULT_DOCUMENT_LIMITS;
      const preparedDocuments: PreparedDocuments = new Map();
      const resolveInput = async (items: readonly unknown[]) =>
        inputWithDocuments(await inputWithImages(items, images, imageLimits, preparedImages), documents, documentLimits, preparedDocuments);
      let contextTokens: number | undefined;
      let contextCueShown = false;
      const hasMemoryTool = (toolsList: ReadonlyArray<{ name: string }>) =>
        allowTools && toolsList.some((tool) => tool.name === "memory");
      const nextContextCue = (tokens: number | undefined, toolsList: ReadonlyArray<{ name: string }>): string | null => {
        if (contextCueShown) return null;
        const cue = contextFullnessCue({
          contextTokens: tokens,
          contextWindow: target.contextWindow,
          compaction: request.contextCue?.compaction,
          hasMemoryTool: hasMemoryTool(toolsList),
        });
        if (cue) contextCueShown = true;
        return cue;
      };
      if (resumed && request.contextCue?.previousTokens !== undefined) {
        const initialCue = nextContextCue(request.contextCue.previousTokens, request.skishesTools?.list() ?? []);
        if (initialCue) {
          const firstContent = turn[0]?.content;
          if (Array.isArray(firstContent)) firstContent.push({ type: "input_text", text: initialCue });
        }
      }
      const folders = shell.paths();
      // A private Skish has no commands, because they need plain files on disk. Its files are in its vault.
      const builtInTools = request.vaultFiles
        ? { ...request.access.builtInTools, shell: false }
        : request.access.builtInTools;
      const web = builtInTools.web ? this.options.web : undefined;
      const loopTools = [...TOOLS, ...(request.vaultFiles ? VAULT_TOOLS : [])].filter((tool) => {
        const id = builtInToolOf(tool.name);
        return id !== null && builtInTools[id];
      });
      const tools: ToolContext = {
        shell,
        builtInTools,
        roots: [folders.workspace, folders.home, folders.temp, ...folders.writable],
        readOnlyRoots: folders.readable,
        home: folders.home,
        tempDir: folders.temp,
        tempMount: this.sandbox().kind === "bubblewrap" && !folders.hostCommands ? "/tmp" : undefined,
        signal: request.signal,
        ...(request.vaultFiles ? { files: vaultFileAccess(request.vaultFiles, folders.workspace) } : {}),
      };
      const answer = new AnswerText(request.emit);
      // The person's steering messages join the turn between rounds, and each starts a new answer.
      const steering = (): Item[] => {
        const messages = request.takeSteering?.() ?? [];
        if (messages.length === 0) return [];
        answer.restart();
        return messages.map((message) => ({
          type: "message",
          role: "user",
          content: [
            { type: "input_text", text: message.input },
            ...(message.sentAt ? [{ type: "input_text", text: message.sentAt }] : []),
            ...message.imageIds.map(imageReference),
            ...(message.documentIds?.map(documentReference) ?? []),
          ],
        }));
      };
      const maxRounds = this.maxRounds;
      let continuations = 0;
      let continuingText = false;
      const strippedThisTurn = new Set<"strip_turn_images" | "strip_images" | "strip_turn_documents" | "strip_documents" | "strip_reasoning">();
      let overflowCompactions = 0;
      let reactedThisTurn = false;
      let emptyReplies = 0;
      for (let round = 1; ; round++) {
        request.signal.throwIfAborted();
        if (round > maxRounds) throw new Error(`Skishes stopped the turn after ${maxRounds} rounds.`);
        const skishesTools = request.skishesTools?.list() ?? [];
        const route = routeTools(skishesTools);
        let inputItems = [...saved, ...turn];
        const modelRequest: ModelRequest = {
          model: target.model,
          instructions: [
            request.instructions,
            ...(request.vaultFiles ? [builtInTools.files ? VAULT_FILES : NO_FILES] : environment(folders, builtInTools, {
                canAsk: request.skishesTools?.list().some((tool) => tool.name === "request_host_access") ?? false,
                approved: folders.hostLimited ? request.skishesTools?.hostLimits?.({ writable: [], readable: [] })?.approved ?? [] : [],
              })),
            ...(web ? [
              "Use web_search and web_fetch for public sources, and cite the pages you used. Keep private data and local addresses out of queries and public URLs.",
            ] : []),
          ].join("\n\n"),
          input: await resolveInput(inputItems),
          tools: [
            ...loopTools,
            ...(web ? WEB_TOOLS : []),
            ...route.offered.map(({ name, description, inputSchema }) => ({
              type: "function",
              name,
              description,
              parameters: inputSchema,
              strict: false,
            })),
          ],
          allowTools,
          ...(route.routed.size ? { callable: [...route.routed] } : {}),
          ...(target.apiModel?.maxOutputTokens ? { maxOutputTokens: target.apiModel.maxOutputTokens } : {}),
        };
        let response: ModelRound;
        let startedCalls: Activity[] = [];
        let pendingCleanedHistory: { saved: unknown[]; turn: Item[]; compacted?: boolean } | null = null;
        let roundItemsStart = turn.length;
        for (;;) {
          const roundTurnStart = turn.length;
          const attemptAnswerStart = answer.text.length;
          let roundTextEmitted = false;
          startedCalls = [];
          const callbacks: ModelCallbacks = {
            text: (delta) => {
              if (delta.trim()) roundTextEmitted = true;
              answer.append(delta);
            },
            toolStarted: (name, callId) => {
              if (!name) return;
              answer.toolStarted(name);
              if (callId && showsAsStep(name)) {
                const activity: Activity = {
                  id: callId,
                  ...describeCall(name, {}, "running"),
                  status: "running",
                  startedAt: Date.now(),
                };
                startedCalls.push(activity);
                request.emit({ type: "activity", activity });
              }
            },
            item: (item) => turn.push(item),
          };
          try {
            response = await this.send(target, modelRequest, {
              sessionId,
              effort: request.effort,
              fast: request.fast,
              signal: request.signal,
              callbacks,
              stream: { emit: request.emit, answer, turn, continuingText },
            });
          } catch (error) {
            const candidateSaved: unknown[] = pendingCleanedHistory ? pendingCleanedHistory.saved : saved;
            const candidateTurn: Item[] = pendingCleanedHistory ? pendingCleanedHistory.turn : turn;
            const alreadyCompacted: boolean = pendingCleanedHistory ? pendingCleanedHistory.compacted === true : false;
            const emittedThisAttempt =
              roundTextEmitted || startedCalls.length > 0 || answer.text.length !== attemptAnswerStart;
            const action =
              error instanceof ProviderHttpError
                ? classifyHttpFailure(error, Boolean(this.options.provider))
                : !emittedThisAttempt &&
                    error instanceof Error &&
                    (errorCodeOf(error) === "context_length_exceeded" || isOverflowErrorMessage(error.message))
                  ? "compact_overflow"
                  // Claude Code reports a rejected image or PDF as text, without an HTTP status.
                  : this.options.subscription && error instanceof Error
                    ? attachmentRejection(error.message) ?? "fail"
                    : "fail";
            if (!emittedThisAttempt) {
              const attempts: Array<"strip_images" | "strip_documents" | "strip_reasoning"> = [];
              if (action === "strip_images" || action === "strip_reasoning") attempts.push(action);
              // A long PDF can fill the context window by itself, and a summary of the earlier messages does not
              // shorten it. A complaint about base64 or a media type can also mean the PDF.
              if (
                (action === "strip_documents" || action === "strip_images" || action === "compact_overflow") &&
                hasDocuments(modelRequest.input)
              ) attempts.push("strip_documents");
              let stripped = false;
              for (const attempt of attempts) {
                if (strippedThisTurn.has(attempt)) continue;
                const strip = attempt === "strip_images"
                  ? stripImageReferences
                  : attempt === "strip_documents" ? stripDocumentReferences : stripReasoningItems;
                const cleanedTurn = strip(candidateTurn);
                // The rejected attachment is most likely a new one, so the first retry keeps the attachments of
                // earlier turns. They go only when that retry is rejected too, or when this turn has none.
                const turnStage = attempt === "strip_images"
                  ? "strip_turn_images"
                  : attempt === "strip_documents" ? "strip_turn_documents" : null;
                const turnOnly = turnStage !== null && !strippedThisTurn.has(turnStage) && cleanedTurn.removed > 0;
                const cleanedSaved = turnOnly ? { items: candidateSaved, removed: 0 } : strip(candidateSaved);
                if (cleanedSaved.removed + cleanedTurn.removed === 0) continue;
                // Each stage runs at most once in a turn, so the retries always end.
                strippedThisTurn.add(turnOnly ? turnStage : attempt);
                pendingCleanedHistory = {
                  saved: cleanedSaved.items,
                  turn: cleanedTurn.items,
                  ...(alreadyCompacted ? { compacted: true } : {}),
                };
                // Stripping attachments keeps every item in place, so the request keeps its position.
                if (turnStage) submittedInput = cleanedTurn.items[candidateTurn.indexOf(submittedInput)] ?? submittedInput;
                inputItems = [...cleanedSaved.items, ...cleanedTurn.items];
                modelRequest.input = await resolveInput(inputItems);
                stripped = true;
                break;
              }
              if (stripped) continue;
              if (action === "compact_overflow" && overflowCompactions < MAX_OVERFLOW_COMPACTIONS) {
                const candidateAll: unknown[] = [...candidateSaved, ...candidateTurn];
                const beforeTokens = estimateItemsTokens(candidateAll);
                const split = splitHistoryForCompaction(candidateAll, {
                  keepTailTokens: overflowCompactions === 0 ? undefined : 0,
                  preserveItem: submittedInput,
                });
                if (split) {
                  const summaryParts = summaryPartsFromLoopItems(split.head, { contextWindow: target.contextWindow });
                  if (summaryParts) {
                    // Each part is merged into the summary so far, oldest first. A failed part leaves no summary.
                    let summaryText = "";
                    try {
                      for (const part of summaryParts) {
                        summaryText = await this.complete({
                          model: target.model,
                          instructions: SUMMARY_INSTRUCTIONS,
                          input: summaryInput(summaryText, part),
                          signal: AbortSignal.any([request.signal, AbortSignal.timeout(SUMMARY_TIMEOUT_MS)]),
                        });
                      }
                    } catch (summaryError) {
                      if (request.signal.aborted) throw summaryError;
                      summaryText = "";
                    }
                    if (summaryText) {
                      const summarySuffix = split.tail.length === 0
                        ? "\n\nContinue answering the person's latest request based on this summary."
                        : "";
                      const summaryItem = userTextItem(
                        `${OVERFLOW_SUMMARY_PREFIX} after reaching the model's context limit.]\n\n${summaryText}${summarySuffix}`,
                      );
                      const compactedTurn: Item[] = [
                        ...(split.prefix as Item[]),
                        summaryItem,
                        ...(split.tail as Item[]),
                      ];
                      if (estimateItemsTokens(compactedTurn) < beforeTokens) {
                        overflowCompactions++;
                        pendingCleanedHistory = { saved: [], turn: compactedTurn, compacted: true };
                        inputItems = compactedTurn;
                        modelRequest.input = await resolveInput(inputItems);
                        continue;
                      }
                    }
                  }
                }
              }
            }
            throw error;
          }
          let effectiveTurnStart = roundTurnStart;
          if (pendingCleanedHistory) {
            const addedDuringSend = turn.slice(roundTurnStart);
            saved = pendingCleanedHistory.saved;
            effectiveTurnStart = pendingCleanedHistory.turn.length;
            turn = [...pendingCleanedHistory.turn, ...addedDuringSend];
            replaceHistory = true;
            if (pendingCleanedHistory.compacted) {
              contextTokens = undefined;
              contextCueShown = false;
            }
            pendingCleanedHistory = null;
          }
          report = {
            ...report,
            resolvedModel: response.resolvedModel,
            turns: (report.turns ?? 0) + 1,
            ...addUsage(report.usage, response.usage),
          };
          if (response.usage?.inputTokens !== undefined) contextTokens = response.usage.inputTokens + (response.usage.outputTokens ?? 0);
          if (
            response.calls.length === 0 &&
            !response.truncated &&
            !roundTextEmitted &&
            !reactedThisTurn
          ) {
            const emptyCheckpoint = compactionIndex(turn);
            const compactedInAttempt = emptyCheckpoint >= effectiveTurnStart;
            if (compactedInAttempt) {
              turn = [turn[emptyCheckpoint]!];
              saved = [];
              replaceHistory = true;
              contextTokens = undefined;
              contextCueShown = false;
            } else {
              turn.length = effectiveTurnStart;
            }
            if (emptyReplies < MAX_EMPTY_RETRIES) {
              const attempt = emptyReplies++;
              await this.sleep(this.retryDelayMs(attempt, null), request.signal);
              if (compactedInAttempt) {
                inputItems = [...saved, ...turn];
                modelRequest.input = await resolveInput(inputItems);
              }
              continue;
            }
            throw new Error(emptyReplyError(this.label, response, emptyReplies + 1));
          }
          roundItemsStart = effectiveTurnStart;
          break;
        }
        continuingText = false;
        emptyReplies = 0;
        if (response.calls.length > 0) {
          continuations = 0;
          if (!allowTools) throw new Error(`${this.label} returned tool calls for a model that has tools disabled.`);
          const parallelReads = new Set([
            "read_file",
            "search_files",
            ...(web ? WEB_TOOLS.map((tool) => tool.name) : []),
            ...skishesTools.filter((tool) => tool.annotations?.readOnlyHint).map((tool) => tool.name),
            LOAD_TOOLS,
          ]);
          const callOutcome = await runCalls({ calls: response.calls, turn, parallelReads, tools, request, web, route });
          if (callOutcome.reacted) reactedThisTurn = true;
          // A tool's output is text in every provider's format, so its picture follows all outputs of the round.
          for (const image of callOutcome.images) turn.push(await toolImageMessage(image, imageLimits, preparedImages));
        }
        const checkpoint = compactionIndex(turn);
        const compactedThisRound = checkpoint >= roundItemsStart;
        if (compactedThisRound) {
          turn.splice(0, checkpoint);
          saved = [];
          replaceHistory = true;
          contextTokens = undefined;
          contextCueShown = false;
        }
        if (response.calls.length > 0) {
          const notes = [
            roundLimitWarning(round, maxRounds),
            compactedThisRound ? null : nextContextCue(contextTokens, skishesTools),
          ].filter((note): note is string => Boolean(note));
          if (notes.length > 0) turn.push(userTextItem(notes.join("\n")));
          turn.push(...steering());
          continue;
        }
        if (response.truncated === "tool_call" && response.calls.length === 0) {
          const completedAt = Date.now();
          for (const activity of startedCalls) {
            request.emit({ type: "activity", activity: { ...activity, status: "failed", completedAt } });
          }
        }
        if (response.truncated) {
          if (continuations >= MAX_CONTINUATIONS) {
            throw new Error("The model repeatedly reached its output limit before finishing the response.");
          }
          continuations++;
          continuingText = response.truncated === "text";
          const prompt =
            response.truncated === "tool_call"
              ? "[Skishes: your previous response reached the output length limit before finishing its tool call, so nothing was run. Retry using smaller writes or patches.]"
              : "[Skishes: your previous response reached the output length limit. Continue directly from where you stopped without repeating earlier text.]";
          const notes = [
            prompt,
            roundLimitWarning(round, maxRounds),
            !compactedThisRound && response.truncated === "tool_call" ? nextContextCue(contextTokens, skishesTools) : null,
          ].filter((note): note is string => Boolean(note));
          turn.push(userTextItem(notes.join("\n")));
          continue;
        }
        // A message that the person sent during the answer keeps the turn going.
        const steered = steering();
        if (steered.length > 0) {
          turn.push(...steered);
          continue;
        }
        // The last request shows how full the model's context is, which decides when Skishes compacts.
        if (report.usage && contextTokens !== undefined) {
          report.usage = { ...report.usage, contextTokens, ...(target.contextWindow ? { contextWindow: target.contextWindow } : {}) };
        }
        report.lastModelRequest = {
          ...(response.usage ? { usage: response.usage } : {}),
          ...(target.contextWindow ? { contextWindow: target.contextWindow } : {}),
          ...measureRequest({
            instructions: modelRequest.instructions,
            ...(request.instructionParts ? { instructionParts: request.instructionParts } : {}),
            tools: allowTools ? modelRequest.tools : [],
            items: inputItems,
            submittedInput,
            ...(response.usage?.inputTokens !== undefined ? { inputTokens: response.usage.inputTokens } : {}),
          }),
        };
        return { status: "completed", report };
      }
    } catch (error) {
      if (request.signal.aborted) return { status: "interrupted", report };
      return { status: "failed", error: error instanceof Error ? error.message : String(error), report };
    } finally {
      shell?.close();
      // Save the turn even after a failure, so the next turn still has it.
      const itemsToSave = replaceHistory ? [...saved, ...answerEveryCall(turn)] : answerEveryCall(turn);
      this.options.history.appendLoopItems(sessionId, itemsToSave, { replace: replaceHistory });
    }
  }

  /**
   * Sends one request with no tools and returns the answer's text. Skishes uses it for its own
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

  /**
   * The model that a request uses, and what Skishes knows about it from the provider. The agent's
   * own context window wins, because a local server can load more or less than it says.
   */
  private async target(requested: string | null, signal: AbortSignal, ownWindow?: number): Promise<Target> {
    const api = this.options.provider;
    const subscription = this.options.subscription;
    const configuration = api?.configuration();
    const apiModels = api && configuration ? await api.models(configuration, signal) : undefined;
    const models = apiModels?.map(({ info }) => info) ?? await this.listModels(signal).catch((error: unknown) => {
      if (subscription || !requested || signal.aborted) throw error;
      return [];
    });
    const model = (subscription && requested ? claudeModelId(requested) : requested) ??
      models.find((entry) => entry.isDefault)?.id ?? models[0]?.id;
    if (!model) throw new Error(`${this.label} offered no models.`);
    const modelInfo = this.models?.catalog.find((entry) => entry.slug === model);
    const apiModel = apiModels?.find(({ info }) => info.id === model);
    const contextWindow = ownWindow ?? modelInfo?.context_window ?? apiModel?.contextWindow;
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
    if (subscription) {
      const info = subscription.listModels.find((model) => model.id === target.model);
      return subscription.respond(modelRequest, offeredSettings(info, options), signal, callbacks);
    }
    const api = this.options.provider;
    const { codec, configuration, modelInfo, apiModel } = target;
    const compactThreshold = compactionThreshold(modelInfo);
    const fast = options.fast && modelInfo?.service_tiers?.some((tier) => tier.id === FAST_TIER);
    const { allowTools: _allowTools, maxOutputTokens: _maxOutputTokens, callable: _callable, ...responsesRequest } = modelRequest;
    const body = codec ? codec.encode(modelRequest, {
      ...offeredSettings(apiModel?.info, options),
      ...(apiModel?.adaptiveThinking ? { adaptiveThinking: true } : {}),
      ...(apiModel?.budgetThinking ? { budgetThinking: true } : {}),
      ...(apiModel?.budgetOnlyEffort ? { budgetOnlyEffort: true } : {}),
    }) : {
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
    const { emit, answer, turn, continuingText } = options.stream;
    const isApiProvider = Boolean(api);
    for (let attempt = 0; ; attempt++) {
      signal.throwIfAborted();
      let attemptEmitted = false;
      const attemptTurnStart = turn.length;
      const attemptTextStart = answer.text.length;
      const attemptCallbacks: ModelCallbacks = {
        text: (delta) => {
          if (delta) attemptEmitted = true;
          callbacks.text(delta);
        },
        toolStarted: (name, callId) => {
          if (!name) return;
          if (showsAsStep(name) && (callId || answer.text.trim())) attemptEmitted = true;
          callbacks.toolStarted(name, callId);
        },
        item: (item) => callbacks.item(item),
      };
      const attemptEmit = (event: HarnessEvent) => {
        if (event.type === "text" || event.type === "text.set" || event.type === "activity") attemptEmitted = true;
        emit(event);
      };
      try {
        const res = api && configuration
          ? await api.respond(configuration, signal, body)
          : await this.call("POST", "/responses", { body, sessionId: options.sessionId, signal });
        if (!res.ok) throw await readHttpFailure(res, this.label, isApiProvider);
        return codec
          ? await codec.read(res, attemptCallbacks)
          : await streamResponse(res, attemptEmit, answer, turn, attemptCallbacks, continuingText, api?.label);
      } catch (error) {
        if (signal.aborted) throw error;
        const emitted = attemptEmitted || answer.text.length !== attemptTextStart;
        if (emitted || attempt >= MAX_REQUEST_RETRIES) throw error;
        let retryAfterMs: number | null = null;
        if (error instanceof ProviderHttpError) {
          if (classifyHttpFailure(error, isApiProvider) !== "retry") throw error;
          if (error.retryAfterMs !== null && error.retryAfterMs > MAX_RETRY_AFTER_MS) throw error;
          retryAfterMs = error.retryAfterMs;
        } else if (!isRetryableTransportError(error)) {
          throw error;
        }
        turn.length = attemptTurnStart;
        await this.sleep(this.retryDelayMs(attempt, retryAfterMs), signal);
      }
    }
  }

  private retryDelayMs(attempt: number, retryAfterMs: number | null): number {
    if (retryAfterMs !== null) return retryAfterMs;
    const raw = DEFAULT_RETRY_BASE_MS * 2 ** attempt * (0.9 + Math.random() * 0.2);
    return Math.min(MAX_BACKOFF_MS, Math.round(raw));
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
    const auth = this.options.auth;
    if (!auth) throw new Error("ChatGPT sign-in is unavailable.");
    return sendSignedIn(auth, this.fetch, path.startsWith("https://") ? path : `${BASE_URL}${path}`, {
      method,
      ...(options.body ? { body: JSON.stringify(options.body) } : {}),
      ...(options.signal ? { signal: options.signal } : {}),
    }, {
      ...(options.sessionId ? { session_id: options.sessionId } : {}),
      ...(options.body ? { "content-type": "application/json", accept: "text/event-stream" } : {}),
    });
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
  web: WebSearch | undefined;
  route: ToolRoute;
}): Promise<{ reacted: boolean; images: ToolImage[] }> {
  const { turn, parallelReads, tools, request, web, route } = input;
  // A use_tool call runs, shows, and takes turns as the tool that it names. Its output keeps
  // the call's own ID, so the history still matches what the model sent.
  const calls = input.calls.map(unwrapUseTool);
  let reacted = false;
  const images: ToolImage[] = [];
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
    const outputs = await Promise.all(calls.slice(index, end).map(async (call) => {
      const result = await runCall(call, tools, request, web, route);
      if (call.name === "react" && !result.failed) reacted = true;
      if (result.image) images.push(result.image);
      return {
        type: "function_call_output",
        call_id: call.call_id,
        output: result.output,
      };
    }));
    turn.push(...outputs);
    index = end;
  }
  return { reacted, images };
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
  callbacks: ModelCallbacks,
  continuingText = false,
  label = "ChatGPT",
): Promise<ModelRound> {
  const summaries = new Map<string, string>();
  const reasoningTitles = new Map<string, string>();
  const calls: FunctionCall[] = [];
  const roundStart = turn.length;
  let sawToolCall = false;
  let suppressFirstSeparator = continuingText;
  if (!res.body) throw new Error(`${label} returned an empty stream.`);
  for await (const event of readEvents<Record<string, unknown> & { type: string }>(res.body)) {
    switch (event.type) {
      case "response.output_text.delta":
        callbacks.text(String(event.delta ?? ""));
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
          callbacks.toolStarted(String(item.name ?? ""), typeof item.call_id === "string" ? item.call_id : undefined);
        }
        break;
      }
      case "response.reasoning_summary_text.delta": {
        const id = String(event.item_id);
        const nextSummary = (summaries.get(id) ?? "") + String(event.delta ?? "");
        summaries.set(id, nextSummary);
        const heading = reasoningTitle(nextSummary);
        if (heading && heading !== reasoningTitles.get(id)) {
          reasoningTitles.set(id, heading);
          emit({ type: "activity", activity: reasoningStep({ id }, "running", nextSummary, heading) });
        }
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
        return {
          resolvedModel: response.model ?? null,
          usage: response.usage ? toUsage(response.usage) : undefined,
          calls,
          ...(turn.slice(roundStart).some((item) => item.type === "reasoning") ? { reasoned: true } : {}),
        };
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
          const lastMessageIndex = turn.findLastIndex((item, index) => index >= roundStart && item.type === "message");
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

/** Says what an answer with no text and no tool calls held instead, so that the person can tell why it failed. */
function emptyReplyError(label: string, { stopReason, reasoned, usage }: ModelRound, tries: number): string {
  const outputTokens = usage?.outputTokens;
  const what = reasoned
    ? "returned only thinking and no answer"
    : stopReason === "tool_calls"
      ? "said that it called a tool, but sent no tool call"
      : outputTokens
        ? "returned an empty reply, although the model wrote something"
        : "returned an empty reply";
  const details = [
    `${tries} tries`,
    ...(stopReason ? [`finish reason "${stopReason}"`] : []),
    ...(outputTokens !== undefined ? [`${outputTokens} output ${outputTokens === 1 ? "token" : "tokens"}`] : []),
  ];
  return `${label} ${what} (${details.join(", ")}).`;
}

function roundLimitWarning(round: number, maxRounds: number): string | null {
  const remaining = maxRounds - round;
  if (remaining === 1) {
    return "[Skishes: 1 round remaining in this turn. Do not call more tools; write your final reply now.]";
  }
  const earlyWarning = Math.min(5, maxRounds - 1);
  if (remaining > 1 && remaining === earlyWarning) {
    return `[Skishes: ${remaining} rounds remaining in this turn. Wrap up your work so you can give a clear final reply.]`;
  }
  return null;
}

function userTextItem(text: string): Item {
  return { type: "message", role: "user", content: [{ type: "input_text", text }] };
}

function formatTokenCount(tokens: number): string {
  if (tokens >= 10_000) return `${Math.round(tokens / 1000)}k`;
  if (tokens >= 1_000) return `${(tokens / 1000).toFixed(1).replace(/\.0$/, "")}k`;
  return String(Math.round(tokens));
}

export function contextFullnessCue(input: {
  contextTokens: number | undefined;
  contextWindow: number | undefined;
  compaction?: CompactionSettings;
  hasMemoryTool: boolean;
}): string | null {
  const { contextTokens, contextWindow, compaction, hasMemoryTool } = input;
  if (contextTokens === undefined || !Number.isFinite(contextTokens) || contextTokens <= 0) return null;
  const window = contextWindow !== undefined && Number.isFinite(contextWindow) && contextWindow > 0 ? contextWindow : undefined;
  if (compaction?.enabled) {
    const budget = compactionBudget(compaction, window);
    if (!Number.isFinite(budget) || budget <= 0) return null;
    const threshold = window !== undefined
      ? Math.min(Math.floor(budget * 0.8), Math.floor(window * 0.75))
      : Math.floor(budget * 0.8);
    if (contextTokens < threshold) return null;
    const memoryHint = hasMemoryTool
      ? " Save any important durable facts or preferences with the memory tool before older turns are compacted."
      : "";
    if (window !== undefined) {
      return `[Skishes: context ${formatTokenCount(contextTokens)} / ${formatTokenCount(window)} tokens (compacts at ${formatTokenCount(budget)}).${memoryHint}]`;
    }
    return `[Skishes: context ${formatTokenCount(contextTokens)} / ${formatTokenCount(budget)} tokens before compaction.${memoryHint}]`;
  }
  if (window === undefined) return null;
  if (contextTokens < Math.floor(window * 0.75)) return null;
  const memoryHint = hasMemoryTool
    ? " Save any important durable facts with the memory tool while space remains."
    : "";
  return `[Skishes: context ${formatTokenCount(contextTokens)} / ${formatTokenCount(window)} tokens.${memoryHint}]`;
}

/** Runs one tool call and shows it as a step, unless it is a reaction. Returns what the model reads. */
async function runCall(call: FunctionCall, context: ToolContext, request: TurnRequest, web?: WebSearch, route?: ToolRoute): Promise<{ output: string; failed: boolean; image?: ToolImage }> {
  const args = parseArguments(call.arguments);
  const parsedArgs = typeof args === "string" ? {} : args;
  const shown = showsAsStep(call.name);
  const prepared = typeof args === "string" ? null : request.skishesTools?.prepareActivity?.(call.name, args) ?? null;
  const step: Activity = {
    id: call.call_id,
    ...describeCall(call.name, parsedArgs, "running"),
    ...(prepared ?? {}),
    status: "running",
    startedAt: Date.now(),
  };
  if (shown) request.emit({ type: "activity", activity: step });
  const result = typeof args === "string"
    ? { output: `Error: ${args}`, detail: args, failed: true }
    : await executeTool(call.name, args, context, request.skishesTools, web, request.personId, route);
  if (shown) {
    const finishedDelegation = result.activity?.delegation;
    const delegation = finishedDelegation ? { ...step.delegation, ...finishedDelegation } : step.delegation;
    request.emit({
      type: "activity",
      activity: {
        ...step,
        ...describeCall(call.name, parsedArgs, "done"),
        ...(result.activity ?? {}),
        ...(delegation ? { delegation } : {}),
        status: result.failed ? "failed" : "done",
        completedAt: Date.now(),
        ...(result.detail ? { detail: result.detail } : {}),
      },
    });
  }
  return { output: result.output, failed: result.failed, ...(result.image ? { image: result.image } : {}) };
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
  skishesTools: TurnRequest["skishesTools"],
  web: WebSearch | undefined,
  personId: string | undefined,
  route?: ToolRoute,
): Promise<ToolResult & { activity?: Partial<Activity>; image?: ToolImage }> {
  if (route && name === LOAD_TOOLS) return route.load(args);
  if (name === USE_TOOL) {
    const detail = "use_tool needs the name of a tool that load_tools returned, and its arguments.";
    return { output: `Error: ${detail}`, detail, failed: true };
  }
  // A model can name a tool that it was not offered, directly or through use_tool.
  const builtIn = builtInToolOf(name);
  if (builtIn && !context.builtInTools[builtIn]) {
    const detail = context.files && builtIn === "shell"
      ? `${name} is not available in a private Skish, because commands need files that are not encrypted.`
      : `${name} is turned off for this Skish.`;
    return { output: `Error: ${detail}`, detail, failed: true };
  }
  if (web && isWebTool(name)) {
    try {
      if (name === "web_fetch" && Array.isArray(args.urls)) {
        const problem = await skishesTools?.webAddressProblem?.(args.urls.filter((url): url is string => typeof url === "string"));
        if (problem) return { output: `Error: ${problem}`, detail: problem, failed: true };
      }
      // A private Skish's pages stay out of the shared page cache.
      const output = await web.call(name, args, context.signal, { cache: !context.files, ...(personId ? { personId } : {}) });
      skishesTools?.markOutsideContent?.("web", name, output);
      return { output, failed: false };
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      return { output: `Error: ${detail}`, detail, failed: true };
    }
  }
  const fileTool = [...TOOLS, ...VAULT_TOOLS].some((tool) => tool.name === name);
  if (!skishesTools || fileTool) return runTool(name, args, context);
  const result = await skishesTools.call(name, args);
  return result.kind === "success"
    ? { output: JSON.stringify(result.data), failed: false, ...(result.activity ? { activity: result.activity } : {}), ...(result.image ? { image: result.image } : {}) }
    : { output: `Error: ${result.message}`, failed: true, ...(result.activity ? { activity: result.activity } : {}) };
}

/**
 * Adds a result for each tool call that has none, such as after an interruption. ChatGPT
 * refuses a history with an unanswered call.
 */
function answerEveryCall(turn: Item[]): Item[] {
  const result: Item[] = [];
  const pending: unknown[] = [];
  let sawOutput = false;
  const flushPending = () => {
    for (const callId of pending) {
      result.push({ type: "function_call_output", call_id: callId, output: "The turn stopped before this ran." });
    }
    pending.length = 0;
    sawOutput = false;
  };
  for (const item of turn) {
    if (item.type === "function_call") {
      if (sawOutput) flushPending();
      pending.push(item.call_id);
      result.push(item);
      continue;
    }
    if (item.type === "function_call_output") {
      sawOutput = true;
      const idx = pending.indexOf(item.call_id);
      if (idx >= 0) pending.splice(idx, 1);
      result.push(item);
      continue;
    }
    const isAssistantPart =
      item.type === "reasoning" ||
      item.type === "anthropic_thinking" ||
      (item.type === "message" && item.role === "assistant");
    if (!isAssistantPart || sawOutput) flushPending();
    result.push(item);
  }
  flushPending();
  return result;
}

/** What a private Skish is told in place of its computer. */
const VAULT_FILES =
  "# Your files\n\nThis Skish is private. You have a workspace of your own, where you can create, read, change, search, move, and delete text files and folders, such as a journal, and they stay encrypted with your conversations. Give paths relative to your workspace, such as `journal/2026-01-31.md`. A folder exists while a file is in it. Deleting is permanent, so delete only what the person asked you to or a file that you made and no longer need. You cannot run commands or attach files to a message. The person reads, downloads, and deletes your files in this Skish's settings, under Artifacts. If a request needs a command, say that a private Skish cannot run one.";
/** The same, when the person turned the file tools off. */
const NO_FILES =
  "# No computer\n\nThis Skish is private, so you cannot run commands, and its file tools are turned off. If the person asks for something that needs either, say so.";

/**
 * The folders and limits of the agent's sandbox, as instructions for the model. An agent with
 * neither shell nor file tools gets none, and one without the shell gets no command notes.
 */
function environment(folders: ShellPaths, builtIn: BuiltInTools, places: { canAsk: boolean; approved: string[] }): string[] {
  if (!builtIn.shell && !builtIn.files) return [];
  const system = process.platform === "darwin" ? "macOS" : process.platform === "linux" ? "Linux" : process.platform;
  const host = folders.hostCommands;
  const network = host
    ? folders.network ? "the host's own network" : "off"
    : folders.network ? "public HTTP and HTTPS through Skishes' proxy" : "off";
  const folderLines = [
    ...(folders.writable.length ? [`- Other folders that you may write: ${folders.writable.join(", ")}`] : []),
    ...(folders.readable.length ? [`- Folders that you may read but not change: ${folders.readable.join(", ")}`] : []),
  ];
  if (!builtIn.shell) {
    return [[
      "# Your computer",
      "",
      `You can work with files on the host, a ${system} computer. You cannot run commands.`,
      "",
      `- Workspace: ${folders.workspace}`,
      `- Home folder: ${folders.home}`,
      ...folderLines,
      "- File tools are scoped to these folders. Other files on the host are outside your access.",
    ].join("\n")];
  }
  return [[
    "# Your computer",
    "",
    builtIn.files
      ? `You can run commands and work with files on the host, a ${system} computer.`
      : `You can run commands on the host, a ${system} computer.`,
    "",
    `- Workspace, where commands start: ${folders.workspace}`,
    `- Home folder, where packages that you install stay (for example \`python3 -m venv ~/venv\`, \`pip install --user\`, \`npm install\`): ${folders.home}`,
    ...folderLines,
    `- Network for commands: ${network}.`,
    "- Each `terminal` command's processes end when that command ends, including ones that it starts in the background. Use `background_process` when a server or watcher needs to stay running across commands. The temporary folder ($TMPDIR) lasts for this turn.",
    host
      ? "- The host owner lets your commands run directly on the host, with the host user's access to its files. File tools are scoped to the workspace, home folder, and granted folders."
        + (folders.hostLimited ? ` ${limitNote(places)}` : "")
      : "- Commands and file tools are sandboxed. Other files on the host are outside your access.",
  ].join("\n")];
}

/** What a limited host command cannot reach, and what to do about it. */
function limitNote({ canAsk, approved }: { canAsk: boolean; approved: string[] }): string {
  const user = homedir();
  if (!canAsk) return "Skishes blocks some places there, such as its own data. Do not look for a way around that. sudo and tools that start their own sandbox do not work.";
  return `Private places are blocked until the host owner opens them: hidden files and folders in ${user}` +
    (process.platform === "darwin" ? `, ${user}/Library, the Keychain, and opening or controlling other apps` : ", systemd, the desktop's services, and containers") +
    ". " +
    (process.platform === "darwin" ? `You cannot make hidden files directly in ${user} either. ` : `You can work in the folders in ${user}, but you cannot make anything directly in it. `) +
    (approved.length ? `These are already open, so use them without asking: ${approved.join(", ")}. ` : "") +
    "When the request needs another one, call request_host_access first, and do not look for another way in. Skishes' own data, sudo, and tools that start their own sandbox never work.";
}

/** The requested level and fast mode, kept only when the model offers them. */
function offeredSettings(info: ModelInfo | undefined, requested: { effort: string | null; fast: boolean }): ModelSettings {
  return {
    ...(requested.effort && info?.efforts?.includes(requested.effort) ? { effort: requested.effort } : {}),
    ...(requested.fast && info?.fast ? { fast: true } : {}),
  };
}

function reasoningStep(item: Item, status: "running" | "done", summary: string, title?: string): Activity {
  const now = Date.now();
  return {
    id: String(item.id),
    kind: "reasoning",
    title: status === "running" ? (title || "Thinking") : "Thought it through",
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

function isImageRejection(text: string): boolean {
  return /(?:input_image|image_url|media_type|image[^\n]{0,40}(?:invalid|corrupt|unsupported|too large|could not|decode|format|dimension|pixel|data|reject)|(?:invalid|unsupported|corrupt|bad)[^\n]{0,40}(?:image|base64|vision|multimodal)|does not support[^\n]{0,40}(?:image|vision|multimodal))/i.test(
    text,
  );
}

/** Whether an error says that the provider cannot take a PDF, such as one that is damaged or has too many pages. */
function isDocumentRejection(text: string): boolean {
  return /(?:input_file|file_data|application\/pdf|\bpdfs?\b|\bdocument\.source\b|\b(?:documents?|files?)\b[^\n]{0,40}(?:invalid|corrupt|unsupported|not supported|too large|could not|decode|format|reject|password|encrypted)|(?:invalid|unsupported|corrupt|bad|could not process|does not support|not support)[^\n]{0,40}\b(?:documents?|files?)\b)/i.test(
    text,
  );
}

function attachmentRejection(text: string): "strip_images" | "strip_documents" | null {
  // Some errors about a PDF also mention a media type or base64, so a clear sign of a PDF decides first.
  if (/input_file|file_data|application\/pdf|\bpdfs?\b|\bdocument\.source\b/i.test(text)) return "strip_documents";
  if (isImageRejection(text)) return "strip_images";
  return isDocumentRejection(text) ? "strip_documents" : null;
}

export function classifyHttpFailure(
  error: ProviderHttpError,
  isApiProvider: boolean,
): "retry" | "strip_images" | "strip_documents" | "strip_reasoning" | "compact_overflow" | "fail" {
  const rejected = error.status === 400 || error.status === 422 ? attachmentRejection(error.body) : null;
  if (rejected && !(rejected === "strip_documents" && isOverflowErrorMessage(error.body))) return rejected;
  if (
    error.status === 400 &&
    !/reasoning[._](?:effort|summary)|(?:unsupported|unknown)\s+parameter[^\n]{0,30}reasoning|does not support[^\n]{0,30}reasoning/i.test(
      error.body,
    ) &&
    /(?:redacted_thinking|(?:encrypted|signature)[^\n]{0,40}(?:reasoning|thinking|thought)|(?:reasoning|thinking|thought)[^\n]{0,40}(?:encrypted|signature)|(?:invalid|unknown|unsupported|unexpected|corrupt|rejected)[^\n]{0,40}(?:reasoning|thinking|thought)[^\n]{0,30}(?:item|block|detail|signature|content|encrypted)|(?:reasoning|thinking|thought)[^\n]{0,40}(?:item|block|detail|signature|content)[^\n]{0,40}(?:invalid|reject|not found|unknown|mismatch|unsupported|corrupt|must|without))/i.test(
      error.body,
    )
  ) {
    return "strip_reasoning";
  }
  if (
    error.status === 413 ||
    ((error.status === 400 || error.status === 422) &&
      error.code !== "string_above_max_length" &&
      (error.code === "context_length_exceeded" || isOverflowErrorMessage(error.body)))
  ) {
    return "compact_overflow";
  }
  if (error.code && NON_RETRYABLE_CODES.has(error.code)) return "fail";
  if ([408, 409, 500, 502, 503, 504, 529].includes(error.status)) return "retry";
  if (error.status === 429) {
    if (isApiProvider) return /insufficient_quota|quota|billing|credit/i.test(error.body) ? "fail" : "retry";
    return isChatGptRateLimit(error.code, error.body) ? "retry" : "fail";
  }
  return "fail";
}

export function stripReasoningItems<T>(items: readonly T[]): { items: T[]; removed: number } {
  let removed = 0;
  const next: T[] = [];
  for (const item of items) {
    if (!item || typeof item !== "object") {
      next.push(item);
      continue;
    }
    const record = item as Record<string, unknown>;
    if (record.type === "reasoning" || record.type === "anthropic_thinking") {
      removed++;
      continue;
    }
    if (record.type === "message" && "reasoning_details" in record && record.reasoning_details !== undefined) {
      const { reasoning_details: _removed, ...rest } = record;
      removed++;
      const hasContent =
        Array.isArray(rest.content) &&
        rest.content.some((part) => {
          if (!part || typeof part !== "object") return false;
          const block = part as Record<string, unknown>;
          if (block.type === "output_text" || block.type === "input_text" || block.type === "text") {
            return typeof block.text === "string" && block.text.length > 0;
          }
          return true;
        });
      if (hasContent || rest.role !== "assistant") next.push(rest as T);
      continue;
    }
    next.push(item);
  }
  return { items: next, removed };
}

const VALID_PORTABLE_CALL_ID = /^[a-zA-Z0-9_-]+$/;

function normalizeToolArguments(raw: unknown): string {
  if (typeof raw !== "string" || !raw.trim()) return "{}";
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) return raw;
  } catch {}
  return "{}";
}

/**
 * Sanitizes normalized LoopItem[] history for handoff to another provider: strips provider-only
 * reasoning items, assigns unique portable call IDs per tool-call group, normalizes malformed
 * JSON arguments, inserts synthetic outputs for any unanswered call within its group, drops
 * stray outputs, and returns null when an opaque provider compaction blob cannot be replayed
 * across providers.
 */
export function prepareProviderSwitchHistory(items: readonly unknown[]): unknown[] | null {
  if (items.length === 0) return null;
  if (items.some((item) => item !== null && typeof item === "object" && isCompaction(item as Item))) {
    return null;
  }
  const stripped = stripReasoningItems(items).items;
  const allocatedIds = new Set<string>();
  let nextSynthetic = 1;
  const allocateCallId = (rawId: string): string => {
    if (VALID_PORTABLE_CALL_ID.test(rawId) && !allocatedIds.has(rawId)) {
      allocatedIds.add(rawId);
      return rawId;
    }
    let candidate = `call_switch_${nextSynthetic++}`;
    while (allocatedIds.has(candidate)) candidate = `call_switch_${nextSynthetic++}`;
    allocatedIds.add(candidate);
    return candidate;
  };

  const result: unknown[] = [];
  const activeGroup: Array<{ rawId: string; portableId: string }> = [];
  let sawOutput = false;
  const flushGroup = () => {
    for (const pending of activeGroup) {
      result.push({
        type: "function_call_output",
        call_id: pending.portableId,
        output: "The turn stopped before this ran.",
      });
    }
    activeGroup.length = 0;
    sawOutput = false;
  };

  for (const raw of stripped) {
    if (!raw || typeof raw !== "object") continue;
    const record = raw as Record<string, unknown>;
    if (record.type === "function_call" && typeof record.call_id === "string" && typeof record.name === "string") {
      if (sawOutput) flushGroup();
      const portableId = allocateCallId(record.call_id);
      activeGroup.push({ rawId: record.call_id, portableId });
      result.push({
        ...record,
        call_id: portableId,
        arguments: normalizeToolArguments(record.arguments),
      });
      continue;
    }
    if (record.type === "function_call_output" && typeof record.call_id === "string") {
      sawOutput = true;
      const matchIndex = activeGroup.findIndex((entry) => entry.rawId === record.call_id);
      if (matchIndex < 0) continue;
      const [matched] = activeGroup.splice(matchIndex, 1);
      result.push({
        ...record,
        call_id: matched!.portableId,
        output: typeof record.output === "string" ? record.output : "",
      });
      continue;
    }
    const isAssistantText = record.type === "message" && record.role === "assistant";
    if (!isAssistantText || sawOutput) flushGroup();
    result.push(raw);
  }
  flushGroup();
  return result.length > 0 ? result : null;
}

function isRetryableTransportError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (error.name === "TimeoutError" || error instanceof TypeError) return true;
  const code = errorCodeOf(error);
  if (code && RETRYABLE_ERROR_CODES.has(code)) return true;
  return /ended the answer early|ended before completion|returned an empty stream|fetch failed|network|socket|econnreset|econnrefused|etimedout|epipe|timed out|timeout|connection (?:reset|closed|refused|terminated)|premature close|unexpected eof|stream (?:closed|aborted|reset|terminated)/i.test(
    error.message,
  );
}

function errorCodeOf(error: Error): string | null {
  const direct = (error as { code?: unknown }).code;
  if (typeof direct === "string" && direct) return direct;
  const cause = (error as { cause?: unknown }).cause;
  if (cause && typeof cause === "object" && "code" in cause && typeof (cause as { code?: unknown }).code === "string") {
    return (cause as { code: string }).code || null;
  }
  return null;
}

function parseRetryAfterMs(header: string | null): number | null {
  if (!header) return null;
  const trimmed = header.trim();
  if (!trimmed) return null;
  if (/^\d+$/.test(trimmed)) return Number(trimmed) * 1000;
  if (/^[+-]?\d+(?:\.\d+)?$/.test(trimmed)) return null;
  if (!/[a-zA-Z]/.test(trimmed)) return null;
  const timestamp = Date.parse(trimmed);
  if (!Number.isFinite(timestamp)) return null;
  return Math.max(0, timestamp - Date.now());
}

function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason ?? new DOMException("The operation was aborted.", "AbortError"));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Whether a ChatGPT 429 limits how fast requests arrive, which passes in seconds, rather than
 * the plan's usage window. ChatGPT answers a burst of requests with no code and the detail
 * "Rate limit exceeded". A usage-window limit has a code such as `usage_limit_reached`, or a
 * detail that says when to try again.
 */
function isChatGptRateLimit(code: string | null, text: string): boolean {
  if (code === "rate_limit_exceeded" || code === "rate_limit_error") return true;
  if (code) return false;
  return /rate limit/i.test(text) && !/usage limit/i.test(text);
}

async function readHttpFailure(res: Response, label: string, isApiProvider: boolean): Promise<ProviderHttpError> {
  const raw = await res.text().catch(() => "");
  let detail = raw.trim();
  let code: string | null = null;
  try {
    const parsed = JSON.parse(raw) as {
      code?: unknown;
      detail?: unknown;
      message?: unknown;
      error?: { code?: unknown; type?: unknown; message?: unknown };
    };
    if (typeof parsed.error?.code === "string" && parsed.error.code) code = parsed.error.code;
    else if (typeof parsed.error?.type === "string" && parsed.error.type) code = parsed.error.type;
    else if (typeof parsed.code === "string" && parsed.code) code = parsed.code;

    if (typeof parsed.error?.message === "string") detail = parsed.error.message.trim();
    else if (typeof parsed.detail === "string") detail = parsed.detail.trim();
    else if (typeof parsed.message === "string") detail = parsed.message.trim();
  } catch {}
  detail = detail.slice(0, 500).trim();
  const retryAfterMs = parseRetryAfterMs(res.headers.get("retry-after"));
  const message = isApiProvider
    ? (detail ? `${label} returned HTTP ${res.status}. ${detail}` : `${label} returned HTTP ${res.status}.`)
    : res.status === 429 && isChatGptRateLimit(code, detail)
      ? "ChatGPT received too many requests at once. Try again in a minute."
      : res.status === 429
        ? `ChatGPT's usage limit is reached. ${detail}`.trim()
        : `ChatGPT answered HTTP ${res.status}. ${detail}`.trim();
  return new ProviderHttpError(message, { status: res.status, body: raw, code, retryAfterMs });
}

/** The allowance windows in a ChatGPT usage answer. Codex calls them primary and secondary. */
export function chatGptUsage(body: unknown, checkedAt: number): ProviderUsage | null {
  const root = body && typeof body === "object" ? body as Record<string, unknown> : {};
  const limits = root.rate_limit && typeof root.rate_limit === "object" ? root.rate_limit as Record<string, unknown> : {};
  const windows: UsageWindow[] = [];
  for (const key of ["primary_window", "secondary_window"]) {
    const raw = limits[key];
    if (!raw || typeof raw !== "object") continue;
    const window = raw as Record<string, unknown>;
    if (typeof window.used_percent !== "number" || !Number.isFinite(window.used_percent)) continue;
    const seconds = typeof window.limit_window_seconds === "number" ? window.limit_window_seconds : undefined;
    const minutes = seconds && seconds > 0 ? Math.round(seconds / 60) : undefined;
    windows.push({
      id: key === "primary_window" ? "primary" : "secondary",
      label: minutes ? windowLabel(minutes) : key === "primary_window" ? "Primary" : "Secondary",
      usedPercent: Math.max(0, Math.min(100, window.used_percent)),
      ...(typeof window.reset_at === "number" && window.reset_at > 0 ? { resetsAt: window.reset_at * 1000 } : {}),
      ...(minutes ? { windowMinutes: minutes } : {}),
    });
  }
  if (!windows.length) return null;
  windows.sort((a, b) => (a.windowMinutes ?? Infinity) - (b.windowMinutes ?? Infinity));
  return { harness: "chatgpt", ...(typeof root.plan_type === "string" ? { plan: root.plan_type } : {}), windows, checkedAt };
}

/** A window's name from its length, such as "5-hour" or "Weekly". */
function windowLabel(minutes: number): string {
  const days = minutes / (24 * 60);
  if (days >= 28) return "Monthly";
  if (Math.abs(days - 7) < 0.5) return "Weekly";
  if (days >= 1 && Number.isInteger(days)) return `${days}-day`;
  const hours = Math.round(minutes / 60);
  return hours >= 1 ? `${hours}-hour` : `${minutes}-minute`;
}
