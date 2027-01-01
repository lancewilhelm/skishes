import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { createHash } from "node:crypto";
import type { SkillDetail, SkillSource, SkillSummary } from "@skishes/protocol";

// A skill is a folder with a SKILL.md file, in the Agent Skills format (agentskills.io):
// YAML frontmatter with a name and a description, then Markdown instructions. The folder
// can also hold scripts, references, and assets. Each person has one library, in
// ~/.skishes/people/<person-id>/skills/<name>/, and turns skills on for each agent. The library's
// .sources.json records where installed skills came from.

export const SKILL_FILE = "SKILL.md";
const NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const NAME_LENGTH = 64;
const DESCRIPTION_LENGTH = 1024;
/** The largest SKILL.md that Skishes saves. A loaded skill stays in the context for the rest of the conversation. */
const SKILL_TEXT_LENGTH = 100_000;
const FILE_BYTES = 1024 * 1024;
/** The most that one skill's files may hold in all. */
export const SKILL_TOTAL_BYTES = 8 * 1024 * 1024;
/** The most files that one skill may hold. */
export const SKILL_FILE_COUNT = 200;
const SOURCES_FILE = ".sources.json";
const PATH_DEPTH = 6;
const SEGMENT_RE = /^[A-Za-z0-9_][A-Za-z0-9._ -]{0,127}$/;

/** A problem with a skill that a person or an agent asked for. */
export class SkillError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
    this.name = "SkillError";
  }
}

export interface ParsedSkill {
  name: string;
  description: string;
  userInvocable: boolean;
  modelInvocable: boolean;
}

/** Reads a SKILL.md file's frontmatter, and throws SkillError when it does not follow the format. */
export function parseSkillText(text: string): ParsedSkill {
  const normalized = text.replace(/\r\n?/g, "\n");
  if (!normalized.startsWith("---\n")) {
    throw new SkillError("SKILL.md must start with YAML frontmatter between two --- lines.");
  }
  const end = /\n---[ \t]*(?:\n|$)/.exec(normalized.slice(3));
  if (!end) throw new SkillError("SKILL.md frontmatter has no closing --- line.");
  const closing = 3 + end.index;
  let data: unknown;
  try {
    data = Bun.YAML.parse(normalized.slice(4, closing));
  } catch (error) {
    throw new SkillError(`SKILL.md frontmatter is not valid YAML: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    throw new SkillError("SKILL.md frontmatter must be a YAML mapping with a name and a description.");
  }
  const fields = data as Record<string, unknown>;
  const name = typeof fields.name === "string" ? fields.name.trim() : "";
  checkSkillName(name);
  const description = typeof fields.description === "string" ? fields.description.replace(/\s+/g, " ").trim() : "";
  if (!description) throw new SkillError("SKILL.md frontmatter needs a description that says what the skill does and when to use it.");
  if (description.length > DESCRIPTION_LENGTH) {
    throw new SkillError(`Keep the description under ${DESCRIPTION_LENGTH} characters.`);
  }
  const flag = (key: string, fallback: boolean) => {
    const value = fields[key];
    if (value === undefined) return fallback;
    if (typeof value !== "boolean") throw new SkillError(`"${key}" in the frontmatter must be true or false.`);
    return value;
  };
  return {
    name,
    description,
    userInvocable: flag("user-invocable", true),
    modelInvocable: !flag("disable-model-invocation", false),
  };
}

function checkSkillName(name: string): void {
  if (!name) throw new SkillError("SKILL.md frontmatter needs a name.");
  if (name.length > NAME_LENGTH || !NAME_RE.test(name)) {
    throw new SkillError(
      `The skill name "${name}" must use lowercase letters, digits, and single hyphens, with at most ${NAME_LENGTH} characters.`,
    );
  }
}

/** Checks a supporting file's path, such as "scripts/fetch.py", and returns it with forward slashes. */
function checkSkillPath(path: string): string {
  const clean = path.replace(/\\/g, "/").replace(/^\.\//, "");
  const segments = clean.split("/");
  if (!clean || clean.startsWith("/") || segments.length > PATH_DEPTH || !segments.every((part) => SEGMENT_RE.test(part) && part !== "..")) {
    throw new SkillError(`"${path}" is not a valid file path inside a skill. Use a relative path such as references/notes.md.`);
  }
  if (clean === SKILL_FILE) throw new SkillError("Change SKILL.md itself with edit or patch.");
  return clean;
}

/** One file from an imported skill folder, with its path inside the upload. */
export interface SkillUpload {
  path: string;
  bytes: Uint8Array;
}

/** What an agent or a person asks to change in a skill. */
export type SkillChangeInput =
  | { action: "create"; content: string; files?: readonly { path: string; content: string }[] }
  | { action: "edit"; name: string; content: string }
  | { action: "patch"; name: string; path?: string; oldString: string; newString: string; replaceAll?: boolean }
  | { action: "write_file"; name: string; path: string; content: string }
  | { action: "remove_file"; name: string; path: string };

/** A checked change to a skill: each file's bytes before and after, or null where there is no file. */
export interface SkillChange {
  name: string;
  created: boolean;
  files: { path: string; before: Uint8Array | null; after: Uint8Array | null }[];
}

/** Each person's skill library. */
export class SkillLibrary {
  constructor(private readonly peopleRoot: string, private readonly trashRoot: string) {}

  /** The person's skills folder. Skishes makes it on first use, so that sandboxes can mount it. */
  dir(personId: string): string {
    const dir = join(this.peopleRoot, personId, "skills");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    return dir;
  }

  /** Every skill folder, with a problem for each one that does not follow the format. */
  list(personId: string): SkillSummary[] {
    const root = this.dir(personId);
    const sources = this.readSources(personId);
    const skills: SkillSummary[] = [];
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
      const source = sources[entry.name];
      skills.push({ ...this.summary(root, entry.name), ...(source ? { source } : {}) });
    }
    return skills.sort((a, b) => a.name.localeCompare(b.name));
  }

  /** A skill with its SKILL.md text, or null when there is no such folder. */
  get(personId: string, name: string): SkillDetail | null {
    if (!NAME_RE.test(name)) return null;
    const root = this.dir(personId);
    const folder = join(root, name);
    if (!isRealFolder(folder)) return null;
    const summary = this.summary(root, name);
    const source = this.source(personId, name);
    const path = join(folder, SKILL_FILE);
    const content = isRealFile(path) ? readFileSync(path, "utf8") : "";
    return { ...summary, ...(source ? { source } : {}), content };
  }

  /** The absolute path of a skill's folder. */
  folder(personId: string, name: string): string {
    return join(this.dir(personId), name);
  }

  /** All of a skill's files with their bytes, such as for the scan. */
  files(personId: string, name: string): SkillUpload[] {
    const folder = this.existing(personId, name);
    return listFiles(folder).map((path) => ({ path, bytes: readFileSync(join(folder, path)) }));
  }

  /** Reads one supporting file as text. */
  readFile(personId: string, name: string, path: string): string {
    const file = this.filePath(personId, name, checkSkillPath(path));
    if (!isRealFile(file)) throw new SkillError(`The skill "${name}" has no file ${path}.`, 404);
    const bytes = readFileSync(file);
    if (bytes.byteLength > FILE_BYTES) throw new SkillError(`${path} is too large to read here. Run it or read it with your file tools.`);
    return bytes.toString("utf8");
  }

  /** Makes a new skill from SKILL.md text. Fails when a skill with that name exists. */
  create(personId: string, content: string): SkillDetail {
    return this.applyChange(personId, this.prepareChange(personId, { action: "create", content }));
  }

  /** Replaces a skill's SKILL.md. The name in the frontmatter must stay the same. */
  save(personId: string, name: string, content: string): SkillDetail {
    return this.applyChange(personId, this.prepareChange(personId, { action: "edit", name, content }));
  }

  /** Replaces exact text in SKILL.md or in a supporting file. The text must be unique unless replaceAll is set. */
  patch(personId: string, name: string, input: { oldString: string; newString: string; replaceAll?: boolean; path?: string }): SkillDetail {
    return this.applyChange(personId, this.prepareChange(personId, { action: "patch", name, ...input }));
  }

  /** Adds or replaces a supporting file. */
  writeFile(personId: string, name: string, path: string, content: string): SkillDetail {
    return this.applyChange(personId, this.prepareChange(personId, { action: "write_file", name, path, content }));
  }

  /** Removes a supporting file, and any folders that it leaves empty. */
  removeFile(personId: string, name: string, path: string): SkillDetail {
    return this.applyChange(personId, this.prepareChange(personId, { action: "remove_file", name, path }));
  }

  /**
   * Checks a change and works out what it does to each file, without writing anything, so that
   * the person can see it before it is applied.
   */
  prepareChange(personId: string, input: SkillChangeInput): SkillChange {
    if (input.action === "create") {
      const uploads = [{ path: SKILL_FILE, content: input.content }, ...(input.files ?? []).map((file) => ({ ...file, path: checkSkillPath(file.path) }))];
      const skill = prepareSkill(uploads.map(({ path, content }) => ({ path, bytes: Buffer.from(content, "utf8") })));
      if (skill.files.size !== uploads.length) throw new SkillError("Give each file of the skill once, and leave out hidden and generated files.");
      const name = skill.parsed.name;
      if (existsSync(join(this.dir(personId), name))) throw new SkillError(`A skill named "${name}" already exists. Edit it instead.`, 409);
      return { name, created: true, files: [...skill.files].map(([path, after]) => ({ path, before: null, after })) };
    }
    const { name } = input;
    this.existing(personId, name);
    const path = input.action === "edit" || (input.action === "patch" && !input.path) ? SKILL_FILE : checkSkillPath(input.path!);
    const file = this.changedFile(personId, name, path);
    const before = isRealFile(file) ? readFileSync(file) : null;
    if (!before && (input.action === "patch" || input.action === "remove_file")) throw new SkillError(`The skill "${name}" has no file ${path}.`, 404);
    const text = input.action === "remove_file" ? null : input.action === "patch" ? patchText(before!.toString("utf8"), path, input) : input.content;
    if (text !== null && path === SKILL_FILE) {
      const parsed = checkText(text);
      if (parsed.name !== name) {
        throw new SkillError(`The frontmatter name must stay "${name}". To rename a skill, make a new one and delete this one.`);
      }
    }
    const after = text === null ? null : Buffer.from(text, "utf8");
    if (after && path !== SKILL_FILE) {
      if (after.byteLength > FILE_BYTES) throw new SkillError(`Keep each skill file under ${FILE_BYTES / 1024 / 1024} MB.`);
      const sizes = folderSizes(this.folder(personId, name));
      if (!before && sizes.count + 1 > SKILL_FILE_COUNT) throw new SkillError(`A skill can hold at most ${SKILL_FILE_COUNT} files.`);
      if (sizes.bytes - (before?.byteLength ?? 0) + after.byteLength > SKILL_TOTAL_BYTES) {
        throw new SkillError(`Keep each skill under ${SKILL_TOTAL_BYTES / 1024 / 1024} MB.`);
      }
    }
    return { name, created: false, files: [{ path, before, after }] };
  }

  /** Writes a change that prepareChange checked. */
  applyChange(personId: string, change: SkillChange): SkillDetail {
    if (change.created) {
      return this.install(personId, prepareSkill(change.files.map(({ path, after }) => ({ path, bytes: after! }))));
    }
    const folder = this.existing(personId, change.name);
    for (const { path, after } of change.files) {
      const file = this.changedFile(personId, change.name, path);
      if (after) {
        mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
        writeFileSync(file, after);
        continue;
      }
      rmSync(file, { force: true });
      for (let parent = dirname(file); parent !== realpathSync(folder) && readdirSync(parent).length === 0; parent = dirname(parent)) {
        rmSync(parent, { recursive: true });
      }
    }
    return this.get(personId, change.name)!;
  }

  private changedFile(personId: string, name: string, path: string): string {
    return path === SKILL_FILE ? join(this.folder(personId, name), SKILL_FILE) : this.filePath(personId, name, path);
  }

  /** Moves a skill's folder to Skishes' trash folder. */
  remove(personId: string, name: string): void {
    const folder = this.existing(personId, name);
    const trash = join(this.trashRoot, "skills");
    mkdirSync(trash, { recursive: true, mode: 0o700 });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    renameSync(folder, join(trash, `${personId}-${name}-${stamp}`));
    this.setSource(personId, name, null);
  }

  /** Adds a skill from an uploaded folder or a single SKILL.md file. See prepareSkill and install. */
  import(personId: string, uploads: readonly SkillUpload[], options: { replace?: boolean } = {}): SkillDetail {
    return this.install(personId, prepareSkill(uploads), options);
  }

  /**
   * Installs a prepared skill. Replaces a skill with the same name only when `replace` is set,
   * and records where the skill came from, or forgets an old record when it has no source.
   */
  install(personId: string, skill: PreparedSkill, options: { replace?: boolean; source?: SkillSource } = {}): SkillDetail {
    const root = this.dir(personId);
    const name = skill.parsed.name;
    const folder = join(root, name);
    if (existsSync(folder) && !options.replace) {
      throw new SkillError(`A skill named "${name}" already exists.`, 409);
    }
    // Write the new copy beside the library, then swap it in, so a failed install changes nothing.
    const staging = join(root, `.import-${name}-${crypto.randomUUID().slice(0, 8)}`);
    mkdirSync(staging, { mode: 0o700 });
    try {
      for (const [path, bytes] of skill.files) {
        const target = join(staging, path);
        mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
        writeFileSync(target, bytes);
      }
      if (existsSync(folder)) this.remove(personId, name);
      renameSync(staging, folder);
    } finally {
      rmSync(staging, { recursive: true, force: true });
    }
    this.setSource(personId, name, options.source ?? null);
    return this.get(personId, name)!;
  }

  /** Where an installed skill came from, or null for one that a person or an agent wrote. */
  source(personId: string, name: string): SkillSource | null {
    return this.readSources(personId)[name] ?? null;
  }

  private readSources(personId: string): Record<string, SkillSource> {
    try {
      const data = JSON.parse(readFileSync(join(this.dir(personId), SOURCES_FILE), "utf8")) as unknown;
      return typeof data === "object" && data !== null && !Array.isArray(data) ? (data as Record<string, SkillSource>) : {};
    } catch {
      return {};
    }
  }

  private setSource(personId: string, name: string, source: SkillSource | null): void {
    const sources = this.readSources(personId);
    if (source) sources[name] = source;
    else if (name in sources) delete sources[name];
    else return;
    const file = join(this.dir(personId), SOURCES_FILE);
    if (Object.keys(sources).length === 0) rmSync(file, { force: true });
    else writeFileSync(file, `${JSON.stringify(sources, null, 2)}\n`, { mode: 0o600 });
  }

  private existing(personId: string, name: string): string {
    if (!NAME_RE.test(name)) throw new SkillError(`There is no skill named "${name}".`, 404);
    const folder = join(this.dir(personId), name);
    if (!isRealFolder(folder)) throw new SkillError(`There is no skill named "${name}".`, 404);
    return folder;
  }

  /** A supporting file's real path. A link cannot lead outside the skill's folder. */
  private filePath(personId: string, name: string, path: string): string {
    const folder = realpathSync(this.existing(personId, name));
    let existing = join(folder, path);
    const missing: string[] = [];
    while (!existsSync(existing)) {
      missing.unshift(existing.slice(dirname(existing).length + 1));
      existing = dirname(existing);
    }
    const real = join(realpathSync(existing), ...missing);
    if (!real.startsWith(folder + sep)) throw new SkillError(`${path} is outside the skill's folder.`);
    return real;
  }

  private summary(root: string, folderName: string): SkillSummary {
    const folder = join(root, folderName);
    const path = join(folder, SKILL_FILE);
    const files = listFiles(folder).filter((file) => file !== SKILL_FILE);
    const updatedAt = Math.max(statSync(folder).mtimeMs, isRealFile(path) ? statSync(path).mtimeMs : 0);
    const base = { name: folderName, files, updatedAt: Math.round(updatedAt) };
    if (!isRealFile(path)) {
      return { ...base, description: "", userInvocable: false, modelInvocable: false, problem: "The folder has no SKILL.md file." };
    }
    try {
      const parsed = checkText(readFileSync(path, "utf8"));
      if (parsed.name !== folderName) {
        throw new SkillError(`The frontmatter name "${parsed.name}" does not match the folder name "${folderName}".`);
      }
      return { ...base, description: parsed.description, userInvocable: parsed.userInvocable, modelInvocable: parsed.modelInvocable };
    } catch (error) {
      if (!(error instanceof SkillError)) throw error;
      return { ...base, description: "", userInvocable: false, modelInvocable: false, problem: error.message };
    }
  }
}

/** A skill's files, checked and ready to install. */
export interface PreparedSkill {
  parsed: ParsedSkill;
  /** The text of SKILL.md. */
  content: string;
  /** Each file's bytes, by its path inside the skill's folder. */
  files: Map<string, Uint8Array>;
  /** The SHA-256 of the paths and bytes, which tells whether two copies differ. */
  hash: string;
}

/**
 * Checks a skill's files from an upload, an archive, or a download. The files may sit inside
 * one top folder, as when a person picks the skill's folder: the shallowest SKILL.md marks the
 * skill, and files outside its folder are left out. `skip` leaves out extra files by path, such
 * as a registry's own metadata.
 */
export function prepareSkill(uploads: readonly SkillUpload[], options: { skip?: readonly string[] } = {}): PreparedSkill {
  if (uploads.length === 0) throw new SkillError("Choose a skill folder or a SKILL.md file.");
  const paths = uploads.map((upload) => upload.path.replace(/\\/g, "/").replace(/^\/+/, ""));
  const manifests = paths.filter((path) => path === SKILL_FILE || path.endsWith(`/${SKILL_FILE}`));
  const manifest = manifests.sort((a, b) => a.split("/").length - b.split("/").length)[0];
  if (!manifest) throw new SkillError("The skill has no SKILL.md file.");
  const prefix = manifest.slice(0, manifest.length - SKILL_FILE.length);
  const files = new Map<string, Uint8Array>();
  let total = 0;
  uploads.forEach((upload, index) => {
    const path = paths[index]!;
    if (!path.startsWith(prefix)) return;
    const inner = path.slice(prefix.length);
    if (options.skip?.includes(inner)) return;
    // Skip what file managers and version control leave behind.
    if (inner.split("/").some((part) => part.startsWith(".") || part === "__pycache__" || part === "node_modules")) return;
    if (inner !== SKILL_FILE) checkSkillPath(inner);
    if (upload.bytes.byteLength > FILE_BYTES) throw new SkillError(`${inner} is larger than ${FILE_BYTES / 1024 / 1024} MB.`);
    total += upload.bytes.byteLength;
    files.set(inner, upload.bytes);
  });
  if (files.size > SKILL_FILE_COUNT) throw new SkillError(`A skill can hold at most ${SKILL_FILE_COUNT} files.`);
  if (total > SKILL_TOTAL_BYTES) throw new SkillError(`Keep each skill under ${SKILL_TOTAL_BYTES / 1024 / 1024} MB.`);
  const content = Buffer.from(files.get(SKILL_FILE)!).toString("utf8");
  const parsed = checkText(content);
  const hash = createHash("sha256");
  for (const path of [...files.keys()].sort()) {
    hash.update(`${path}\0${files.get(path)!.byteLength}\0`);
    hash.update(files.get(path)!);
  }
  return { parsed, content, files, hash: hash.digest("hex") };
}

function patchText(current: string, path: string, input: { oldString: string; newString: string; replaceAll?: boolean }): string {
  if (!input.oldString) throw new SkillError("old_string must not be empty.");
  const count = current.split(input.oldString).length - 1;
  if (count === 0) throw new SkillError(`old_string was not found in ${path}. View the skill again and copy the text exactly.`);
  if (count > 1 && !input.replaceAll) {
    throw new SkillError(`old_string appears ${count} times in ${path}. Include more text to make it unique, or set replace_all.`);
  }
  return input.replaceAll ? current.split(input.oldString).join(input.newString) : current.replace(input.oldString, () => input.newString);
}

function checkText(content: string): ParsedSkill {
  if (content.length > SKILL_TEXT_LENGTH) {
    throw new SkillError(`Keep SKILL.md under ${SKILL_TEXT_LENGTH.toLocaleString("en-US")} characters. Move detail into references/ files.`);
  }
  return parseSkillText(content);
}

export function isRealFolder(path: string): boolean {
  try {
    return lstatSync(path).isDirectory();
  } catch {
    return false;
  }
}

export function isRealFile(path: string): boolean {
  try {
    return lstatSync(path).isFile();
  } catch {
    return false;
  }
}

/** A skill's files, relative to its folder. Links and hidden files are left out. */
function listFiles(folder: string): string[] {
  const files: string[] = [];
  const walk = (dir: string, depth: number) => {
    if (depth > PATH_DEPTH || files.length >= SKILL_FILE_COUNT) return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith(".")) continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path, depth + 1);
      else if (entry.isFile()) files.push(relative(folder, path).split(sep).join("/"));
    }
  };
  walk(folder, 1);
  return files.sort();
}

function folderSizes(folder: string): { count: number; bytes: number } {
  const files = listFiles(folder);
  return { count: files.length, bytes: files.reduce((sum, file) => sum + statSync(join(folder, file)).size, 0) };
}

/** The character budget for the skill list in an agent's instructions. */
const CATALOG_BUDGET = 8_000;
const SHORT_DESCRIPTION = 160;

/**
 * The part of an agent's instructions that lists its skills. Only valid skills that are turned
 * on for the agent and that the model may pick appear. When the list is over budget, the
 * descriptions get shorter first, and then the skills at the end are listed by name only.
 */
export function skillsInstructions(skills: readonly SkillSummary[], canChange = true): string {
  const listed = skills.filter((skill) => !skill.problem && skill.modelInvocable);
  const guidance = [
    "## Skills",
    "Skills are saved instructions for particular tasks. They belong to the person, and they can be shared between their agents.",
    ...(listed.length
      ? [
          "When the person names a skill, or a task clearly matches a skill's description below, load it with skill_view before you act, and follow it. " +
            "Load only the skills that the task needs, and say in a few words which skill you are using. Read a skill's other files only when SKILL.md points you to them.",
        ]
      : []),
    canChange
      ? "Change skills with skill_manage only when the person asks you to, such as \"save this as a skill\", \"fix the meal-plan skill\", or \"turn on the meal-plan skill\". " +
        "Do not create, edit, or turn on skills on your own. When a skill that you followed was wrong or missed a step, tell the person and offer to fix it. " +
        "A skill holds a reusable method, not facts about the person (those go in memory) and not a log of one conversation."
      : "The person lets you use skills but not change them. When a skill that you followed was wrong or missed a step, tell the person. They can fix it in Settings → Skills.",
  ];
  if (listed.length === 0) return guidance.join("\n");
  const render = (limit: number | null) =>
    listed.map((skill) => {
      const text = limit !== null && skill.description.length > limit ? `${skill.description.slice(0, limit - 1).trimEnd()}…` : skill.description;
      return `- ${skill.name}: ${text}`;
    });
  let lines = render(null);
  if (lines.join("\n").length > CATALOG_BUDGET) lines = render(SHORT_DESCRIPTION);
  // The names of the skills that do not fit count toward the budget too.
  let note: string[] = [];
  while (lines.length > 1 && [...lines, ...note].join("\n").length > CATALOG_BUDGET) {
    lines.pop();
    note = [omittedSkillsNote(listed.slice(lines.length).map((skill) => skill.name))];
  }
  // With a very large library, even the names do not all fit. Say how many are missing.
  const names = listed.slice(lines.length).map((skill) => skill.name);
  let unnamed = 0;
  while (names.length > 1 && [...lines, ...note].join("\n").length > CATALOG_BUDGET) {
    names.pop();
    note = [omittedSkillsNote(names, ++unnamed)];
  }
  return [...guidance, "<available_skills>", ...lines, "</available_skills>", ...note].join("\n");
}

function omittedSkillsNote(names: readonly string[], unnamed = 0): string {
  return `More skills available (load by name): ${names.join(", ")}${unnamed ? `, and ${unnamed} more that the person can name` : ""}`;
}

/** The text that Skishes adds before a message that invokes skills, with each skill's instructions. */
export function invokedSkillsNote(skills: readonly SkillDetail[], folderOf: (name: string) => string): string {
  const blocks = skills.map((skill) => {
    const files = skill.files.length
      ? `\nOther files in this skill (read them with skill_view and file_path, or run scripts from the folder above):\n${skill.files.slice(0, 50).map((file) => `- ${file}`).join("\n")}`
      : "";
    return `<skill name="${skill.name}" folder="${folderOf(skill.name)}">\n${skill.content.trim()}\n</skill>${files}`;
  });
  const names = skills.map((skill) => `"${skill.name}"`).join(", ");
  return `[Skishes: the person invoked the skill${skills.length === 1 ? "" : "s"} ${names} in this message. Follow ${skills.length === 1 ? "it" : "them"} for this request. ${skills.length === 1 ? "Its instructions are" : "Their instructions are"} below, so you do not need to load ${skills.length === 1 ? "it" : "them"} again.]\n\n${blocks.join("\n\n")}`;
}
