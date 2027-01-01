import {
  CONTEXT_WINDOW_RANGE, isContextWindow, isEndpointId, MODEL_PROVIDER_IDS, RESERVED_ENDPOINT_PARAMETERS,
  type ModelProviderConfiguration, type ModelProviderId,
} from "@skishes/protocol";
import { SecretStore } from "./secrets.ts";

export interface StoredModelProvider {
  apiKey?: string;
  /** An endpoint's name. The endpoint from before named endpoints has none and shows as "Local model". */
  name?: string;
  baseUrl?: string;
  model?: string;
  tools?: boolean;
  /** Whether an endpoint's models accept images. */
  images?: boolean;
  /** The context window in tokens for an endpoint's models, which wins over what the server reports. */
  contextWindow?: number;
  /** Extra fields for each request to an endpoint. */
  parameters?: Record<string, unknown>;
}

const MAX_PARAMETERS_LENGTH = 8_192;

export class ModelProviderInputError extends Error {}

/** The name of the endpoint from before named endpoints, which providers.json saved as "local". */
export const LEGACY_ENDPOINT_NAME = "Local model";

export function isModelProviderId(id: string): id is ModelProviderId {
  return MODEL_PROVIDER_IDS.some((provider) => provider === id);
}

/**
 * Provider credentials are kept apart from the secret store that agents can use. Each provider
 * and each OpenAI-compatible endpoint is one record in providers.json, keyed by its harness ID.
 */
export class ModelProviderSettings {
  private readonly records: SecretStore;

  constructor(file: string) {
    this.records = new SecretStore(file);
  }

  get(id: string): StoredModelProvider {
    const stored = this.records.getValue(id);
    return stored ? JSON.parse(stored) : {};
  }

  /** The saved endpoints' IDs: "local" first, then the others in the order that they were added. */
  endpointIds(): string[] {
    return this.records.listSummaries()
      .filter(({ key }) => isEndpointId(key))
      .sort((a, b) => Number(b.key === "local") - Number(a.key === "local") || a.createdAt - b.createdAt)
      .map(({ key }) => key);
  }

  describe(id: string): ModelProviderConfiguration {
    const { apiKey, name, baseUrl, model, tools, images, contextWindow, parameters } = this.get(id);
    const endpointName = isEndpointId(id) ? name ?? LEGACY_ENDPOINT_NAME : undefined;
    return {
      hasKey: Boolean(apiKey),
      ...(endpointName === undefined ? {} : { name: endpointName }),
      ...(baseUrl === undefined ? {} : { baseUrl }),
      ...(model === undefined ? {} : { model }),
      ...(tools === undefined ? {} : { tools }),
      ...(images === undefined ? {} : { images }),
      ...(contextWindow === undefined ? {} : { contextWindow }),
      ...(parameters === undefined ? {} : { parameters }),
    };
  }

  /** Saves a new endpoint and returns its ID. */
  addEndpoint(input: Record<string, unknown>): string {
    if (input.name === undefined) throw new ModelProviderInputError("Enter a name for the endpoint.");
    const taken = new Set(this.records.listSummaries().map(({ key }) => key));
    let id: string;
    do id = `endpoint-${crypto.randomUUID().replaceAll("-", "").slice(0, 10)}`; while (taken.has(id));
    this.configure(id, input);
    return id;
  }

  configure(id: string, input: Record<string, unknown>): ModelProviderConfiguration {
    const endpoint = isEndpointId(id);
    if (!endpoint && !isModelProviderId(id)) throw new ModelProviderInputError("That model provider is unavailable.");
    const current = this.get(id);
    const model = optionalString(input.model, "Model ID", 240) ?? current.model;
    if (input.tools !== undefined && (!endpoint || typeof input.tools !== "boolean")) {
      throw new ModelProviderInputError("Tool support can be configured for endpoints.");
    }
    if (input.images !== undefined && (!endpoint || typeof input.images !== "boolean")) {
      throw new ModelProviderInputError("Image support can be configured for endpoints.");
    }
    if (input.baseUrl !== undefined && !endpoint) throw new ModelProviderInputError("Only endpoints use a custom base URL.");
    if (input.name !== undefined && !endpoint) throw new ModelProviderInputError("Only endpoints have a name.");
    if (!endpoint && (input.contextWindow !== undefined || input.parameters !== undefined)) {
      throw new ModelProviderInputError("Only endpoints have a context window setting and extra request parameters.");
    }
    const contextWindow = input.contextWindow === undefined ? current.contextWindow : endpointContextWindow(input.contextWindow);
    const parameters = input.parameters === undefined ? current.parameters : endpointParameters(input.parameters);
    const name = endpoint ? this.endpointName(id, input.name, current.name) : undefined;
    const baseUrl = endpoint ? endpointBaseUrl(input.baseUrl ?? current.baseUrl) : undefined;
    // A key belongs to its server, so a new address forgets the old key.
    const apiKey = optionalString(input.apiKey, "API key", 4096) ?? (baseUrl === current.baseUrl ? current.apiKey : undefined);
    if (!endpoint && !apiKey) throw new ModelProviderInputError("Enter the provider's API key.");
    if (apiKey && !/^[\x21-\x7e]+$/.test(apiKey)) throw new ModelProviderInputError("An API key must contain printable characters with no spaces.");
    const next: StoredModelProvider = {
      ...(apiKey ? { apiKey } : {}), ...(name ? { name } : {}), ...(baseUrl ? { baseUrl } : {}), ...(model ? { model } : {}),
      ...(endpoint ? {
        tools: input.tools === true || (input.tools === undefined && current.tools === true),
        images: input.images === true || (input.images === undefined && current.images === true),
      } : {}),
      ...(contextWindow === undefined ? {} : { contextWindow }),
      ...(parameters === undefined ? {} : { parameters }),
    };
    this.records.set({ key: id, value: JSON.stringify(next) });
    return this.describe(id);
  }

  clear(id: string): void {
    this.records.delete(id);
  }

  /** The endpoint's checked name, which must differ from the other endpoints' names. */
  private endpointName(id: string, value: unknown, current: string | undefined): string | undefined {
    if (value === undefined) return current;
    const name = optionalString(value, "Name", 60)?.replace(/\s+/g, " ");
    if (!name) throw new ModelProviderInputError("Enter a name for the endpoint.");
    const clash = this.endpointIds().some((other) => other !== id && this.describe(other).name?.toLowerCase() === name.toLowerCase());
    if (clash) throw new ModelProviderInputError(`Another endpoint is named "${name}".`);
    return name;
  }
}

function optionalString(value: unknown, label: string, limit: number): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.length > limit) throw new ModelProviderInputError(`${label} is invalid.`);
  return value.trim();
}

function endpointContextWindow(value: unknown): number | undefined {
  if (value === null) return undefined;
  if (!isContextWindow(value)) {
    const { min, max } = CONTEXT_WINDOW_RANGE;
    throw new ModelProviderInputError(`The context window must be a whole number of tokens from ${min.toLocaleString("en-US")} to ${max.toLocaleString("en-US")}.`);
  }
  return value;
}

function endpointParameters(value: unknown): Record<string, unknown> | undefined {
  if (value === null) return undefined;
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new ModelProviderInputError('Extra request parameters must be a JSON object, such as {"temperature": 0.6}.');
  }
  const parameters = value as Record<string, unknown>;
  const reserved = RESERVED_ENDPOINT_PARAMETERS.filter((key) => Object.hasOwn(parameters, key));
  if (reserved.length) throw new ModelProviderInputError(`Skishes sets ${reserved.join(", ")} itself. Remove ${reserved.length === 1 ? "it" : "them"} from the extra request parameters.`);
  if (JSON.stringify(parameters).length > MAX_PARAMETERS_LENGTH) throw new ModelProviderInputError("The extra request parameters are too long.");
  return Object.keys(parameters).length ? parameters : undefined;
}

function endpointBaseUrl(value: unknown): string {
  const text = optionalString(value, "Base URL", 2048);
  const url = text ? URL.parse(text) : null;
  if (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new ModelProviderInputError("Enter a model server's HTTP or HTTPS base URL, such as http://127.0.0.1:11434/v1.");
  }
  return url.href.replace(/\/+$/, "");
}
