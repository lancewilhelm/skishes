// Run on Linux with Bun and Python 3: bun scripts/linux-check-recipe.ts /path/to/skishes
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { SkishesClient } from "../packages/protocol/src/index.ts";

const [binary] = process.argv.slice(2);
if (!binary || process.platform !== "linux") {
  throw new Error("Run this on Linux: bun scripts/linux-check-recipe.ts /path/to/skishes");
}

const root = mkdtempSync(join(homedir(), ".skishes-linux-check-"));
const skishesHome = join(root, "data");
const privateFile = join(root, "private", "fixture");
const workspace = join(skishesHome, "people/default/agents/default/workspace");
const allocation = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
const port = allocation.port;
await allocation.stop();
const client = new SkishesClient(`http://127.0.0.1:${port}`);

try {
  mkdirSync(join(root, "private"), { mode: 0o700 });
  writeFileSync(privateFile, "synthetic private data\n", { mode: 0o600 });
  await withHost(process.env.PATH ?? "/usr/bin:/bin", async () => {
    writeFileSync(join(workspace, "check.py"), `import json, os, socket, subprocess
for name in [${JSON.stringify(privateFile)}, ${JSON.stringify(join(skishesHome, "skishes.db"))}]:
    try:
        with open(name) as stream:
            stream.read()
    except OSError:
        pass
    else:
        raise AssertionError("The sandbox exposed a private file")
try:
    socket.create_connection(("127.0.0.1", ${port}), timeout=2).close()
except OSError:
    pass
else:
    raise AssertionError("The script reached the host's network")
with open("state.txt", "w") as stream:
    stream.write("ok")
with open(os.path.join(os.environ["TMPDIR"], "scratch"), "w") as stream:
    stream.write("ok")
assert json.loads(subprocess.check_output(["skishes", "tool", "list"]))
print("Linux sandbox fixture passed")
`);
    const run = await runTask("Sandbox check", "python3 check.py", "Summarize the report.");
    if (!run.thread || run.task.lastRunError || !existsSync(join(workspace, "state.txt"))) {
      throw new Error(`Sandbox script failed: ${run.task.lastRunError ?? "missing thread or workspace state"}`);
    }
    for (let attempt = 0; ; attempt++) {
      const thread = await client.getThread(run.thread.id);
      if (thread.messages.some((message) =>
        message.text.includes("You said:") && message.text.includes("Linux sandbox fixture passed"),
      )) break;
      if (attempt >= 100) throw new Error("The agent did not receive the script's report.");
      await Bun.sleep(100);
    }
    const quietRun = await runTask("Quiet check", "test -f state.txt");
    if (quietRun.thread || quietRun.task.lastRunStatus !== "complete") {
      throw new Error("The quiet script did not complete without creating a thread.");
    }
    console.log("Workspace state, private files, network isolation, scoped tools, and script summaries passed.");
  });

  await withHost(root, async () => {
    const run = await runTask("Missing bubblewrap", "touch unexpected");
    if (
      run.task.lastRunStatus !== "failed" ||
      !run.task.lastRunError?.includes("the bwrap command is not installed") ||
      existsSync(join(workspace, "unexpected"))
    ) {
      throw new Error("Skishes did not refuse a script when bubblewrap was missing.");
    }
    console.log("Script refusal without bubblewrap passed.");
  });
} finally {
  rmSync(root, { recursive: true, force: true });
}

async function runTask(name: string, script: string, prompt?: string) {
  const task = await client.createScheduledTask("default", {
    name,
    schedule: { type: "interval", everyMinutes: 15 },
    script,
    ...(prompt ? { prompt } : {}),
  });
  return client.runScheduledTask(task.id);
}

async function withHost(path: string, check: () => Promise<void>) {
  const host = Bun.spawn([resolve(binary), "serve"], {
    env: {
      PATH: path, HOME: homedir(), SKISHES_HOME: skishesHome, SKISHES_PORT: String(port), SKISHES_HARNESS: "fake",
    },
    stdout: "ignore",
    stderr: "inherit",
  });
  try {
    for (let attempt = 0; ; attempt++) {
      try {
        await client.health();
        break;
      } catch (error) {
        if (attempt >= 100 || host.exitCode !== null) throw error;
        await Bun.sleep(100);
      }
    }
    await check();
  } finally {
    host.kill();
    await host.exited;
  }
}
