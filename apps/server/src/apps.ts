import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, mkdirSync, readdirSync, readSync, rmSync, writeFileSync } from "node:fs";
import { dirname, extname, join } from "node:path";
import {
  APP_RECORD_COLLECTION,
  MAX_APP_NAME_LENGTH,
  MAX_APP_ORIGINS,
  isAppRecordId,
  type AppPermissions,
  type AppRecord,
  type AppRecordCollection,
  type AppSource,
  type AppSummary,
  type AppVersion,
} from "@skishes/protocol";
import type { Agent } from "./agents.ts";
import type { EventBus } from "./bus.ts";
import { lanAuthority } from "./command-proxy.ts";
import { isLoopbackHost } from "./config.ts";
import { mkdirAt, openAt, openFolder, renameInto } from "./pinned-fs.ts";
import type { AppDisposition, AppKey, LatestAppVersion, Store } from "./store.ts";

export const APP_SLUG = /^[a-z0-9][a-z0-9-]{0,39}$/;
/** Skishes skips a page larger than this, so that one runaway file cannot fill `skishes.db`. */
const MAX_APP_BYTES = 5 * 1024 * 1024;
const MAX_NOTE_LENGTH = 80;
const MAX_RECORD_BYTES = 64 * 1024;
const MAX_RECORDS = 10_000;
const MAX_APP_MCP_TOOLS = 50;
/** The most record data that one app holds, as the sum of its records' JSON, so that one list stays small. */
const MAX_APP_DATA_BYTES = 20 * 1024 * 1024;
const AGENT_CHANGED = "The agent changed this page while you were editing. Copy your changes, then reopen the source.";
const UNSAFE_FOLDER = "The page's folder is gone, or something other than a folder is in its place, so Skishes did not write the page.";
const UNREADABLE_PAGE = "Something that Skishes cannot read as a page, such as a link or a folder, is in the page's place, so Skishes did not replace it.";

/** How many pages of one agent Skishes shows, and how large they may be together. */
const MAX_APPS = 200;
const MAX_APPS_BYTES = 50 * 1024 * 1024;

type AppAgent = Pick<Agent, "id" | "personId" | "workspace">;

/** A request that Skishes refuses, with the HTTP status that says why. */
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

/**
 * An origin that a person lets an app's page reach: `https://host[:port]`, or `http://` for a
 * loopback or private IPv4 address, because anyone on the way could read or change other plain
 * HTTP. The result goes into a Content-Security-Policy header, so the host may hold only letters,
 * digits, dots, and hyphens. `new URL` alone would let through `*`, `;`, and quotes.
 */
function checkOrigin(value: unknown): string {
  const text = typeof value === "string" ? value.trim() : "";
  const url = /^https?:\/\/[a-z0-9.-]+(?::\d{1,5})?\/?$/i.test(text) ? URL.parse(text) : null;
  if (!url || !/^[a-z0-9.-]+$/.test(url.hostname) || url.port === "0") {
    throw new AppError(400, "An allowed address looks like https://api.example.com or https://api.example.com:8443, without a path or a wildcard.");
  }
  if (url.protocol === "http:" && !isLoopbackHost(url.hostname) && !isPrivateAddress(url.hostname, url.port || "80")) {
    throw new AppError(400, "An http:// address must be on this computer or a private IP address, such as http://192.168.1.20:8080. Use https:// for anything else.");
  }
  return url.origin;
}

function isPrivateAddress(host: string, port: string): boolean {
  try {
    lanAuthority(`${host}:${port}`);
    return true;
  } catch {
    return false;
  }
}

/** A list from a permissions request, with each item once. A missing list is empty. */
function checkList(value: unknown, max: number, what: string): unknown[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > max) throw new AppError(400, `Give a list of up to ${max} ${what}.`);
  return value;
}

/** The app's default name: the text of its `<title>`, or the slug when it has none. */
function appName(html: string, slug: string): string {
  // Each step searches once from where the last one ended. One pattern for the whole element would
  // start again at every "<title", which takes seconds on a page that repeats it.
  const from = html.search(/<title/i);
  const rest = from === -1 ? "" : html.slice(html.indexOf(">", from) + 1 || html.length);
  const end = rest.search(/<\/title>/i);
  const title = end === -1 ? "" : rest.slice(0, end).replace(/\s+/g, " ").trim();
  return title ? title.slice(0, MAX_APP_NAME_LENGTH).trimEnd() : slug;
}

/**
 * A slug for a new app from its name: lowercase letters and digits, with a hyphen for each
 * run of anything else. A name with no letters or digits becomes "app".
 */
function appSlug(name: string): string {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+/, "").slice(0, 40).replace(/-+$/, "");
  return APP_SLUG.test(slug) ? slug : "app";
}

/** A version note from a request: its first line, cut to 80 characters. */
export function versionNote(request: string): string {
  const line = request.trim().split("\n", 1)[0]!.trim();
  return line.length > MAX_NOTE_LENGTH ? `${line.slice(0, MAX_NOTE_LENGTH - 1).trimEnd()}…` : line;
}

/**
 * Opens `apps/<slug>` in the workspace, refusing a symbolic link in place of either folder. The
 * workspace itself is Skishes' own folder, which the agent cannot replace. Each later step works
 * inside the open folder, so a folder that the agent swaps for a link afterward cannot redirect
 * Skishes' reads or writes. Null when the slug does not match or the folder is not a real one.
 */
function openAppFolder(workspace: string, slug: string): number | null {
  if (!APP_SLUG.test(slug)) return null;
  let apps: number;
  try {
    apps = openFolder(join(workspace, "apps"));
  } catch {
    return null;
  }
  try {
    return openAt(apps, slug, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  } catch {
    return null;
  } finally {
    closeSync(apps);
  }
}

/**
 * The page in an open app folder: a regular file of at most 5 MB, no page at all, or something
 * else, such as a symbolic link, a folder, a named pipe, or a file that is too large.
 */
type Page = { kind: "file"; file: AppFile } | { kind: "missing" } | { kind: "unreadable" };

function readPage(folder: number, slug: string): Page {
  let fd: number;
  try {
    // O_NONBLOCK keeps a named pipe from holding up the server until something writes to it.
    fd = openAt(folder, "index.html", constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? { kind: "missing" } : { kind: "unreadable" };
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > MAX_APP_BYTES) return { kind: "unreadable" };
    const bytes = readAtMost(fd, stat.size, MAX_APP_BYTES);
    return bytes ? { kind: "file", file: appFile(slug, bytes) } : { kind: "unreadable" };
  } catch {
    return { kind: "unreadable" };
  } finally {
    closeSync(fd);
  }
}

/**
 * Reads one app's page. A slug that does not match, a folder or page that is a symbolic
 * link, and a page that is not a regular file or is too large are not apps.
 */
function readAppFile(workspace: string, slug: string): AppFile | null {
  const folder = openAppFolder(workspace, slug);
  if (folder === null) return null;
  try {
    const page = readPage(folder, slug);
    return page.kind === "file" ? page.file : null;
  } finally {
    closeSync(folder);
  }
}

/**
 * A file's bytes, read until its end, or null when it holds more than `limit` bytes. `size` is
 * the size that the file had when it was opened. A file that grows after that is read up to
 * `limit + 1` bytes and no further.
 */
function readAtMost(fd: number, size: number, limit: number): Buffer | null {
  let bytes = Buffer.allocUnsafe(Math.min(size, limit) + 1);
  let length = 0;
  for (;;) {
    if (length === bytes.length) {
      if (length > limit) return null;
      bytes = Buffer.concat([bytes, Buffer.allocUnsafe(Math.min(length, limit + 1 - length))]);
    }
    const read = readSync(fd, bytes, length, bytes.length - length, null);
    if (read === 0) return bytes.subarray(0, length);
    length += read;
  }
}

function appFile(slug: string, bytes: Buffer): AppFile {
  return { slug, html: bytes.toString("utf8"), sha256: createHash("sha256").update(bytes).digest("hex") };
}

/**
 * The agent's pages, up to a number and a total size, because each one is read into memory. Pages
 * that Skishes already knows come first, so that a flood of new folders cannot push them out.
 */
function readAppFiles(workspace: string, settings: ReadonlyMap<string, AppDisposition>, known: ReadonlyMap<string, unknown>): AppFile[] {
  let slugs: string[];
  try {
    slugs = readdirSync(join(workspace, "apps"));
  } catch {
    return [];
  }
  const files: AppFile[] = [];
  let bytes = 0;
  const wanted = slugs.filter((slug) => settings.get(slug)?.kind !== "deleted").sort();
  for (const slug of [...wanted.filter((slug) => known.has(slug)), ...wanted.filter((slug) => !known.has(slug))]) {
    const file = readAppFile(workspace, slug);
    if (!file) continue;
    bytes += Buffer.byteLength(file.html);
    if (files.length === MAX_APPS || bytes > MAX_APPS_BYTES) break;
    files.push(file);
  }
  return files;
}

/**
 * An agent's personal apps. The pages live in its workspace. Skishes keeps names, deleted
 * slugs, versions, and records in its database.
 */
export class Apps {
  /** The slugs that each agent had at its last snapshot, so that a removed app is noticed. */
  private readonly present = new Map<string, string>();

  constructor(
    private readonly store: Store,
    private readonly bus: EventBus,
    /** For tests only: runs inside `write` after the app's folder is open, to change it at that moment. */
    private readonly testHooks: { duringWrite?: (folder: string) => void } = {},
  ) {}

  /** The agent's apps, sorted by name. Each one has at least one saved version. */
  list(agent: AppAgent): AppSummary[] {
    const { files, latest, settings } = this.snapshot(agent, "");
    return files
      .map((file) => this.summary(agent, file, latest.get(file.slug)!, settings.get(file.slug)))
      .sort((a, b) => a.name.localeCompare(b.name) || a.slug.localeCompare(b.slug));
  }

  rename(agent: AppAgent, slug: string, value: unknown): AppSummary {
    const name = typeof value === "string" ? value.trim() : "";
    if (!name || name.length > MAX_APP_NAME_LENGTH || !name.isWellFormed()) {
      throw new AppError(400, `A page name must be between 1 and ${MAX_APP_NAME_LENGTH} characters.`);
    }
    const key = appKey(agent, slug);
    const app = this.open(agent, slug);
    if (!app) throw new AppError(404, "There is no such page.");
    const { file, setting } = app;
    const latest = this.store.latestAppVersions(agent.personId, agent.id).get(slug) ?? this.save(agent, file, "agent", "");
    if (setting?.kind !== "renamed" || setting.name !== name) {
      this.store.setAppName(key, name);
      this.changed(agent);
    }
    return this.summary(agent, file, latest, { kind: "renamed", name });
  }

  delete(agent: AppAgent, slug: string): void {
    const key = appKey(agent, slug);
    if (this.store.appSetting(key)?.kind === "deleted") return;
    if (!readAppFile(agent.workspace, slug)) throw new AppError(404, "There is no such page.");
    this.store.deleteApp(key);
    this.forgetPermissions(permissionsKey(agent, slug));
    this.changed(agent);
  }

  /** The app's display name, or null when it is no longer available. */
  name(agent: AppAgent, slug: string): string | null {
    const app = this.open(agent, slug);
    return app && displayName(app.file, app.setting);
  }

  /** The current page of an app, or null when there is no such app. */
  page(agent: AppAgent, slug: string): string | null {
    return this.open(agent, slug)?.file.html ?? null;
  }

  /** An app's versions, newest first, or null when there is no such app. */
  versions(agent: AppAgent, slug: string): AppVersion[] | null {
    if (!this.open(agent, slug)) return null;
    this.snapshot(agent, "");
    return this.store.listAppVersions(agent.personId, agent.id, slug);
  }

  /** The page of one saved version, or null when the app or the version does not exist. */
  versionPage(agent: AppAgent, slug: string, version: number): string | null {
    if (!this.open(agent, slug)) return null;
    return this.store.getAppVersionHtml(agent.personId, agent.id, slug, version);
  }

  /**
   * Writes a saved version back to the app's page and saves that as a new version. A
   * change that has no version yet is saved first, so that the restore can be undone.
   */
  restore(agent: AppAgent, slug: string, version: number): AppSummary | null {
    const html = this.versionPage(agent, slug, version);
    if (html === null) return null;
    const { latest } = this.snapshot(agent, "");
    return this.write(agent, slug, html, `Restored version ${version}`, latest.get(slug)?.sha256 ?? null, "continue");
  }

  /** The app's page and its latest version. A change that has no version yet is saved first. */
  source(agent: AppAgent, slug: string): AppSource | null {
    if (!this.open(agent, slug)) return null;
    const { files, latest } = this.snapshot(agent, "");
    const file = files.find((item) => item.slug === slug);
    return file ? { html: file.html, version: latest.get(slug)!.version } : null;
  }

  /**
   * Saves the person's edit of an app's page as a new version. Skishes refuses the edit when
   * the latest version is no longer the one that the edit started from, so that the agent's
   * change is not lost.
   */
  saveSource(agent: AppAgent, slug: string, html: string, baseVersion: number): AppSummary {
    checkPage(html);
    if (!this.open(agent, slug)) throw new AppError(404, "There is no such page or version.");
    const base = this.snapshot(agent, "").latest.get(slug);
    if (base?.version !== baseVersion) throw new AppError(409, AGENT_CHANGED);
    return this.write(agent, slug, html, "Edited the source", base.sha256, "refuse");
  }

  /**
   * Makes a new app from a widget: an HTML page that the agent attached to a reply. The
   * slug comes from the page's `<title>` or its file name. Skishes skips deleted slugs and
   * slugs with existing history, records, or a custom name.
   */
  keep(agent: AppAgent, file: { name: string; mimeType: string; bytes: Uint8Array }): AppSummary {
    if (file.mimeType !== "text/html") throw new AppError(400, "Only an HTML page can become an app.");
    const html = Buffer.from(file.bytes).toString("utf8");
    checkPage(html);
    const root = join(agent.workspace, "apps");
    mkdirSync(root, { recursive: true });
    let apps: number;
    try {
      apps = openFolder(root);
    } catch {
      throw new AppError(400, "The agent's apps folder is not a folder.");
    }
    try {
      return this.keepIn(agent, apps, html, file.name);
    } finally {
      closeSync(apps);
    }
  }

  private keepIn(agent: AppAgent, apps: number, html: string, fileName: string): AppSummary {
    const versioned = this.store.latestAppVersions(agent.personId, agent.id);
    const withRecords = this.store.appRecordSlugs(agent.personId, agent.id);
    const settings = this.store.appSettings(agent.personId, agent.id);
    const base = appSlug(appName(html, "") || fileName.slice(0, fileName.length - extname(fileName).length));
    for (let n = 1; ; n++) {
      const suffix = n === 1 ? "" : `-${n}`;
      const slug = `${base.slice(0, 40 - suffix.length).replace(/-+$/, "")}${suffix}`;
      if (versioned.has(slug) || withRecords.has(slug) || settings.has(slug)) continue;
      try {
        mkdirAt(apps, slug);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST") continue;
        throw error;
      }
      return this.write(agent, slug, html, "Kept from a reply", null, "continue");
    }
  }

  /** What the person lets the app's page reach. Nothing until they choose something. */
  permissions(agent: AppAgent, slug: string): Required<AppPermissions> {
    this.appKey(agent, slug);
    return this.savedPermissions(agent, slug);
  }

  /** The allowed origins that an app's page may reach now, without the addresses of Skishes itself. */
  reachableOrigins(agent: AppAgent, slug: string, ownAddress: (origin: URL) => boolean): string[] {
    return this.permissions(agent, slug).allowedOrigins.filter((origin) => !ownAddress(new URL(origin)));
  }

  /**
   * Replaces what an app's page may reach. Only the person's own request may call this: no agent
   * tool does. `checkTool` refuses an MCP tool that the agent was not granted. A tool that is
   * already on the list stays without a check, so that the rest can change while MCP is off.
   * `ownAddress` finds the addresses of Skishes itself, which no page may call.
   */
  setPermissions(
    agent: AppAgent,
    slug: string,
    input: { allowedOrigins?: unknown; allowedMcpTools?: unknown },
    checks: { checkTool: (alias: string) => void; ownAddress: (origin: URL) => boolean },
  ): Required<AppPermissions> {
    const before = this.permissions(agent, slug);
    const allowedOrigins = [...new Set(checkList(input.allowedOrigins, MAX_APP_ORIGINS, "addresses").map(checkOrigin))];
    if (allowedOrigins.some((origin) => checks.ownAddress(new URL(origin)))) {
      throw new AppError(400, "A page cannot reach Skishes itself.");
    }
    const allowedMcpTools = [...new Set(checkList(input.allowedMcpTools, MAX_APP_MCP_TOOLS, "MCP tools").map((alias) => {
      if (typeof alias !== "string") throw new AppError(400, "Name each MCP tool by its alias.");
      if (!before.allowedMcpTools.includes(alias)) checks.checkTool(alias);
      return alias;
    }))];
    const permissions = { allowedOrigins, allowedMcpTools };
    const key = permissionsKey(agent, slug);
    if (allowedOrigins.length || allowedMcpTools.length) this.store.saveHostSetting(key, permissions);
    else this.forgetPermissions(key);
    this.changed(agent);
    return permissions;
  }

  private savedPermissions(agent: AppAgent, slug: string): Required<AppPermissions> {
    const saved = this.store.hostSetting(permissionsKey(agent, slug));
    return { allowedOrigins: [], allowedMcpTools: [], ...(saved ? (JSON.parse(saved) as AppPermissions) : {}) };
  }

  /** Deletes the saved permissions under one key. A key without a slug names all of the agent's apps. */
  private forgetPermissions(key: string): void {
    const match = key.endsWith("/") ? "substr(key, 1, length(?1))" : "key";
    this.store.db.run(`DELETE FROM host_settings WHERE ${match} = ?1`, [key]);
  }

  private summary(agent: AppAgent, file: AppFile, latest: LatestAppVersion, setting: AppDisposition | undefined): AppSummary {
    const permissions = this.savedPermissions(agent, file.slug);
    const some = permissions.allowedOrigins.length > 0 || permissions.allowedMcpTools.length > 0;
    return { ...summary(agent, file, latest, setting), ...(some ? { permissions } : {}) };
  }

  /** The collections of an app's records, with how many records each one holds. */
  recordCollections(agent: AppAgent, slug: string): AppRecordCollection[] {
    return this.store.listAppRecordCollections(this.appKey(agent, slug));
  }

  /** The records of one of an app's collections, oldest first. */
  records(agent: AppAgent, slug: string, collection: unknown): AppRecord[] {
    return this.store.listAppRecords(this.appKey(agent, slug), checkCollection(collection));
  }

  /** Up to `limit` records of one of an app's collections after the first `offset`, oldest first, and how many it holds. */
  recordsPage(agent: AppAgent, slug: string, collection: unknown, offset: number, limit: number): { records: AppRecord[]; total: number } {
    const app = this.appKey(agent, slug);
    const name = checkCollection(collection);
    return { records: this.store.listAppRecords(app, name, { offset, limit }), total: this.store.countAppRecords(app, name) };
  }

  /**
   * Writes a whole record, from the app's page or from its agent. Without an ID, the record
   * is new and Skishes makes its ID. Clients hear which collection changed.
   */
  putRecord(agent: AppAgent, slug: string, collection: unknown, id: unknown, data: unknown): AppRecord {
    const app = this.appKey(agent, slug);
    const name = checkCollection(collection);
    const recordId = id === undefined ? crypto.randomUUID() : checkRecordId(id);
    const json = checkRecordData(data);
    const usage = this.store.appRecordUsage(app);
    const replaced = this.store.appRecordSize(app, name, recordId);
    if (replaced === null && usage.count >= MAX_RECORDS) {
      throw new AppError(400, `An app holds at most ${MAX_RECORDS.toLocaleString("en-US")} records. Delete some first.`);
    }
    if (usage.bytes - (replaced ?? 0) + Buffer.byteLength(json) > MAX_APP_DATA_BYTES) {
      throw new AppError(400, "An app holds at most 20 MB of record data. Delete some first.");
    }
    const record = this.store.putAppRecord(app, name, recordId, json);
    this.recordsChanged(app, name);
    return record;
  }

  deleteRecord(agent: AppAgent, slug: string, collection: unknown, id: unknown): void {
    const app = this.appKey(agent, slug);
    const name = checkCollection(collection);
    if (!this.store.deleteAppRecord(app, name, checkRecordId(id))) throw new AppError(404, "There is no such record.");
    this.recordsChanged(app, name);
  }

  deleteForAgent(agentId: string, personId: string): void {
    this.present.delete(`${personId}/${agentId}`);
    this.store.deleteAppVersionsForAgent(agentId, personId);
    this.store.deleteAppRecordsForAgent(agentId, personId);
    this.store.deleteAppSettingsForAgent(agentId, personId);
    this.forgetPermissions(permissionsKey({ id: agentId, personId }, ""));
  }

  /**
   * Saves a version of each app whose page changed since its latest version, or that has
   * none yet. Running it again without a change saves nothing. Clients hear about a save
   * and about an app that was removed since the last snapshot.
   */
  snapshot(agent: AppAgent, note: string) {
    const settings = this.store.appSettings(agent.personId, agent.id);
    const latest = this.store.latestAppVersions(agent.personId, agent.id);
    const files = readAppFiles(agent.workspace, settings, latest);
    const changed = files.filter((file) => latest.get(file.slug)?.sha256 !== file.sha256);
    for (const file of changed) latest.set(file.slug, this.save(agent, file, "agent", note));
    const key = `${agent.personId}/${agent.id}`;
    const slugs = files.map((file) => file.slug).sort().join("\n");
    const before = this.present.get(key);
    this.present.set(key, slugs);
    if (changed.length || (before !== undefined && before !== slugs)) this.changed(agent);
    return { files, latest, settings };
  }

  /**
   * Replaces the app's page through a temporary file, and saves it as the person's version.
   * `seen` is the sha256 of the page that the caller last read, or null when there was none.
   * When the page changed since then, Skishes saves the change as the agent's version first, so
   * that it is never lost, and then either refuses the write or goes on with it.
   *
   * The app's folder stays open for the whole write, and the new page moves into that open
   * folder, so a folder that the agent swaps for a link meanwhile cannot redirect the page. A
   * missing page is fine: a first save and a restore after the agent deleted the page both write
   * one. Anything else in the page's place that Skishes cannot read stops the write.
   */
  private write(
    agent: AppAgent,
    slug: string,
    html: string,
    note: string,
    seen: string | null,
    ifChanged: "refuse" | "continue",
  ): AppSummary {
    const folder = openAppFolder(agent.workspace, slug);
    if (folder === null) throw new AppError(409, UNSAFE_FOLDER);
    // The agent's own folder, beside its workspace, which only Skishes writes. It is on the same
    // disk as the workspace, so the page moves into place in one step.
    const temp = join(dirname(agent.workspace), `.app-${crypto.randomUUID()}.tmp`);
    try {
      writeFileSync(temp, html, { flag: "wx" });
      this.testHooks.duringWrite?.(join(agent.workspace, "apps", slug));
      const current = readPage(folder, slug);
      if (current.kind === "unreadable") throw new AppError(409, UNREADABLE_PAGE);
      if (current.kind === "file" && current.file.sha256 !== seen) {
        this.save(agent, current.file, "agent", "");
        if (ifChanged === "refuse") {
          this.changed(agent);
          throw new AppError(409, AGENT_CHANGED);
        }
      }
      try {
        renameInto(temp, folder, "index.html");
      } catch {
        throw new AppError(409, UNREADABLE_PAGE);
      }
    } finally {
      rmSync(temp, { force: true });
      closeSync(folder);
    }
    const file = appFile(slug, Buffer.from(html));
    const saved = this.save(agent, file, "person", note);
    this.changed(agent);
    return this.summary(agent, file, saved, this.store.appSetting(appKey(agent, slug)));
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

  private open(agent: AppAgent, slug: string): { file: AppFile; setting: AppDisposition | undefined } | null {
    const setting = this.store.appSetting(appKey(agent, slug));
    if (setting?.kind === "deleted") return null;
    const file = readAppFile(agent.workspace, slug);
    return file ? { file, setting } : null;
  }

  /** Records belong to an available app. */
  private appKey(agent: AppAgent, slug: string): AppKey {
    if (!this.open(agent, slug)) throw new AppError(404, "There is no such page.");
    return appKey(agent, slug);
  }

  private recordsChanged(app: AppKey, collection: string): void {
    this.bus.publish({ type: "app.records.changed", agentId: app.agentId, slug: app.slug, collection }, app.personId);
  }

  private changed(agent: AppAgent): void {
    this.bus.publish({ type: "apps.changed", agentId: agent.id }, agent.personId);
  }
}

function checkPage(html: string): void {
  if (!html.trim()) throw new AppError(400, "The page is empty.");
  if (Buffer.byteLength(html) > MAX_APP_BYTES) throw new AppError(400, "A page must be 5 MB or smaller.");
}

function checkCollection(value: unknown): string {
  if (typeof value === "string" && APP_RECORD_COLLECTION.test(value)) return value;
  throw new AppError(400, "A collection name uses lowercase letters, digits, _, and -, up to 40 characters.");
}

function checkRecordId(value: unknown): string {
  if (isAppRecordId(value)) return value;
  throw new AppError(400, 'A record ID is text of 1 to 100 characters, other than "." and "..".');
}

/** A record's data as JSON: a plain object of at most 64 KB. */
function checkRecordData(value: unknown): string {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new AppError(400, "A record's data must be a JSON object.");
  }
  const json = JSON.stringify(value);
  if (Buffer.byteLength(json) > MAX_RECORD_BYTES) throw new AppError(400, "A record's data must be 64 KB of JSON or smaller.");
  return json;
}

function appKey(agent: AppAgent, slug: string): AppKey {
  return { personId: agent.personId, agentId: agent.id, slug };
}

/** The host setting that keeps an app's permissions. An empty slug gives the start of the keys of all of the agent's apps. */
function permissionsKey(agent: Pick<AppAgent, "personId" | "id">, slug: string): string {
  return `app-permissions:${agent.personId}/${agent.id}/${slug}`;
}

function displayName(file: AppFile, setting: AppDisposition | undefined): string {
  return setting?.kind === "renamed" ? setting.name : appName(file.html, file.slug);
}

function summary(agent: AppAgent, file: AppFile, latest: LatestAppVersion, setting: AppDisposition | undefined): AppSummary {
  return {
    agentId: agent.id,
    slug: file.slug,
    name: displayName(file, setting),
    version: latest.version,
    updatedAt: latest.createdAt,
  };
}
