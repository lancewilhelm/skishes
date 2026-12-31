import { WEB_PROVIDER_IDS, WEB_PROVIDER_LABELS, type WebProviderId } from "@skishes/protocol";
import { SecretError, SecretStore } from "../secrets.ts";
import { MAX_OWN_SITES, SHIPPED_BLOCKED_SITES, siteDomain } from "./blocked-sites.ts";

interface StoredWebProvider {
  apiKey?: string;
  baseUrl?: string;
  /** This computer only: whether the owner turned it on. */
  on?: true;
}

const ORDER_KEY = "order";
const COMBINE_KEY = "combine-news";
const BLOCKED_KEY = "blocked-sites";
const ALLOWED_KEY = "allowed-sites";
/** One record in the settings file holds less than 16 KB. */
const MAX_SITES_BYTES = 16_000;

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

  /** Whether a search for recent news asks every provider in the order at once. */
  combinesNews(): boolean {
    return this.records.getValue(COMBINE_KEY) !== null;
  }

  setCombinesNews(value: unknown): void {
    if (typeof value !== "boolean") throw new SecretError(400, "combineNews must be true or false.");
    if (value) this.records.set({ key: COMBINE_KEY, value: "true" });
    else this.records.delete(COMBINE_KEY);
  }

  /** The sites that the owner added to the ones that Skishes leaves out of search results. */
  ownBlockedSites(): string[] {
    return this.sites(BLOCKED_KEY);
  }

  /** The sites that Skishes ships as left out, and that the owner allows. */
  allowedSites(): string[] {
    return this.sites(ALLOWED_KEY).filter((site) => SHIPPED_BLOCKED_SITES.includes(site));
  }

  /** Every site that Skishes leaves out of search results. */
  blockedSites(): Set<string> {
    const allowed = this.allowedSites();
    return new Set([...SHIPPED_BLOCKED_SITES.filter((site) => !allowed.includes(site)), ...this.ownBlockedSites()]);
  }

  /** Saves the owner's list. Each entry may be a domain or an address, and Skishes keeps its domain. */
  setBlockedSites(value: unknown): void {
    if (!Array.isArray(value) || value.length > MAX_OWN_SITES || !value.every((site) => typeof site === "string")) {
      throw new SecretError(400, `Enter up to ${MAX_OWN_SITES} sites, as a list of domains.`);
    }
    const sites = new Set<string>();
    for (const entry of value as string[]) {
      if (!entry.trim()) continue;
      const domain = siteDomain(entry);
      if (!domain) throw new SecretError(400, `"${entry.trim().slice(0, 100)}" is not a domain, such as example.com.`);
      if (!SHIPPED_BLOCKED_SITES.includes(domain)) sites.add(domain);
    }
    this.saveSites(BLOCKED_KEY, sites);
  }

  /** Saves which of the sites that Skishes ships the owner wants in search results after all. */
  setAllowedSites(value: unknown): void {
    if (!Array.isArray(value) || !value.every((site) => SHIPPED_BLOCKED_SITES.includes(site))) {
      throw new SecretError(400, "Allow only sites that Skishes leaves out by itself.");
    }
    this.saveSites(ALLOWED_KEY, new Set(value as string[]));
  }

  private sites(key: string): string[] {
    const saved = this.records.getValue(key);
    return saved ? (JSON.parse(saved) as unknown[]).filter((site): site is string => typeof site === "string") : [];
  }

  private saveSites(key: string, sites: ReadonlySet<string>): void {
    const value = JSON.stringify([...sites].sort());
    if (value.length > MAX_SITES_BYTES) throw new SecretError(400, "The list of sites is too long. Remove some of them.");
    if (sites.size === 0) this.records.delete(key);
    else this.records.set({ key, value });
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
