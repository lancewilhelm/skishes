import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";
import type { AppSource, AppSummary, AppVersion } from "@staf/protocol";
import type { Agent } from "./agents.ts";
import type { EventBus } from "./bus.ts";
import type { LatestAppVersion, Store } from "./store.ts";

export const APP_SLUG = /^[a-z0-9][a-z0-9-]{0,39}$/;
/** Staf skips a page larger than this, so that one runaway file cannot fill `staf.db`. */
const MAX_APP_BYTES = 5 * 1024 * 1024;
const MAX_NAME_LENGTH = 60;
const MAX_NOTE_LENGTH = 80;

type AppAgent = Pick<Agent, "id" | "personId" | "workspace">;

/** A request that Staf refuses, with the HTTP status that says why. */
export class AppError extends Error {
  constructor(
    readonly status: 400 | 404 | 409,
    message: string,
  ) {
    super(message);
    this.name = "AppError";
  }
}

interface AppFile {
  slug: string;
  html: string;
  sha256: string;
}

/** The tab name for an app: the text of its `<title>`, or the slug when it has none. */
export function appName(html: string, slug: string): string {
  const match = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const title = match?.[1]?.replace(/\s+/g, " ").trim() ?? "";
  return title ? title.slice(0, MAX_NAME_LENGTH).trimEnd() : slug;
}

/**
 * A slug for a new app from its name: lowercase letters and digits, with a hyphen for each
 * run of anything else. A name with no letters or digits becomes "app".
 */
export function appSlug(name: string): string {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+/, "").slice(0, 40).replace(/-+$/, "");
  return APP_SLUG.test(slug) ? slug : "app";
}

/** A version note from a request: its first line, cut to 80 characters. */
export function versionNote(request: string): string {
  const line = request.trim().split("\n", 1)[0]!.trim();
  return line.length > MAX_NOTE_LENGTH ? `${line.slice(0, MAX_NOTE_LENGTH - 1).trimEnd()}…` : line;
}

/**
 * Reads one app's page. A slug that does not match, a folder or page that is a symbolic
 * link, and a page that is not a regular file or is too large are not apps.
 */
function readAppFile(workspace: string, slug: string): AppFile | null {
  if (!APP_SLUG.test(slug)) return null;
  const root = join(workspace, "apps");
  const folder = join(root, slug);
  try {
    if (!lstatSync(root).isDirectory() || !lstatSync(folder).isDirectory()) return null;
    const fd = openSync(join(folder, "index.html"), constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile() || stat.size > MAX_APP_BYTES) return null;
      return appFile(slug, readFileSync(fd));
    } finally {
      closeSync(fd);
    }
  } catch {
    return null;
  }
}

function appFile(slug: string, bytes: Buffer): AppFile {
  return { slug, html: bytes.toString("utf8"), sha256: createHash("sha256").update(bytes).digest("hex") };
}

function readAppFiles(workspace: string): AppFile[] {
  let slugs: string[];
  try {
    slugs = readdirSync(join(workspace, "apps"));
  } catch {
    return [];
  }
  return slugs.flatMap((slug) => readAppFile(workspace, slug) ?? []);
}

/**
 * An agent's personal apps. The folders in its workspace say which apps exist, and
 * `staf.db` keeps each saved version of their pages.
 */
export class Apps {
  /** The slugs that each agent had at its last snapshot, so that a removed app is noticed. */
  private readonly present = new Map<string, string>();

  constructor(
    private readonly store: Store,
    private readonly bus: EventBus,
  ) {}

  /** The agent's apps, sorted by name. Each one has at least one saved version. */
  list(agent: AppAgent): AppSummary[] {
    const { files, latest } = this.snapshot(agent, "");
    return files
      .map((file) => summary(agent, file, latest.get(file.slug)!))
      .sort((a, b) => a.name.localeCompare(b.name) || a.slug.localeCompare(b.slug));
  }

  /** The current page of an app, or null when there is no such app. */
  page(agent: AppAgent, slug: string): string | null {
    return readAppFile(agent.workspace, slug)?.html ?? null;
  }

  /** An app's versions, newest first, or null when there is no such app. */
  versions(agent: AppAgent, slug: string): AppVersion[] | null {
    if (!readAppFile(agent.workspace, slug)) return null;
    this.snapshot(agent, "");
    return this.store.listAppVersions(agent.personId, agent.id, slug);
  }

  /** The page of one saved version, or null when the app or the version does not exist. */
  versionPage(agent: AppAgent, slug: string, version: number): string | null {
    if (!readAppFile(agent.workspace, slug)) return null;
    return this.store.getAppVersionHtml(agent.personId, agent.id, slug, version);
  }

  /**
   * Writes a saved version back to the app's page and saves that as a new version. A
   * change that has no version yet is saved first, so that the restore can be undone.
   */
  restore(agent: AppAgent, slug: string, version: number): AppSummary | null {
    const html = this.versionPage(agent, slug, version);
    if (html === null) return null;
    this.snapshot(agent, "");
    return this.write(agent, slug, html, `Restored version ${version}`);
  }

  /** The app's page and its latest version. A change that has no version yet is saved first. */
  source(agent: AppAgent, slug: string): AppSource | null {
    if (!readAppFile(agent.workspace, slug)) return null;
    const { files, latest } = this.snapshot(agent, "");
    const file = files.find((item) => item.slug === slug);
    return file ? { html: file.html, version: latest.get(slug)!.version } : null;
  }

  /**
   * Saves the person's edit of an app's page as a new version. Staf refuses the edit when
   * the latest version is no longer the one that the edit started from, so that the agent's
   * change is not lost.
   */
  saveSource(agent: AppAgent, slug: string, html: string, baseVersion: number): AppSummary {
    checkPage(html);
    if (!readAppFile(agent.workspace, slug)) throw new AppError(404, "There is no such app or version.");
    const { latest } = this.snapshot(agent, "");
    if (latest.get(slug)?.version !== baseVersion) {
      throw new AppError(409, "The agent changed this app while you were editing. Copy your changes, then reopen the source.");
    }
    return this.write(agent, slug, html, "Edited the source");
  }

  /**
   * Makes a new app from a widget: an HTML page that the agent attached to a reply. The
   * slug comes from the page's `<title>`, or its file name, and never reuses an app's slug.
   */
  keep(agent: AppAgent, file: { name: string; mimeType: string; bytes: Uint8Array }): AppSummary {
    if (file.mimeType !== "text/html") throw new AppError(400, "Only an HTML page can become an app.");
    const html = Buffer.from(file.bytes).toString("utf8");
    checkPage(html);
    const root = join(agent.workspace, "apps");
    mkdirSync(root, { recursive: true });
    if (!lstatSync(root).isDirectory()) throw new AppError(400, "The agent's apps folder is not a folder.");
    const taken = this.store.latestAppVersions(agent.personId, agent.id);
    const base = appSlug(appName(html, "") || file.name.slice(0, file.name.length - extname(file.name).length));
    for (let n = 1; ; n++) {
      const suffix = n === 1 ? "" : `-${n}`;
      const slug = `${base.slice(0, 40 - suffix.length).replace(/-+$/, "")}${suffix}`;
      if (taken.has(slug)) continue;
      try {
        mkdirSync(join(root, slug));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST") continue;
        throw error;
      }
      return this.write(agent, slug, html, "Kept from a reply");
    }
  }

  deleteForAgent(agentId: string, personId: string): void {
    this.present.delete(`${personId}/${agentId}`);
    this.store.deleteAppVersionsForAgent(agentId, personId);
  }

  /**
   * Saves a version of each app whose page changed since its latest version, or that has
   * none yet. Running it again without a change saves nothing. Clients hear about a save
   * and about an app that was removed since the last snapshot.
   */
  snapshot(agent: AppAgent, note: string): { files: AppFile[]; latest: Map<string, LatestAppVersion> } {
    const files = readAppFiles(agent.workspace);
    const latest = this.store.latestAppVersions(agent.personId, agent.id);
    const changed = files.filter((file) => latest.get(file.slug)?.sha256 !== file.sha256);
    for (const file of changed) latest.set(file.slug, this.save(agent, file, "agent", note));
    const key = `${agent.personId}/${agent.id}`;
    const slugs = files.map((file) => file.slug).sort().join("\n");
    const before = this.present.get(key);
    this.present.set(key, slugs);
    if (changed.length || (before !== undefined && before !== slugs)) this.changed(agent);
    return { files, latest };
  }

  /** Replaces the app's page through a temporary file, and saves it as the person's version. */
  private write(agent: AppAgent, slug: string, html: string, note: string): AppSummary {
    const folder = join(agent.workspace, "apps", slug);
    const temp = join(folder, `.index.html.${crypto.randomUUID()}.tmp`);
    try {
      writeFileSync(temp, html, { flag: "wx" });
      renameSync(temp, join(folder, "index.html"));
    } catch (error) {
      rmSync(temp, { force: true });
      throw error;
    }
    const file = appFile(slug, Buffer.from(html));
    const saved = this.save(agent, file, "person", note);
    this.changed(agent);
    return summary(agent, file, saved);
  }

  private save(agent: AppAgent, file: AppFile, author: AppVersion["author"], note: string): LatestAppVersion {
    return this.store.addAppVersion({
      personId: agent.personId,
      agentId: agent.id,
      slug: file.slug,
      sha256: file.sha256,
      html: file.html,
      author,
      note,
    });
  }

  private changed(agent: AppAgent): void {
    this.bus.publish({ type: "apps.changed", agentId: agent.id }, agent.personId);
  }
}

function checkPage(html: string): void {
  if (!html.trim()) throw new AppError(400, "The page is empty.");
  if (Buffer.byteLength(html) > MAX_APP_BYTES) throw new AppError(400, "An app's page must be 5 MB or smaller.");
}

function summary(agent: AppAgent, file: AppFile, latest: LatestAppVersion): AppSummary {
  return {
    agentId: agent.id,
    slug: file.slug,
    name: appName(file.html, file.slug),
    version: latest.version,
    updatedAt: latest.createdAt,
  };
}
