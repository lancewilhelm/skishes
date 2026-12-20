import type { SkillChoice, SkillSearchResponse, SkillSearchResult, SkillSource } from "@skishes/protocol";
import { isPublicHost } from "./command-proxy.ts";
import { SKILL_FILE, SKILL_FILE_COUNT, SKILL_TOTAL_BYTES, SkillError, type SkillUpload } from "./skills.ts";
import { readZip } from "./zip.ts";

// Skill sources: GitHub, skills.sh, ClawHub, /.well-known/skills/ indexes, and plain SKILL.md
// links. Skishes reaches them only when a person asks it to search or install, with plain GET
// requests that carry no cookies, keys, or anything about the household (see AGENTS.md).

export type SkillFetch = (url: string, init?: RequestInit) => Promise<Response>;

/** Fetched files and their source, before Skishes checks and scans them. */
interface FetchedSkill {
  files: SkillUpload[];
  source: Omit<SkillSource, "hash" | "installedAt">;
  /** Paths to leave out, such as a registry's own metadata. */
  skip?: string[];
}

type Resolved = { kind: "skill"; skill: FetchedSkill } | { kind: "choices"; choices: SkillChoice[] };

type Parsed =
  | { kind: "github"; owner: string; repo: string; ref?: string; path?: string; skill?: string }
  | { kind: "skills.sh"; owner: string; repo: string; skill: string }
  | { kind: "clawhub"; slug: string; owner?: string }
  | { kind: "well-known"; base: string; name?: string }
  | { kind: "url"; url: string }
  | { kind: "page"; url: string };

const TIMEOUT_MS = 20_000;
const FILE_BYTES = 1024 * 1024;
const PART = /^[A-Za-z0-9_.-]+$/;
const CLAWHUB = "https://clawhub.ai";
const CLAWHUB_SKIP = ["_meta.json", "skill-card.md"];

/** Reads a source that a person typed or picked. Throws SkillError when Skishes cannot tell what it is. */
export function parseSkillSource(input: string): Parsed {
  const text = input.trim();
  const clawhub = /^(?:clawhub:)?@([A-Za-z0-9][\w.-]*)\/([A-Za-z0-9][\w.-]*)$/i.exec(text) ?? /^clawhub:()([A-Za-z0-9][\w.-]*)$/i.exec(text);
  if (clawhub) return { kind: "clawhub", slug: clawhub[2]!, ...(clawhub[1] ? { owner: clawhub[1] } : {}) };
  if (/^[a-z]+:\/\//i.test(text)) return parseUrl(text);
  // owner/repo, owner/repo/path/to/skill, or owner/repo@skill as the skills CLI writes it.
  const short = /^([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:@([\w.-]+)|\/(.+?))?\/?$/.exec(text);
  if (short && PART.test(short[1]!) && PART.test(short[2]!)) {
    return { kind: "github", owner: short[1]!, repo: short[2]!, ...(short[3] ? { skill: short[3] } : {}), ...(short[4] ? { path: short[4] } : {}) };
  }
  throw new SkillError("Paste a GitHub, skills.sh, ClawHub, or SKILL.md address, or owner/repo for a GitHub repository.");
}

function parseUrl(text: string): Parsed {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new SkillError(`"${text}" is not a valid address.`);
  }
  if (url.protocol !== "https:") throw new SkillError("Skishes installs skills only from https:// addresses.");
  const host = url.hostname.toLowerCase().replace(/^www\./, "");
  const parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
  if (host === "github.com" && parts.length >= 2) {
    const [owner, rawRepo, mode, ref, ...rest] = parts;
    const repo = rawRepo!.replace(/\.git$/, "");
    if (!mode) return { kind: "github", owner: owner!, repo };
    if ((mode === "tree" || mode === "blob") && ref) {
      let path = rest.join("/");
      if (mode === "blob") {
        if (!path.endsWith(SKILL_FILE)) throw new SkillError("Link to a skill's folder or its SKILL.md file.");
        path = path.slice(0, -SKILL_FILE.length).replace(/\/$/, "");
      }
      return { kind: "github", owner: owner!, repo, ref, ...(path ? { path } : {}) };
    }
    throw new SkillError("Link to a GitHub repository, a folder in it, or a SKILL.md file.");
  }
  if (host === "raw.githubusercontent.com" && parts.length >= 4 && parts.at(-1) === SKILL_FILE) {
    const [owner, repo, ref, ...rest] = parts;
    const path = rest.slice(0, -1).join("/");
    return { kind: "github", owner: owner!, repo: repo!, ref: ref!, ...(path ? { path } : {}) };
  }
  if (host === "skills.sh") {
    if (parts.length === 3) return { kind: "skills.sh", owner: parts[0]!, repo: parts[1]!, skill: parts[2]! };
    if (parts.length === 2) return { kind: "github", owner: parts[0]!, repo: parts[1]! };
    throw new SkillError("Link to a skill's page on skills.sh, such as https://skills.sh/owner/repo/skill.");
  }
  if (host === "clawhub.ai") {
    if (parts.length === 3 && parts[1] === "skills") return { kind: "clawhub", owner: parts[0]!, slug: parts[2]! };
    if (parts.length === 2) return { kind: "clawhub", owner: parts[0]!, slug: parts[1]! };
    if (parts.length === 1) return { kind: "clawhub", slug: parts[0]! };
    throw new SkillError("Link to a skill's page on ClawHub, such as https://clawhub.ai/owner/skills/slug.");
  }
  const wellKnown = url.pathname.indexOf("/.well-known/skills");
  if (wellKnown >= 0) {
    const base = `${url.origin}${url.pathname.slice(0, wellKnown)}/.well-known/skills`;
    const rest = url.pathname.slice(wellKnown + "/.well-known/skills".length).split("/").filter(Boolean);
    const name = rest[0] && rest[0] !== "index.json" ? decodeURIComponent(rest[0]) : undefined;
    return { kind: "well-known", base, ...(name ? { name } : {}) };
  }
  if (url.pathname.endsWith(`/${SKILL_FILE}`)) return { kind: "url", url: url.href };
  return { kind: "page", url: url.href };
}

/** Fetches skills from their sources. */
export class SkillSources {
  private readonly fetchImpl: SkillFetch;

  constructor(options: { fetch?: SkillFetch; userAgent?: string } = {}) {
    const base = options.fetch ?? ((url: string, init?: RequestInit) => fetch(url, init));
    const userAgent = options.userAgent ?? "skishes";
    this.fetchImpl = (url, init) => base(url, { ...init, headers: { "user-agent": userAgent, ...init?.headers } });
  }

  /** Fetches the skill that a source names, or the skills to pick from when it names several. */
  async resolve(input: string): Promise<Resolved> {
    const parsed = parseSkillSource(input);
    switch (parsed.kind) {
      case "github":
        return this.github(parsed);
      case "skills.sh":
        return this.github({ kind: "github", owner: parsed.owner, repo: parsed.repo, skill: parsed.skill }, {
          kind: "skills.sh",
          ref: `https://skills.sh/${parsed.owner}/${parsed.repo}/${parsed.skill}`,
          url: `https://skills.sh/${parsed.owner}/${parsed.repo}/${parsed.skill}`,
        });
      case "clawhub":
        return this.clawhub(parsed.slug, parsed.owner);
      case "well-known":
        return this.wellKnown(parsed.base, parsed.name);
      case "url": {
        const bytes = await this.get(parsed.url, FILE_BYTES);
        return { kind: "skill", skill: { files: [{ path: SKILL_FILE, bytes }], source: { kind: "url", ref: parsed.url, url: parsed.url } } };
      }
      case "page":
        return this.page(parsed.url);
    }
  }

  /** Searches skills.sh and ClawHub. A registry that fails is reported, not thrown. */
  async search(query: string): Promise<SkillSearchResponse> {
    const q = query.trim();
    if (!q) return { results: [], errors: [] };
    const registries = [
      { registry: "skills.sh" as const, run: () => this.searchSkillsSh(q) },
      { registry: "clawhub" as const, run: () => this.searchClawHub(q) },
    ];
    const settled = await Promise.allSettled(registries.map((item) => item.run()));
    const response: SkillSearchResponse = { results: [], errors: [] };
    settled.forEach((result, index) => {
      if (result.status === "fulfilled") response.results.push(...result.value);
      else response.errors.push({ registry: registries[index]!.registry, error: message(result.reason) });
    });
    return response;
  }

  private async searchSkillsSh(q: string): Promise<SkillSearchResult[]> {
    const data = (await this.json(`https://skills.sh/api/search?q=${encodeURIComponent(q)}&limit=10`)) as { skills?: unknown };
    const items = Array.isArray(data.skills) ? data.skills : [];
    return items.flatMap((item): SkillSearchResult[] => {
      const id = typeof item?.id === "string" ? item.id : null;
      if (!id || id.split("/").length !== 3) return [];
      const url = `https://skills.sh/${id}`;
      return [{
        registry: "skills.sh",
        name: typeof item.name === "string" ? item.name : id.split("/")[2]!,
        description: typeof item.source === "string" ? `From ${item.source} on GitHub` : undefined,
        ref: url,
        url,
        ...(typeof item.installs === "number" ? { installs: item.installs } : {}),
      }];
    });
  }

  private async searchClawHub(q: string): Promise<SkillSearchResult[]> {
    const data = (await this.json(`${CLAWHUB}/api/v1/search?q=${encodeURIComponent(q)}&limit=10`)) as { results?: unknown };
    const items = Array.isArray(data.results) ? data.results : [];
    return items.flatMap((item): SkillSearchResult[] => {
      const owner = typeof item?.ownerHandle === "string" ? item.ownerHandle : null;
      const slug = typeof item?.slug === "string" ? item.slug : null;
      if (!owner || !slug) return [];
      return [{
        registry: "clawhub",
        name: typeof item.displayName === "string" && item.displayName ? item.displayName : slug,
        ...(typeof item.summary === "string" ? { description: item.summary } : {}),
        ref: `@${owner}/${slug}`,
        url: `${CLAWHUB}/${owner}/skills/${slug}`,
        ...(typeof item.downloads === "number" ? { installs: item.downloads } : {}),
      }];
    });
  }

  private async github(
    target: Extract<Parsed, { kind: "github" }>,
    label?: Omit<FetchedSkill["source"], "version">,
  ): Promise<Resolved> {
    const { owner, repo } = target;
    const api = `https://api.github.com/repos/${owner}/${repo}`;
    const ref = target.ref ?? "HEAD";
    const commit = (
      await this.text(`${api}/commits/${encodeURIComponent(ref)}`, { accept: "application/vnd.github.sha" }, {
        404: `GitHub has no public repository ${owner}/${repo}, or no branch or commit "${ref}" in it.`,
        422: `GitHub has no branch or commit "${ref}" in ${owner}/${repo}.`,
      })
    ).trim();
    if (!/^[0-9a-f]{40}$/.test(commit)) throw new SkillError("GitHub answered with something other than a commit.", 502);
    const tree = (await this.json(`${api}/git/trees/${commit}?recursive=1`)) as { tree?: { path: string; type: string; mode: string; size?: number }[]; truncated?: boolean };
    const blobs = (tree.tree ?? []).filter((entry) => entry.type === "blob" && entry.mode !== "120000");
    const skillDirs = blobs
      .filter((entry) => entry.path === SKILL_FILE || entry.path.endsWith(`/${SKILL_FILE}`))
      .map((entry) => entry.path.slice(0, -SKILL_FILE.length).replace(/\/$/, ""));
    const where = target.path ? `${owner}/${repo}/${target.path}` : `${owner}/${repo}`;
    const folderUrl = (dir: string) => `https://github.com/${owner}/${repo}/tree/${ref}${dir ? `/${dir}` : ""}`;
    let candidates: string[];
    if (target.path !== undefined) {
      candidates = skillDirs.includes(target.path) ? [target.path] : skillDirs.filter((dir) => dir.startsWith(`${target.path}/`));
    } else if (target.skill) {
      const named = skillDirs.filter((dir) => (dir.split("/").pop() || repo) === target.skill);
      candidates = named.sort((a, b) => a.split("/").length - b.split("/").length).slice(0, 1);
    } else {
      candidates = skillDirs.includes("") ? [""] : skillDirs;
    }
    if (candidates.length === 0) {
      const more = tree.truncated ? " The repository is too large for GitHub to list in full, so link to the skill's folder." : "";
      throw new SkillError(
        target.skill ? `${where} has no skill named "${target.skill}".${more}` : `${where} has no SKILL.md file.${more}`,
        404,
      );
    }
    if (candidates.length > 1) {
      return {
        kind: "choices",
        choices: candidates.sort().map((dir) => ({ name: dir.split("/").pop() || repo, description: dir, ref: folderUrl(dir) })),
      };
    }
    const dir = candidates[0]!;
    const prefix = dir ? `${dir}/` : "";
    const files = blobs.filter((entry) => entry.path.startsWith(prefix) && !entry.path.slice(prefix.length).split("/").some((part) => part.startsWith(".")));
    if (files.length > SKILL_FILE_COUNT) throw new SkillError(`The skill holds more than ${SKILL_FILE_COUNT} files.`);
    const total = files.reduce((sum, entry) => sum + (entry.size ?? 0), 0);
    if (total > SKILL_TOTAL_BYTES) throw new SkillError(`The skill is larger than ${SKILL_TOTAL_BYTES / 1024 / 1024} MB.`);
    const raw = (path: string) => `https://raw.githubusercontent.com/${owner}/${repo}/${commit}/${path.split("/").map(encodeURIComponent).join("/")}`;
    const uploads = await mapLimit(files, 6, async (entry) => ({ path: entry.path.slice(prefix.length), bytes: await this.get(raw(entry.path), FILE_BYTES) }));
    const source = label ?? { kind: "github" as const, ref: folderUrl(dir), url: folderUrl(dir) };
    return { kind: "skill", skill: { files: uploads, source: { ...source, version: commit } } };
  }

  private async clawhub(slug: string, owner?: string): Promise<Resolved> {
    const query = owner ? `?ownerHandle=${encodeURIComponent(owner)}` : "";
    const res = await this.request(`${CLAWHUB}/api/v1/skills/${encodeURIComponent(slug)}${query}`);
    if (res.status === 409) {
      const body = (await res.json().catch(() => ({}))) as { matches?: { ownerHandle?: string; slug?: string }[] };
      const choices = (body.matches ?? []).flatMap((match) =>
        match.ownerHandle && match.slug ? [{ name: `@${match.ownerHandle}/${match.slug}`, description: `By ${match.ownerHandle} on ClawHub`, ref: `@${match.ownerHandle}/${match.slug}` }] : [],
      );
      if (choices.length) return { kind: "choices", choices };
    }
    if (res.status === 404) throw new SkillError(`ClawHub has no skill "${owner ? `@${owner}/` : ""}${slug}".`, 404);
    if (!res.ok) throw new SkillError(`ClawHub answered ${res.status}.`, 502);
    const detail = (await res.json()) as { skill?: { slug?: string }; owner?: { handle?: string }; latestVersion?: { version?: string } };
    const handle = detail.owner?.handle ?? owner;
    const version = detail.latestVersion?.version;
    if (!handle || !version) throw new SkillError("ClawHub did not say which version to download.", 502);
    const params = new URLSearchParams({ slug, ownerHandle: handle, version });
    const archive = await this.get(`${CLAWHUB}/api/v1/download?${params}`, SKILL_TOTAL_BYTES);
    let entries;
    try {
      entries = readZip(archive, { maxFiles: SKILL_FILE_COUNT + CLAWHUB_SKIP.length, maxBytes: SKILL_TOTAL_BYTES });
    } catch (error) {
      throw new SkillError(`Skishes could not read ClawHub's download: ${message(error)}`, 502);
    }
    const url = `${CLAWHUB}/${handle}/skills/${slug}`;
    return {
      kind: "skill",
      skill: { files: entries, skip: CLAWHUB_SKIP, source: { kind: "clawhub", ref: `@${handle}/${slug}`, url, version } },
    };
  }

  private async wellKnown(base: string, name?: string): Promise<Resolved> {
    const index = (await this.json(`${base}/index.json`)) as { skills?: { name?: unknown; description?: unknown; files?: unknown }[] };
    const skills = (Array.isArray(index.skills) ? index.skills : []).filter((entry) => typeof entry?.name === "string" && PART.test(entry.name));
    if (!name) {
      if (skills.length === 0) throw new SkillError(`${base}/index.json lists no skills.`, 404);
      if (skills.length > 1) {
        return {
          kind: "choices",
          choices: skills.map((entry) => ({
            name: entry.name as string,
            ...(typeof entry.description === "string" ? { description: entry.description } : {}),
            ref: `${base}/${entry.name as string}`,
          })),
        };
      }
      name = skills[0]!.name as string;
    }
    const entry = skills.find((item) => item.name === name);
    if (!entry) throw new SkillError(`${base}/index.json has no skill named "${name}".`, 404);
    const paths = Array.isArray(entry.files) && entry.files.length ? entry.files : [SKILL_FILE];
    if (paths.length > SKILL_FILE_COUNT) throw new SkillError(`The skill lists more than ${SKILL_FILE_COUNT} files.`);
    const files = await mapLimit(paths, 6, async (path) => {
      if (typeof path !== "string" || path.startsWith("/") || path.split("/").some((part) => part === ".." || part === "")) {
        throw new SkillError(`The index lists a file with an unsafe path: ${String(path)}.`);
      }
      return { path, bytes: await this.get(`${base}/${name}/${path.split("/").map(encodeURIComponent).join("/")}`, FILE_BYTES) };
    });
    const ref = `${base}/${name}`;
    return { kind: "skill", skill: { files, source: { kind: "well-known", ref, url: ref } } };
  }

  /** A web address that is not a known source: a site with a skills index, or a SKILL.md served at another path. */
  private async page(url: string): Promise<Resolved> {
    const { pathname, origin } = new URL(url);
    if (pathname === "/" || pathname === "") {
      try {
        return await this.wellKnown(`${origin}/.well-known/skills`);
      } catch (error) {
        if (!(error instanceof SkillError) || error.status !== 404) throw error;
      }
    }
    const bytes = await this.get(url, FILE_BYTES);
    if (!new TextDecoder().decode(bytes.subarray(0, 4)).startsWith("---")) {
      throw new SkillError("That page is not a SKILL.md file, and the site lists no skills at /.well-known/skills/.", 404);
    }
    return { kind: "skill", skill: { files: [{ path: SKILL_FILE, bytes }], source: { kind: "url", ref: url, url } } };
  }

  /**
   * Sends one GET request and follows redirects that stay on https. A public site may not redirect
   * to a private network. The person can still give a private address themselves, such as a skill
   * registry at home.
   */
  private async request(url: string, headers: Record<string, string> = {}): Promise<Response> {
    let current = url;
    for (let hop = 0; hop < 5; hop++) {
      if (!current.startsWith("https://")) throw new SkillError("Skishes installs skills only from https:// addresses.");
      let res: Response;
      try {
        res = await this.fetchImpl(current, { method: "GET", headers, redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS) });
      } catch (error) {
        throw new SkillError(`Skishes could not reach ${new URL(current).host}: ${message(error)}`, 502);
      }
      const location = res.headers.get("location");
      if (res.status >= 300 && res.status < 400 && location) {
        const next = new URL(location, current);
        if (next.host !== new URL(current).host && next.protocol === "https:") await this.checkRedirect(new URL(current), next);
        current = next.href;
        continue;
      }
      return res;
    }
    throw new SkillError(`${new URL(url).host} redirected too many times.`, 502);
  }

  private async checkRedirect(from: URL, to: URL): Promise<void> {
    let allowed: boolean;
    try {
      allowed = (await isPublicHost(to)) || !(await isPublicHost(from));
    } catch (error) {
      throw new SkillError(`Skishes could not reach ${to.host}: ${message(error)}`, 502);
    }
    if (!allowed) {
      throw new SkillError(`${from.host} redirects to ${to.host}, which is on a private network. To install from there, paste that address yourself.`);
    }
  }

  /** Downloads a file of at most `maxBytes`. */
  private async get(url: string, maxBytes: number, headers: Record<string, string> = {}, notFound: Record<number, string> = {}): Promise<Uint8Array> {
    const res = await this.request(url, headers);
    if (!res.ok) {
      const known = notFound[res.status];
      if (known) throw new SkillError(known, 404);
      if (res.status === 403 || res.status === 429) {
        throw new SkillError(`${new URL(url).host} is limiting requests from this computer. Try again later.`, 429);
      }
      throw new SkillError(res.status === 404 ? `Nothing was found at ${url}.` : `${new URL(url).host} answered ${res.status} for ${url}.`, res.status === 404 ? 404 : 502);
    }
    const length = Number(res.headers.get("content-length") ?? 0);
    if (length > maxBytes) throw new SkillError(`${url} is larger than ${Math.round(maxBytes / 1024)} KB.`);
    const reader = res.body?.getReader();
    if (!reader) return new Uint8Array(await res.arrayBuffer());
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new SkillError(`${url} is larger than ${Math.round(maxBytes / 1024)} KB.`);
      }
      chunks.push(value);
    }
    return Buffer.concat(chunks);
  }

  private async text(url: string, options: { accept?: string } = {}, notFound: Record<number, string> = {}): Promise<string> {
    return new TextDecoder().decode(await this.get(url, FILE_BYTES, options.accept ? { accept: options.accept } : {}, notFound));
  }

  private async json(url: string): Promise<unknown> {
    const text = await this.text(url, { accept: "application/json" });
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new SkillError(`${new URL(url).host} did not answer with JSON.`, 502);
    }
  }
}

async function mapLimit<T, R>(items: readonly T[], limit: number, run: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await run(items[index]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
