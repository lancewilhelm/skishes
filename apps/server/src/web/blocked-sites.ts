// Sites that fill search results with AI-written trackers and copies of other sites' news. Skishes leaves them out
// of every provider's results, so that an agent spends its searches and reads on real sources.

/**
 * The list that Skishes ships. Each site was seen in the 2026-12-30 search benchmark, where the agents judged it
 * AI-written or a copy of other sites without authors or sources. Add a site here only with such evidence. The
 * owner adds their own in Settings → Web search.
 */
export const SHIPPED_BLOCKED_SITES: readonly string[] = [
  "aibriefs.news",
  "ainnect.com",
  "aitoolsrecap.com",
  "approps.ai",
  "civicsproject.org",
  "envantermedya.com",
  "europesays.com",
  "govconfeed.com",
  "havoptic.com",
  "headsupai.io",
  "lmmarketcap.com",
  "ndaa.ai",
  "readmagazine.com",
  "samsearch.co",
  "settlementinsight.com",
  "shutdowntracker.com",
  "startrise.io",
  "therepublicanstar.com",
  "usmilitaryarchive.com",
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

/**
 * Leaves the results on blocked sites out of a provider's text. Every provider writes each result as a block
 * that starts with a "Title:" line and has a "URL:" line, so the blocks can be told apart.
 */
export function withoutBlockedSites(text: string, sites: ReadonlySet<string>): { text: string; kept: number; removed: number } {
  if (sites.size === 0 || !text) return { text, kept: 0, removed: 0 };
  const blocks = text.split(/\n+(?=Title: )/);
  let removed = 0;
  const kept = blocks.filter((block) => {
    const url = /^URL: (\S+)/m.exec(block)?.[1];
    if (!url || !isBlockedUrl(url, sites)) return true;
    removed++;
    return false;
  });
  return { text: kept.join("\n\n"), kept: kept.filter((block) => /^URL: /m.test(block)).length, removed };
}
