import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CliError } from "../src/cli/commands.ts";
import {
  installedServiceEnvironment,
  installService,
  restartService,
  service,
  serviceOptions,
  serviceState,
  serviceStatus,
  startService,
  stopService,
  uninstallService,
  type ServiceOptions,
} from "../src/service.ts";
import { Store } from "../src/store.ts";

const unexpected = (args: string[]) => {
  throw new Error(`unexpected call: ${args.join(" ")}`);
};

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
    if (verb === "kickstart" && arg === "-k") {
      const service = loaded.get(args[2]!);
      if (!service) return { code: 113, stdout: "", stderr: "Could not find service" };
      service.pid = nextPid++;
      return { code: 0, stdout: "", stderr: "" };
    }
    return { code: 1, stdout: "", stderr: `unexpected ${verb}` };
  };
  return { loaded, calls, launchctl };
}

function setup(overrides: Partial<ServiceOptions> = {}) {
  const root = mkdtempSync(join(tmpdir(), "skishes-service-"));
  const launchd = fakeLaunchd();
  const options: ServiceOptions = {
    platform: "darwin",
    uid: 501,
    label: "test.skishes.host",
    user: "me",
    serviceDir: join(root, "LaunchAgents"),
    program: ["/opt/skishes/dist/skishes"],
    env: {
      SKISHES_HOME: join(root, "home"),
      SKISHES_PORT: "4999",
      SKISHES_HOST: "127.0.0.1",
      PATH: "/Users/me/.local/bin:relative/bin:/usr/bin",
      SECRET_TOKEN: "do-not-copy",
    },
    launchctl: launchd.launchctl,
    systemctl: unexpected,
    loginctl: unexpected,
    ...overrides,
  };
  const plist = join(options.serviceDir, `${options.label}.plist`);
  return { root, launchd, options, plist };
}

/** Reads a plist the way launchd does, through plutil. */
function readPlist(path: string): Record<string, unknown> {
  const proc = Bun.spawnSync(["plutil", "-convert", "json", "-o", "-", path]);
  expect(proc.exitCode).toBe(0);
  return JSON.parse(proc.stdout.toString());
}

describe("skishes service", () => {
  test.skipIf(process.platform !== "darwin")("writes a launchd agent that runs skishes serve and restarts it", () => {
    const { root, options, plist } = setup();
    installService(options);
    const log = join(root, "home", "logs", "skishes.log");
    expect(readPlist(plist)).toEqual({
      Label: "test.skishes.host",
      ProgramArguments: ["/opt/skishes/dist/skishes", "serve"],
      EnvironmentVariables: {
        SKISHES_HOME: join(root, "home"),
        SKISHES_PORT: "4999",
        SKISHES_HOST: "127.0.0.1",
        SKISHES_SERVICE: "launchd",
        PATH: "/Users/me/.local/bin:/usr/bin:/opt/skishes/dist:/opt/homebrew/bin:/usr/local/bin:/bin:/usr/sbin:/sbin",
      },
      WorkingDirectory: join(root, "home"),
      RunAtLoad: true,
      KeepAlive: true,
      StandardOutPath: log,
      StandardErrorPath: log,
    });
    expect(existsSync(join(root, "home", "logs"))).toBe(true);
  });

  test.skipIf(process.platform !== "darwin")("escapes paths and makes a relative SKISHES_HOME absolute", () => {
    const { options, plist } = setup({ program: ["/Apps/R&D <x>/bun", "/src/main.ts"] });
    options.env = { ...options.env, SKISHES_HOME: "relative-home" };
    installService(options);
    const written = readPlist(plist);
    expect(written.ProgramArguments).toEqual(["/Apps/R&D <x>/bun", "/src/main.ts", "serve"]);
    expect((written.EnvironmentVariables as Record<string, string>).SKISHES_HOME).toBe(join(process.cwd(), "relative-home"));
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
    options.env = { ...options.env, SKISHES_PORT: "5000" };
    installService(options);
    expect(launchd.loaded.size).toBe(1);
    const reloaded = launchd.loaded.get("gui/501/test.skishes.host")!;
    expect(reloaded.pid).toBe(101);
    expect(reloaded.plist).toContain("<string>5000</string>");
    expect(readFileSync(plist, "utf8")).toBe(reloaded.plist);
    expect(readdirSync(options.serviceDir)).toEqual(["test.skishes.host.plist"]);
  });

  test("restarts a running agent so that it runs the binary on disk again", () => {
    const { options } = setup();
    installService(options);
    expect(restartService(options)).toContain("Restarted");
    expect(serviceState(options).pid).toBe(101);
  });

  test("stop unloads the agent and keeps its file, and start loads it again", () => {
    const { launchd, options, plist } = setup();
    expect(() => stopService(options)).toThrow("is not installed");
    installService(options);
    expect(stopService(options)).toContain("Stopped");
    expect(launchd.loaded.size).toBe(0);
    expect(existsSync(plist)).toBe(true);
    expect(stopService(options)).toContain("already stopped");
    expect(startService(options)).toContain("Started");
    expect(serviceState(options)).toMatchObject({ installed: true, loaded: true });
    expect(startService(options)).toContain("already running");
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
    options.launchctl(["bootout", "gui/501/test.skishes.host"]);
    expect(existsSync(plist)).toBe(true);
    expect(serviceStatus(options)).toContain("Running: no (not loaded into launchd)");
  });

  test("refuses to run on systems without launchd or systemd", () => {
    const { launchd, options, plist } = setup({ platform: "freebsd" });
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
    const root = mkdtempSync(join(tmpdir(), "skishes-service-env-"));
    const fake = join(root, "launchctl");
    writeFileSync(fake, `#!/bin/sh\necho "$@" >> ${join(root, "calls")}\nexit 113\n`, { mode: 0o755 });
    const options = serviceOptions(
      {
        SKISHES_SERVICE_LABEL: "env.skishes.host",
        SKISHES_LAUNCH_AGENTS_DIR: join(root, "agents"),
        SKISHES_LAUNCHCTL: fake,
      },
      "darwin",
    );
    expect(options.label).toBe("env.skishes.host");
    expect(options.serviceDir).toBe(join(root, "agents"));
    expect(options.launchctl(["print", "gui/1/env.skishes.host"]).code).toBe(113);
    expect(readFileSync(join(root, "calls"), "utf8")).toBe("print gui/1/env.skishes.host\n");
    expect(options.program).toEqual([process.execPath, join(import.meta.dir, "..", "src", "main.ts")]);
  });
});

/** A stand-in for a systemd user manager that reads unit files on daemon-reload, like systemd. */
function fakeSystemd(dir: string) {
  const calls: string[][] = [];
  let known = new Map<string, string>();
  const enabled = new Set<string>();
  const active = new Map<string, { pid: number; unit: string }>();
  let nextPid = 200;
  const ok = (stdout = "") => ({ code: 0, stdout, stderr: "" });
  const systemctl = (args: string[]) => {
    calls.push(args);
    if (args[0] !== "--user") return { code: 1, stdout: "", stderr: "expected --user" };
    const [verb, ...rest] = args.slice(1);
    const unit = rest.find((arg) => arg.endsWith(".service"))!;
    switch (verb) {
      case "daemon-reload":
        known = new Map(
          (existsSync(dir) ? readdirSync(dir) : [])
            .filter((name) => name.endsWith(".service"))
            .map((name) => [name, readFileSync(join(dir, name), "utf8")]),
        );
        return ok();
      case "enable":
        if (!known.has(unit)) return { code: 1, stdout: "", stderr: `Unit file ${unit} does not exist.` };
        enabled.add(unit);
        return ok();
      case "restart":
        if (!known.has(unit)) return { code: 5, stdout: "", stderr: `Unit ${unit} not found.` };
        active.set(unit, { pid: nextPid++, unit: known.get(unit)! });
        return ok();
      case "start":
        if (!known.has(unit)) return { code: 5, stdout: "", stderr: `Unit ${unit} not found.` };
        if (!active.has(unit)) active.set(unit, { pid: nextPid++, unit: known.get(unit)! });
        return ok();
      case "stop":
        active.delete(unit);
        return ok();
      case "disable":
        enabled.delete(unit);
        if (rest.includes("--now")) active.delete(unit);
        return ok();
      case "show": {
        const running = active.get(unit);
        return ok(`ActiveState=${running ? "active" : "inactive"}\nMainPID=${running?.pid ?? 0}\n`);
      }
    }
    return { code: 1, stdout: "", stderr: `unexpected ${verb}` };
  };
  return { calls, enabled, active, systemctl };
}

function setupLinux(linger = "yes", overrides: Partial<ServiceOptions> = {}) {
  const root = mkdtempSync(join(tmpdir(), "skishes-systemd-"));
  const serviceDir = join(root, "systemd", "user");
  const systemd = fakeSystemd(serviceDir);
  const lingerCalls: string[][] = [];
  const options: ServiceOptions = {
    platform: "linux",
    uid: 1000,
    user: "lance",
    label: "skishes",
    serviceDir,
    program: ["/home/lance/.local/bin/skishes"],
    env: {
      SKISHES_HOME: join(root, "home"),
      SKISHES_PORT: "4999",
      SKISHES_PUBLIC_URL: "https://deepspace.example.ts.net:8443",
      PATH: "/home/lance/.local/share/mise/shims:relative/bin:/usr/bin",
      SECRET_TOKEN: "do-not-copy",
    },
    launchctl: unexpected,
    systemctl: systemd.systemctl,
    loginctl: (args) => {
      lingerCalls.push(args);
      return { code: 0, stdout: `${linger}\n`, stderr: "" };
    },
    ...overrides,
  };
  return { root, systemd, options, lingerCalls, unit: join(serviceDir, "skishes.service") };
}

describe("skishes service on Linux", () => {
  test("writes a systemd user unit that runs skishes serve, restarts it, and logs to SKISHES_HOME", () => {
    const { root, options, unit } = setupLinux();
    installService(options);
    const home = join(root, "home");
    expect(readFileSync(unit, "utf8")).toBe(`[Unit]
Description=Skishes personal agent host

[Service]
ExecStart="/home/lance/.local/bin/skishes" "serve"
Environment="SKISHES_HOME=${home}"
Environment="SKISHES_PORT=4999"
Environment="SKISHES_PUBLIC_URL=https://deepspace.example.ts.net:8443"
Environment="SKISHES_SERVICE=systemd"
Environment="PATH=/home/lance/.local/share/mise/shims:/usr/bin:/home/lance/.local/bin:/usr/local/bin:/bin:/usr/local/sbin:/usr/sbin:/sbin"
WorkingDirectory=${home}
Restart=always
RestartSec=5
KillMode=mixed
StandardOutput=append:${home}/logs/skishes.log
StandardError=append:${home}/logs/skishes.log

[Install]
WantedBy=default.target
`);
    expect(existsSync(join(home, "logs"))).toBe(true);
  });

  test("starts the unit through systemctl --user and reports it running", () => {
    const { systemd, options } = setupLinux();
    const output = installService(options);
    expect(systemd.calls).toEqual([
      ["--user", "daemon-reload"],
      ["--user", "enable", "skishes.service"],
      ["--user", "restart", "skishes.service"],
    ]);
    expect(output).toContain("Lingering: on");
    expect(serviceState(options)).toEqual({ installed: true, loaded: true, pid: 200 });
    const status = serviceStatus({ ...options, env: {} });
    expect(status).toContain("Running: yes, PID 200");
    expect(status).toContain(`Log: ${options.env.SKISHES_HOME}/logs/skishes.log`);
  });

  test("installing again converges on one unit that runs with the new settings", () => {
    const { systemd, options } = setupLinux();
    installService(options);
    options.env = { ...options.env, SKISHES_PORT: "5000" };
    installService(options);
    expect(readdirSync(options.serviceDir)).toEqual(["skishes.service"]);
    expect([...systemd.enabled]).toEqual(["skishes.service"]);
    expect(systemd.active.size).toBe(1);
    const running = systemd.active.get("skishes.service")!;
    expect(running.pid).toBe(201);
    expect(running.unit).toContain('Environment="SKISHES_PORT=5000"');
  });

  test("restarts the unit so that it runs the binary on disk again", () => {
    const { systemd, options } = setupLinux();
    installService(options);
    expect(restartService(options)).toContain("Restarted");
    expect(systemd.calls.at(-1)).toEqual(["--user", "restart", "skishes.service"]);
    expect(serviceState(options).pid).toBe(201);
  });

  test("restarting a service that is not installed says how to start Skishes", () => {
    const { options } = setupLinux();
    expect(() => restartService(options)).toThrow("skishes service install");
  });

  test("stop and start keep the unit enabled", () => {
    const { systemd, options, unit } = setupLinux();
    installService(options);
    expect(stopService(options)).toContain("Stopped");
    expect(systemd.calls.at(-1)).toEqual(["--user", "stop", "skishes.service"]);
    expect(systemd.active.size).toBe(0);
    expect([...systemd.enabled]).toEqual(["skishes.service"]);
    expect(existsSync(unit)).toBe(true);
    expect(startService(options)).toContain("Started");
    expect(systemd.calls.at(-1)).toEqual(["--user", "start", "skishes.service"]);
    expect(serviceState(options).loaded).toBe(true);
  });

  test("uninstall stops and disables the unit and deletes its file", () => {
    const { systemd, options, unit } = setupLinux();
    installService(options);
    expect(uninstallService(options)).toContain("Removed");
    expect(systemd.active.size).toBe(0);
    expect(systemd.enabled.size).toBe(0);
    expect(existsSync(unit)).toBe(false);
    expect(systemd.calls.at(-1)).toEqual(["--user", "daemon-reload"]);
    expect(serviceStatus(options)).toContain("is not installed");
    expect(uninstallService(options)).toContain("is not installed");
  });

  test("uninstall keeps the unit when systemctl cannot stop it", () => {
    const { options, unit } = setupLinux();
    installService(options);
    options.systemctl = () => ({ code: 1, stdout: "", stderr: "Failed to connect to bus" });
    expect(() => uninstallService(options)).toThrow("Failed to connect to bus");
    expect(existsSync(unit)).toBe(true);
  });

  test("status says when lingering is off, and how to turn it on", () => {
    const { options, lingerCalls } = setupLinux("no");
    installService(options);
    const status = serviceStatus(options);
    expect(status).toContain("Lingering: off, so the service stops when you log out.");
    expect(status).toContain("sudo loginctl enable-linger lance");
    expect(lingerCalls.at(-1)).toEqual(["show-user", "lance", "--property=Linger", "--value"]);
  });

  test("status reports a unit that systemd is not running", () => {
    const { options, systemd } = setupLinux();
    installService(options);
    systemd.active.clear();
    expect(serviceStatus(options)).toContain("Running: no (not loaded into systemd)");
  });

  test("reports a systemctl failure with a hint about the user session", () => {
    const { options } = setupLinux("yes", {
      systemctl: () => ({ code: 1, stdout: "", stderr: "Failed to connect to bus: No medium found" }),
    });
    expect(() => installService(options)).toThrow(/Failed to connect to bus.*login shell or an SSH session/);
  });

  test("quotes unusual paths so that systemd reads back the same settings", () => {
    const { root, options, unit } = setupLinux();
    const home = join(root, 'data 100% "skishes"');
    options.env = { ...options.env, SKISHES_HOME: home };
    options.program = ["/opt/my $tools/skishes"];
    installService(options);
    const text = readFileSync(unit, "utf8");
    expect(text).toContain('ExecStart="/opt/my $$tools/skishes" "serve"');
    expect(text).toContain(`Environment="SKISHES_HOME=${root}/data 100%% \\"skishes\\""`);
    expect(installedServiceEnvironment(options)?.SKISHES_HOME).toBe(home);
    expect(installedServiceEnvironment(options)?.SKISHES_PUBLIC_URL).toBe("https://deepspace.example.ts.net:8443");
  });

  test("reads its unit name, folder, and commands from the environment", () => {
    const root = mkdtempSync(join(tmpdir(), "skishes-systemd-env-"));
    const fake = join(root, "systemctl");
    writeFileSync(fake, `#!/bin/sh\necho "$@" >> ${join(root, "calls")}\nexit 3\n`, { mode: 0o755 });
    const options = serviceOptions({ SKISHES_SYSTEMD_USER_DIR: join(root, "units"), SKISHES_SYSTEMCTL: fake }, "linux");
    expect(options.label).toBe("skishes");
    expect(options.serviceDir).toBe(join(root, "units"));
    expect(options.systemctl(["--user", "show", "skishes.service"]).code).toBe(3);
    expect(readFileSync(join(root, "calls"), "utf8")).toBe("--user show skishes.service\n");
    expect(serviceOptions({ XDG_CONFIG_HOME: "/cfg" }, "linux").serviceDir).toBe("/cfg/systemd/user");
  });
});

describe("installing a service with remote access", () => {
  test("stops before it installs anything when the host has no password, because the host would not start", async () => {
    const { root, options, unit } = setupLinux();
    await expect(service(["install"], options)).rejects.toThrow("remote access and no password");

    const home = join(root, "home");
    mkdirSync(home, { recursive: true });
    const store = new Store(join(home, "skishes.db"));
    await expect(service(["install"], options)).rejects.toThrow("remote access and no password");
    expect(existsSync(unit)).toBe(false);

    store.updatePerson("default", { passwordHash: "a hash" });
    store.close();
    expect(await service(["install"], options)).toBe(0);
    expect(existsSync(unit)).toBe(true);
  });

  test("needs no password for a host that only this computer can reach", async () => {
    const { options, unit } = setupLinux();
    const { SKISHES_PUBLIC_URL: _remote, ...env } = options.env;
    expect(await service(["install"], { ...options, env })).toBe(0);
    expect(existsSync(unit)).toBe(true);
  });
});
