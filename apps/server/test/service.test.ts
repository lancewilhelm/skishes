import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CliError } from "../src/cli/commands.ts";
import {
  installService,
  serviceOptions,
  serviceState,
  serviceStatus,
  uninstallService,
  type ServiceOptions,
} from "../src/service.ts";

/** A stand-in for launchd that tracks which agents are loaded and records each call. */
function fakeLaunchd() {
  const loaded = new Map<string, { plist: string; pid: number }>();
  const calls: string[][] = [];
  let nextPid = 100;
  const launchctl = (args: string[]) => {
    calls.push(args);
    const [verb, arg] = args;
    if (verb === "print") {
      const service = loaded.get(arg!);
      return service
        ? { code: 0, stdout: `${arg} = {\n\tstate = running\n\tpid = ${service.pid}\n}\n`, stderr: "" }
        : { code: 113, stdout: "", stderr: `Could not find service "${arg}"` };
    }
    if (verb === "bootout") {
      return loaded.delete(arg!) ? { code: 0, stdout: "", stderr: "" } : { code: 3, stdout: "", stderr: "No such process" };
    }
    if (verb === "bootstrap") {
      const plist = readFileSync(args[2]!, "utf8");
      const label = /<key>Label<\/key>\s*<string>([^<]+)<\/string>/.exec(plist)![1];
      const target = `${arg}/${label}`;
      if (loaded.has(target)) return { code: 5, stdout: "", stderr: "Bootstrap failed: 5: Input/output error" };
      loaded.set(target, { plist, pid: nextPid++ });
      return { code: 0, stdout: "", stderr: "" };
    }
    return { code: 1, stdout: "", stderr: `unexpected ${verb}` };
  };
  return { loaded, calls, launchctl };
}

function setup(overrides: Partial<ServiceOptions> = {}) {
  const root = mkdtempSync(join(tmpdir(), "staf-service-"));
  const launchd = fakeLaunchd();
  const options: ServiceOptions = {
    platform: "darwin",
    uid: 501,
    label: "test.staf.host",
    launchAgentsDir: join(root, "LaunchAgents"),
    program: ["/opt/staf/dist/staf"],
    env: {
      STAF_HOME: join(root, "home"),
      STAF_PORT: "4999",
      STAF_HOST: "127.0.0.1",
      PATH: "/Users/me/.local/bin:relative/bin:/usr/bin",
      SECRET_TOKEN: "do-not-copy",
    },
    launchctl: launchd.launchctl,
    ...overrides,
  };
  const plist = join(options.launchAgentsDir, `${options.label}.plist`);
  return { root, launchd, options, plist };
}

/** Reads a plist the way launchd does, through plutil. */
function readPlist(path: string): Record<string, unknown> {
  const proc = Bun.spawnSync(["plutil", "-convert", "json", "-o", "-", path]);
  expect(proc.exitCode).toBe(0);
  return JSON.parse(proc.stdout.toString());
}

describe("staf service", () => {
  test.skipIf(process.platform !== "darwin")("writes a launchd agent that runs staf serve and restarts it", () => {
    const { root, options, plist } = setup();
    installService(options);
    const log = join(root, "home", "logs", "staf.log");
    expect(readPlist(plist)).toEqual({
      Label: "test.staf.host",
      ProgramArguments: ["/opt/staf/dist/staf", "serve"],
      EnvironmentVariables: {
        STAF_HOME: join(root, "home"),
        STAF_PORT: "4999",
        STAF_HOST: "127.0.0.1",
        PATH: "/Users/me/.local/bin:/usr/bin:/opt/staf/dist:/opt/homebrew/bin:/usr/local/bin:/bin:/usr/sbin:/sbin",
      },
      WorkingDirectory: join(root, "home"),
      RunAtLoad: true,
      KeepAlive: true,
      StandardOutPath: log,
      StandardErrorPath: log,
    });
    expect(existsSync(join(root, "home", "logs"))).toBe(true);
  });

  test.skipIf(process.platform !== "darwin")("escapes paths and makes a relative STAF_HOME absolute", () => {
    const { options, plist } = setup({ program: ["/Apps/R&D <x>/bun", "/src/main.ts"] });
    options.env = { ...options.env, STAF_HOME: "relative-home" };
    installService(options);
    const written = readPlist(plist);
    expect(written.ProgramArguments).toEqual(["/Apps/R&D <x>/bun", "/src/main.ts", "serve"]);
    expect((written.EnvironmentVariables as Record<string, string>).STAF_HOME).toBe(join(process.cwd(), "relative-home"));
  });

  test("loads the agent into the person's GUI domain", () => {
    const { launchd, options, plist } = setup();
    installService(options);
    expect(launchd.calls).toContainEqual(["bootstrap", "gui/501", plist]);
    expect(serviceState(options)).toEqual({ installed: true, loaded: true, pid: 100 });
    expect(serviceStatus(options)).toContain("Running: yes, PID 100");
  });

  test("installing again replaces the file and reloads the agent", () => {
    const { launchd, options, plist } = setup();
    installService(options);
    options.env = { ...options.env, STAF_PORT: "5000" };
    installService(options);
    expect(launchd.loaded.size).toBe(1);
    const reloaded = launchd.loaded.get("gui/501/test.staf.host")!;
    expect(reloaded.pid).toBe(101);
    expect(reloaded.plist).toContain("<string>5000</string>");
    expect(readFileSync(plist, "utf8")).toBe(reloaded.plist);
    expect(readdirSync(options.launchAgentsDir)).toEqual(["test.staf.host.plist"]);
  });

  test("uninstall unloads the agent and deletes its file", () => {
    const { launchd, options, plist } = setup();
    installService(options);
    expect(uninstallService(options)).toContain("Removed");
    expect(launchd.loaded.size).toBe(0);
    expect(existsSync(plist)).toBe(false);
    expect(serviceStatus(options)).toContain("is not installed");
    expect(uninstallService(options)).toContain("is not installed");
  });

  test("status reports a file that launchd has not loaded", () => {
    const { options, plist } = setup();
    installService(options);
    options.launchctl(["bootout", "gui/501/test.staf.host"]);
    expect(existsSync(plist)).toBe(true);
    expect(serviceStatus(options)).toContain("Running: no (not loaded into launchd)");
  });

  test("refuses to run on systems other than macOS", () => {
    const { launchd, options, plist } = setup({ platform: "linux" });
    for (const command of [installService, uninstallService, serviceStatus]) {
      expect(() => command(options)).toThrow(CliError);
    }
    expect(launchd.calls).toEqual([]);
    expect(existsSync(plist)).toBe(false);
  });

  test("reports a launchctl failure", () => {
    const { options } = setup({
      launchctl: () => ({ code: 5, stdout: "", stderr: "Bootstrap failed: 5: Input/output error" }),
    });
    expect(() => installService(options)).toThrow("Bootstrap failed");
  });

  test("reads its label, folder, and launchctl from the environment", () => {
    const root = mkdtempSync(join(tmpdir(), "staf-service-env-"));
    const fake = join(root, "launchctl");
    writeFileSync(fake, `#!/bin/sh\necho "$@" >> ${join(root, "calls")}\nexit 113\n`, { mode: 0o755 });
    const options = serviceOptions({
      STAF_SERVICE_LABEL: "env.staf.host",
      STAF_LAUNCH_AGENTS_DIR: join(root, "agents"),
      STAF_LAUNCHCTL: fake,
    });
    expect(options.label).toBe("env.staf.host");
    expect(options.launchAgentsDir).toBe(join(root, "agents"));
    expect(options.launchctl(["print", "gui/1/env.staf.host"]).code).toBe(113);
    expect(readFileSync(join(root, "calls"), "utf8")).toBe("print gui/1/env.staf.host\n");
    expect(options.program).toEqual([process.execPath, join(import.meta.dir, "..", "src", "main.ts")]);
  });
});
