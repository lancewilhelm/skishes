import type { WebResult } from "./provider.ts";

/** How much one place in a list counts. The usual value for joining ranked lists, which keeps the first places from ruling. */
const RANK_OFFSET = 60;

/**
 * Joins the results of several providers into one list, best first. A page that more than one provider found comes
 * first and appears once, with the longer of its texts. The rest take turns, in the order of the lists.
 */
export function combineResults(lists: readonly WebResult[][]): WebResult[] {
  const joined = new Map<string, { result: WebResult; score: number }>();
  for (const list of lists) {
    const seen = new Set<string>();
    for (const [rank, result] of list.entries()) {
      const key = pageKey(result.url);
      if (seen.has(key)) continue;
      seen.add(key);
      const known = joined.get(key);
      joined.set(key, {
        result: known && known.result.text.length >= result.text.length ? known.result : result,
        score: (known?.score ?? 0) + 1 / (RANK_OFFSET + rank),
      });
    }
  }
  // The sort keeps the order of equal scores, so the owner's first provider wins a tie.
  return [...joined.values()].sort((a, b) => b.score - a.score).map(({ result }) => result);
}

/** One page's address without the parts that differ between providers, such as "www." and tracking parameters. */
function pageKey(address: string): string {
  const url = URL.parse(address);
  if (!url) return address;
  for (const name of [...url.searchParams.keys()]) {
    if (/^(?:utm_.*|fbclid|gclid)$/i.test(name)) url.searchParams.delete(name);
  }
  return `${url.host.replace(/^www\./, "")}${url.pathname.replace(/\/+$/, "")}?${url.searchParams}`;
}
