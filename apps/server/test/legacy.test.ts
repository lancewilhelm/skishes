// Skishes was called Staf until 2026-12-10. These tests cover the old names that it still reads.
import { describe, expect, test } from "bun:test";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isMarker, isQuietAgentReply, NO_SCHEDULED_REPORT, splitAgentNote } from "../src/chat.ts";
import {
  adoptLegacyEnv,
  defaultHome,
  migrateLegacyData,
  renameLegacyBinary,
  requestHeader,
  withLegacyScriptEnv,
} from "../src/legacy.ts";
import { installService, serviceOptions, serviceState, type ServiceOptions } from "../src/service.ts";

const temp = () => mkdtempSync(join(tmpdir(), "skishes-legacy-"));

describe("old settings", () => {
  test("STAF_* settings apply under their new names, and new names win", () => {
    const env: Record<string, string | undefined> = { STAF_PORT: "5000", STAF_HOME: "/old", SKISHES_HOME: "/new" };
    adoptLegacyEnv(env, "darwin");
    expect(env.SKISHES_PORT).toBe("5000");
    expect(env.SKISHES_HOME).toBe("/new");
    expect(env.SKISHES_SERVICE_LABEL).toBeUndefined();
  });

  test("a service that Staf installed keeps its label", () => {
    const mac: Record<string, string | undefined> = { STAF_SERVICE: "launchd" };
    adoptLegacyEnv(mac, "darwin");
    expect(mac).toMatchObject({ SKISHES_SERVICE: "launchd", SKISHES_SERVICE_LABEL: "dev.staf.host" });
    const linux: Record<string, string | undefined> = { STAF_SERVICE: "systemd" };
    adoptLegacyEnv(linux, "linux");
    expect(linux.SKISHES_SERVICE_LABEL).toBe("staf");
    expect(serviceOptions({ SKISHES_SERVICE_LABEL: "staf" }, "linux").legacyLabel).toBeNull();
  });

  test("scripts get the old names beside the new ones", () => {
    expect(withLegacyScriptEnv({ HOME: "/w", SKISHES_RUN_TOKEN: "t", SKISHES_URL: "u" })).toEqual({
      HOME: "/w", SKISHES_RUN_TOKEN: "t", SKISHES_URL: "u", STAF_RUN_TOKEN: "t", STAF_URL: "u",
    });
  });

  test("requests can still use the x-staf- headers", () => {
    expect(requestHeader(new Headers({ "x-staf-client": "1" }), "x-skishes-client")).toBe("1");
    expect(requestHeader(new Headers({ "x-skishes-session": "a", "x-staf-session": "b" }), "x-skishes-session")).toBe("a");
    expect(requestHeader(new Headers(), "x-skishes-client")).toBeNull();
  });
});

describe("the data folder", () => {
  test("~/.staf moves to ~/.skishes with a link left behind, and staf.db becomes skishes.db", () => {
    const home = temp();
    const legacy = join(home, ".staf");
    mkdirSync(join(legacy, "people"), { recursive: true });
    for (const name of ["staf.db", "staf.db-wal", "staf.db-shm"]) writeFileSync(join(legacy, name), name);
    expect(defaultHome(home)).toBe(legacy);

    const moved = migrateLegacyData({}, home);
    const folder = join(home, ".skishes");
    expect(moved).toHaveLength(2);
    expect(lstatSync(legacy).isSymbolicLink()).toBe(true);
    expect(readlinkSync(legacy)).toBe(folder);
    expect(readFileSync(join(folder, "skishes.db"), "utf8")).toBe("staf.db");
    expect(readFileSync(join(folder, "skishes.db-wal"), "utf8")).toBe("staf.db-wal");
    expect(readlinkSync(join(folder, "staf.db"))).toBe("skishes.db");
    expect(existsSync(join(folder, "people"))).toBe(true);
    expect(defaultHome(home)).toBe(folder);
    // A second start changes nothing.
    expect(migrateLegacyData({}, home)).toEqual([]);
  });

  test("a build from before the rename opens the same database through the link", () => {
    const { Database } = require("bun:sqlite") as typeof import("bun:sqlite");
    const folder = temp();
    const old = new Database(join(folder, "staf.db"));
    old.run("PRAGMA journal_mode = WAL");
    old.run("CREATE TABLE t (v TEXT)");
    old.close();
    migrateLegacyData({ SKISHES_HOME: folder });
    const before = new Database(join(folder, "staf.db"));
    before.run("INSERT INTO t VALUES ('from the old build')");
    before.close();
    const now = new Database(join(folder, "skishes.db"));
    expect(now.query("SELECT v FROM t").all()).toEqual([{ v: "from the old build" }]);
    now.close();
    expect(existsSync(join(folder, "staf.db-wal"))).toBe(false);
  });

  test("a data folder that is set stays where it is, but its database is renamed", () => {
    const home = temp();
    const custom = join(home, "data");
    mkdirSync(custom);
    writeFileSync(join(custom, "staf.db"), "x");
    mkdirSync(join(home, ".staf"));
    expect(migrateLegacyData({ SKISHES_HOME: custom }, home)).toHaveLength(1);
    expect(existsSync(join(custom, "skishes.db"))).toBe(true);
    expect(lstatSync(join(home, ".staf")).isDirectory()).toBe(true);
  });

  test("a new host uses ~/.skishes", () => {
    const home = temp();
    expect(defaultHome(home)).toBe(join(home, ".skishes"));
    expect(migrateLegacyData({}, home)).toEqual([]);
  });
});

describe("the binary and the service", () => {
  test("a binary named staf becomes skishes, and staf links to it", () => {
    const dir = temp();
    writeFileSync(join(dir, "staf"), "binary");
    writeFileSync(join(dir, "staf.previous"), "previous build");
    const result = renameLegacyBinary(join(dir, "staf"));
    expect(result.path).toBe(join(dir, "skishes"));
    expect(readlinkSync(join(dir, "staf"))).toBe("skishes");
    expect(readFileSync(join(dir, "staf"), "utf8")).toBe("binary");
    // `skishes update rollback` looks for the previous build under the binary's new name.
    expect(readFileSync(join(dir, "skishes.previous"), "utf8")).toBe("previous build");
    expect(existsSync(join(dir, "staf.previous"))).toBe(false);
    expect(renameLegacyBinary(join(dir, "skishes"))).toEqual({ path: join(dir, "skishes"), note: null });
  });

  test("installing replaces Staf's service and keeps its settings", () => {
    const root = temp();
    const serviceDir = join(root, "LaunchAgents");
    mkdirSync(serviceDir);
    const loaded = new Set<string>();
    const launchctl = (args: string[]) => {
      const [verb, arg] = args;
      if (verb === "print") return loaded.has(arg!) ? { code: 0, stdout: "pid = 7", stderr: "" } : { code: 113, stdout: "", stderr: "" };
      if (verb === "bootout") return { code: loaded.delete(arg!) ? 0 : 3, stdout: "", stderr: "" };
      if (verb === "bootstrap") {
        const label = /<key>Label<\/key>\s*<string>([^<]+)<\/string>/.exec(readFileSync(args[2]!, "utf8"))![1];
        loaded.add(`${arg}/${label}`);
        return { code: 0, stdout: "", stderr: "" };
      }
      return { code: 1, stdout: "", stderr: "" };
    };
    const options: ServiceOptions = {
      platform: "darwin", uid: 501, user: "me", label: "dev.skishes.host", legacyLabel: "dev.staf.host",
      serviceDir, program: ["/opt/skishes"], env: { PATH: "/usr/bin", SKISHES_HOME: join(root, "home") },
      launchctl, systemctl: () => ({ code: 1, stdout: "", stderr: "" }), loginctl: () => ({ code: 1, stdout: "", stderr: "" }),
    };
    // A service that Staf installed, with a port that the new one must keep.
    installService({ ...options, label: "dev.staf.host", legacyLabel: null, env: { ...options.env, SKISHES_PORT: "4999" } });
    const oldFile = join(serviceDir, "dev.staf.host.plist");
    writeFileSync(oldFile, readFileSync(oldFile, "utf8").replaceAll("SKISHES_", "STAF_"));
    expect(serviceState(options).installed).toBe(true);

    const output = installService(options);
    expect(output).toContain('Removed the Staf service "dev.staf.host"');
    expect(existsSync(oldFile)).toBe(false);
    expect(loaded.has("gui/501/dev.staf.host")).toBe(false);
    expect(loaded.has("gui/501/dev.skishes.host")).toBe(true);
    const plist = () => readFileSync(join(serviceDir, "dev.skishes.host.plist"), "utf8");
    expect(plist()).toContain("<key>SKISHES_PORT</key>");
    // A Staf build that rollback puts back reads the old names.
    expect(plist()).toContain("<key>STAF_PORT</key>");
    expect(plist()).toContain("<key>STAF_SERVICE</key>");
    installService(options);
    expect(plist()).toContain("<key>STAF_SERVICE</key>");
  });
});

describe("old markers in answers", () => {
  test("Skishes reads the markers by their old names", () => {
    expect(isMarker("STAF_NO_REPORT", NO_SCHEDULED_REPORT)).toBe(true);
    expect(isMarker("SKISHES_NO_REPORT", NO_SCHEDULED_REPORT)).toBe(true);
    expect(isQuietAgentReply("`STAF_NO_REPLY`")).toBe(true);
    expect(splitAgentNote("Sent.\n\nSTAF_NOTE_TO_AGENT\nDone.")).toEqual({ message: "Sent.", note: "Done." });
  });
});
