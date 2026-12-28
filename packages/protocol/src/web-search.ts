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
  /** The address of the owner's own Firecrawl server, or null for the provider's service. */
  baseUrl: string | null;
  /** The problem with the account or the server that the last request met, until a request works. */
  problem: { message: string; at: number } | null;
}

export interface WebSearchSettings {
  providers: WebProviderInfo[];
  /** The providers that Skishes tries, in order. It never contacts one that is missing here. */
  order: WebProviderId[];
}

export interface ConfigureWebProvider {
  /** Leave it out to keep the saved key. */
  apiKey?: string;
  /** Firecrawl only: the address of a self-hosted server, or "" for Firecrawl's own service. */
  baseUrl?: string;
}
