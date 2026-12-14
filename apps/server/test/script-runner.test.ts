import { expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";
import { AgentShell } from "../src/agent-shell.ts";
import { lanAuthority, startCommandProxy } from "../src/command-proxy.ts";
import { bubblewrapShellCommand } from "../src/linux-script-runner.ts";
import { resolveScriptRunner } from "../src/script-runner.ts";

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
  const paths = { workspace: "/s/agents/a/workspace", home: "/s/agents/a/home", temp: "/tmp/skishes-turn-1", writable: ["/media/photos"], readable: ["/s/skills"], network: false, hostCommands: false };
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

test("LAN grants are exact private destinations", () => {
  expect(lanAuthority("192.168.1.2:8080")).toBe("192.168.1.2:8080");
  expect(lanAuthority("[fd00::12]:443")).toBe("[fd00::12]:443");
  for (const value of ["127.0.0.1:4280", "169.254.169.254:80", "example.com:443", "192.168.0.0/16", "[::ffff:192.168.1.2]:80"]) {
    expect(() => lanAuthority(value)).toThrow();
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
