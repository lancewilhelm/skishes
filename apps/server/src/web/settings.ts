import { WEB_PROVIDER_IDS, WEB_PROVIDER_LABELS, type WebProviderId } from "@skishes/protocol";
import { SecretError, SecretStore } from "../secrets.ts";

interface StoredWebProvider {
  apiKey?: string;
  baseUrl?: string;
  /** This computer only: whether the owner turned it on. */
  on?: true;
}

const ORDER_KEY = "order";

export function isWebProviderId(value: unknown): value is WebProviderId {
  return WEB_PROVIDER_IDS.some((id) => id === value);
}

/** The web providers' keys and order. Like the model providers' keys, they are apart from the secrets that agents can name. */
export class WebSearchConfig {
  private readonly records: SecretStore;

  constructor(file: string) {
    this.records = new SecretStore(file);
  }

  get(id: WebProviderId): StoredWebProvider {
    const stored = this.records.getValue(id);
    return stored ? JSON.parse(stored) : {};
  }

  isReady(id: WebProviderId): boolean {
    if (id === "exa") return true;
    const { apiKey, baseUrl, on } = this.get(id);
    return Boolean(apiKey || baseUrl || on);
  }

  configure(id: WebProviderId, input: Record<string, unknown>): void {
    const current = this.get(id);
    if (input.baseUrl !== undefined && id !== "firecrawl") throw new SecretError(400, `${WEB_PROVIDER_LABELS[id]} has no server address.`);
    const baseUrl = input.baseUrl === undefined ? current.baseUrl : serverAddress(input.baseUrl);
    // A key belongs to its server, so a new address forgets the old key.
    const apiKey = readKey(input.apiKey) ?? (baseUrl === current.baseUrl ? current.apiKey : undefined);
    if (!apiKey && !baseUrl) throw new SecretError(400, `Enter the ${WEB_PROVIDER_LABELS[id]} API key${id === "firecrawl" ? " or your server's address" : ""}.`);
    this.records.set({ key: id, value: JSON.stringify({ ...(apiKey ? { apiKey } : {}), ...(baseUrl ? { baseUrl } : {}) }) });
  }

  /** Turns this computer on or off. When the owner had chosen an order without it, it goes first. */
  useLocal(use: boolean): void {
    if (this.isReady("local") === use) return;
    if (!use) return void this.records.delete("local");
    this.records.set({ key: "local", value: JSON.stringify({ on: true }) });
    const saved = this.records.getValue(ORDER_KEY);
    if (saved && !saved.includes('"local"')) this.setOrder(["local", ...this.order().filter((id) => id !== "local")]);
  }

  /** Forgets a provider's settings. Firecrawl also leaves the order, so that nobody is left without a provider. */
  clear(id: WebProviderId): void {
    this.records.delete(id);
    if (id !== "exa") this.records.delete(ORDER_KEY);
  }

  /** The owner's choice, or else the providers that they set up, before Exa's free service. */
  order(): WebProviderId[] {
    const saved = this.records.getValue(ORDER_KEY);
    const chosen = saved ? (JSON.parse(saved) as unknown[]).filter(isWebProviderId).filter((id) => this.isReady(id)) : [];
    if (chosen.length) return chosen;
    const ready = WEB_PROVIDER_IDS.filter((id) => this.isReady(id));
    const own = ready.filter((id) => id !== "exa" || this.get(id).apiKey);
    return [...own, ...ready.filter((id) => !own.includes(id))];
  }

  setOrder(value: unknown): void {
    if (!Array.isArray(value) || value.length === 0 || new Set(value).size !== value.length || !value.every(isWebProviderId)) {
      throw new SecretError(400, "Choose at least one web search provider, each only once.");
    }
    const missing = value.find((id) => !this.isReady(id));
    if (missing) throw new SecretError(400, `Set up ${WEB_PROVIDER_LABELS[missing]} first.`);
    this.records.set({ key: ORDER_KEY, value: JSON.stringify(value) });
  }

  /** Moves the owner's `exa.api_key` from Settings → Secrets, where it was before Settings → Web search. */
  adoptExaKey(secrets: SecretStore): void {
    const key = secrets.getValue("exa.api_key")?.trim();
    if (!key || this.get("exa").apiKey) return;
    this.configure("exa", { apiKey: key });
    secrets.delete("exa.api_key");
  }
}

function readKey(value: unknown): string | undefined {
  if (value === undefined || value === "") return undefined;
  const key = typeof value === "string" ? value.trim() : "";
  if (key.length > 4096 || !/^[\x21-\x7e]+$/.test(key)) throw new SecretError(400, "An API key must contain printable characters with no spaces.");
  return key;
}

function serverAddress(value: unknown): string | undefined {
  const text = typeof value === "string" ? value.trim() : null;
  if (text === "") return undefined;
  const url = text && text.length <= 2048 ? URL.parse(text) : null;
  if (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new SecretError(400, "Enter the HTTP or HTTPS address of your Firecrawl server, such as http://127.0.0.1:3002.");
  }
  return url.href.replace(/\/+$/, "").replace(/\/v[12]$/, "");
}
