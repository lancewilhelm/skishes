import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentShell } from "../src/agent-shell.ts";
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
