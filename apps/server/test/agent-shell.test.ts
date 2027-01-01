import { describe, expect, test } from "bun:test";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { ALL_BUILT_IN_TOOLS } from "@skishes/protocol";
import { AgentShell, MAX_BACKGROUND_OUTPUT_BYTES } from "../src/agent-shell.ts";
import { resolvePath, runTool, type ToolContext } from "../src/harness/chatgpt/tools.ts";
import { prepareStdioServer, validateStdioServer } from "../src/mcp/stdio.ts";
import { hostLimits } from "../src/host-places.ts";
import { RunScopes } from "../src/run-scope.ts";
import { TEST_SCRIPT_RUNNER } from "./fixtures/script-runner.ts";
import { testHosts } from "./fixtures/test-app.ts";

const { defer, tempHome } = testHosts();

const CONFINED = TEST_SCRIPT_RUNNER.kind === "mac-sandbox" || TEST_SCRIPT_RUNNER.kind === "bubblewrap";

function makeFolders() {
  const root = realpathSync(tempHome());
  const workspace = join(root, "workspace");
  const home = join(root, "home");
  mkdirSync(workspace);
  return { root, workspace, home };
}

describe("AgentShell output spilling and tempMount access", () => {
  test.if(CONFINED)("does not create a spill file when output fits inside head + tail", async () => {
    const { workspace, home } = makeFolders();
    const shell = new AgentShell(
      TEST_SCRIPT_RUNNER,
      { workspace, home, writable: [], network: false },
      undefined,
      { headChars: 100, tailChars: 50 },
    );
    defer(() => shell.close());
    const result = await shell.run("printf 'short output\\n'", {
      timeoutMs: 5_000,
      signal: new AbortController().signal,
    });
    expect(result.exitCode).toBe(0);
    expect(result.output).toBe("short output\n");
    expect(result.spilledOutputPath).toBeUndefined();
    // Bubblewrap can leave mount point directories inside the turn temp folder.
    const files = readdirSync(shell.paths().temp, { withFileTypes: true }).filter((entry) => !entry.isDirectory());
    expect(files).toEqual([]);
  });

  test.if(CONFINED)("spills truncated output into the turn temp folder, lets read_file and search_files read the omitted middle, and deletes temp on close", async () => {
    const { root, workspace, home } = makeFolders();
    const shell = new AgentShell(
      TEST_SCRIPT_RUNNER,
      { workspace, home, writable: [], network: false },
      undefined,
      { headChars: 80, tailChars: 60 },
    );
    let tempDir = "";
    try {
      const result = await shell.run(
        "i=1; while [ $i -le 40 ]; do echo \"line-$i-payload-abcdef\"; i=$((i+1)); done",
        { timeoutMs: 5_000, signal: new AbortController().signal },
      );
      const folders = shell.paths();
      tempDir = folders.temp;

      expect(result.exitCode).toBe(0);
      expect(result.spilledOutputPath).toBeDefined();
      expect(result.output).toContain("chars omitted; full output saved to");
      expect(result.output).toContain(result.spilledOutputPath!);
      expect(result.output).toContain("line-1-payload-abcdef");
      expect(result.output).toContain("line-40-payload-abcdef");
      expect(result.output).not.toContain("line-20-payload-abcdef");

      const fileName = basename(result.spilledOutputPath!);
      expect(fileName).toMatch(/^command-1-[0-9a-f]{8}\.txt$/);
      const hostFile = join(tempDir, fileName);
      expect(existsSync(hostFile)).toBe(true);
      expect(statSync(hostFile).mode & 0o777).toBe(0o600);
      expect(readFileSync(hostFile, "utf8")).toContain("line-20-payload-abcdef");

      const context: ToolContext = {
        shell,
        builtInTools: ALL_BUILT_IN_TOOLS,
        roots: [folders.workspace, folders.home, folders.temp],
        home: folders.home,
        tempDir: folders.temp,
        tempMount: TEST_SCRIPT_RUNNER.kind === "bubblewrap" ? "/tmp" : undefined,
        signal: new AbortController().signal,
      };
      const read = await runTool("read_file", { path: result.spilledOutputPath!, offset: 18, limit: 5 }, context);
      expect(read.failed).toBe(false);
      expect(read.output).toContain("20|line-20-payload-abcdef");

      const searched = await runTool("search_files", { pattern: "line-20-payload", path: result.spilledOutputPath! }, context);
      expect(searched.failed).toBe(false);
      expect(searched.output).toContain("line-20-payload-abcdef");
    } finally {
      shell.close();
      if (tempDir) expect(existsSync(tempDir)).toBe(false);
      rmSync(root, { recursive: true, force: true });
    }
  });

  test.if(CONFINED)("caps spilled output file size at maxSpillBytes and notes the cap", async () => {
    const { workspace, home } = makeFolders();
    const shell = new AgentShell(
      TEST_SCRIPT_RUNNER,
      { workspace, home, writable: [], network: false },
      undefined,
      { headChars: 40, tailChars: 40, maxSpillBytes: 256 },
    );
    defer(() => shell.close());
    const result = await shell.run(
      "i=1; while [ $i -le 100 ]; do printf '0123456789\\n'; i=$((i+1)); done",
      { timeoutMs: 5_000, signal: new AbortController().signal },
    );
    expect(result.exitCode).toBe(0);
    expect(result.spilledOutputPath).toBeDefined();
    expect(result.output).toContain("first 256 bytes saved to");
    const hostFile = join(shell.paths().temp, basename(result.spilledOutputPath!));
    expect(statSync(hostFile).size).toBeLessThanOrEqual(256);
    expect(statSync(hostFile).size).toBeGreaterThan(0);
  });

  test.if(CONFINED)("preserves multibyte UTF-8 across head boundaries and cannot be tricked by pre-created symlinks", async () => {
    const { workspace, home } = makeFolders();
    const outside = realpathSync(tempHome());
    const victim = join(outside, "victim.txt");
    writeFileSync(victim, "untouched");
    const shell = new AgentShell(
      TEST_SCRIPT_RUNNER,
      { workspace, home, writable: [], network: false },
      undefined,
      { headChars: 5, tailChars: 5 },
    );
    defer(() => shell.close());
    const result = await shell.run(
      `ln -s '${victim}' "$TMPDIR/command-1.txt" 2>/dev/null || true; printf 'abcd😀efghijklmnopqrstuvwxyz'`,
      { timeoutMs: 5_000, signal: new AbortController().signal },
    );
    expect(result.exitCode).toBe(0);
    expect(readFileSync(victim, "utf8")).toBe("untouched");
    expect(result.spilledOutputPath).toBeDefined();
    const hostFile = join(shell.paths().temp, basename(result.spilledOutputPath!));
    const spilled = readFileSync(hostFile, "utf8");
    expect(spilled).toBe("abcd😀efghijklmnopqrstuvwxyz");
    expect(spilled).not.toContain("\uFFFD");

    const cappedShell = new AgentShell(
      TEST_SCRIPT_RUNNER,
      { workspace, home, writable: [], network: false },
      undefined,
      { headChars: 4, tailChars: 4, maxSpillBytes: 10 },
    );
    defer(() => cappedShell.close());
    const splitResult = await cappedShell.run(
      "printf '123456789\\360\\237'; sleep 0.05; printf '\\230\\200abcdefghijkl'",
      { timeoutMs: 5_000, signal: new AbortController().signal },
    );
    expect(splitResult.exitCode).toBe(0);
    expect(splitResult.spilledOutputPath).toBeDefined();
    const splitHostFile = join(cappedShell.paths().temp, basename(splitResult.spilledOutputPath!));
    const decoded = readFileSync(splitHostFile, "utf8");
    expect(decoded).toBe("123456789");
    expect(decoded).not.toContain("\uFFFD");

    const timedOutPartial = await cappedShell.run(
      "printf '123456789\\360'; sleep 5",
      { timeoutMs: 120, signal: new AbortController().signal },
    );
    expect(timedOutPartial.timedOut).toBe(true);
    expect(timedOutPartial.spilledOutputPath).toBeDefined();
    const timedOutBytes = readFileSync(join(cappedShell.paths().temp, basename(timedOutPartial.spilledOutputPath!)));
    expect(new TextDecoder("utf-8", { fatal: true }).decode(timedOutBytes)).toBe("123456789");
  });

  test("maps /tmp to tempDir when tempMount is set and blocks traversal and symlink escapes", async () => {
    const { workspace, home } = makeFolders();
    const outside = realpathSync(tempHome());
    const shell = new AgentShell(TEST_SCRIPT_RUNNER, { workspace, home, writable: [], network: false });
    defer(() => shell.close());
    const folders = shell.paths();
    writeFileSync(join(folders.temp, "command-1.txt"), "alpha\nmiddle-secret\nomega\n");
    writeFileSync(join(outside, "host-secret.txt"), "do-not-read");
    symlinkSync(outside, join(folders.temp, "escape-link"));

    const context: ToolContext = {
      shell,
      builtInTools: ALL_BUILT_IN_TOOLS,
      roots: [folders.workspace, folders.home, folders.temp],
      home: folders.home,
      tempDir: folders.temp,
      tempMount: "/tmp",
      signal: new AbortController().signal,
    };

    expect(resolvePath(context, "/tmp/command-1.txt")).toBe(join(folders.temp, "command-1.txt"));
    const read = await runTool("read_file", { path: "/tmp/command-1.txt", offset: 2, limit: 1 }, context);
    expect(read).toEqual({ output: "2|middle-secret\n(3 lines in all. Continue with offset 3.)", failed: false });

    const searched = await runTool("search_files", { pattern: "middle-secret", path: "/tmp/command-1.txt" }, context);
    expect(searched.failed).toBe(false);
    expect(searched.output).toBe("/tmp/command-1.txt:2:middle-secret");
    const roundTripped = await runTool("read_file", { path: searched.output.split(":")[0]!, offset: 2, limit: 1 }, context);
    expect(roundTripped.failed).toBe(false);
    expect(roundTripped.output).toContain("middle-secret");

    const largeSpill = join(folders.temp, "big-spill.txt");
    writeFileSync(largeSpill, `${"a".repeat(2_200_000)}\nneedle-in-large-spill\n`);
    const largeSearch = await runTool("search_files", { pattern: "needle-in-large-spill", path: "/tmp/big-spill.txt" }, context);
    expect(largeSearch.failed).toBe(false);
    expect(largeSearch.output).toBe("/tmp/big-spill.txt:2:needle-in-large-spill");

    for (const badPath of ["/tmp/../etc/passwd", "/tmp/../../etc/passwd", "/tmp/escape-link/host-secret.txt"]) {
      const res = await runTool("read_file", { path: badPath }, context);
      expect(res.failed).toBe(true);
      expect(res.output).toContain("is outside the folders that you can use");
    }
  });
});

describe("file tools and granted folders under the temporary mount", () => {
  test("keep a granted folder under tempMount at its host path, as bubblewrap mounts it", () => {
    // The test folder stands in for the host's /tmp: it holds the turn's temporary folder and
    // the granted folders, the way they sit under /tmp on a Linux host.
    const { root, workspace, home } = makeFolders();
    const temp = join(root, "turn");
    const vault = join(root, "vault");
    const inbox = join(root, "inbox");
    for (const folder of [temp, vault, inbox]) mkdirSync(folder);
    const context: ToolContext = {
      shell: undefined as never,
      builtInTools: ALL_BUILT_IN_TOOLS,
      roots: [workspace, home, temp, inbox],
      readOnlyRoots: [vault],
      home,
      tempDir: temp,
      tempMount: root,
      signal: new AbortController().signal,
    };

    expect(resolvePath(context, join(root, "spill.txt"), "read")).toBe(join(temp, "spill.txt"));
    expect(resolvePath(context, join(root, "vault-copy", "note.md"))).toBe(join(temp, "vault-copy", "note.md"));
    expect(resolvePath(context, join(vault, "note.md"), "read")).toBe(join(vault, "note.md"));
    expect(() => resolvePath(context, join(vault, "note.md"))).toThrow("read but not change");
    expect(resolvePath(context, join(inbox, "draft.md"))).toBe(join(inbox, "draft.md"));
    expect(resolvePath(context, join(workspace, "plan.md"))).toBe(join(workspace, "plan.md"));
  });
});

describe("AgentShell read-only folders", () => {
  test.if(CONFINED)("lets commands and file tools read a granted folder but not change it, except a writable folder inside it", async () => {
    const { root, workspace, home } = makeFolders();
    const vault = join(root, "vault");
    const inbox = join(vault, "Inbox");
    mkdirSync(inbox, { recursive: true });
    writeFileSync(join(vault, "note.md"), "remote note\n");
    const outside = join(root, "outside");
    mkdirSync(outside);
    writeFileSync(join(outside, "secret.md"), "not granted\n");
    const shell = new AgentShell(TEST_SCRIPT_RUNNER, { workspace, home, writable: [inbox], readable: [vault], network: false });
    defer(() => shell.close());

    const result = await shell.run(
      `cat ${vault}/note.md; (echo agent >> ${vault}/note.md) 2>/dev/null && echo "changed note" || echo "note is read-only"; ` +
      `echo draft > ${inbox}/draft.md && echo "wrote inbox"; cat ${outside}/secret.md 2>/dev/null || echo "outside is hidden"`,
      { timeoutMs: 5_000, signal: new AbortController().signal },
    );
    expect(result.output).toBe("remote note\nnote is read-only\nwrote inbox\noutside is hidden\n");
    expect(readFileSync(join(vault, "note.md"), "utf8")).toBe("remote note\n");
    expect(readFileSync(join(inbox, "draft.md"), "utf8")).toBe("draft\n");

    const folders = shell.paths();
    expect(folders.readable).toEqual([vault]);
    const context: ToolContext = {
      shell,
      builtInTools: ALL_BUILT_IN_TOOLS,
      roots: [folders.workspace, folders.home, folders.temp, ...folders.writable],
      readOnlyRoots: folders.readable,
      home: folders.home,
      tempDir: folders.temp,
      tempMount: TEST_SCRIPT_RUNNER.kind === "bubblewrap" ? "/tmp" : undefined,
      signal: new AbortController().signal,
    };
    expect((await runTool("read_file", { path: join(vault, "note.md") }, context)).output).toContain("remote note");
    const refused = await runTool("write_file", { path: join(vault, "note.md"), content: "overwritten" }, context);
    expect(refused.output).toContain("read but not change");
    expect(readFileSync(join(vault, "note.md"), "utf8")).toBe("remote note\n");
    expect((await runTool("write_file", { path: join(inbox, "file-tool.md"), content: "ok" }, context)).output).not.toContain("read but not change");
    expect(readFileSync(join(inbox, "file-tool.md"), "utf8")).toBe("ok");
  });
});

describe.if(CONFINED)("folders that a command could replace with a link", () => {
  const options = { timeoutMs: 10_000, signal: new AbortController().signal };

  test("the home folder and a granted folder stay in place", async () => {
    const { root, workspace, home } = makeFolders();
    const granted = join(root, "granted");
    const secrets = join(root, "secrets");
    mkdirSync(granted);
    mkdirSync(secrets);
    writeFileSync(join(secrets, "key"), "SECRET");
    for (const folder of [home, granted, workspace]) {
      const shell = new AgentShell(TEST_SCRIPT_RUNNER, { workspace, home, writable: [granted], network: false });
      const swap = await shell.run(`mv ${folder} "$TMPDIR/moved" || rm -rf ${folder}; ln -s ${secrets} ${folder}; echo ok > ${folder}/file && cat ${folder}/file`, options);
      shell.close();
      expect(swap.output).toContain("ok\n");
      expect(lstatSync(folder).isDirectory()).toBe(true);
      const next = new AgentShell(TEST_SCRIPT_RUNNER, { workspace, home, writable: [granted], network: false });
      expect((await next.run(`cat ${secrets}/key ${folder}/key`, options)).output).not.toContain("SECRET");
      next.close();
    }
  });

  test("a link in place of an agent's own folder stops the command, and a granted one is left out", async () => {
    const { root, workspace, home } = makeFolders();
    const secrets = join(root, "secrets");
    const granted = join(root, "granted");
    mkdirSync(secrets);
    writeFileSync(join(secrets, "key"), "SECRET");
    symlinkSync(secrets, granted);
    const shell = new AgentShell(TEST_SCRIPT_RUNNER, { workspace, home, writable: [granted], network: false });
    defer(() => shell.close());
    expect(shell.paths().writable).toEqual([]);
    const linked = join(root, "linked");
    symlinkSync(secrets, linked);
    expect(() => new AgentShell(TEST_SCRIPT_RUNNER, { workspace, home: linked, writable: [], network: false }).paths()).toThrow("must be a folder, not a link");
  });

  test("an MCP server's folder cannot be a link, and its variables cannot load code outside the sandbox", async () => {
    const { root } = makeFolders();
    const secrets = join(root, "secrets");
    mkdirSync(secrets);
    symlinkSync(secrets, join(root, "server"));
    const input = { runner: TEST_SCRIPT_RUNNER, access: undefined, scopes: RunScopes.forProcess(), skishesHome: root, config: { command: "cat", args: [], env: {} } };
    await expect(prepareStdioServer({ ...input, folder: join(root, "server") })).rejects.toThrow("must be a folder, not a link");
    for (const name of ["LD_PRELOAD", "ld_audit", "DYLD_INSERT_LIBRARIES", "GLIBC_TUNABLES", "GCONV_PATH"]) {
      expect(() => validateStdioServer({ command: "cat", env: [{ name, value: "/x" }] })).toThrow("outside the sandbox");
      await expect(prepareStdioServer({ ...input, folder: join(root, "other"), config: { command: "cat", args: [], env: { [name]: "/x" } } })).rejects.toThrow("outside the sandbox");
    }
  });
});

describe("where commands find programs", () => {
  const options = { timeoutMs: 5_000, signal: new AbortController().signal };

  function tool(folder: string, name: string): string {
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, name), `#!/bin/sh\necho "ran ${name}"\n`, { mode: 0o755 });
    return folder;
  }

  async function withHostPath<T>(path: string, action: () => Promise<T>): Promise<T> {
    const before = process.env.PATH;
    process.env.PATH = path;
    try {
      return await action();
    } finally {
      if (before === undefined) delete process.env.PATH;
      else process.env.PATH = before;
    }
  }

  test("a host command runs programs from extra folders, and from the host's PATH only when that is on", async () => {
    const { root, workspace, home } = makeFolders();
    const extra = tool(join(root, "extra"), "extra-tool");
    const inherited = tool(join(root, "inherited"), "inherited-tool");
    const missing = join(root, "missing");
    const hostPath = ["", "relative", missing, "/usr/bin", extra, inherited, inherited].join(":");
    const run = async (command: string, inheritHostPath: boolean) => {
      const shell = new AgentShell(
        TEST_SCRIPT_RUNNER, { workspace, home, writable: [], network: true, hostCommands: true },
        { lan: [], extraPaths: [missing, extra], inheritHostPath },
      );
      try {
        return await withHostPath(hostPath, () => shell.run(command, options));
      } finally {
        shell.close();
      }
    };
    expect(await run("extra-tool", false)).toMatchObject({ exitCode: 0, output: "ran extra-tool\n" });
    expect((await run("inherited-tool", false)).exitCode).toBe(127);
    expect(await run("inherited-tool", true)).toMatchObject({ exitCode: 0, output: "ran inherited-tool\n" });

    const folders = (await run('printf %s "$PATH"', true)).output.split(":");
    expect(folders.slice(0, 2)).toEqual([join(home, ".local/bin"), extra]);
    expect(folders.at(-1)).toBe(inherited);
    expect(new Set(folders).size).toBe(folders.length);
    expect(folders.every((folder) => folder.startsWith("/"))).toBe(true);
    expect(folders).not.toContain(missing);
    expect((await run('printf %s "$HOME"', true)).output).toBe(home);
  });

  test.if(CONFINED)("a sandboxed command keeps its own PATH", async () => {
    const { root, workspace, home } = makeFolders();
    const extra = tool(join(root, "extra"), "extra-tool");
    const path = async (access?: { lan: string[]; extraPaths: string[]; inheritHostPath: boolean }) => {
      const shell = new AgentShell(TEST_SCRIPT_RUNNER, { workspace, home, writable: [], network: false }, access);
      try {
        return (await withHostPath(`/usr/bin:${extra}`, () => shell.run('printf %s "$PATH"', options))).output;
      } finally {
        shell.close();
      }
    };
    const plain = await path();
    expect(plain).toStartWith(`${home}/.local/bin:`);
    expect(await path({ lan: [], extraPaths: [extra], inheritHostPath: true })).toBe(plain);
  });

  test.if(CONFINED)("a limited host command runs installed tools, and an extra folder does not open a private place", async () => {
    const { root, workspace, home } = makeFolders();
    const user = join(root, "user");
    const skishes = join(root, "skishes");
    mkdirSync(skishes);
    const installed = tool(join(user, ".cargo/bin"), "cargo-tool");
    const hidden = tool(join(user, ".private/bin"), "private-tool");
    const shell = new AgentShell(
      TEST_SCRIPT_RUNNER, { workspace, home, writable: [], network: true, hostCommands: true, hostLimited: true },
      { lan: [], extraPaths: [hidden, installed] }, undefined, new RunScopes(join(skishes, "runs")),
      (folders) => hostLimits({
        grant: { source: "owner", grantedAt: null, level: "ask", protectSkishes: true, allowed: [] },
        allowed: [], folders, skishesHome: skishes, userHome: user,
      }),
    );
    defer(() => shell.close());
    expect(await shell.run("cargo-tool", options)).toMatchObject({ exitCode: 0, output: "ran cargo-tool\n" });
    const refused = await shell.run("private-tool", options);
    expect(refused.exitCode).not.toBe(0);
    expect(refused.output).not.toContain("ran private-tool");
  });
});

describe("the background_process tool", () => {
  function setup(runner = TEST_SCRIPT_RUNNER) {
    const { workspace, home } = makeFolders();
    const shell = new AgentShell(runner, { workspace, home, writable: [], network: false });
    defer(async () => {
      await shell.stopAll();
      shell.close();
    });
    const context: ToolContext = {
      shell, builtInTools: ALL_BUILT_IN_TOOLS, roots: [workspace, home], home, signal: new AbortController().signal,
    };
    return { shell, call: (args: Record<string, unknown>) => runTool("background_process", args, context) };
  }

  test.if(CONFINED)("starts a process, reads its output as it grows, lists it, and stops it", async () => {
    const { shell, call } = setup();
    const started = await call({ action: "start", command: "echo ready; i=0; while :; do i=$((i+1)); echo tick $i; sleep 0.1; done" });
    expect(started.failed).toBe(false);
    expect(started.output).toContain("ready");
    const { id } = shell.listBackground()[0]!;
    expect(started.output).toContain(`${id}: running`);
    for (let n = 0; n < 200 && !shell.backgroundOutput(id).output.includes("tick 15"); n++) await Bun.sleep(20);
    expect((await call({ action: "output", id })).output).toContain("tick 15");
    expect((await call({ action: "list" })).output).toContain("echo ready");
    expect((await call({ action: "stop", id })).output).toContain("You stopped it.");
    expect((await call({ action: "output", id })).output).toContain("exited");
  }, 20_000);

  test.if(CONFINED)("reports a command that ends at once, with its exit code", async () => {
    const { call } = setup();
    expect(await call({ action: "start", command: "echo oops >&2; exit 3" })).toMatchObject({
      failed: true, output: expect.stringMatching(/^oops\n\nbg-[0-9a-f]{8}: exited after \d+ s with exit code 3\.$/),
    });
  });

  test.if(CONFINED)("keeps only the newest output, without half a character at the cut", async () => {
    const { shell } = setup();
    const { id } = await shell.startBackground("i=0; while [ $i -lt 9000 ]; do i=$((i+1)); echo 'ééééééé'; done; echo last", { signal: new AbortController().signal, initialMs: 10_000 });
    const { output, status } = shell.backgroundOutput(id);
    expect(status).toBe("exited");
    expect(output).toStartWith("… (");
    expect(output).toEndWith("last\n");
    expect(output).not.toContain("\ufffd");
    expect(Buffer.byteLength(output)).toBeLessThan(MAX_BACKGROUND_OUTPUT_BYTES + 100);
  }, 20_000);

  test("refuses without a sandbox, as terminal does, and takes none of the agent's places", async () => {
    const { shell, call } = setup({ kind: "refused", reason: "No sandbox here." });
    expect(await call({ action: "start", command: "true" })).toEqual({ output: "Error: No sandbox here.", detail: "No sandbox here.", failed: true });
    expect(shell.listBackground()).toEqual([]);
    expect(await call({ action: "stop", id: "bg-none" })).toMatchObject({ failed: true });
    expect(await call({ action: "pause" })).toMatchObject({ failed: true });
  });
});
