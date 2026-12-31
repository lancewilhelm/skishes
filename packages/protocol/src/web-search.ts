// The services that search the web and read pages for every Skish on the host.

export const WEB_PROVIDER_IDS = ["local", "exa", "firecrawl"] as const;
export type WebProviderId = (typeof WEB_PROVIDER_IDS)[number];

export const WEB_PROVIDER_LABELS: Record<WebProviderId, string> = { local: "This computer", exa: "Exa", firecrawl: "Firecrawl" };

/** One provider's settings, as only the host owner sees them. The key itself never leaves the host. */
export interface WebProviderInfo {
  id: WebProviderId;
  /** Whether the owner set it up. Exa is always ready, because it has a free service without a key. */
  ready: boolean;
  hasKey: boolean;
  /** The address of the owner's own Firecrawl server, or null for the provider's service. */
  baseUrl: string | null;
  /** The problem with the account or the server that the last request met, until a request works. */
  problem: { message: string; at: number } | null;
}

/** SearXNG, which Skishes installs and runs on the host, and the reader that opens pages from the host. */
export interface LocalSearch {
  /** Why this host cannot run SearXNG, or null. */
  unavailable: string | null;
  installed: boolean;
  /** Whether this Skishes has another version than the installed one. */
  updateAvailable: boolean;
  /** Whether the host has a Chromium for pages that need a browser. */
  hasBrowser: boolean;
  state: "stopped" | "downloading" | "starting" | "running" | "failed";
  /** Why it failed. */
  reason: string | null;
}

export const LOCAL_SEARCH_ACTIONS = ["start", "cancel", "stop", "remove"] as const;
export type LocalSearchAction = (typeof LOCAL_SEARCH_ACTIONS)[number];

export interface WebSearchSettings {
  providers: WebProviderInfo[];
  local: LocalSearch;
  /** The providers that Skishes tries, in order. It never contacts one that is missing here. */
  order: WebProviderId[];
  /** Whether a search for recent pages asks every provider in `order` at once and joins their results. */
  combineNews: boolean;
  /** Sites that Skishes leaves out of every provider's search results. */
  blockedSites: {
    /** The AI-written trackers and copy sites that Skishes ships. */
    shipped: string[];
    /** The shipped ones that the owner wants in search results after all. */
    allowed: string[];
    /** The ones that the owner added. */
    own: string[];
  };
}

/** The changes that PUT /api/web-search takes. Leave out what stays. */
export interface WebSearchPatch {
  order?: WebProviderId[];
  combineNews?: boolean;
  blockedSites?: string[];
  /** Shipped sites only. */
  allowedSites?: string[];
}

export interface ConfigureWebProvider {
  /** Leave it out to keep the saved key. */
  apiKey?: string;
  /** Firecrawl only: the address of a self-hosted server, or "" for Firecrawl's own service. */
  baseUrl?: string;
}
