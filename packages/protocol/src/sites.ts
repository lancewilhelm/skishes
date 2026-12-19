// The site that a link leads to, for the icon in front of it.

/** Names that a country puts below its own ending, as in bbc.co.uk. */
const SECOND_LEVEL = new Set(["ac", "co", "com", "edu", "gov", "net", "org"]);

/**
 * The domain whose icon stands for a web address, such as `google.com` for
 * `https://docs.google.com/a`, or null when the address names no public site.
 *
 * Skishes asks only this domain for an icon, never the full host name. An agent that read a
 * harmful page could otherwise send something private out by writing it into a subdomain.
 */
export function siteDomain(address: string): string | null {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return null;
  }
  if (!/^https?:$/.test(url.protocol) || url.port || url.username || url.password) return null;
  const labels = url.hostname.toLowerCase().replace(/\.$/, "").split(".");
  if (labels.length < 2 || !labels.every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) return null;
  const ending = labels.at(-1)!;
  // An IP address, and names that exist only inside a network.
  if (!/^(?:[a-z]{2,}|xn--[a-z0-9-]+)$/.test(ending) || /^(?:local|localhost|internal|lan|home|arpa|test|invalid)$/.test(ending)) return null;
  if (url.hostname.endsWith(".ts.net")) return null;
  const size = ending.length === 2 && SECOND_LEVEL.has(labels.at(-2)!) ? 3 : 2;
  return labels.length < size ? null : labels.slice(-size).join(".");
}

/** Where this host serves the icon of a site. */
export function siteIconPath(domain: string): string {
  return `/api/site-icons/${domain}`;
}
