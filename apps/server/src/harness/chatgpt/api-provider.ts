import type { HarnessInfo, ModelInfo, ModelProviderId } from "@staf/protocol";
import type { ModelProviderSettings, StoredModelProvider } from "../../model-provider-settings.ts";
import { MAX_ANTHROPIC_OUTPUT_TOKENS } from "./anthropic-codec.ts";
import type { ModelCodec } from "./model-codec.ts";

const PROVIDERS = {
  openai: { label: "OpenAI API", base: "https://api.openai.com/v1", path: "/responses" },
  anthropic: { label: "Anthropic API", base: "https://api.anthropic.com/v1", path: "/messages" },
  openrouter: { label: "OpenRouter", base: "https://openrouter.ai/api/v1", path: "/chat/completions" },
  local: { label: "Local model", base: null, path: "/chat/completions" },
} as const;

export interface AvailableModel {
  info: ModelInfo;
  tools: boolean;
  images: boolean;
  /** The model's context window in tokens, when the provider's model list says. */
  contextWindow?: number;
  /** The model's maximum output tokens, when the provider's model list says. */
  maxOutputTokens?: number;
}

export class ApiModelProvider {
  private catalog: { key: string; models: AvailableModel[]; expires: number } | undefined;

  constructor(readonly id: ModelProviderId, private readonly settings: ModelProviderSettings, private readonly fetchImpl: typeof fetch = fetch) {}

  get label(): string {
    return PROVIDERS[this.id].label;
  }

  status(): HarnessInfo {
    const configuration = this.settings.describe(this.id);
    const ready = this.id === "local" ? Boolean(configuration.baseUrl) : configuration.hasKey;
    return { id: this.id, label: this.label, program: "Staf's own agent loop", signIn: "api", ready, configuration };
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
      models.unshift({ info: { id: preferred, name: preferred }, tools: this.id === "local" ? config.tools === true : true, images: this.id !== "local" });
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
    return this.id === "openrouter" ? createChatCodec({ anthropicCache: true }) : chatCodec;
  }

  respond(config: StoredModelProvider, signal: AbortSignal, body: Record<string, unknown>): Promise<Response> {
    return this.call(PROVIDERS[this.id].path, config, signal, body);
  }

  private model(value: unknown, config: StoredModelProvider): AvailableModel | null {
    if (!value || typeof value !== "object" || !("id" in value) || typeof value.id !== "string" || !value.id) return null;
    if (this.id === "openai" && value.id !== config.model && (
      !/^(gpt-|o[134])/.test(value.id) || /audio|realtime|transcribe|search-preview|image|tts|instruct|deep-research/.test(value.id)
    )) return null;
    const name = "display_name" in value && typeof value.display_name === "string" ? value.display_name :
      "name" in value && typeof value.name === "string" ? value.name : value.id;
    const tools = this.id === "local" ? config.tools === true : this.id !== "openrouter" ||
      ("supported_parameters" in value && Array.isArray(value.supported_parameters) && value.supported_parameters.includes("tools"));
    const architecture = "architecture" in value ? value.architecture : null;
    const routerImages = architecture && typeof architecture === "object" && "input_modalities" in architecture &&
      Array.isArray(architecture.input_modalities) && architecture.input_modalities.includes("image");
    const images = this.id === "openrouter" ? Boolean(routerImages) : this.id !== "local";
    const contextWindow = contextWindowOf(value);
    const maxOutputTokens = this.id === "anthropic" ? anthropicMaxOutputTokensOf(value) : undefined;
    return {
      info: { id: value.id, name },
      tools,
      images,
      ...(contextWindow ? { contextWindow } : {}),
      ...(maxOutputTokens ? { maxOutputTokens } : {}),
    };
  }

  private call(path: string, config: StoredModelProvider, signal: AbortSignal, body?: Record<string, unknown>): Promise<Response> {
    const base = PROVIDERS[this.id].base ?? config.baseUrl;
    if (!base || (this.id !== "local" && !config.apiKey)) throw new Error(`Set up ${this.label} in Settings → Providers.`);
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
 * `max_context_length`.
 */
function contextWindowOf(entry: object): number | undefined {
  for (const key of ["context_length", "max_input_tokens", "max_model_len", "max_context_length", "context_window"]) {
    const value = (entry as Record<string, unknown>)[key];
    if (typeof value === "number" && Number.isFinite(value) && value > 0) return Math.floor(value);
  }
  return undefined;
}

function anthropicMaxOutputTokensOf(entry: object): number | undefined {
  const value = (entry as Record<string, unknown>).max_tokens;
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return undefined;
  const floored = Math.floor(value);
  return floored > 0 ? Math.min(floored, MAX_ANTHROPIC_OUTPUT_TOKENS) : undefined;
}
