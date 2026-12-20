import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { listUpdateBackups, pruneUpdateBackups } from "../src/update-backups.ts";

const repo = resolve(import.meta.dir, "../../..");
const root = mkdtempSync(join(tmpdir(), "skishes-update-backups-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const DAY = 24 * 60 * 60 * 1000;
const START = Date.parse("2026-11-01T12:00:00Z");

function home(): string {
  const dir = mkdtempSync(join(root, "home-"));
  mkdirSync(join(dir, "backups"));
  return dir;
}

/** Writes backups/before-<version>/skishes.db with the given size, made at the given time. */
function backup(dir: string, version: string, at: number, bytes = 100): string {
  const folder = join(dir, "backups", `before-${version}`);
  mkdirSync(folder, { recursive: true });
  const file = join(folder, "skishes.db");
  writeFileSync(file, Buffer.alloc(bytes));
  utimesSync(file, at / 1000, at / 1000);
  return folder;
}

/** The dev builds' versions in the order they were installed: dev.1 has no commit, as on the live host. */
function devVersion(n: number): string {
  return n === 1 ? "0.2.0-dev.1" : `0.2.0-dev.${n}+${n.toString(16).padStart(7, "0")}`;
}

/** 134 backups from dev.1 to dev.134, one per installed update, a few hours apart. */
function seed(dir: string, count = 134): string[] {
  const versions: string[] = [];
  for (let n = 1; n <= count; n++) {
    const version = devVersion(n);
    backup(dir, version, START + n * 4 * 60 * 60 * 1000, n < 10 ? 4_000 : 13_000);
    versions.push(version);
  }
  return versions;
}

function names(dir: string): string[] {
  return readdirSync(join(dir, "backups")).sort();
}

describe("listing update backups", () => {
  test("orders them by when each update happened, not by folder name", async () => {
    const dir = home();
    backup(dir, "0.2.0-dev.1", START);
    backup(dir, "0.2.0-dev.99+da1a92d", START + DAY);
    backup(dir, "0.2.0-dev.100+29743bc", START + 2 * DAY);
    // As text, these sort dev.1, dev.100, dev.99. By update order, dev.100 is the newest.
    expect((await listUpdateBackups(dir)).map((b) => b.version)).toEqual([
      "0.2.0-dev.100+29743bc",
      "0.2.0-dev.99+da1a92d",
      "0.2.0-dev.1",
    ]);
  });

  test("an older version that was installed last, such as a switch to Stable, is the newest", async () => {
    const dir = home();
    backup(dir, "0.2.0-dev.99+da1a92d", START);
    backup(dir, "0.2.0-dev.100+29743bc", START + DAY);
    backup(dir, "0.1.5", START + 2 * DAY);
    expect((await listUpdateBackups(dir)).map((b) => b.version)).toEqual(["0.1.5", "0.2.0-dev.100+29743bc", "0.2.0-dev.99+da1a92d"]);
  });

  test("breaks a tie in time by comparing the versions' parts as numbers", async () => {
    const dir = home();
    backup(dir, "0.2.0-dev.99+da1a92d", START);
    backup(dir, "0.2.0-dev.1", START);
    backup(dir, "0.2.0-dev.100+29743bc", START);
    expect((await listUpdateBackups(dir)).map((b) => b.version)).toEqual([
      "0.2.0-dev.100+29743bc",
      "0.2.0-dev.99+da1a92d",
      "0.2.0-dev.1",
    ]);
  });

  test("counts only before-* folders that hold a database copy, with their sizes", async () => {
    const dir = home();
    backup(dir, "0.2.0-dev.5+0000005", START, 4_000);
    writeFileSync(join(dir, "backups", "before-0.2.0-dev.5+0000005", "skishes.db.partial"), Buffer.alloc(50));
    mkdirSync(join(dir, "backups", "before-0.2.0-dev.6+0000006"));
    writeFileSync(join(dir, "backups", "before-0.2.0-dev.6+0000006", "skishes.db.partial"), "half");
    writeFileSync(join(dir, "backups", "before-0.2.0-dev.7"), "a file, not a folder");
    mkdirSync(join(dir, "backups", "before-"));
    writeFileSync(join(dir, "backups", "skishes-backup-2026-12-01.tar"), "an archive");
    symlinkSync(join(dir, "backups", "before-0.2.0-dev.5+0000005"), join(dir, "backups", "before-0.2.0-dev.8"));
    const listed = await listUpdateBackups(dir);
    expect(listed.map((b) => b.name)).toEqual(["before-0.2.0-dev.5+0000005"]);
    expect(listed[0]!.bytes).toBe(4_050);
  });

  test("a data folder without backups has none", async () => {
    const dir = mkdtempSync(join(root, "empty-"));
    expect(await listUpdateBackups(dir)).toEqual([]);
  });
});

describe("pruning update backups", () => {
  test("keeps the newest 5 of 134 and deletes the rest, and nothing else", async () => {
    const dir = home();
    const versions = seed(dir);
    mkdirSync(join(dir, "trash", "agents"), { recursive: true });
    writeFileSync(join(dir, "backups", "skishes-backup-2026-12-01.tar"), "an archive");
    mkdirSync(join(dir, "backups", "my-notes"));
    mkdirSync(join(dir, "backups", "before-0.2.0-dev.200"));

    const started = performance.now();
    const result = await pruneUpdateBackups(dir, { keep: 5 });
    const elapsed = performance.now() - started;

    expect(result.failed).toEqual([]);
    expect(result.removed).toHaveLength(129);
    expect(result.removed[0]!.name).toBe(`before-${devVersion(129)}`);
    expect(result.removed.at(-1)!.name).toBe("before-0.2.0-dev.1");
    expect(result.freedBytes).toBe(9 * 4_000 + 120 * 13_000);
    expect(result.kept.map((b) => b.version)).toEqual(versions.slice(-5).reverse());
    expect(names(dir)).toEqual(
      [...versions.slice(-5).map((v) => `before-${v}`), "before-0.2.0-dev.200", "my-notes", "skishes-backup-2026-12-01.tar"].sort(),
    );
    expect(existsSync(join(dir, "trash", "agents"))).toBe(true);
    expect(elapsed).toBeLessThan(5_000);
  });

  test("a dry run reports the same backups and deletes nothing", async () => {
    const dir = home();
    seed(dir, 20);
    const before = names(dir);
    const dry = await pruneUpdateBackups(dir, { keep: 5, dryRun: true });
    expect(dry.removed).toHaveLength(15);
    expect(names(dir)).toEqual(before);
    const real = await pruneUpdateBackups(dir, { keep: 5 });
    expect(real.removed).toEqual(dry.removed);
    expect(real.freedBytes).toBe(dry.freedBytes);
  });

  test("always keeps a protected backup, on top of the newest ones", async () => {
    const dir = home();
    seed(dir, 10);
    const result = await pruneUpdateBackups(dir, { keep: 2, protect: ["before-0.2.0-dev.3+0000003"] });
    expect(result.kept.map((b) => b.version)).toEqual([devVersion(10), devVersion(9), devVersion(3)]);
    expect(result.removed).toHaveLength(7);
  });

  test("keeps the newest backup even when asked for fewer than one", async () => {
    const dir = home();
    seed(dir, 3);
    await expect(pruneUpdateBackups(dir, { keep: 0 })).rejects.toThrow("Keep at least 1 backup.");
    expect((await listUpdateBackups(dir)).length).toBe(3);
    const result = await pruneUpdateBackups(dir, { keep: 1 });
    expect(result.kept.map((b) => b.version)).toEqual([devVersion(3)]);
  });

  test("reports a folder that holds other files and leaves it in place", async () => {
    const dir = home();
    seed(dir, 4);
    writeFileSync(join(dir, "backups", "before-0.2.0-dev.2+0000002", "notes.txt"), "mine");
    const result = await pruneUpdateBackups(dir, { keep: 1 });
    expect(result.removed.map((r) => r.name)).toEqual(["before-0.2.0-dev.3+0000003", "before-0.2.0-dev.1"]);
    expect(result.failed).toEqual([
      { name: "before-0.2.0-dev.2+0000002", error: "It holds notes.txt, which Skishes did not write, so Skishes left the folder in place." },
    ]);
    expect(existsSync(join(dir, "backups", "before-0.2.0-dev.2+0000002", "skishes.db"))).toBe(true);
  });

  test.skipIf(process.getuid?.() === 0)("reports a folder that cannot be deleted and goes on with the rest", async () => {
    const dir = home();
    seed(dir, 4);
    // Nothing in a read-only backups folder can be renamed or deleted.
    chmodSync(join(dir, "backups"), 0o500);
    try {
      const result = await pruneUpdateBackups(dir, { keep: 1 });
      expect(result.removed).toEqual([]);
      expect(result.failed.map((f) => f.name)).toEqual([
        "before-0.2.0-dev.3+0000003",
        "before-0.2.0-dev.2+0000002",
        "before-0.2.0-dev.1",
      ]);
    } finally {
      chmodSync(join(dir, "backups"), 0o700);
    }
    const retry = await pruneUpdateBackups(dir, { keep: 1 });
    expect(retry.removed).toHaveLength(3);
  });

  test("finishes a prune that stopped halfway, and a second run changes nothing", async () => {
    const dir = home();
    seed(dir, 8);
    // A crash after the rename leaves a folder that no longer counts as a backup.
    const half = join(dir, "backups", ".deleting-before-0.2.0-dev.1");
    mkdirSync(half);
    writeFileSync(join(half, "skishes.db"), "left over");
    const first = await pruneUpdateBackups(dir, { keep: 5 });
    expect(first.removed).toHaveLength(3);
    expect(existsSync(half)).toBe(false);
    const second = await pruneUpdateBackups(dir, { keep: 5 });
    expect(second.removed).toEqual([]);
    expect(second.kept).toHaveLength(5);
  });
});

describe("skishes backup prune", () => {
  function cli(dir: string, ...args: string[]) {
    const proc = Bun.spawnSync(["bun", "apps/server/src/main.ts", "backup", "prune", ...args], {
      cwd: repo,
      env: { ...process.env, SKISHES_HOME: dir },
      stdout: "pipe",
      stderr: "pipe",
    });
    return { code: proc.exitCode, stdout: proc.stdout.toString(), stderr: proc.stderr.toString() };
  }

  test("prints what a dry run would delete, then deletes it and prints the space freed", () => {
    const dir = home();
    seed(dir, 12);
    // A source run is version 0.2.0. Its own backup stays, though it is the oldest.
    backup(dir, "0.2.0", START - DAY, 7_000);

    const dry = cli(dir, "--keep", "5", "--dry-run");
    expect(dry.code).toBe(0);
    expect(dry.stdout).toContain("Would delete backups/before-0.2.0-dev.7+0000007 (3.9 KiB)\n");
    expect(dry.stdout).toContain("Would delete backups/before-0.2.0-dev.1 (3.9 KiB)\n");
    expect(dry.stdout).not.toContain("before-0.2.0 ");
    expect(dry.stdout).toContain("Would delete 7 update backups and free 27.3 KiB. 6 backups stay.");
    expect(dry.stdout).toContain("This was a dry run.");
    expect(names(dir)).toHaveLength(13);

    const real = cli(dir, "--keep", "5");
    expect(real.code).toBe(0);
    expect(real.stdout).toContain("Deleted backups/before-0.2.0-dev.1 (3.9 KiB)\n");
    expect(real.stdout).toContain("Deleted 7 update backups and freed 27.3 KiB. 6 backups stay.");
    expect(names(dir)).toEqual([
      "before-0.2.0",
      ...[8, 9, 10, 11, 12].map((n) => `before-${devVersion(n)}`),
    ].sort());

    const again = cli(dir, "--keep", "5");
    expect(again.code).toBe(0);
    expect(again.stdout).toContain("Nothing to delete.");
  });

  test("needs a number to keep of at least 1", () => {
    const dir = home();
    seed(dir, 3);
    expect(cli(dir).code).not.toBe(0);
    const zero = cli(dir, "--keep", "0");
    expect(zero.code).not.toBe(0);
    expect(zero.stderr).toContain("--keep must be a whole number from 1 to 1000.");
    expect(cli(dir, "--keep", "two").code).not.toBe(0);
    expect(names(dir)).toHaveLength(3);
  });
});
