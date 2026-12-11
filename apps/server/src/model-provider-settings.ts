import { MODEL_PROVIDER_IDS, type ModelProviderConfiguration, type ModelProviderId } from "@skishes/protocol";
import { SecretStore } from "./secrets.ts";

export interface StoredModelProvider {
  apiKey?: string;
  baseUrl?: string;
  model?: string;
  tools?: boolean;
}

export class ModelProviderInputError extends Error {}

export function isModelProviderId(id: string): id is ModelProviderId {
  return MODEL_PROVIDER_IDS.some((provider) => provider === id);
}

/** Provider credentials are kept apart from the secret store that agents can use. */
export class ModelProviderSettings {
  private readonly records: SecretStore;

  constructor(file: string) {
    this.records = new SecretStore(file);
  }

  get(id: ModelProviderId): StoredModelProvider {
    const stored = this.records.getValue(id);
    return stored ? JSON.parse(stored) : {};
  }

  describe(id: ModelProviderId): ModelProviderConfiguration {
    const { apiKey, baseUrl, model, tools } = this.get(id);
    return {
      hasKey: Boolean(apiKey),
      ...(baseUrl === undefined ? {} : { baseUrl }),
      ...(model === undefined ? {} : { model }),
      ...(tools === undefined ? {} : { tools }),
    };
  }

  configure(id: ModelProviderId, input: Record<string, unknown>): ModelProviderConfiguration {
    const current = this.get(id);
    const model = optionalString(input.model, "Model ID", 240) ?? current.model;
    const local = id === "local";
    if (input.tools !== undefined && (!local || typeof input.tools !== "boolean")) {
      throw new ModelProviderInputError("Tool support can be configured for the local provider.");
    }
    if (input.baseUrl !== undefined && !local) throw new ModelProviderInputError("Only the local provider uses a custom base URL.");
    const baseUrl = local ? localBaseUrl(input.baseUrl ?? current.baseUrl) : undefined;
    const apiKey = optionalString(input.apiKey, "API key", 4096) ?? (baseUrl === current.baseUrl ? current.apiKey : undefined);
    if (!local && !apiKey) throw new ModelProviderInputError("Enter the provider's API key.");
    if (apiKey && !/^[\x21-\x7e]+$/.test(apiKey)) throw new ModelProviderInputError("An API key must contain printable characters with no spaces.");
    const next: StoredModelProvider = {
      ...(apiKey ? { apiKey } : {}), ...(baseUrl ? { baseUrl } : {}), ...(model ? { model } : {}),
      ...(local ? { tools: input.tools === true || (input.tools === undefined && current.tools === true) } : {}),
    };
    this.records.set({ key: id, value: JSON.stringify(next) });
    return this.describe(id);
  }

  clear(id: ModelProviderId): void {
    this.records.delete(id);
  }
}

function optionalString(value: unknown, label: string, limit: number): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.length > limit) throw new ModelProviderInputError(`${label} is invalid.`);
  return value.trim();
}

function localBaseUrl(value: unknown): string {
  const text = optionalString(value, "Base URL", 2048);
  const url = text ? URL.parse(text) : null;
  if (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new ModelProviderInputError("Enter a model server's HTTP or HTTPS base URL, such as http://127.0.0.1:11434/v1.");
  }
  return url.href.replace(/\/+$/, "");
}
