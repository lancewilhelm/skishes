import { existsSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

/**
 * The real path of a folder that Skishes made for an agent or an MCP server. Its commands can write
 * it, so a link in its place would point the next sandbox at any other folder.
 */
export function ownFolder(path: string): string {
  const expected = join(realpathSync(dirname(path)), basename(path));
  if (realpathSync(path) !== expected) throw new Error(`"${expected}" must be a folder, not a link. Remove the link, and Skishes makes the folder again.`);
  return expected;
}

/**
 * The granted folders that still exist. Each grant is a real path, so one that leads elsewhere now
 * was replaced by a link, and it is left out.
 */
export function existingFolders(folders: readonly string[]): string[] {
  return folders.filter((folder) => {
    try {
      return statSync(folder).isDirectory() && realpathSync(folder) === folder;
    } catch {
      return false;
    }
  });
}

/**
 * Where each folder grant led when Skishes first used it, in `folder-grants.json`. The owner writes a grant
 * in agent.json by hand, so this is the only record of what they meant. An agent that can write the
 * folder above a grant could otherwise put a link there, and open another folder to a second agent.
 */
export class FolderGrants {
  constructor(private readonly file: string) {}

  /** Records where `path` leads, or returns the earlier place when it led elsewhere before. */
  check(path: string, target: string): string | null {
    const saved = this.read();
    if (Object.hasOwn(saved, path)) return saved[path] === target ? null : saved[path]!;
    const staged = `${this.file}.${crypto.randomUUID()}.tmp`;
    writeFileSync(staged, JSON.stringify({ ...saved, [path]: target }, null, 2) + "\n", { mode: 0o600 });
    renameSync(staged, this.file);
    return null;
  }

  private read(): Record<string, string> {
    if (!existsSync(this.file)) return {};
    try {
      return JSON.parse(readFileSync(this.file, "utf8")) as Record<string, string>;
    } catch {
      return {};
    }
  }
}
