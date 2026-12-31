// Sites that fill search results with AI-written trackers and copies of other sites' news. Skishes leaves them out
// of every provider's results, so that an agent spends its searches and reads on real sources.

/**
 * The list that Skishes ships. Each site was seen in the 2026-12-30 search benchmark, where the agents judged it
 * AI-written or a copy of other sites without authors or sources. Add a site here only with such evidence. The
 * owner adds their own, and allows a shipped one, in Settings → Web search.
 */
export const SHIPPED_BLOCKED_SITES: readonly string[] = [
  "aibriefs.news",
  "aitoolsrecap.com",
  "approps.ai",
  "civicsproject.org",
  "europesays.com",
  "govconfeed.com",
  "headsupai.io",
  "ndaa.ai",
  "readmagazine.com",
  "settlementinsight.com",
  "shutdowntracker.com",
  "startrise.io",
];

/** Keeps the saved list within the size of one record in the settings file. */
export const MAX_OWN_SITES = 300;

/**
 * Reads a site that the owner typed, such as "https://www.Example.com/news", as a domain such as "example.com".
 * Returns null when it is not a domain.
 */
export function siteDomain(value: string): string | null {
  let text = value.trim().toLowerCase();
  if (!text) return null;
  if (!/^[a-z][a-z0-9+.-]*:\/\//.test(text)) text = `https://${text}`;
  const host = URL.parse(text)?.hostname.replace(/^www\./, "").replace(/\.$/, "");
  if (!host || host.length > 253 || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$/.test(host)) return null;
  return host;
}

/** Whether a result's address is on one of the sites, or on a subdomain of one. */
export function isBlockedUrl(url: string, sites: ReadonlySet<string>): boolean {
  const host = URL.parse(url)?.hostname.toLowerCase().replace(/\.$/, "");
  if (!host) return false;
  const labels = host.split(".");
  for (let start = 0; start < labels.length - 1; start++) {
    if (sites.has(labels.slice(start).join("."))) return true;
  }
  return false;
}
