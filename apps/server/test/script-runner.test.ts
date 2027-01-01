import { expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";
import { AgentShell } from "../src/agent-shell.ts";
import { dialAddress, lanAuthority, startCommandProxy } from "../src/command-proxy.ts";
import { bubblewrapCommand, bubblewrapShellCommand } from "../src/linux-script-runner.ts";
import { macSandboxCommand } from "../src/mac-script-runner.ts";
import { resolveScriptRunner, startConfinedScript, type ConfinedPaths } from "../src/script-runner.ts";

const working = () => ({ ok: true as const, bwrap: "/usr/bin/bwrap" });
const missing = () => ({ ok: false as const, reason: "the bwrap command is not installed" });

test("macOS always runs scheduled scripts in its own sandbox", () => {
  expect(resolveScriptRunner("darwin", {}, missing)).toEqual({ kind: "mac-sandbox" });
  expect(resolveScriptRunner("darwin", { SKISHES_ALLOW_UNSANDBOXED_SCRIPTS: "1" }, missing)).toEqual({ kind: "mac-sandbox" });
});

test("Linux confines scheduled scripts with bubblewrap when it works, even with the opt-in", () => {
  expect(resolveScriptRunner("linux", {}, working)).toEqual({ kind: "bubblewrap", bwrap: "/usr/bin/bwrap" });
  expect(resolveScriptRunner("linux", { SKISHES_ALLOW_UNSANDBOXED_SCRIPTS: "1" }, working)).toEqual({
    kind: "bubblewrap",
    bwrap: "/usr/bin/bwrap",
  });
});

test("Linux without a working bubblewrap refuses scripts and says how to install it", () => {
  const refused = resolveScriptRunner("linux", {}, missing);
  expect(refused.kind).toBe("refused");
  const reason = refused.kind === "refused" ? refused.reason : "";
  expect(reason).toContain("the bwrap command is not installed");
  expect(reason).toContain("sudo pacman -S bubblewrap");
  expect(reason).toContain("sudo apt install bubblewrap");
  expect(reason).toContain("SKISHES_ALLOW_UNSANDBOXED_SCRIPTS=1");
  expect(resolveScriptRunner("linux", { SKISHES_ALLOW_UNSANDBOXED_SCRIPTS: "true" }, missing).kind).toBe("refused");
  expect(resolveScriptRunner("linux", { SKISHES_ALLOW_UNSANDBOXED_SCRIPTS: "1" }, missing)).toEqual({ kind: "unsandboxed" });
});

test("other systems run scheduled scripts only when the owner opts in", () => {
  expect(resolveScriptRunner("freebsd", {}, working).kind).toBe("refused");
  expect(resolveScriptRunner("freebsd", { SKISHES_ALLOW_UNSANDBOXED_SCRIPTS: "1" }, working)).toEqual({ kind: "unsandboxed" });
});

test("an agent's Linux sandbox exposes the proxy and keeps its own network namespace", () => {
  const paths = { workspace: "/s/agents/a/workspace", home: "/s/agents/a/home", temp: "/tmp/skishes-turn-1", writable: ["/media/photos"], readable: ["/s/skills"], network: false, hostCommands: false, hostLimited: false };
  const offline = bubblewrapShellCommand("/usr/bin/bwrap", paths, paths.workspace, "ls");
  const pairs = (flag: string) => offline.flatMap((value, index) => (value === flag ? [`${offline[index + 1]} -> ${offline[index + 2]}`] : []));

  expect(pairs("--ro-bind")).toContain("/s/skills -> /s/skills");

  expect(pairs("--bind")).toEqual([
    "/tmp/skishes-turn-1 -> /tmp",
    "/s/agents/a/workspace -> /s/agents/a/workspace",
    "/s/agents/a/home -> /s/agents/a/home",
    "/media/photos -> /media/photos",
  ]);
  expect(offline).toContain("--unshare-all");
  expect(offline).not.toContain("--share-net");
  expect(offline.slice(-4)).toEqual(["--", "/bin/sh", "-c", "ls"]);
  const online = bubblewrapShellCommand("/usr/bin/bwrap", paths, paths.workspace, "ls", {
    dir: "/tmp/skishes-proxy-test", runtime: "/usr/bin/bun", relay: ["/usr/bin/bun", "relay.js"],
  });
  expect(online).not.toContain("--share-net");
  expect(online.slice(-4)).toEqual(["--", "/usr/bin/bun", "relay.js", "ls"]);
});

const scriptPaths: ConfinedPaths = {
  workspace: "/s/agents/a/workspace", runtime: "/usr/bin/bun", run: "/tmp/skishes-job-1",
  temp: "/tmp/skishes-job-1/tmp", socket: "/tmp/skishes-job-1/tools.sock", readable: ["/tmp", "/srv/vault"],
};

test("a scheduled script's Linux sandbox binds the read-only folders read-only, before the run's own folders", () => {
  const command = bubblewrapCommand("/usr/bin/bwrap", scriptPaths, "cat /srv/vault/health.json");
  const pairs = (flag: string) => command.flatMap((value, index) => (value === flag ? [`${command[index + 1]} -> ${command[index + 2]}`] : []));
  expect(pairs("--ro-bind")).toContain("/tmp -> /tmp");
  expect(pairs("--ro-bind")).toContain("/srv/vault -> /srv/vault");
  // Only the workspace and the run's temporary folder are writable.
  expect(pairs("--bind")).toEqual(["/tmp/skishes-job-1/tmp -> /tmp/skishes-job-1/tmp", "/s/agents/a/workspace -> /s/agents/a/workspace"]);
  // A grant of /tmp must not hide the run folder that holds the tool socket.
  const position = (flag: string, path: string) => command.findIndex((value, index) => value === flag && command[index + 1] === path);
  expect(position("--ro-bind", "/tmp")).toBeLessThan(position("--ro-bind", scriptPaths.run));
  expect(position("--ro-bind", "/srv/vault")).toBeLessThan(position("--bind", scriptPaths.workspace));
  expect(bubblewrapCommand("/usr/bin/bwrap", { ...scriptPaths, readable: [] }, "true")).not.toContain("/srv/vault");
});

test("a scheduled script's macOS profile lets it read the read-only folders and write none of them", () => {
  const command = macSandboxCommand(scriptPaths, "cat /srv/vault/health.json");
  const profile = command[command.indexOf("-p") + 1]!;
  expect(command).toContain("R0=/tmp");
  expect(command).toContain("R1=/srv/vault");
  expect(profile).toContain('(allow file-read* file-map-executable (subpath (param "R0") (param "R1")))');
  expect(profile).toContain('(allow file-read-metadata (path-ancestors (param "R0") (param "R1")))');
  // The only rule that allows writes to files names the workspace and the run's temporary folder.
  const writes = profile.split("\n").filter((line) => line.startsWith("(allow") && line.includes("file-write"));
  expect(writes).toEqual([
    '(allow file-read* file-write* file-map-executable (subpath (param "WORKSPACE") (param "TEMP")))',
    '(allow file-write-data (literal "/dev/null" "/dev/zero"))',
  ]);
  const plain = macSandboxCommand({ ...scriptPaths, readable: [] }, "true");
  expect(plain.join(" ")).not.toContain("R0");
});

test("a read-only folder that disappeared after the agent loaded is left out of the script's sandbox", async () => {
  const home = mkdtempSync(join(tmpdir(), "skishes-script-paths-"));
  const vault = join(home, "vault");
  const workspace = join(home, "people", "default", "agents", "a", "workspace");
  mkdirSync(vault);
  mkdirSync(workspace, { recursive: true });
  const confined = await startConfinedScript({ kind: "bubblewrap", bwrap: "/usr/bin/bwrap" }, {
    workspace, skishesHome: home, personId: "default", agentId: "a", script: "true",
    readOnlyFolders: [realpathSync(vault), join(home, "unmounted")], token: "t", handleMessage: async () => null,
  });
  try {
    const binds = confined.command.flatMap((value, index) => (value === "--ro-bind" ? [confined.command[index + 1]] : []));
    expect(binds).toContain(realpathSync(vault));
    expect(binds.some((path) => path?.endsWith("unmounted"))).toBe(false);
  } finally {
    await confined.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test("LAN grants are exact private destinations", () => {
  expect(lanAuthority("192.168.1.2:8080")).toBe("192.168.1.2:8080");
  expect(lanAuthority("[fd00::12]:443")).toBe("[fd00::12]:443");
  for (const value of ["127.0.0.1:4280", "169.254.169.254:80", "example.com:443", "192.168.0.0/16", "[::ffff:192.168.1.2]:80"]) {
    expect(() => lanAuthority(value)).toThrow();
  }
});

test("a Tailscale address is blocked until a grant names its exact IP and port", async () => {
  const dial = (authority: string, lan: string[]) => {
    const url = new URL(`https://${authority}`);
    return dialAddress(url, Number(url.port || 443), lan);
  };
  const denied = "outside this agent's access";
  const granted = lanAuthority("100.101.102.103:8080");
  expect(granted).toBe("100.101.102.103:8080");
  for (const outside of ["100.63.255.255:80", "100.128.0.0:80", "100.64.0.0/10"]) expect(() => lanAuthority(outside)).toThrow();

  await expect(dial(granted, [])).rejects.toThrow(denied);
  expect(await dial(granted, [granted])).toBe("100.101.102.103");
  await expect(dial("100.101.102.103:8081", [granted])).rejects.toThrow(denied);
  await expect(dial("100.101.102.104:8080", [granted])).rejects.toThrow(denied);

  // No grant opens a reserved range or one of this computer's own addresses.
  const own = Object.values(networkInterfaces()).flatMap((entries) => entries ?? []).filter((entry) => entry.family === "IPv4");
  for (const address of ["127.0.0.1", "169.254.169.254", "198.18.0.1", ...own.map((entry) => entry.address)]) {
    await expect(dial(`${address}:8080`, [`${address}:8080`])).rejects.toThrow(denied);
  }

  const proxy = await startCommandProxy(null, []);
  try {
    const response = await fetch(`http://${granted}/`, { proxy: `http://127.0.0.1:${proxy.port}` });
    expect(response.status).toBe(403);
  } finally {
    proxy.close();
  }
});

test.if(process.platform === "darwin")("the proxy reserves its port on both macOS loopback addresses", async () => {
  const proxy = await startCommandProxy(null, []);
  const competingService = createServer();
  try {
    expect(proxy.port).not.toBeNull();
    const bind = new Promise<void>((resolve, reject) => {
      competingService.once("error", reject);
      competingService.listen({ host: "::1", port: proxy.port! }, resolve);
    });
    await expect(bind).rejects.toMatchObject({ code: "EADDRINUSE" });
  } finally {
    competingService.close();
    proxy.close();
  }
});

const runner = resolveScriptRunner();
test.if(runner.kind === "mac-sandbox" || runner.kind === "bubblewrap")(
  "a local service stays out of reach in the sandbox, and host access follows the agent's grant and network setting",
  async () => {
    const root = mkdtempSync(join(tmpdir(), "skishes-egress-test-"));
    const workspace = join(root, "workspace");
    const home = join(root, "home");
    mkdirSync(workspace);
    let requests = 0;
    const local = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => {
      requests++;
      return new Response("fixture");
    } });
    const online = new AgentShell(runner, { workspace, home, writable: [], network: true });
    const offline = new AgentShell(runner, { workspace, home, writable: [], network: false });
    const hostOffline = new AgentShell(runner, { workspace, home, writable: [], network: false, hostCommands: true });
    const host = new AgentShell(runner, { workspace, home, writable: [], network: true, hostCommands: true });
    const options = { signal: new AbortController().signal, timeoutMs: 5000 };
    try {
      const direct = await online.run(`curl -sS --noproxy '*' --max-time 2 http://127.0.0.1:${local.port}`, options);
      expect(direct.exitCode).not.toBe(0);
      const throughProxy = await online.run(`curl -sS --max-time 2 http://127.0.0.1:${local.port}`, options);
      expect(throughProxy).toMatchObject({ exitCode: 0, output: "That network destination is outside this agent's access." });
      expect((await offline.run(`curl -sS --max-time 2 http://127.0.0.1:${local.port}`, options)).exitCode).not.toBe(0);
      // Host access with networking off reaches the host's files but not the network.
      const users = process.platform === "darwin" ? "/Users" : "/home";
      expect((await offline.run(`ls ${users} >/dev/null`, options)).exitCode).not.toBe(0);
      expect((await hostOffline.run(`ls ${users} >/dev/null`, options)).exitCode).toBe(0);
      expect((await hostOffline.run(`curl -sS --noproxy '*' --max-time 2 http://127.0.0.1:${local.port}`, options)).exitCode).not.toBe(0);
      expect(requests).toBe(0);
      expect(await host.run(`curl -fsS --max-time 2 http://127.0.0.1:${local.port}`, options)).toMatchObject({ exitCode: 0, output: "fixture" });
      expect(requests).toBe(1);
    } finally {
      for (const shell of [online, offline, hostOffline, host]) shell.close();
      await local.stop(true);
      rmSync(root, { recursive: true, force: true });
    }
  },
);
