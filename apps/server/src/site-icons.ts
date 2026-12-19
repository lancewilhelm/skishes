import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { siteDomain } from "@skishes/protocol";
import { resolvePublicAddress } from "./command-proxy.ts";
import { fetchPinned } from "./mcp/client.ts";

export interface SiteIcon {
  bytes: Uint8Array<ArrayBuffer>;
  type: string;
}

/** Sends one GET request to a public address. Tests replace it. */
export type SiteIconFetch = (url: URL, signal: AbortSignal) => Promise<Response>;

const MAX_BYTES = 256 * 1024;
const MAX_REDIRECTS = 3;
const TIMEOUT_MS = 6_000;
const DAY_MS = 24 * 60 * 60 * 1000;
/** How long a saved icon, and a saved "this site has none", stay before Skishes asks again. */
const FRESH_MS = { icon: 30 * DAY_MS, none: 7 * DAY_MS } as const;
/** The most sites that the folder keeps. The oldest ones go first. */
const MAX_SAVED = 1_000;

/**
 * The icons of the sites that answers link to. The host asks a site for `/favicon.ico` once and
 * saves the result, so a reader's browser never contacts the site, and the site cannot tell when
 * anyone reads a message. An empty file records a site that has no icon.
 */
export class SiteIcons {
  private readonly loading = new Map<string, Promise<SiteIcon | null>>();

  constructor(
    private readonly folder: string,
    private readonly fetchIcon: SiteIconFetch = fetchPublic,
  ) {}

  /** The icon of a domain from `siteDomain`, or null when it has none or cannot be reached. */
  async get(domain: string): Promise<SiteIcon | null> {
    if (siteDomain(`https://${domain}`) !== domain) return null;
    const saved = this.read(domain);
    if (saved !== undefined) return saved;
    let loading = this.loading.get(domain);
    if (!loading) {
      loading = this.load(domain).finally(() => this.loading.delete(domain));
      this.loading.set(domain, loading);
    }
    return loading;
  }

  /** The saved icon, null for a site that has none, or undefined when Skishes has to ask (again). */
  private read(domain: string, anyAge = false): SiteIcon | null | undefined {
    try {
      const path = join(this.folder, domain);
      const age = Date.now() - statSync(path).mtimeMs;
      const bytes = new Uint8Array(readFileSync(path));
      if (!anyAge && age > (bytes.length ? FRESH_MS.icon : FRESH_MS.none)) return undefined;
      const type = imageType(bytes);
      return type ? { bytes, type } : null;
    } catch {
      return undefined;
    }
  }

  private async load(domain: string): Promise<SiteIcon | null> {
    // A site that does not answer now keeps the icon that it had.
    const icon = (await this.request(domain).catch(() => null)) ?? this.read(domain, true) ?? null;
    try {
      mkdirSync(this.folder, { recursive: true, mode: 0o700 });
      // A rename never leaves half an icon behind.
      const partial = join(this.folder, `.${domain}.partial`);
      writeFileSync(partial, icon?.bytes ?? new Uint8Array(), { mode: 0o600 });
      renameSync(partial, join(this.folder, domain));
      this.prune();
    } catch {
      // Without the saved copy, the next reader asks the site again.
    }
    return icon;
  }

  private async request(domain: string): Promise<SiteIcon | null> {
    const signal = AbortSignal.timeout(TIMEOUT_MS);
    let url = new URL(`https://${domain}/favicon.ico`);
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const response = await this.fetchIcon(url, signal);
      const next = response.status >= 300 && response.status < 400 ? response.headers.get("location") : null;
      if (!next) {
        const bytes = response.ok ? await readBounded(response) : null;
        if (!bytes) await response.body?.cancel().catch(() => {});
        const type = bytes && imageType(bytes);
        return type ? { bytes, type } : null;
      }
      await response.body?.cancel().catch(() => {});
      url = new URL(next, url);
      if (url.protocol !== "https:" || url.port || url.username || url.password) return null;
    }
    return null;
  }

  private prune(): void {
    const names = readdirSync(this.folder);
    if (names.length <= MAX_SAVED) return;
    const byAge = names
      .map((name) => ({ name, at: statSync(join(this.folder, name)).mtimeMs }))
      .sort((a, b) => a.at - b.at);
    for (const { name } of byAge.slice(0, names.length - MAX_SAVED)) rmSync(join(this.folder, name), { force: true });
  }
}

/** Dials the address that was checked, so that a second DNS answer cannot lead into the home network. */
async function fetchPublic(url: URL, signal: AbortSignal): Promise<Response> {
  return fetchPinned(url, await resolvePublicAddress(url), { method: "GET", headers: { accept: "image/*" }, signal });
}

async function readBounded(response: Response): Promise<Uint8Array<ArrayBuffer> | null> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.length;
    if (size > MAX_BYTES) return null;
    chunks.push(chunk);
  }
  return new Uint8Array(Buffer.concat(chunks));
}

/** The image type that the first bytes show. A site's own content type is often wrong. SVG is left out, because it can hold scripts. */
function imageType(bytes: Uint8Array): string | null {
  const starts = (...values: number[]) => values.every((value, index) => bytes[index] === value);
  if (starts(0x89, 0x50, 0x4e, 0x47)) return "image/png";
  if (starts(0x00, 0x00, 0x01, 0x00)) return "image/x-icon";
  if (starts(0xff, 0xd8, 0xff)) return "image/jpeg";
  if (starts(0x47, 0x49, 0x46, 0x38)) return "image/gif";
  if (starts(0x52, 0x49, 0x46, 0x46) && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return "image/webp";
  return null;
}

/** A plain globe, in a gray that shows on light and dark pages, for a site with no icon. */
export const GLOBE_ICON =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" fill="none" stroke="#858580" stroke-width="1.3">' +
  '<circle cx="8" cy="8" r="6"/><ellipse cx="8" cy="8" rx="2.6" ry="6"/><path d="M2 8h12"/></svg>';
