import { describe, expect, test } from "bun:test";
import { closeSync, constants, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { deleteRealFile, namesIn, openFileAt, openReal, openRealFile, readFileAt, readRealFile, writeRealFile } from "../src/pinned-fs.ts";
import { testHosts } from "./fixtures/test-app.ts";

const hosts = testHosts();

/** A workspace with notes/today.md, and a folder outside it that holds a file of the same name. */
function folders() {
  const home = realpathSync(hosts.tempHome());
  const workspace = join(home, "workspace");
  const outside = join(home, "outside");
  mkdirSync(join(workspace, "notes"), { recursive: true });
  mkdirSync(outside);
  writeFileSync(join(workspace, "notes", "today.md"), "inside");
  writeFileSync(join(outside, "today.md"), "secret");
  return { workspace, outside };
}

describe("files opened by their real path", () => {
  test("reads, replaces, and deletes a file, and makes the folders that are missing", () => {
    const { workspace } = folders();
    const file = join(workspace, "notes", "today.md");
    expect(readRealFile(file, 100).toString()).toBe("inside");
    expect(() => readRealFile(file, 5)).toThrow("too large to read (6 bytes, and the limit is 5)");
    writeRealFile(file, "new");
    expect(readFileSync(file, "utf8")).toBe("new");
    deleteRealFile(file);
    expect(existsSync(file)).toBe(false);

    const deep = join(workspace, "a", "b", "c.txt");
    writeRealFile(deep, "deep");
    expect(readFileSync(deep, "utf8")).toBe("deep");
    // New files and folders get the modes that node:fs gives them.
    const plain = join(workspace, "plain");
    mkdirSync(plain);
    writeFileSync(join(plain, "c.txt"), "");
    expect(statSync(deep).mode).toBe(statSync(join(plain, "c.txt")).mode);
    expect(statSync(join(workspace, "a", "b")).mode).toBe(statSync(plain).mode);
    expect(() => readRealFile(join(workspace, "missing.txt"), 100)).toThrow(expect.objectContaining({ code: "ENOENT" }));
  });

  test("a folder that became a link after the path was checked leads nowhere", () => {
    const { workspace, outside } = folders();
    const file = join(workspace, "notes", "today.md");
    renameSync(join(workspace, "notes"), join(workspace, "moved"));
    symlinkSync(outside, join(workspace, "notes"));

    expect(() => readRealFile(file, 100)).toThrow();
    expect(() => writeRealFile(file, "changed")).toThrow();
    expect(() => writeRealFile(join(workspace, "notes", "new", "file.txt"), "changed")).toThrow();
    expect(() => deleteRealFile(file)).toThrow();
    expect(readFileSync(join(outside, "today.md"), "utf8")).toBe("secret");
    expect(existsSync(join(outside, "new"))).toBe(false);
  });

  test("a file that became a link after the path was checked is not followed", () => {
    const { workspace, outside } = folders();
    const file = join(workspace, "notes", "today.md");
    deleteRealFile(file);
    symlinkSync(join(outside, "today.md"), file);

    expect(() => readRealFile(file, 100)).toThrow(expect.objectContaining({ code: "ELOOP" }));
    expect(() => writeRealFile(file, "changed")).toThrow(expect.objectContaining({ code: "ELOOP" }));
    expect(readFileSync(join(outside, "today.md"), "utf8")).toBe("secret");
  });

  // The size of a file in /proc is 0, so it has more to read than fstat said, as a file does that grows after it.
  test.skipIf(process.platform !== "linux")("a file that turns out larger than its size is refused at the limit", () => {
    const whole = readFileSync("/proc/self/maps").length;
    expect(whole).toBeGreaterThan(1_000);
    expect(() => readRealFile("/proc/self/maps".replace("self", String(process.pid)), 1_000)).toThrow("more than 1,000 bytes");
    const version = readFileSync("/proc/version");
    expect(readRealFile("/proc/version", version.length)).toEqual(version);
    expect(() => readRealFile("/proc/version", version.length - 1)).toThrow("too large to read");
  });

  test("a large file is read whole, up to the exact limit", () => {
    const { workspace } = folders();
    const bytes = Buffer.alloc(300_000, "abc");
    writeFileSync(join(workspace, "large"), bytes);
    writeFileSync(join(workspace, "empty"), "");
    expect(readRealFile(join(workspace, "large"), bytes.length).equals(bytes)).toBe(true);
    expect(() => readRealFile(join(workspace, "large"), bytes.length - 1)).toThrow("too large to read");
    expect(readRealFile(join(workspace, "empty"), 0)).toHaveLength(0);
  });

  test("an open folder that is swapped for a link does not show or read the link's files", () => {
    const { workspace, outside } = folders();
    const notes = join(workspace, "notes");
    writeFileSync(join(outside, "secret.txt"), "secret");
    symlinkSync(join(outside, "secret.txt"), join(notes, "link.txt"));
    const folder = openReal(notes, constants.O_RDONLY | constants.O_DIRECTORY);
    try {
      expect(namesIn(folder, notes).sort()).toEqual(["link.txt", "today.md"]);
      renameSync(notes, join(workspace, "moved"));
      symlinkSync(outside, notes);
      if (process.platform === "linux") expect(namesIn(folder, notes).sort()).toEqual(["link.txt", "today.md"]);
      else expect(() => namesIn(folder, notes)).toThrow("not the same folder");
      expect(readFileAt(folder, "today.md", 100).toString()).toBe("inside");
      expect(() => openFileAt(folder, "secret.txt")).toThrow(expect.objectContaining({ code: "ENOENT" }));
      expect(() => openFileAt(folder, "link.txt")).toThrow(expect.objectContaining({ code: "ELOOP" }));
    } finally {
      closeSync(folder);
    }
  });

  test("a named pipe and a folder are refused at once", () => {
    const { workspace } = folders();
    const pipe = join(workspace, "pipe");
    expect(Bun.spawnSync(["mkfifo", pipe]).exitCode).toBe(0);
    expect(() => openRealFile(pipe)).toThrow("not a regular file");
    expect(() => writeRealFile(pipe, "text")).toThrow();
    expect(() => openRealFile(join(workspace, "notes"))).toThrow("not a regular file");
    closeSync(openReal(join(workspace, "notes"), constants.O_RDONLY | constants.O_DIRECTORY));
  });
});
