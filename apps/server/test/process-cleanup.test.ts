import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentShell, MAX_BACKGROUND_PROCESSES, stopBackgroundProcesses } from "../src/agent-shell.ts";
import { hostLimits } from "../src/host-places.ts";
import { RunScopes } from "../src/run-scope.ts";
import { resolveScriptRunner } from "../src/script-runner.ts";

const runner = resolveScriptRunner();
const CONFINED = runner.kind === "mac-sandbox" || runner.kind === "bubblewrap";

/**
 * A command that leaves a process behind the way a daemon does: it forks, the child calls
 * setsid() to leave the command's process group and session, and the child writes a counter to
 * `file` until something kills it. The parent exits once the child is running.
 */
const escapee = (file: string) =>
  `perl -MPOSIX -e 'if (fork) { select undef, undef, undef, 0.02 until -e "${file}"; exit } ` +
  `POSIX::setsid(); for (my $i = 0;; $i++) { open my $h, ">", "${file}.tmp"; print $h $i; close $h; rename "${file}.tmp", "${file}"; select undef, undef, undef, 0.03 }'`;

const cleanup: Array<() => void> = [];
afterEach(() => {
  while (cleanup.length) cleanup.pop()!();
});

function setup() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "skishes-cleanup-")));
  const workspace = join(root, "workspace");
  const home = join(root, "home");
  mkdirSync(workspace);
  const scopes = new RunScopes(join(root, "runs"));
  const shells: AgentShell[] = [];
  const shell = (options: { network?: boolean; hostCommands?: boolean } = {}) => {
    const made = new AgentShell(runner, { workspace, home, writable: [], network: options.network ?? false, hostCommands: options.hostCommands ?? false }, undefined, undefined, scopes);
    shells.push(made);
    return made;
  };
  cleanup.push(() => {
    // Anything that a failed test left running stops here, so it cannot affect the next test.
    scopes.sweepHost();
    for (const made of shells) made.close();
    rmSync(root, { recursive: true, force: true });
  });
  return { root, workspace, scopes, shell };
}

/** Whether something still writes `file`: its counter changes within a few beats. */
async function stillWriting(file: string): Promise<boolean> {
  const before = readFileSync(file, "utf8");
  await Bun.sleep(250);
  return readFileSync(file, "utf8") !== before;
}

async function waitFor(file: string): Promise<void> {
  for (let i = 0; i < 200 && !existsSync(file); i++) await Bun.sleep(20);
  expect(existsSync(file)).toBe(true);
}

/** A process that no run started, like a service that the owner runs. */
function unrelatedProcess(workspace: string) {
  const file = join(workspace, "service-beat");
  const proc = Bun.spawn(["/bin/sh", "-c", `i=0; while :; do i=$((i+1)); echo $i > "${file}"; sleep 0.03; done`], { stdout: "ignore", stderr: "ignore" });
  cleanup.push(() => proc.kill("SIGKILL"));
  return file;
}

const options = (signal = new AbortController().signal, timeoutMs = 10_000) => ({ signal, timeoutMs });

describe.if(CONFINED)("process cleanup in the sandbox", () => {
  test("a process that leaves the command's session stops when the command finishes, and other processes keep running", async () => {
    const { workspace, shell } = setup();
    const service = unrelatedProcess(workspace);
    await waitFor(service);

    const result = await shell().run(escapee("beat"), options());

    expect(result.exitCode).toBe(0);
    expect(await stillWriting(join(workspace, "beat"))).toBe(false);
    expect(await stillWriting(service)).toBe(true);
  }, 20_000);

  test("a timeout stops the command and the process that it detached", async () => {
    const { workspace, shell } = setup();

    const result = await shell().run(`${escapee("beat")}; sleep 30`, options(undefined, 1_500));

    expect(result.timedOut).toBe(true);
    expect(await stillWriting(join(workspace, "beat"))).toBe(false);
  }, 20_000);

  test("stopping the turn stops the command and the process that it detached", async () => {
    const { workspace, shell } = setup();
    const stop = new AbortController();

    const running = shell().run(`${escapee("beat")}; sleep 30`, options(stop.signal));
    await waitFor(join(workspace, "beat"));
    stop.abort();
    const result = await running;

    expect(result.exitCode).toBeNull();
    expect(await stillWriting(join(workspace, "beat"))).toBe(false);
  }, 20_000);

  test("the end of one command leaves another command's processes alone", async () => {
    const { workspace, shell } = setup();
    const stop = new AbortController();

    const longer = shell().run(`${escapee("long-beat")}; sleep 30`, options(stop.signal));
    await waitFor(join(workspace, "long-beat"));
    await shell().run(escapee("short-beat"), options());

    expect(await stillWriting(join(workspace, "short-beat"))).toBe(false);
    expect(await stillWriting(join(workspace, "long-beat"))).toBe(true);
    stop.abort();
    await longer;
    expect(await stillWriting(join(workspace, "long-beat"))).toBe(false);
  }, 30_000);

  test("a host that was killed leaves processes that the next start of the same folder stops, and only those", async () => {
    const { root, workspace } = setup();
    const service = unrelatedProcess(workspace);
    // Another host's folder on the same machine: its run must survive this host's sweep.
    const other = setup();
    const stopOther = new AbortController();
    const otherRun = other.shell().run(`${escapee("other-beat")}; sleep 30`, options(stopOther.signal));
    await waitFor(join(other.workspace, "other-beat"));

    // A separate host process starts a long command and is then killed with SIGKILL, so it
    // cannot clean up after itself.
    const script = join(root, "host.ts");
    writeFileSync(script, [
      `import { AgentShell } from ${JSON.stringify(join(import.meta.dir, "../src/agent-shell.ts"))};`,
      `import { setHostTempParent } from ${JSON.stringify(join(import.meta.dir, "../src/host-temp.ts"))};`,
      `import { RunScopes } from ${JSON.stringify(join(import.meta.dir, "../src/run-scope.ts"))};`,
      `import { resolveScriptRunner } from ${JSON.stringify(join(import.meta.dir, "../src/script-runner.ts"))};`,
      // The killed host leaves its temporary folder, so it goes where this test deletes it.
      `setHostTempParent(${JSON.stringify(root)});`,
      `const shell = new AgentShell(resolveScriptRunner(), { workspace: ${JSON.stringify(workspace)}, home: ${JSON.stringify(join(root, "home"))}, writable: [], network: false }, undefined, undefined, new RunScopes(${JSON.stringify(join(root, "runs"))}));`,
      `await shell.run(${JSON.stringify(`${escapee("beat")}; sleep 60`)}, { signal: new AbortController().signal, timeoutMs: 60_000 });`,
    ].join("\n"));
    const host = Bun.spawn([process.execPath, script], { stdout: "ignore", stderr: "inherit" });
    cleanup.push(() => host.kill("SIGKILL"));
    await waitFor(join(workspace, "beat"));
    host.kill("SIGKILL");
    await host.exited;
    // On macOS, nothing ends the sandboxed command when its host dies. On Linux, bubblewrap
    // dies with its parent. Either way, the restarted host must leave nothing behind.
    const restarted = new RunScopes(join(root, "runs"));
    restarted.sweepHost();

    expect(await stillWriting(join(workspace, "beat"))).toBe(false);
    expect(await stillWriting(service)).toBe(true);
    expect(await stillWriting(join(other.workspace, "other-beat"))).toBe(true);
    stopOther.abort();
    await otherRun;
  }, 30_000);
});

describe.if(CONFINED)("process cleanup with host access", () => {
  test("a host command with networking off runs in a sandbox that marks its processes, so a detached one stops", async () => {
    const { workspace, shell } = setup();
    const service = unrelatedProcess(workspace);
    await waitFor(service);

    const result = await shell({ hostCommands: true, network: false }).run(escapee("beat"), options());

    expect(result.exitCode).toBe(0);
    expect(await stillWriting(join(workspace, "beat"))).toBe(false);
    expect(await stillWriting(service)).toBe(true);
  }, 20_000);

  // macOS shows no other process's environment, so this evidence exists only on Linux.
  test.if(process.platform === "linux")("a networked host command's detached process stops through its environment mark", async () => {
    const { workspace, shell } = setup();
    const service = unrelatedProcess(workspace);
    await waitFor(service);

    const result = await shell({ hostCommands: true, network: true }).run(escapee("beat"), options());

    expect(result.exitCode).toBe(0);
    expect(await stillWriting(join(workspace, "beat"))).toBe(false);
    expect(await stillWriting(service)).toBe(true);
  }, 20_000);

  test("a networked host command's background child in its process group stops with it", async () => {
    const { workspace, shell } = setup();

    await shell({ hostCommands: true, network: true }).run(
      `(i=0; while :; do i=$((i+1)); echo $i > beat; sleep 0.03; done) & sleep 0.2`,
      options(),
    );

    expect(await stillWriting(join(workspace, "beat"))).toBe(false);
  }, 20_000);
});

const counter = (file: string) => `i=0; while :; do i=$((i+1)); echo $i > ${file}; sleep 0.03; done`;
const background = { signal: new AbortController().signal, initialMs: 50 };

describe.if(CONFINED)("background processes", () => {
  test("one outlives its turn and other commands, and a stop ends it with the process that it detached", async () => {
    const { workspace, shell } = setup();
    const first = shell();
    const { id, status } = await first.startBackground(`${escapee("beat")}; ${counter("main-beat")}`, background);
    expect(status).toBe("running");
    await waitFor(join(workspace, "main-beat"));
    first.close();

    const second = shell();
    await second.run("true", options());
    expect(await stillWriting(join(workspace, "main-beat"))).toBe(true);
    expect(await stillWriting(join(workspace, "beat"))).toBe(true);
    expect(second.listBackground()).toMatchObject([{ id, status: "running" }]);

    expect(await second.stopBackground(id)).toMatchObject({ status: "exited", exitCode: null, stopped: "You stopped it." });
    expect(await stillWriting(join(workspace, "main-beat"))).toBe(false);
    expect(await stillWriting(join(workspace, "beat"))).toBe(false);
  }, 20_000);

  test("at most four run at a time, also when they start together, and stopAll ends them all", async () => {
    const { workspace, shell } = setup();
    const agent = shell();
    const started = await Promise.allSettled(
      Array.from({ length: MAX_BACKGROUND_PROCESSES + 1 }, (_, n) => agent.startBackground(counter(`beat-${n}`), background)),
    );
    expect(started.filter((item) => item.status === "rejected")).toHaveLength(1);
    await expect(shell().startBackground("true", background)).rejects.toThrow("already running");
    for (let n = 0; n < MAX_BACKGROUND_PROCESSES; n++) await waitFor(join(workspace, `beat-${n}`));

    await agent.stopBackground(agent.listBackground()[0]!.id);
    await agent.startBackground(counter("beat-again"), background);
    await waitFor(join(workspace, "beat-again"));
    await agent.stopAll();
    expect(agent.listBackground().filter((item) => item.status === "running")).toEqual([]);
    for (const name of ["beat-1", "beat-2", "beat-3", "beat-again"]) expect(await stillWriting(join(workspace, name))).toBe(false);
  }, 20_000);

  test("the host's shutdown stops every agent's processes, and only its own", async () => {
    const host = setup();
    const other = setup();
    await host.shell().startBackground(counter("beat"), background);
    await other.shell().startBackground(counter("beat"), background);
    await waitFor(join(host.workspace, "beat"));
    await waitFor(join(other.workspace, "beat"));
    await stopBackgroundProcesses(host.scopes);
    expect(await stillWriting(join(host.workspace, "beat"))).toBe(false);
    expect(await stillWriting(join(other.workspace, "beat"))).toBe(true);
    await stopBackgroundProcesses(other.scopes);
  }, 20_000);

  test("one stops when its time is up, when its workspace goes away, and when the agent loses access that it had", async () => {
    const { root, workspace, shell } = setup();
    const agent = shell({ network: true });
    const ended = async (id: string) => {
      for (let i = 0; i < 300 && agent.backgroundOutput(id).status === "running"; i++) await Bun.sleep(20);
      return agent.backgroundOutput(id).stopped;
    };
    const timed = await agent.startBackground("sleep 60", { ...background, lifetimeMs: 200 });
    expect(await ended(timed.id)).toBe("Its time was up.");

    const networked = await agent.startBackground("sleep 60", background);
    shell({ network: true });
    expect(agent.backgroundOutput(networked.id).status).toBe("running");
    shell({ network: false });
    expect(await ended(networked.id)).toBe("This agent's access changed.");

    const homeless = await agent.startBackground("sleep 60", background);
    renameSync(workspace, join(root, "moved"));
    expect(await ended(homeless.id)).toBe("Its workspace is gone.");
  }, 20_000);

  test("one stops when the person takes back a private place that it could use, and not when they widen it", async () => {
    const { root, workspace, scopes } = setup();
    const user = join(root, "user");
    const place = join(user, ".config", "gh");
    mkdirSync(place, { recursive: true });
    const shell = (allowed: string[], level: "ask" | "full" = "ask") => {
      const made = new AgentShell(
        runner, { workspace, home: join(root, "home"), writable: [], network: true, hostCommands: true, hostLimited: true }, undefined, undefined, scopes,
        (folders) => hostLimits({
          grant: { source: "owner", grantedAt: null, level, protectSkishes: true, allowed }, allowed: [], folders, skishesHome: join(root, "skishes"), userHome: user,
        }),
      );
      cleanup.push(() => made.close());
      return made;
    };
    const readOnly = `read-only:${place}`;
    const cases: Array<[before: AgentShell, after: () => AgentShell, status: "running" | "exited"]> = [
      [shell([place]), () => shell([place]), "running"],
      [shell([place]), () => shell([join(user, ".config")]), "running"],
      [shell([place]), () => shell([], "full"), "running"],
      [shell([readOnly]), () => shell([place]), "running"],
      [shell([place]), () => shell([]), "exited"],
      [shell([place]), () => shell([readOnly]), "exited"],
      [shell([readOnly]), () => shell([]), "exited"],
      [shell([], "full"), () => shell([place]), "exited"],
    ];
    for (const [before, after, status] of cases) {
      const { id } = await before.startBackground("sleep 60", background);
      expect(before.backgroundOutput(id).status).toBe("running");
      after();
      for (let i = 0; i < 50 && status === "exited" && before.backgroundOutput(id).status === "running"; i++) await Bun.sleep(20);
      expect(before.backgroundOutput(id).status).toBe(status);
      await before.stopAll();
    }
  }, 30_000);

  test("a turn that stops while a process starts stops the process too", async () => {
    const { workspace, shell } = setup();
    const stop = new AbortController();
    const agent = shell();
    const starting = agent.startBackground(counter("beat"), { signal: stop.signal, initialMs: 10_000 });
    await waitFor(join(workspace, "beat"));
    stop.abort();
    await expect(starting).rejects.toThrow();
    expect(await stillWriting(join(workspace, "beat"))).toBe(false);
    expect(agent.listBackground()).toMatchObject([{ status: "exited", stopped: "The turn stopped." }]);
  }, 20_000);
});
