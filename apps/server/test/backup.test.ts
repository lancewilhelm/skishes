import { Database } from "bun:sqlite";
import { describe, expect, spyOn, test } from "bun:test";
import {
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  statSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { SkishesClient, type StreamEvent } from "@skishes/protocol";
import { BackupError, createBackup, MANIFEST_NAME, restoreBackup, verifyBackup } from "../src/backup.ts";
import { HostLock } from "../src/host-lock.ts";
import { RESTORED_FILE } from "../src/restored.ts";
import { SCHEMA_VERSION } from "../src/store.ts";
import { TarWriter } from "../src/tar.ts";
import { listen, testHosts } from "./fixtures/test-app.ts";
import { TEST_SCRIPT_RUNNER } from "./fixtures/script-runner.ts";

const { apps, start, tempHome } = testHosts();
const AGENT = join("people", "default", "agents", "default");

/** Every file under `home`, as relative paths with their contents. */
function files(home: string, under = ""): Record<string, string> {
  const result: Record<string, string> = {};
  const folder = join(home, under);
  if (!existsSync(folder)) return result;
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const path = under ? `${under}/${entry.name}` : entry.name;
    if (entry.isDirectory()) Object.assign(result, files(home, path));
    else result[path] = readFileSync(join(home, path), "utf8");
  }
  return result;
}

/** Stops a host that `start` started, as a person stops Skishes before a backup. */
async function stop(app: (typeof apps)[number]): Promise<void> {
  apps.splice(apps.indexOf(app), 1);
  await app.stop();
}

/** A household with records, memory, an app, schedules, files, and the live state that backups leave out. */
async function household() {
  const host = start({ scriptRunner: TEST_SCRIPT_RUNNER });
  const { app, client, home } = host;
  const task = await client.createScheduledTask("default", {
    name: "Poll", script: "true", schedule: { type: "interval", everyMinutes: 30 },
  });
  await client.createMemory("default", { block: "notes", text: "The plumber comes on Tuesdays." });
  app.store.putAppRecord({ personId: "default", agentId: "default", slug: "chores" }, "items", "one", JSON.stringify({ title: "Bins" }));
  const workspace = join(home, AGENT, "workspace");
  mkdirSync(join(workspace, "apps", "chores"), { recursive: true });
  writeFileSync(join(workspace, "apps", "chores", "index.html"), "<h1>Chores</h1>");
  writeFileSync(join(workspace, "check.sh"), "#!/bin/sh\necho hi\n");
  chmodSync(join(workspace, "check.sh"), 0o755);
  mkdirSync(join(workspace, "empty"));
  writeFileSync(join(workspace, `${"long-name-".repeat(15)}.txt`), "a long path");
  mkdirSync(join(home, "attachments", "thread-1"), { recursive: true });
  writeFileSync(join(home, "attachments", "thread-1", "photo.jpg"), "jpeg bytes");
  mkdirSync(join(home, AGENT, "home", ".cache"), { recursive: true });
  writeFileSync(join(home, AGENT, "home", ".cache", "package"), "installed");
  mkdirSync(join(home, AGENT, "computer"), { recursive: true });
  writeFileSync(join(home, AGENT, "computer", "Cookies"), "browser sign-ins");
  app.secrets.set({ key: "example.token", value: "secret-value" }, "default");
  mkdirSync(join(home, "auth"), { recursive: true });
  writeFileSync(join(home, "auth", "providers.json"), "{}");
  writeFileSync(join(home, "cli-session.json"), '{"token":"t"}');
  await stop(app);
  // A stale host.json, as a crash leaves it.
  writeFileSync(join(home, "host.json"), '{"pid":1,"startedAt":1}');
  return { home, task };
}

describe("offline backups", () => {
  test("a backup and a restore bring back records, memory, apps, schedules, and files, and leave out credentials and live state", async () => {
    const { home, task } = await household();
    const out = join(tempHome(), "household.tar");
    const created = createBackup({ home, out });
    expect(statSync(out).mode & 0o777).toBe(0o600);
    expect(created.manifest.includes).toEqual({ credentials: false, agentHomes: false });
    const paths = created.manifest.entries.map((entry) => entry.path);
    expect(paths).toContain(`${AGENT}/workspace/empty`);
    for (const left of ["secrets.json", "auth/providers.json", "cli-session.json", "host.json", "host.lock", `${AGENT}/home`, `${AGENT}/computer`]) {
      expect(paths).not.toContain(left);
    }
    expect(paths.some((path) => path.startsWith("logs"))).toBe(false);
    expect(verifyBackup(out).entries).toEqual(created.manifest.entries);

    const target = join(tempHome(), "restored");
    restoreBackup(out, target);
    expect(statSync(target).mode & 0o777).toBe(0o700);
    const before = files(home, "people");
    delete before[`${AGENT}/home/.cache/package`];
    delete before[`${AGENT}/computer/Cookies`];
    expect(files(target, "people")).toEqual(before);
    expect(files(target, "attachments")).toEqual(files(home, "attachments"));
    expect(statSync(join(target, AGENT, "workspace", "check.sh")).mode & 0o777).toBe(0o755);
    expect(existsSync(join(target, AGENT, "workspace", "empty"))).toBe(true);
    // The restore's own lock file stays, empty. The original host's lock is never copied.
    expect(statSync(join(target, "host.lock")).size).toBe(0);
    for (const left of ["secrets.json", "auth", "cli-session.json", "host.json", "skishes.db-wal"]) {
      expect(existsSync(join(target, left))).toBe(false);
    }
    expect(JSON.parse(readFileSync(join(target, RESTORED_FILE), "utf8"))).toMatchObject({
      backupCreatedAt: created.manifest.createdAt, includesCredentials: false,
    });

    const restored = start({ scriptRunner: TEST_SCRIPT_RUNNER }, target);
    expect((await restored.client.listScheduledTasks("default")).map((t) => t.id)).toEqual([task.id]);
    expect(JSON.stringify(await restored.client.getAgentMemory("default"))).toContain("The plumber comes on Tuesdays.");
    expect(restored.app.store.listAppRecords({ personId: "default", agentId: "default", slug: "chores" }, "items")[0]!.data).toEqual({ title: "Bins" });
    expect(restored.app.secrets.getValue("example.token", "default")).toBeNull();
    expect((await restored.client.hostState()).restoredCopy).toMatchObject({ includesCredentials: false });
  });

  test("credentials and agent homes come along only when asked for", async () => {
    const { home } = await household();
    const out = join(tempHome(), "full.tar");
    const created = createBackup({ home, out, includeCredentials: true, includeAgentHomes: true });
    const paths = created.manifest.entries.map((entry) => entry.path);
    for (const path of ["secrets.json", "auth/providers.json", `${AGENT}/home/.cache/package`, `${AGENT}/computer/Cookies`]) {
      expect(paths).toContain(path);
    }
    expect(paths).not.toContain("cli-session.json");
    const target = join(tempHome(), "restored");
    restoreBackup(out, target);
    expect(statSync(join(target, "secrets.json")).mode & 0o777).toBe(0o600);
    const restored = start({}, target);
    expect(restored.app.secrets.getValue("example.token", "default")).toBe("secret-value");
  });

  test("a backup needs a stopped host", async () => {
    const host = start();
    const out = join(tempHome(), "live.tar");
    expect(() => createBackup({ home: host.home, out })).toThrow(/Another Skishes host is already using .* Stop it first/);
    expect(readdirSync(join(out, ".."))).toEqual([]);
    // The running host keeps its lock.
    expect((await host.client.health()).version).toBeString();
  });

  test("a restore rejects a changed or cut-short archive and changes nothing", async () => {
    const { home } = await household();
    const out = join(tempHome(), "household.tar");
    createBackup({ home, out });
    const bytes = readFileSync(out);
    const at = bytes.indexOf(Buffer.from("<h1>Chores</h1>"));
    expect(at).toBeGreaterThan(0);

    const altered = join(tempHome(), "altered.tar");
    const copy = Buffer.from(bytes);
    copy[at + 4] = "X".charCodeAt(0);
    writeFileSync(altered, copy);
    expect(() => verifyBackup(altered)).toThrow(/does not match the archive's manifest/);
    const empty = tempHome();
    expect(() => restoreBackup(altered, empty)).toThrow(BackupError);
    expect(readdirSync(empty)).toEqual([]);
    const missing = join(tempHome(), "new-folder");
    expect(() => restoreBackup(altered, missing)).toThrow(BackupError);
    expect(existsSync(missing)).toBe(false);

    const cut = join(tempHome(), "cut.tar");
    writeFileSync(cut, bytes);
    truncateSync(cut, bytes.length - 3000);
    expect(() => verifyBackup(cut)).toThrow(BackupError);
    expect(() => restoreBackup(cut, empty)).toThrow(BackupError);
    expect(readdirSync(empty)).toEqual([]);

    const notEmpty = tempHome();
    writeFileSync(join(notEmpty, "keep.txt"), "mine");
    expect(() => restoreBackup(out, notEmpty)).toThrow(/is not empty/);
    expect(readdirSync(notEmpty)).toEqual(["keep.txt"]);
  });

  test("a restore holds the target folder, and cleans up after a restore that was killed", async () => {
    const { home } = await household();
    const out = join(tempHome(), "household.tar");
    createBackup({ home, out });

    // A host that holds the empty target folder keeps the restore out.
    const target = tempHome();
    const holder = HostLock.take(target);
    expect(() => restoreBackup(out, target)).toThrow(/Another Skishes host is already using/);
    holder.release();
    expect(readdirSync(target)).toEqual(["host.lock"]);

    // A restore that was killed partway left its staging folder. The next restore removes it.
    mkdirSync(join(target, ".restoring-0badf00d", "people"), { recursive: true });
    writeFileSync(join(target, ".restoring-0badf00d", "skishes.db"), "partial");
    restoreBackup(out, target);
    expect(readdirSync(target).filter((name) => name.startsWith(".restoring-"))).toEqual([]);
    expect(existsSync(join(target, RESTORED_FILE))).toBe(true);
    expect(existsSync(join(target, "host.json"))).toBe(false);
    // The restored folder is free for its host.
    HostLock.take(target).release();
  });

  test("a restore refuses live host state and hidden credentials, even with a matching manifest", () => {
    const craft = (path: string, credentials = false) => {
      const file = join(tempHome(), "crafted.tar");
      const fd = openSync(file, "w", 0o600);
      const tar = new TarWriter(fd);
      const db = new Database(":memory:");
      const dbBytes = db.serialize();
      db.close();
      const content = new TextEncoder().encode("x");
      tar.bytes("skishes.db", dbBytes);
      tar.bytes(path, content);
      const sha = (data: Uint8Array) => new Bun.CryptoHasher("sha256").update(data).digest("hex");
      tar.bytes(MANIFEST_NAME, new TextEncoder().encode(JSON.stringify({
        format: "skishes-backup", formatVersion: 1, createdAt: 1, build: { version: "0", channel: "source", commit: null },
        schemaVersion: 0, includes: { credentials, agentHomes: false }, skipped: [],
        entries: [
          { path: "skishes.db", type: "file", mode: 0o600, size: dbBytes.length, sha256: sha(dbBytes) },
          { path, type: "file", mode: 0o600, size: 1, sha256: sha(content) },
        ],
      })));
      tar.end();
      closeSync(fd);
      return file;
    };
    for (const path of ["host.lock", "host.json", "cli-session.json", RESTORED_FILE, "skishes.db-wal", "../outside"]) {
      const target = tempHome();
      expect(() => restoreBackup(craft(path), target)).toThrow(/never contains/);
      expect(readdirSync(target)).toEqual([]);
    }
    expect(() => verifyBackup(craft("secrets.json"))).toThrow(/says that it has no credentials/);
    expect(verifyBackup(craft("secrets.json", true)).includes.credentials).toBe(true);
  });

  test("a restore refuses a database newer than this build reads", () => {
    const home = tempHome();
    const db = new Database(join(home, "skishes.db"));
    db.run(`PRAGMA user_version = ${SCHEMA_VERSION + 1}`);
    db.close();
    const out = join(tempHome(), "newer.tar");
    createBackup({ home, out });
    const target = tempHome();
    expect(() => restoreBackup(out, target)).toThrow(new RegExp(`schema ${SCHEMA_VERSION + 1}`));
    expect(readdirSync(target)).toEqual([]);
  });
});

describe("a restored copy", () => {
  test("runs nothing until the owner activates it, across restarts, and then records missed runs once", async () => {
    const home = tempHome();
    const original = start({ scriptRunner: TEST_SCRIPT_RUNNER }, home);
    const due = await original.client.createScheduledTask("default", {
      name: "Due", script: "true", schedule: { type: "interval", everyMinutes: 30 },
    });
    const overdue = await original.client.createScheduledTask("default", {
      name: "Overdue", script: "true", schedule: { type: "interval", everyMinutes: 30 },
    });
    const connection = original.app.store.createConnection({ personId: "default", agentId: "default", platform: "discord" });
    await stop(original.app);
    // While the copy waits, one task comes due and another misses three times.
    const db = new Database(join(home, "skishes.db"));
    db.run("UPDATE scheduled_tasks SET next_run_at = ? WHERE id = ?", [Date.now() - 1_000, due.id]);
    db.run("UPDATE scheduled_tasks SET next_run_at = ? WHERE id = ?", [Date.now() - 65 * 60_000, overdue.id]);
    db.close();
    const out = join(tempHome(), "copy.tar");
    createBackup({ home, out });
    const target = join(tempHome(), "copy");
    restoreBackup(out, target);

    let pushes = 0;
    const options = {
      scriptRunner: TEST_SCRIPT_RUNNER,
      schedulerTickMs: 20,
      pushFetch: async () => {
        pushes++;
        return new Response(null, { status: 201 });
      },
    };
    for (let restart = 0; restart < 2; restart++) {
      const copy = start(options, target);
      await Bun.sleep(150);
      for (const task of await copy.client.listScheduledTasks("default")) {
        expect(task.lastRunAt ?? null).toBeNull();
        expect(await copy.client.scheduledRuns(task.id)).toEqual([]);
      }
      await expect(copy.client.runScheduledTask(due.id)).rejects.toThrow(/restored copy that is not active/);
      expect((await copy.client.listConnections("default"))[0]).toMatchObject({ id: connection.id, state: "off" });
      expect((await copy.client.listConnections("default"))[0]!.error).toContain("activates this restored copy");
      expect(await copy.app.push.notify("default", "scheduled", { title: "t", body: "b", url: "/" })).toEqual({ sent: 0, failed: 0, removed: 0 });
      expect((await copy.client.hostState()).restoredCopy).not.toBeNull();
      await stop(copy.app);
    }
    expect(pushes).toBe(0);
    expect(existsSync(join(target, RESTORED_FILE))).toBe(true);

    const copy = start(options, target);
    const { events, stop: stopListening } = await listen(copy.client, () => false);
    expect((await copy.client.activateHost()).restoredCopy).toBeNull();
    expect(existsSync(join(target, RESTORED_FILE))).toBe(false);
    await waitFor(async () => (await copy.client.scheduledRuns(due.id))[0]?.status === "complete");
    await Bun.sleep(100);
    const dueRuns = await copy.client.scheduledRuns(due.id);
    expect(dueRuns).toHaveLength(1);
    expect(dueRuns[0]).toMatchObject({ trigger: "schedule", status: "complete" });
    const missed = await copy.client.scheduledRuns(overdue.id);
    expect(missed).toHaveLength(1);
    expect(missed[0]).toMatchObject({ status: "missed", missedCount: 3 });
    expect(events.some((event: StreamEvent) => event.type === "host.changed")).toBe(true);
    stopListening.abort();
    await stop(copy.app);

    // Activation lasts. The next start is an ordinary host.
    const again = start(options, target);
    expect((await again.client.hostState()).restoredCopy).toBeNull();
  });

  test("a restore ends the sign-ins, invites, and notification devices that the backup holds", async () => {
    const home = tempHome();
    const { app, client, url } = start({}, home);
    await client.updateAccount({ username: "owner", newPassword: "owner-secret-password" });
    const { token } = await new SkishesClient(url).login({ username: "owner", password: "owner-secret-password", mode: "cli" });
    const owner = new SkishesClient(url, undefined, { token: token! });
    const sam = await owner.createPerson({ name: "Sam", username: "sam" });
    app.store.upsertPushSubscription({ id: "phone", personId: "default", endpoint: "https://fcm.googleapis.com/phone", p256dh: "k", auth: "a", label: null });
    await stop(app);
    const out = join(tempHome(), "copy.tar");
    createBackup({ home, out });

    const target = join(tempHome(), "copy");
    restoreBackup(out, target);
    const copy = start({}, target);
    await expect(new SkishesClient(copy.url, undefined, { token: token! }).listAgents()).rejects.toMatchObject({ status: 401 });
    await expect(new SkishesClient(copy.url).acceptInvite(sam.inviteToken!, { password: "sam-secret-password" })).rejects.toThrow();
    expect(copy.app.store.listPushSubscriptions("default")).toEqual([]);
    expect(await new SkishesClient(copy.url).login({ username: "owner", password: "owner-secret-password", mode: "cli" })).toHaveProperty("token");
  });

  test("the unpacked copy of the database is never in a folder that others can open", async () => {
    const { home } = await household();
    const folder = tempHome();
    chmodSync(folder, 0o755);
    const seen = new Set<string>();
    const query = Database.prototype.query;
    const spy = spyOn(Database.prototype, "query").mockImplementation(function (this: Database, sql: string) {
      const statement = query.call(this, sql);
      if (sql.startsWith("VACUUM INTO")) {
        const run = statement.run.bind(statement);
        statement.run = ((params: { target: string }) => {
          seen.add(((statSync(dirname(params.target)).mode & 0o777)).toString(8));
          return run(params);
        }) as typeof statement.run;
      }
      return statement as never;
    });
    try {
      createBackup({ home, out: join(folder, "copy.tar") });
    } finally {
      spy.mockRestore();
    }
    expect([...seen]).toEqual(["700"]);
    expect(readdirSync(folder)).toEqual(["copy.tar"]);
  });

  test("only the host owner can activate a restored copy", async () => {
    const { home } = await household();
    const out = join(tempHome(), "copy.tar");
    createBackup({ home, out });
    const target = join(tempHome(), "copy");
    restoreBackup(out, target);
    const copy = start({}, target);
    await copy.client.updateAccount({ username: "owner", newPassword: "owner-secret-password" });
    const signIn = async (username: string, password: string) => {
      const { token } = await new SkishesClient(copy.url).login({ username, password, mode: "cli" });
      return new SkishesClient(copy.url, undefined, { token: token! });
    };
    const owner = await signIn("owner", "owner-secret-password");
    const sam = await owner.createPerson({ name: "Sam", username: "sam" });
    await new SkishesClient(copy.url).acceptInvite(sam.inviteToken!, { password: "sam-secret-password" });
    const member = await signIn("sam", "sam-secret-password");
    expect((await member.hostState()).restoredCopy).not.toBeNull();
    await expect(member.activateHost()).rejects.toMatchObject({ status: 403 });
    expect(existsSync(join(target, RESTORED_FILE))).toBe(true);
    expect((await owner.activateHost()).restoredCopy).toBeNull();
  });
});

async function waitFor(check: () => Promise<boolean>, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await Bun.sleep(20);
  }
  throw new Error("Timed out.");
}

