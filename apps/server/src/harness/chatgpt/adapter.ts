import type { Activity, HarnessInfo, LoginStart, ModelInfo, TokenUsage } from "@staf/protocol";
import { VERSION } from "../../config.ts";
import type { HarnessAdapter, HarnessEvent, TurnOutcome, TurnRequest, TurnUsageReport } from "../types.ts";
import type { ChatGptAuth, Credentials } from "./auth.ts";

// Staf's own agent loop on ChatGPT. It follows Hermes Agent's Codex backend: the Responses
// API at ChatGPT's Codex endpoint, with `store: false`, so Staf keeps the whole history.
const BASE_URL = "https://chatgpt.com/backend-api/codex";
/** The models endpoint hides models that need a newer Codex than `client_version`. */
const MODELS_CLIENT_VERSION = "99.0.0";
const MODELS_TTL_MS = 10 * 60_000;
/** ChatGPT's service tier for fast mode. */
const FAST_TIER = "priority";

/** One item of the model-facing history, as the Responses API sends and takes it. */
type Item = Record<string, unknown> & { type?: string };

/** Where the loop keeps each session's items. Staf's database implements it. */
export interface LoopHistory {
  loopItems(sessionId: string): unknown[];
  appendLoopItems(sessionId: string, items: unknown[]): void;
  deleteLoopItems(sessionId: string): void;
}

export interface ChatGptLoopOptions {
  auth: ChatGptAuth;
  history: LoopHistory;
  fetch?: typeof fetch;
  /** Called when a sign-in finishes, so the app can show the new status. */
  onStatusChange?: () => void;
}

interface CatalogModel {
  slug: string;
  display_name?: string;
  visibility?: string;
  priority?: number;
  default_reasoning_level?: string;
  supported_reasoning_levels?: Array<{ effort: string }>;
  service_tiers?: Array<{ id: string; description?: string }>;
}

export class ChatGptLoopAdapter implements HarnessAdapter {
  readonly id = "chatgpt";
  readonly label = "ChatGPT (Staf)";

  private models: { list: ModelInfo[]; at: number } | null = null;
  private readonly fetch: typeof fetch;

  constructor(private readonly options: ChatGptLoopOptions) {
    this.fetch = options.fetch ?? fetch;
  }

  async status(): Promise<HarnessInfo> {
    const base: HarnessInfo = {
      id: this.id,
      label: this.label,
      program: "Staf's own agent loop",
      signIn: "staf",
      experimental: true,
      note: "Plain chat for now. Commands, files, and web search come in later slices.",
      ready: true,
    };
    if (!this.options.auth.signedIn()) {
      return { ...base, ready: false, signedIn: false, detail: "Not signed in. Sign in under Settings → Providers, or run `staf login chatgpt`." };
    }
    const account = this.options.auth.account();
    return { ...base, signedIn: true, ...(account ? { account } : {}) };
  }

  async startLogin(): Promise<LoginStart> {
    const { url, code, done } = await this.options.auth.startLogin();
    done.then(() => this.options.onStatusChange?.(), () => {});
    return { url, code };
  }

  async listModels(): Promise<ModelInfo[]> {
    if (this.models && Date.now() - this.models.at < MODELS_TTL_MS) return this.models.list;
    const res = await this.call("GET", `/models?client_version=${MODELS_CLIENT_VERSION}`);
    if (!res.ok) throw new Error(`ChatGPT answered HTTP ${res.status} for the list of models.`);
    const { models } = (await res.json()) as { models: CatalogModel[] };
    const visible = models.filter((model) => model.visibility === "list").sort((a, b) => (a.priority ?? 99) - (b.priority ?? 99));
    const list = visible.map((model, index) => toModelInfo(model, index === 0));
    this.models = { list, at: Date.now() };
    return list;
  }

  async deleteSession(sessionId: string): Promise<void> {
    this.options.history.deleteLoopItems(sessionId);
  }

  async close(): Promise<void> {}

  async runTurn(request: TurnRequest): Promise<TurnOutcome> {
    const saved = request.sessionId ? this.options.history.loopItems(request.sessionId) : [];
    // A session with no saved items is gone, so start over with the conversation as text.
    const resumed = saved.length > 0;
    const sessionId = resumed ? request.sessionId! : crypto.randomUUID();
    if (!resumed) request.emit({ type: "session", sessionId });
    const lost = request.sessionId !== null && !resumed;
    const text = lost ? (request.inputWithHistory ?? request.input) : request.input;
    const question: Item = { type: "message", role: "user", content: [{ type: "input_text", text }] };
    const answer: Item[] = [];
    let report: TurnUsageReport = lost ? { sessionAction: "recovered" } : {};
    try {
      const model = request.model ?? (await this.defaultModel());
      const fast = request.fast && (await this.modelInfo(model))?.fast === true;
      const body = {
        model,
        instructions: request.instructions,
        input: [...saved, question],
        store: false,
        stream: true,
        reasoning: { ...(request.effort ? { effort: request.effort } : {}), summary: "auto" },
        include: ["reasoning.encrypted_content"],
        prompt_cache_key: sessionId,
        ...(fast ? { service_tier: FAST_TIER } : {}),
      };
      const res = await this.call("POST", "/responses", { body, sessionId, signal: request.signal });
      if (!res.ok) return { status: "failed", error: await describeFailure(res), report };
      report = { ...report, ...(await streamTurn(res, request.emit, answer)) };
      return { status: "completed", report };
    } catch (error) {
      if (request.signal.aborted) return { status: "interrupted", report };
      return { status: "failed", error: error instanceof Error ? error.message : String(error), report };
    } finally {
      // Save the question even after a failure, so the next turn still has it.
      this.options.history.appendLoopItems(sessionId, [question, ...answer]);
    }
  }

  private async defaultModel(): Promise<string> {
    const models = await this.listModels();
    const model = models.find((m) => m.isDefault) ?? models[0];
    if (!model) throw new Error("ChatGPT offered no models.");
    return model.id;
  }

  private async modelInfo(id: string): Promise<ModelInfo | undefined> {
    return (await this.listModels().catch(() => [])).find((model) => model.id === id);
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
          ...(options.sessionId ? { session_id: options.sessionId } : {}),
          ...(options.body ? { "content-type": "application/json", accept: "text/event-stream" } : {}),
        },
        ...(options.body ? { body: JSON.stringify(options.body) } : {}),
        ...(options.signal ? { signal: options.signal } : {}),
      });
    const res = await send(await this.options.auth.credentials());
    if (res.status !== 401) return res;
    return send(await this.options.auth.refresh());
  }
}

/** Reads the event stream of one response, emitting the answer and steps as they arrive. */
async function streamTurn(res: Response, emit: (event: HarnessEvent) => void, answer: Item[]): Promise<TurnUsageReport> {
  const summaries = new Map<string, string>();
  for await (const event of readEvents(res)) {
    switch (event.type) {
      case "response.output_text.delta":
        emit({ type: "text", text: String(event.delta ?? "") });
        break;
      case "response.output_item.added": {
        const item = event.item as Item;
        if (item.type === "reasoning") emit({ type: "activity", activity: reasoningStep(item, "running", "") });
        break;
      }
      case "response.reasoning_summary_text.delta": {
        const id = String(event.item_id);
        summaries.set(id, (summaries.get(id) ?? "") + String(event.delta ?? ""));
        break;
      }
      case "response.output_item.done": {
        const item = event.item as Item;
        answer.push(item);
        if (item.type === "reasoning") emit({ type: "activity", activity: reasoningStep(item, "done", summaries.get(String(item.id)) ?? "") });
        break;
      }
      case "response.completed": {
        const response = event.response as { model?: string; usage?: ResponseUsage };
        return { resolvedModel: response.model ?? null, ...(response.usage ? { usage: toUsage(response.usage) } : {}) };
      }
      case "response.failed":
      case "error": {
        const failure = (event.response as { error?: { message?: string } } | undefined)?.error ?? (event as { message?: string });
        throw new Error(`ChatGPT stopped the answer: ${failure.message ?? "no reason given"}`);
      }
    }
  }
  throw new Error("ChatGPT ended the answer early.");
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
