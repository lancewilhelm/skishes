import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { generateKeyPairSync } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type BuildInfo, SkishesClient } from "@skishes/protocol";
import { createTestApp } from "./fixtures/test-app.ts";
import { resolvePaths } from "../src/config.ts";
import { FakeHarness } from "../src/harness/fake.ts";
import { SCHEMA_VERSION, Store } from "../src/store.ts";
import { rollback, UpdateError, Updater, type UpdaterOptions } from "../src/updater.ts";
import { TEST_SCRIPT_RUNNER } from "./fixtures/script-runner.ts";
import { buildSkishes, FakeReleaseServer, signingKey } from "./release-server.ts";

const A = "a".repeat(40);
const B = "b".repeat(40);
const C = "c".repeat(40);
const TARGET = "linux-x64";

const current: BuildInfo = { version: "0.2.0-dev.1+aaaaaaa", channel: "dev", commit: A, schemaVersion: SCHEMA_VERSION };

const root = mkdtempSync(join(tmpdir(), "skishes-updater-"));
let devBinary: string;
let stableBinary: string;
beforeAll(() => {
  devBinary = buildSkishes(join(root, "builds", "dev"), { channel: "dev", number: "2", commit: B });
  stableBinary = buildSkishes(join(root, "builds", "stable"), { channel: "stable", version: "0.1.5", commit: C });
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

const open: { store: Store; updater: Updater; server: FakeReleaseServer }[] = [];
afterEach(() => {
  for (const { store, updater, server } of open.splice(0)) {
    updater.stop();
    store.close();
    server.stop();
  }
});

/** A host on the dev channel, installed as a service at <dir>/bin/skishes, with a release server. */
function host(overrides: Partial<UpdaterOptions> = {}) {
  const dir = mkdtempSync(join(root, "host-"));
  const home = join(dir, "home");
  const bin = join(dir, "bin");
  mkdirSync(home, { recursive: true });
  mkdirSync(bin);
  const execPath = join(bin, "skishes");
  writeFileSync(execPath, "#!/bin/sh\necho old build\n", { mode: 0o755 });
  const store = new Store(join(home, "skishes.db"));
  const server = new FakeReleaseServer();
  const restarts: number[] = [];
  const updater = new Updater({
    store,
    home,
    build: current,
    publicKey: signingKey.publicKey,
    baseUrl: server.url,
    target: TARGET,
    execPath,
    service: "systemd",
    disabled: false,
    restart: () => restarts.push(Date.now()),
    ...overrides,
  });
  open.push({ store, updater, server });
  return { dir, home, bin, execPath, store, server, updater, restarts };
}

function devRelease(server: FakeReleaseServer, binary = devBinary) {
  server.publish({ channel: "dev", version: "0.2.0-dev.2+bbbbbbb", commit: B, target: TARGET, binary });
}

describe("checking for updates", () => {
  test("offers the dev channel's newer build and links to its release", async () => {
    const { server, updater } = host();
    devRelease(server);
    const status = await updater.check();
    expect(status.checking).toBe(false);
    expect(status.lastCheck?.error).toBeNull();
    expect(status.available).toMatchObject({
      version: "0.2.0-dev.2+bbbbbbb",
      channel: "dev",
      commit: B,
      releaseUrl: `${server.url}/tag/dev`,
      older: false,
    });
  });

  test("sends only the version and channel as its user agent, and nothing about the household", async () => {
    const { server, updater } = host();
    devRelease(server);
    await updater.check();
    expect(server.requests.length).toBeGreaterThan(0);
    for (const request of server.requests) {
      expect(request.method).toBe("GET");
      expect(request.userAgent).toBe("skishes/0.2.0-dev.1+aaaaaaa (dev)");
      expect(request.search).toBe("");
      expect(request.cookie).toBeNull();
    }
  });

  test("tells the owner's tabs when a check finishes or the settings change", async () => {
    let changes = 0;
    const { server, updater } = host({ onChange: () => changes++ });
    devRelease(server);
    await updater.check();
    expect(changes).toBe(1);
    updater.saveSettings({ autoCheck: false });
    expect(changes).toBe(2);
  });

  test("says the host is up to date when the channel's build is this build", async () => {
    const { server, updater } = host();
    server.publish({ channel: "dev", version: current.version, commit: A, target: TARGET, binary: devBinary });
    const status = await updater.check();
    expect(status.lastCheck?.error).toBeNull();
    expect(status.available).toBeNull();
  });

  test("rejects a manifest whose signature does not match the release key", async () => {
    const { server, updater } = host();
    devRelease(server);
    server.tamperManifest("dev", (manifest) => ({ ...manifest, commit: C }));
    const status = await updater.check();
    expect(status.available).toBeNull();
    expect(status.lastCheck?.error).toContain("signature");
  });

  test("rejects a manifest signed by another key", async () => {
    const other = generateKeyPairSync("ed25519").publicKey.export({ type: "spki", format: "pem" }).toString();
    const { server, updater } = host({ publicKey: other });
    devRelease(server);
    expect((await updater.check()).lastCheck?.error).toContain("signature");
  });

  test("the stable channel ignores dev builds", async () => {
    const { server, updater, store } = host({ build: { ...current, channel: "stable", version: "0.1.0", commit: C } });
    devRelease(server);
    server.publish({ channel: "stable", version: "0.1.0", commit: C, target: TARGET, binary: stableBinary });
    expect(store.getUpdateSettings("stable").channel).toBe("stable");
    const status = await updater.check();
    expect(status.settings.channel).toBe("stable");
    expect(status.available).toBeNull();
    expect(server.requests.length).toBeGreaterThan(0);
    expect(server.requests.filter((request) => request.path.includes("/dev/"))).toEqual([]);
  });

  test("switching from dev to stable offers the older stable build and marks it older", async () => {
    const { server, updater } = host();
    devRelease(server);
    server.publish({ channel: "stable", version: "0.1.5", commit: C, target: TARGET, binary: stableBinary });
    expect((await updater.check()).available?.version).toBe("0.2.0-dev.2+bbbbbbb");
    updater.saveSettings({ channel: "stable" });
    const status = await updater.check();
    expect(status.available).toMatchObject({ version: "0.1.5", channel: "stable", older: true });
  });

  test("asks the server whether the manifest changed, and keeps the answer when it did not", async () => {
    const { server, updater } = host();
    devRelease(server);
    await updater.check();
    const status = await updater.check();
    const manifests = server.requests.filter((request) => request.path === "/download/dev/manifest.json");
    expect(manifests).toHaveLength(2);
    expect(manifests[1]!.ifNoneMatch).toBe(manifests[0]!.etag);
    expect(manifests[1]!.status).toBe(304);
    expect(status.available?.version).toBe("0.2.0-dev.2+bbbbbbb");
  });

  test("does not fetch anything until the owner turns on checks or presses Check now", async () => {
    const { server, updater } = host({ firstCheckDelayMs: 5 });
    devRelease(server);
    updater.start();
    updater.status();
    updater.saveSettings({ channel: "stable" });
    updater.saveSettings({ channel: "dev" });
    await Bun.sleep(60);
    expect(server.requests).toHaveLength(0);

    updater.saveSettings({ autoCheck: true });
    await waitFor(() => server.requests.length > 0);
    await waitFor(() => updater.status().available !== null);
  });

  test("checks again sooner after a failure, then at the channel's interval", async () => {
    const { server, updater } = host({
      firstCheckDelayMs: 5,
      intervals: { stable: 10_000, dev: 10_000, retry: 40 },
    });
    server.failNext(1);
    devRelease(server);
    updater.start();
    updater.saveSettings({ autoCheck: true });
    await waitFor(() => updater.status().available !== null, 1_000);
    const manifests = server.requests.filter((request) => request.path.endsWith("manifest.json"));
    expect(manifests.map((request) => request.status)).toEqual([500, 200]);
  });

  test("SKISHES_DISABLE_UPDATES turns the updater off even when checks are on", async () => {
    const { server, updater, store } = host({ disabled: true, firstCheckDelayMs: 5 });
    devRelease(server);
    store.saveUpdateSettings({ channel: "dev", autoCheck: true, keepBackups: 5 });
    updater.start();
    await Bun.sleep(60);
    expect(server.requests).toHaveLength(0);
    expect(updater.status().disabled).toContain("SKISHES_DISABLE_UPDATES");
    expect(() => updater.check()).toThrow(UpdateError);
  });

  test("the status links the running build to its release, or to its commit on dev", () => {
    const dev = host();
    expect(dev.updater.status().buildUrl).toBe(`${dev.server.url.replace(/\/releases$/, "")}/commit/${A}`);
    const stable = host({ build: { ...current, channel: "stable", version: "0.1.0", commit: C } });
    expect(stable.updater.status().buildUrl).toBe(`${stable.server.url}/tag/v0.1.0`);
    const source = host({ build: { ...current, channel: "source", commit: null } });
    expect(source.updater.status().buildUrl).toBeNull();
  });

  test("a host that runs from source never checks", () => {
    const { updater } = host({ build: { ...current, channel: "source", commit: null } });
    expect(updater.status().disabled).toContain("source");
    expect(() => updater.check()).toThrow(UpdateError);
  });
});

describe("installing an update", () => {
  test("replaces the binary, keeps the old one as skishes.previous, backs up the database, and restarts", async () => {
    const { server, updater, execPath, bin, home, store, restarts } = host();
    devRelease(server);
    const old = readFileSync(execPath);
    // An install that stopped halfway leaves a staged file behind.
    writeFileSync(join(bin, ".skishes.new-dead"), "partial");

    const status = await updater.apply();
    expect(existsSync(join(bin, ".skishes.new-dead"))).toBe(false);
    expect(status.progress).toEqual({ phase: "restarting", version: "0.2.0-dev.2+bbbbbbb", error: null });
    expect(restarts).toHaveLength(1);

    expect(readFileSync(join(bin, "skishes.previous"))).toEqual(old);
    expect(readFileSync(execPath)).toEqual(readFileSync(devBinary));
    const reported = Bun.spawnSync([execPath, "version", "--json"]).stdout.toString();
    expect(JSON.parse(reported)).toMatchObject({ version: "0.2.0-dev.2+bbbbbbb", commit: B });

    const backup = new Database(join(home, "backups", "before-0.2.0-dev.2+bbbbbbb", "skishes.db"), { readonly: true });
    const people = store.db.query("SELECT id, username FROM people").all();
    expect(people.length).toBeGreaterThan(0);
    expect(backup.query("SELECT id, username FROM people").all()).toEqual(people);
    backup.close();
    expect(store.getLastAppliedUpdate()).toMatchObject({ from: current.version, to: "0.2.0-dev.2+bbbbbbb" });
  });

  test("two clicks at once install the update once", async () => {
    const { server, updater, restarts } = host();
    devRelease(server);
    const [first, second] = await Promise.all([updater.apply(), updater.apply()]);
    expect(first.progress?.phase).toBe("restarting");
    expect(second.progress?.phase).toBe("restarting");
    expect(restarts).toHaveLength(1);
    expect(server.requests.filter((request) => request.path.endsWith(`/skishes-${TARGET}`))).toHaveLength(1);
    expect((await updater.apply()).progress?.phase).toBe("restarting");
    expect(restarts).toHaveLength(1);
  });

  test("refuses a download whose checksum does not match the manifest", async () => {
    const { server, updater, execPath, bin, restarts } = host();
    devRelease(server);
    server.tamperAsset(`skishes-${TARGET}`, (bytes) => Buffer.concat([bytes, Buffer.from("extra")]));
    const before = readFileSync(execPath);
    const status = await updater.apply();
    expect(status.progress?.phase).toBe("failed");
    expect(status.progress?.error).toMatch(/size|checksum/);
    expect(readFileSync(execPath)).toEqual(before);
    expect(existsSync(join(bin, "skishes.previous"))).toBe(false);
    expect(restarts).toHaveLength(0);
  });

  test("refuses a build that reports another version than its manifest", async () => {
    const { server, updater, execPath, restarts } = host();
    server.publish({ channel: "dev", version: "0.2.0-dev.3+ccccccc", commit: C, target: TARGET, binary: devBinary });
    const before = readFileSync(execPath);
    const status = await updater.apply();
    expect(status.progress?.error).toContain("0.2.0-dev.2+bbbbbbb");
    expect(readFileSync(execPath)).toEqual(before);
    expect(restarts).toHaveLength(0);
  });

  test("refuses a build whose database schema is older than this database", async () => {
    const { server, updater, execPath, restarts } = host();
    server.publish({
      channel: "dev",
      version: "0.2.0-dev.2+bbbbbbb",
      commit: B,
      target: TARGET,
      binary: devBinary,
      schemaVersion: SCHEMA_VERSION - 1,
    });
    const before = readFileSync(execPath);
    const status = await updater.apply();
    expect(status.progress?.phase).toBe("failed");
    expect(status.progress?.error).toContain("schema");
    expect(server.requests.some((request) => request.path.endsWith(`/skishes-${TARGET}`))).toBe(false);
    expect(readFileSync(execPath)).toEqual(before);
    expect(restarts).toHaveLength(0);
  });

  test("installs an older build only when the owner confirms it", async () => {
    const { server, updater, execPath, restarts } = host();
    server.publish({ channel: "stable", version: "0.1.5", commit: C, target: TARGET, binary: stableBinary });
    updater.saveSettings({ channel: "stable" });
    const refused = await updater.apply();
    expect(refused.progress?.phase).toBe("failed");
    expect(refused.progress?.error).toContain("older");
    expect(restarts).toHaveLength(0);

    const confirmed = await updater.apply({ allowOlder: true });
    expect(confirmed.progress?.phase).toBe("restarting");
    expect(readFileSync(execPath)).toEqual(readFileSync(stableBinary));
  });

  test("refuses to install from source", () => {
    const { updater } = host({ build: { ...current, channel: "source", commit: null } });
    expect(() => updater.apply()).toThrow(UpdateError);
  });

  test("refuses to install outside a service, and says how to fix it", () => {
    const { updater } = host({ service: null });
    expect(updater.status().cannotInstall).toContain("skishes service install");
    expect(() => updater.apply()).toThrow(UpdateError);
  });

  test.skipIf(process.getuid?.() === 0)("refuses to install when the binary's folder is not writable", () => {
    const { updater, bin } = host();
    chmodSync(bin, 0o555);
    try {
      expect(updater.status().cannotInstall).toContain(bin);
      expect(() => updater.apply()).toThrow(UpdateError);
    } finally {
      chmodSync(bin, 0o755);
    }
  });
});

describe("rolling back", () => {
  test("swaps skishes.previous back and restarts the service", async () => {
    const { server, updater, execPath, bin, home } = host();
    server.publish({ channel: "stable", version: "0.1.5", commit: C, target: TARGET, binary: stableBinary });
    updater.saveSettings({ channel: "stable" });
    await updater.apply({ allowOlder: true });
    const restarted: string[] = [];
    // The previous build here is a shell script, so give it the answer that a real build gives.
    writeFileSync(join(bin, "skishes.previous"), `#!/bin/sh\necho '${JSON.stringify(current)}'\n`, { mode: 0o755 });

    const output = rollback({ execPath, home, restart: () => (restarted.push("yes"), "Restarted.") });
    expect(output).toContain(current.version);
    expect(restarted).toEqual(["yes"]);
    expect(Bun.spawnSync([execPath, "version", "--json"]).stdout.toString()).toContain(current.version);
    expect(readFileSync(join(bin, "skishes.previous"))).toEqual(readFileSync(stableBinary));
  });

  test("refuses when the database was migrated past the previous build, and names the backup", () => {
    const { execPath, bin, home, store } = host();
    store.db.run(`PRAGMA user_version = ${SCHEMA_VERSION + 1}`);
    writeFileSync(join(bin, "skishes.previous"), `#!/bin/sh\necho '${JSON.stringify(current)}'\n`, { mode: 0o755 });
    const backup = join(home, "backups", `before-${current.version}`);
    mkdirSync(backup, { recursive: true });
    const before = readFileSync(execPath);
    const restarted: string[] = [];
    expect(() =>
      rollback({ execPath, home, build: current, restart: () => (restarted.push("yes"), "") }),
    ).toThrow(backup);
    expect(readFileSync(execPath)).toEqual(before);
    expect(restarted).toHaveLength(0);
  });

  test("says when there is nothing to roll back to", () => {
    const { execPath, home } = host();
    expect(() => rollback({ execPath, home, restart: () => "" })).toThrow("skishes.previous");
  });
});

describe("deleting old backups after an update", () => {
  /** Writes backups/before-<version>/skishes.db, made `hoursAgo` hours ago. */
  function oldBackup(home: string, version: string, hoursAgo: number): void {
    const folder = join(home, "backups", `before-${version}`);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "skishes.db"), "old copy");
    const at = (Date.now() - hoursAgo * 3_600_000) / 1000;
    utimesSync(join(folder, "skishes.db"), at, at);
  }

  function seedOld(home: string, count: number): void {
    for (let n = 1; n <= count; n++) oldBackup(home, n === 1 ? "0.1.0-dev.1" : `0.1.0-dev.${n}+${String(n).padStart(7, "0")}`, 1_000 - n);
  }

  const newBuild: BuildInfo = { version: "0.2.0-dev.2+bbbbbbb", channel: "dev", commit: B, schemaVersion: SCHEMA_VERSION };

  test("the new build keeps the newest 5 once it has run, and the update's own backup is one of them", async () => {
    const { server, updater, home, store, execPath } = host();
    seedOld(home, 10);
    devRelease(server);
    await updater.apply();
    // The old build never prunes: the update that it recorded installed another version.
    expect(await updater.pruneAfterUpdate()).toBeNull();
    expect(readdirSync(join(home, "backups"))).toHaveLength(11);

    // The service manager starts the new build on the same data folder.
    const logs: string[] = [];
    const started = new Updater({
      store,
      home,
      build: newBuild,
      publicKey: signingKey.publicKey,
      baseUrl: server.url,
      target: TARGET,
      execPath,
      service: "systemd",
      disabled: false,
      restart: () => {},
      pruneDelayMs: 40,
      log: (level, message) => logs.push(`${level}: ${message}`),
    });
    open.push({ store, updater: started, server: new FakeReleaseServer() });
    started.start();
    await Bun.sleep(10);
    expect(readdirSync(join(home, "backups"))).toHaveLength(11);
    await waitFor(() => readdirSync(join(home, "backups")).length === 5);
    expect(readdirSync(join(home, "backups")).sort()).toEqual(
      [
        "before-0.2.0-dev.2+bbbbbbb",
        "before-0.1.0-dev.10+0000010",
        "before-0.1.0-dev.9+0000009",
        "before-0.1.0-dev.8+0000008",
        "before-0.1.0-dev.7+0000007",
      ].sort(),
    );
    await waitFor(() => logs.length > 0);
    expect(logs).toEqual(["info: Skishes deleted 6 old update backups and kept the newest 5."]);

    // It prunes once per update, not at every start.
    seedOld(home, 3);
    expect(await started.pruneAfterUpdate()).toBeNull();
    expect(readdirSync(join(home, "backups"))).toHaveLength(8);
  });

  test("keeps the backup of the update that just happened even when its time is older than the rest", async () => {
    const { home, store } = host();
    seedOld(home, 8);
    oldBackup(home, newBuild.version, 5_000);
    store.recordAppliedUpdate(store.getUpdateSettings("dev"), current.version, newBuild.version);
    const { updater } = host({ store, home, build: newBuild });
    const result = await updater.pruneAfterUpdate();
    expect(result?.removed).toHaveLength(3);
    expect(readdirSync(join(home, "backups"))).toContain(`before-${newBuild.version}`);
    expect(result?.backups.count).toBe(6);
  });

  test("keeps every backup when the owner chose to keep all, and follows a saved number otherwise", async () => {
    const { home, store, updater } = host({ build: newBuild });
    seedOld(home, 12);
    store.recordAppliedUpdate(store.getUpdateSettings("dev"), current.version, newBuild.version);
    updater.saveSettings({ keepBackups: 0 });
    expect(await updater.pruneAfterUpdate()).toBeNull();
    expect(readdirSync(join(home, "backups"))).toHaveLength(12);

    store.recordAppliedUpdate(store.getUpdateSettings("dev"), current.version, newBuild.version, Date.now() + 1);
    updater.saveSettings({ keepBackups: 3 });
    expect((await updater.pruneAfterUpdate())?.removed).toHaveLength(9);
    expect(readdirSync(join(home, "backups"))).toHaveLength(3);
  });

  test("a host that did not just install an update leaves its backups alone", async () => {
    const { home, updater } = host();
    seedOld(home, 9);
    expect(await updater.pruneAfterUpdate()).toBeNull();
    expect(readdirSync(join(home, "backups"))).toHaveLength(9);
  });

  test("the owner can delete old backups by hand, and the running build's backup stays", async () => {
    const { home, updater } = host();
    seedOld(home, 7);
    oldBackup(home, current.version, 5_000);
    expect(await updater.backups()).toMatchObject({ count: 8, bytes: 64 });
    const result = await updater.pruneBackups(2);
    expect(result.removed).toHaveLength(5);
    expect(result.backups).toMatchObject({ count: 3, bytes: 24 });
    expect(readdirSync(join(home, "backups"))).toContain(`before-${current.version}`);
    expect(() => updater.pruneBackups(0)).toThrow(UpdateError);
  });
});

describe("the Updates API", () => {
  test("only the host owner can see and change updates, and nothing is fetched until a check", async () => {
    const server = new FakeReleaseServer();
    devRelease(server);
    const home = mkdtempSync(join(root, "app-"));
    const app = createTestApp({
      paths: resolvePaths({ SKISHES_HOME: home }),
      hostname: "127.0.0.1",
      port: 0,
      harnesses: [new FakeHarness({ id: "codex" })],
      scriptRunner: TEST_SCRIPT_RUNNER,
      updates: {
        build: current,
        publicKey: signingKey.publicKey,
        baseUrl: server.url,
        target: TARGET,
        service: "systemd",
        execPath: join(home, "skishes"),
        restart: () => {},
        firstCheckDelayMs: 5,
      },
    });
    try {
      const url = app.url.href.replace(/\/$/, "");
      const local = new SkishesClient(url);
      const first = await local.getUpdates();
      expect(first).toMatchObject({ build: current, settings: { channel: "dev", autoCheck: false }, available: null });
      await local.updateUpdateSettings({ channel: "stable" });
      await local.updateUpdateSettings({ channel: "dev" });
      await Bun.sleep(50);
      expect(server.requests).toHaveLength(0);

      expect((await local.checkForUpdates()).available?.version).toBe("0.2.0-dev.2+bbbbbbb");
      await expect(local.updateUpdateSettings({ channel: "nightly" as "dev" })).rejects.toMatchObject({ status: 400 });

      expect(first.settings.keepBackups).toBe(5);
      for (let n = 1; n <= 7; n++) {
        mkdirSync(join(home, "backups", `before-0.1.${n}`), { recursive: true });
        writeFileSync(join(home, "backups", `before-0.1.${n}`, "skishes.db"), "copy");
      }
      expect(await local.getUpdateBackups()).toMatchObject({ count: 7, bytes: 28 });
      expect((await local.updateUpdateSettings({ keepBackups: 0 })).settings.keepBackups).toBe(0);
      await expect(local.updateUpdateSettings({ keepBackups: -1 })).rejects.toMatchObject({ status: 400 });
      await expect(local.updateUpdateSettings({ keepBackups: 2.5 })).rejects.toMatchObject({ status: 400 });
      // With "keep all" saved, the button needs a number.
      await expect(local.pruneUpdateBackups()).rejects.toMatchObject({ status: 400 });
      await expect(local.pruneUpdateBackups({ keep: 0 })).rejects.toMatchObject({ status: 400 });
      await local.updateUpdateSettings({ keepBackups: 3 });
      const pruned = await local.pruneUpdateBackups();
      expect(pruned).toMatchObject({ failed: [], freedBytes: 16, backups: { count: 3, bytes: 12 } });
      expect(pruned.removed).toHaveLength(4);

      await local.updateAccount({ newPassword: "owner-password" });
      local.setToken((await local.login({ username: "owner", password: "owner-password", mode: "cli" })).token!);
      await local.createPerson({ name: "Member", username: "member", password: "member-password" });
      const member = new SkishesClient(url);
      const { token } = await member.login({ username: "member", password: "member-password", mode: "cli" });
      member.setToken(token!);
      await expect(member.getUpdates()).rejects.toMatchObject({ status: 403 });
      await expect(member.checkForUpdates()).rejects.toMatchObject({ status: 403 });
      await expect(member.applyUpdate()).rejects.toMatchObject({ status: 403 });
      await expect(member.getUpdateBackups()).rejects.toMatchObject({ status: 403 });
      await expect(member.pruneUpdateBackups({ keep: 1 })).rejects.toMatchObject({ status: 403 });
    } finally {
      await app.stop();
      server.stop();
    }
  });
});

async function waitFor(condition: () => boolean, timeoutMs = 2_000): Promise<void> {
  const end = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > end) throw new Error("timed out");
    await Bun.sleep(5);
  }
}
