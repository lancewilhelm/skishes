import { isEndpointId, type HarnessInfo, type ModelInfo, type ModelProviderId } from "@skishes/protocol";
import { LEGACY_ENDPOINT_NAME, type ModelProviderSettings, type StoredModelProvider } from "../../model-provider-settings.ts";
import { MAX_ANTHROPIC_OUTPUT_TOKENS } from "./anthropic-codec.ts";
import type { ModelCodec } from "./model-codec.ts";

const PROVIDERS = {
  openai: { label: "OpenAI API", base: "https://api.openai.com/v1", path: "/responses" },
  anthropic: { label: "Anthropic API", base: "https://api.anthropic.com/v1", path: "/messages" },
  openrouter: { label: "OpenRouter", base: "https://openrouter.ai/api/v1", path: "/chat/completions" },
} as const satisfies Record<ModelProviderId, { label: string; base: string; path: string }>;

/** Every OpenAI-compatible endpoint takes Chat Completions at the address that the host owner gave. */
const ENDPOINT = { base: null, path: "/chat/completions" } as const;

export interface AvailableModel {
  info: ModelInfo;
  tools: boolean;
  images: boolean;
  /** Whether the model itself reads PDFs. */
  documents: boolean;
  /** The model's context window in tokens, when the host owner or the provider's model list says. */
  contextWindow?: number;
  /** The model's maximum output tokens, when the provider's model list says. */
  maxOutputTokens?: number;
  /** Whether the model accepts adaptive thinking, when the provider's model list says. */
  adaptiveThinking?: boolean;
  /** Whether the model accepts only a fixed thinking budget, when the provider's model list says. */
  budgetThinking?: boolean;
  /** Whether `info.efforts` are Skishes' own levels, which set the budget and are not sent as an effort. */
  budgetOnlyEffort?: boolean;
}

/** Anthropic's effort levels, lowest first. */
const ANTHROPIC_EFFORTS = ["low", "medium", "high", "xhigh", "max"];

/** The levels that Skishes offers for a model with a thinking budget but no effort levels of its own. */
const BUDGET_EFFORTS = ["low", "medium", "high"];

/**
 * Anthropic models that take `speed: "fast"` on a plain Messages request. The model list does
 * not report fast mode, so Skishes names them here.
 */
const ANTHROPIC_FAST_MODELS = new Set(["claude-opus-5-5", "claude-fable-5-2", "claude-mythos-5-2"]);

export class ApiModelProvider {
  private catalog: { key: string; models: AvailableModel[]; expires: number } | undefined;

  /** True for an OpenAI-compatible endpoint that the host owner added, rather than a named provider. */
  readonly endpoint: boolean;

  constructor(readonly id: ModelProviderId | string, private readonly settings: ModelProviderSettings, private readonly fetchImpl: typeof fetch = fetch) {
    this.endpoint = isEndpointId(id);
  }

  /** An endpoint's label is its current name, so a rename shows everywhere at once. */
  get label(): string {
    return this.endpoint ? this.settings.get(this.id).name ?? LEGACY_ENDPOINT_NAME : PROVIDERS[this.id as ModelProviderId].label;
  }

  private get spec(): { base: string | null; path: string } {
    return this.endpoint ? ENDPOINT : PROVIDERS[this.id as ModelProviderId];
  }

  status(): HarnessInfo {
    const configuration = this.settings.describe(this.id);
    const ready = this.endpoint ? Boolean(configuration.baseUrl) : configuration.hasKey;
    return {
      id: this.id, label: this.label, program: "Skishes' own agent loop", signIn: "api", ready, configuration,
      ...(this.endpoint ? { endpoint: true } : {}),
    };
  }

  configuration(): StoredModelProvider {
    return this.settings.get(this.id);
  }

  async models(config: StoredModelProvider, signal?: AbortSignal): Promise<AvailableModel[]> {
    const key = JSON.stringify(config);
    if (this.catalog?.key === key && this.catalog.expires > Date.now()) return this.catalog.models;
    const timeout = AbortSignal.timeout(10_000);
    let models: AvailableModel[];
    try {
      const response = await this.call("/models", config, signal ? AbortSignal.any([timeout, signal]) : timeout);
      if (!response.ok) throw new Error(`${this.label} refused the model list (HTTP ${response.status}).`);
      const body: unknown = await response.json();
      if (!body || typeof body !== "object" || !("data" in body) || !Array.isArray(body.data)) {
        throw new Error(`${this.label} returned an invalid model list.`);
      }
      models = body.data.flatMap((item: unknown) => this.model(item, config) ?? []);
    } catch (error) {
      if (!config.model || signal?.aborted) throw error;
      models = [];
    }
    const preferred = config.model;
    if (preferred && !models.some(({ info }) => info.id === preferred)) {
      models.unshift({
        info: { id: preferred, name: preferred },
        tools: this.endpoint ? config.tools === true : true,
        images: this.endpoint ? config.images === true : true,
        documents: this.readsDocuments(null),
        ...(config.contextWindow ? { contextWindow: config.contextWindow } : {}),
      });
    }
    if (models.length) {
      const first = models.find(({ info }) => info.id === preferred) ?? models[0]!;
      first.info.isDefault = true;
    }
    this.catalog = { key, models, expires: Date.now() + 60_000 };
    return models;
  }

  async codec(): Promise<ModelCodec | null> {
    if (this.id === "openai") return null;
    if (this.id === "anthropic") return (await import("./anthropic-codec.ts")).anthropicCodec;
    const { chatCodec, createChatCodec } = await import("./chat-codec.ts");
    return this.id === "openrouter" ? createChatCodec({ anthropicCache: true, allowDocuments: true }) : chatCodec;
  }

  /**
   * Sends a turn's request with no timeout of its own. A server such as llama-swap loads the model
   * on the first request, which can take minutes before the first byte, and Bun's fetch sets no
   * default timeout either (a 330-second wait succeeded on Bun 1.4.5). Only the turn's signal stops it.
   *
   * An endpoint's extra parameters go first, so a field that Skishes sets always wins.
   */
  respond(config: StoredModelProvider, signal: AbortSignal, body: Record<string, unknown>): Promise<Response> {
    return this.call(this.spec.path, config, signal, { ...config.parameters, ...body });
  }

  private model(value: unknown, config: StoredModelProvider): AvailableModel | null {
    if (!value || typeof value !== "object" || !("id" in value) || typeof value.id !== "string" || !value.id) return null;
    if (this.id === "openai" && value.id !== config.model && (
      !/^(gpt-|o[134])/.test(value.id) || /audio|realtime|transcribe|search-preview|image|tts|instruct|deep-research/.test(value.id)
    )) return null;
    const name = "display_name" in value && typeof value.display_name === "string" ? value.display_name :
      "name" in value && typeof value.name === "string" ? value.name : value.id;
    const tools = this.endpoint ? config.tools === true : this.id !== "openrouter" ||
      ("supported_parameters" in value && Array.isArray(value.supported_parameters) && value.supported_parameters.includes("tools"));
    const architecture = "architecture" in value ? value.architecture : null;
    const modalities = architecture && typeof architecture === "object" && "input_modalities" in architecture &&
      Array.isArray(architecture.input_modalities) ? architecture.input_modalities : null;
    const routerImages = modalities?.includes("image");
    const images = this.endpoint ? config.images === true : this.id !== "openrouter" || Boolean(routerImages);
    // The owner's number wins, because a server can report the model's limit and load less than that.
    const contextWindow = config.contextWindow ?? contextWindowOf(value);
    const maxOutputTokens = this.id === "anthropic" ? anthropicMaxOutputTokensOf(value) : undefined;
    const ownEfforts = this.id === "anthropic" ? anthropicEffortsOf(value) : [];
    const fast = this.id === "anthropic" && ANTHROPIC_FAST_MODELS.has(value.id);
    const adaptiveThinking = this.id === "anthropic" && supported(capability(value, "thinking", "types", "adaptive"));
    const budgetThinking = this.id === "anthropic" && !adaptiveThinking && supported(capability(value, "thinking", "types", "enabled"));
    const budgetOnlyEffort = budgetThinking && !ownEfforts.length;
    const efforts = budgetOnlyEffort ? BUDGET_EFFORTS : ownEfforts;
    return {
      info: {
        id: value.id,
        name,
        ...(efforts.length > 1 ? { efforts } : {}),
        ...(fast ? { fast, fastNote: "Up to 2.5x faster output, at twice the price" } : {}),
      },
      tools,
      images,
      documents: this.readsDocuments(modalities),
      ...(contextWindow ? { contextWindow } : {}),
      ...(maxOutputTokens ? { maxOutputTokens } : {}),
      ...(adaptiveThinking ? { adaptiveThinking } : {}),
      ...(budgetThinking ? { budgetThinking } : {}),
      ...(budgetOnlyEffort ? { budgetOnlyEffort } : {}),
    };
  }

  /**
   * OpenRouter also takes PDFs for models that cannot read them, but it then converts each one with a
   * paid service for every request. Skishes sends PDFs only to OpenRouter models that list file input.
   */
  private readsDocuments(modalities: readonly unknown[] | null): boolean {
    if (this.endpoint) return false;
    return this.id !== "openrouter" || modalities?.includes("file") === true;
  }

  private call(path: string, config: StoredModelProvider, signal: AbortSignal, body?: Record<string, unknown>): Promise<Response> {
    const base = this.spec.base ?? config.baseUrl;
    if (!base || (!this.endpoint && !config.apiKey)) throw new Error(`Set up ${this.label} in Settings → Providers.`);
    const headers: Record<string, string> = {};
    if (this.id === "anthropic") {
      headers["x-api-key"] = config.apiKey!;
      headers["anthropic-version"] = "2023-06-01";
    } else if (config.apiKey) headers.authorization = `Bearer ${config.apiKey}`;
    if (body) {
      headers["content-type"] = "application/json";
      headers.accept = "text/event-stream";
    }
    return this.fetchImpl(base + path, {
      method: body ? "POST" : "GET",
      headers,
      ...(body ? { body: JSON.stringify(body) } : {}),
      redirect: "error",
      signal,
    });
  }
}

/**
 * The context window that a model list entry states. Providers name it differently: OpenRouter
 * says `context_length`, Anthropic `max_input_tokens`, vLLM `max_model_len`, and LM Studio
 * `max_context_length`. llama.cpp puts the size that it loaded in `meta.n_ctx`.
 */
function contextWindowOf(entry: object): number | undefined {
  const fields = entry as Record<string, unknown>;
  const meta = fields.meta as Record<string, unknown> | null | undefined;
  for (const value of [
    fields.context_length, fields.max_input_tokens, fields.max_model_len, fields.max_context_length, fields.context_window, meta?.n_ctx,
  ]) {
    if (typeof value === "number" && Number.isFinite(value) && value > 0) return Math.floor(value);
  }
  return undefined;
}

/** Follows `path` through the `capabilities` object of an Anthropic model list entry. */
function capability(entry: object, ...path: string[]): unknown {
  let value: unknown = (entry as Record<string, unknown>).capabilities;
  for (const key of path) {
    if (!value || typeof value !== "object") return undefined;
    value = (value as Record<string, unknown>)[key];
  }
  return value;
}

function supported(value: unknown): boolean {
  return Boolean(value && typeof value === "object" && (value as Record<string, unknown>).supported === true);
}

/** The effort levels that an Anthropic model list entry supports, lowest first. */
function anthropicEffortsOf(entry: object): string[] {
  if (!supported(capability(entry, "effort"))) return [];
  return ANTHROPIC_EFFORTS.filter((level) => supported(capability(entry, "effort", level)));
}

function anthropicMaxOutputTokensOf(entry: object): number | undefined {
  const value = (entry as Record<string, unknown>).max_tokens;
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return undefined;
  const floored = Math.floor(value);
  return floored > 0 ? Math.min(floored, MAX_ANTHROPIC_OUTPUT_TOKENS) : undefined;
}
