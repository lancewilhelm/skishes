// The services that search the web and read pages for every Skish on the host.

export const WEB_PROVIDER_IDS = ["exa", "firecrawl"] as const;
export type WebProviderId = (typeof WEB_PROVIDER_IDS)[number];

export const WEB_PROVIDER_LABELS: Record<WebProviderId, string> = { exa: "Exa", firecrawl: "Firecrawl" };

/** One provider's settings, as only the host owner sees them. The key itself never leaves the host. */
export interface WebProviderInfo {
  id: WebProviderId;
  /** Whether Skishes can use it now. Exa is always ready, because it has a free service without a key. */
  ready: boolean;
  hasKey: boolean;
  /** The address of the owner's own Firecrawl server, or null for the provider's service or the server on this computer. */
  baseUrl: string | null;
  /** The problem with the account or the server that the last request met, until a request works. */
  problem: { message: string; at: number } | null;
}

/** The Firecrawl server that Skishes installs and runs on the host. */
export type LocalFirecrawl = {
  /** Why this host cannot run it, or null. */
  unavailable: string | null;
  installed: boolean;
  /** Whether this Skishes has another version than the installed one. */
  updateAvailable: boolean;
} & (
  | { state: "stopped" | "starting" | "running" }
  | { state: "downloading"; done: number; total: number }
  | { state: "failed"; reason: string }
);

export const LOCAL_FIRECRAWL_ACTIONS = ["start", "cancel", "stop", "remove"] as const;
export type LocalFirecrawlAction = (typeof LOCAL_FIRECRAWL_ACTIONS)[number];

export interface WebSearchSettings {
  providers: WebProviderInfo[];
  localFirecrawl: LocalFirecrawl;
  /** Whether Skishes uses the server on this computer instead of the Firecrawl key or address. */
  usesLocalFirecrawl: boolean;
  /** The providers that Skishes tries, in order. It never contacts one that is missing here. */
  order: WebProviderId[];
}

export interface ConfigureWebProvider {
  /** Leave it out to keep the saved key. */
  apiKey?: string;
  /** Firecrawl only: the address of a self-hosted server, or "" for Firecrawl's own service. */
  baseUrl?: string;
}
