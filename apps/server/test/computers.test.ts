import { expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, renameSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SkishesClient, type ApprovalPendingRequest } from "@skishes/protocol";
import { readComputerAction, readComputerInput } from "../src/computers/actions.ts";
import { macChromium, macSetup, PasswordNeeded, runAsRoot } from "../src/computers/install.ts";
import type { ComputerHost, DesktopProcess } from "../src/computers/service.ts";
import { FakeHarness } from "../src/harness/fake.ts";
import type { TurnRequest } from "../src/harness/types.ts";
import { readMacArgs, writeMacArgs } from "../src/computers/mac-worker.ts";
import { macBrowserCommand } from "../src/mac-script-runner.ts";
import { testHosts } from "./fixtures/test-app.ts";

const { apps, start, tempHome } = testHosts();

test("a host opt-in does not install a computer or grant it to an agent", async () => {
  const options = { harnessOverride: "fake", harnesses: [new FakeHarness()] };
  let { app, home } = start(options);
  const client = () => new SkishesClient(app.url.origin);
  const before = await client().computerLab();
  expect(before.enabled).toBe(false);
  await expect(client().installComputer()).rejects.toMatchObject({ status: 409 });
  expect(await client().agentComputer("default")).toEqual({ enabled: false, available: false, running: false, controlled: false, saved: false });
  await expect(client().setAgentComputer("default", true)).rejects.toMatchObject({ status: 409 });
  const after = await client().setComputerLab(true);
  expect(after).toEqual({ enabled: true, setup: before.setup });
  expect(await client().agentComputer("default")).toMatchObject({ enabled: false, running: false });
  const thread = await client().createThread();
  await client().sendMessage(thread.id, "fake computer https://example.com/");
  await app.chat.idle();
  const detail = await client().getThread(thread.id);
  expect(detail.messages.at(-1)?.text).toContain("This agent’s computer is unavailable.");
  await expect(client().agentComputerFrame("default", new AbortController().signal))
    .rejects.toMatchObject({ status: 409 });
  await app.stop();
  apps.pop();
  ({ app } = start(options, home));
  expect((await client().computerLab()).enabled).toBe(true);
  expect((await client().agentComputer("default")).enabled).toBe(false);
});

test("only the host owner changes Labs, and agents are scoped to the signed-in person", async () => {
  const { app } = start({ harnessOverride: "fake", harnesses: [new FakeHarness()] });
  const owner = new SkishesClient(app.url.origin);
  const member = new SkishesClient(app.url.origin);
  await owner.updateAccount({ newPassword: "owner-test-password" });
  owner.setToken((await owner.login({ username: "owner", password: "owner-test-password", mode: "cli" })).token!);
  await owner.createPerson({ name: "Member", username: "member", password: "member-test-password" });
  member.setToken((await member.login({ username: "member", password: "member-test-password", mode: "cli" })).token!);
  await expect(member.computerLab()).rejects.toMatchObject({ status: 403 });
  await expect(member.setComputerLab(true)).rejects.toMatchObject({ status: 403 });
  await expect(member.installComputer()).rejects.toMatchObject({ status: 403 });
  expect(await member.speechSetup()).toEqual(await owner.speechSetup());
  await expect(member.installSpeech("pocket", "cpu")).rejects.toMatchObject({ status: 403 });
  await expect(member.uninstallSpeech("pocket")).rejects.toMatchObject({ status: 403 });
  await expect(member.agentComputer("default")).rejects.toMatchObject({ status: 404 });
  await expect(member.setAgentComputer("default", false)).rejects.toMatchObject({ status: 404 });
  await expect(member.agentComputerFrame("default", new AbortController().signal))
    .rejects.toMatchObject({ status: 404 });
  expect((await owner.computerLab()).enabled).toBe(false);
});

/** A browser with one button on example.com, which records what reached it. */
function fakeComputer() {
  const sent: Array<{ path: string; body: any }> = [];
  const lans: Array<readonly string[]> = [];
  let stops = 0;
  const host: ComputerHost = {
    programs: () => ({ bwrap: "bwrap", chromium: "chromium", xvfb: "Xvfb" }),
    async start(_agent, _programs, _signal, lan): Promise<DesktopProcess> {
      lans.push(lan);
      const closed = Promise.withResolvers<number>();
      return {
        closed: closed.promise,
        stop: async () => { stops++; closed.resolve(0); },
        async request(path, init) {
          const body = init.body ? JSON.parse(String(init.body)) : null;
          sent.push({ path, body });
          if (path === "/input") return Response.json({ url: "https://example.com/", password: true });
          if (path === "/frame") return new Response("picture");
          if (["click", "fill", "key"].includes(body.action.action) && !body.approved) return Response.json({ needsApproval: { site: "example.com", label: "Send" } });
          if (body.action.action === "screenshot") return Response.json({ url: "https://example.com/", width: 1, height: 1, image: { mimeType: "image/jpeg", data: "/9j/" } });
          return Response.json(body.action.action === "inspect" ? { text: "Page text" } : { changed: true });
        },
      };
    },
  };
  return { host, sent, lans, stops: () => stops, actions: () => sent.filter(({ path }) => path === "/action").map(({ body }) => body) };
}

type Call = NonNullable<TurnRequest["skishesTools"]>["call"];

/** Runs the calls that a message names, as a model would. */
class ScriptHarness extends FakeHarness {
  script: (call: Call) => Promise<unknown> = async () => {};
  override async runTurn(request: TurnRequest) {
    await this.script(request.skishesTools!.call);
    return super.runTurn(request);
  }
}

async function computerApp() {
  const computer = fakeComputer();
  const harness = new ScriptHarness();
  const { app, home } = start({ harnessOverride: "fake", harnesses: [harness], computerHost: computer.host });
  const client = new SkishesClient(app.url.origin);
  await client.setComputerLab(true);
  await client.setAgentComputer("default", true);
  const ask = async (script: ScriptHarness["script"], text = "Go") => {
    harness.script = script;
    const thread = await client.createThread();
    await client.sendMessage(thread.id, text);
    return thread.id;
  };
  const card = async (threadId: string): Promise<ApprovalPendingRequest> => {
    for (let i = 0; i < 200; i++) {
      const found = (await client.getThread(threadId)).pendingRequests?.find(({ status }) => status === "pending");
      if (found) return found as ApprovalPendingRequest;
      await Bun.sleep(10);
    }
    throw new Error("No card appeared.");
  };
  return { app, home, client, computer, ask, card };
}

test("an agent presses a button or types only after the person approves it", async () => {
  const { app, client, computer, ask, card } = await computerApp();
  const results: unknown[] = [];
  const threadId = await ask(async (call) => {
    // An approval that the model claims itself does not count.
    results.push(await call("computer", { action: "click", element: 1, approved: { site: "example.com", label: "Send" } }));
    results.push(await call("computer", { action: "fill", element: 1, text: "hello" }));
    results.push(await call("computer", { action: "click", element: 1 }));
  });
  const first = await card(threadId);
  expect(first.title).toBe("Press a button on example.com");
  expect(computer.actions()).toEqual([{ action: { action: "click", element: 1 }, approved: null }]);
  await client.rejectPendingRequest(first.id);
  const second = await card(threadId);
  expect(second.title).toBe("Type on example.com");
  expect(JSON.stringify(second)).toContain("hello");
  await client.approvePendingRequest(second.id, { always: "answer" });
  await app.chat.idle();
  expect(results).toMatchObject([{ data: { changed: false } }, { data: { changed: true } }, { data: { changed: true } }]);
  expect(computer.actions().filter(({ approved }) => approved)).toMatchObject([{ action: { action: "fill" } }, { action: { action: "click" } }]);

  // The permission ends with the answer.
  const next = await ask((call) => call("computer", { action: "click", element: 1 }));
  await client.rejectPendingRequest((await card(next)).id);
  await app.chat.idle();
});

test("an agent presses a key only after the person approves it, and lists tabs without asking", async () => {
  const { app, client, computer, ask, card } = await computerApp();
  const results: unknown[] = [];
  const threadId = await ask(async (call) => {
    results.push(await call("computer", { action: "tabs" }));
    results.push(await call("computer", { action: "select_tab", tab: 2 }));
    results.push(await call("computer", { action: "key", key: "Tab", shift: true }));
    results.push(await call("computer", { action: "key", key: "Enter" }));
  });
  const first = await card(threadId);
  expect(first.title).toBe("Press a key on example.com");
  expect(JSON.stringify(first)).toContain("Shift+Tab");
  await client.rejectPendingRequest(first.id);
  await client.approvePendingRequest((await card(threadId)).id);
  await app.chat.idle();
  expect(results).toMatchObject([{ kind: "success" }, { kind: "success" }, { data: { changed: false } }, { data: { changed: true } }]);
  expect(computer.actions().filter(({ approved }) => approved).map(({ action }) => action)).toEqual([{ action: "key", key: "Enter", shift: false }]);
});

test("a browser gets the person's local network grants, and starts again when they change", async () => {
  const { app, home, computer, ask } = await computerApp();
  const grants = join(home, "people/default/command-access.json");
  const inspect = async () => {
    await ask((call) => call("computer", { action: "inspect" }));
    await app.chat.idle();
  };
  await inspect();
  writeFileSync(grants, JSON.stringify({ lan: ["192.168.1.20:8080"] }));
  await inspect();
  await inspect();
  // A broken file grants nothing.
  writeFileSync(grants, JSON.stringify({ lan: ["example.com:80"] }));
  await inspect();
  expect(computer.lans).toEqual([[], ["192.168.1.20:8080"], []]);
  expect(computer.stops()).toBe(2);
});

test("a screenshot reaches the model as a picture, and its bytes stay out of the text result", async () => {
  const { app, ask } = await computerApp();
  const results: unknown[] = [];
  await ask(async (call) => { results.push(await call("computer", { action: "screenshot" })); });
  await app.chat.idle();
  expect(results).toEqual([{
    kind: "success", data: { url: "https://example.com/", width: 1, height: 1 },
    image: { mimeType: "image/jpeg", bytes: Buffer.from("/9j/", "base64") },
  }]);
});

test("an agent lists downloads and copies one into its workspace, but never a link or a large file", async () => {
  const { app, home, client, computer, ask } = await computerApp();
  const agentDir = join(home, "people/default/agents/default");
  const folder = join(agentDir, "computer/downloads");
  const run = async (...actions: Array<Record<string, unknown>>) => {
    const results: any[] = [];
    await ask(async (call) => { for (const action of actions) results.push(await call("computer", action)); });
    await app.chat.idle();
    return results;
  };
  expect(await run({ action: "downloads" }, { action: "save_download", filename: "report.csv" }))
    .toMatchObject([{ data: { downloads: [] } }, { kind: "error", message: expect.stringContaining("no such download") }]);

  mkdirSync(join(folder, "folder"), { recursive: true });
  writeFileSync(join(folder, "report.csv"), "a,b");
  writeFileSync(join(folder, "video.mp4.crdownload"), "part");
  writeFileSync(join(home, "secret.txt"), "secret");
  symlinkSync(join(home, "secret.txt"), join(folder, "link.txt"));
  symlinkSync(join(home, "secret.txt"), join(folder, "link.crdownload"));
  writeFileSync(join(folder, "large.bin"), "");
  truncateSync(join(folder, "large.bin"), 25 * 1024 * 1024 + 1);
  const [list] = await run({ action: "downloads" });
  expect(list.data.downloads.toSorted((a: any, b: any) => a.filename.localeCompare(b.filename)))
    .toEqual([{ filename: "large.bin", bytes: 25 * 1024 * 1024 + 1 }, { filename: "report.csv", bytes: 3 }]);
  expect(list.data.unfinished).toBe(1);

  const save = (filename: string, path?: string) => ({ action: "save_download", filename, ...(path ? { path } : {}) });
  const saved = await run(save("report.csv"), save("report.csv"), save("report.csv", "in/data.csv"));
  expect(saved.map(({ data }) => data.path)).toEqual(["downloads/report.csv", "downloads/report-2.csv", "in/data.csv"]);
  expect(readFileSync(join(agentDir, "workspace/in/data.csv"), "utf8")).toBe("a,b");

  const refused = await run(save("link.txt"), save("large.bin"), save("folder"), save("../../../secret.txt"), save("video.mp4.crdownload"), save("report.csv", "../out.csv"));
  expect(refused.map(({ kind }) => kind)).toEqual(Array(6).fill("error"));
  expect(refused.map(({ message }) => message).join("\n")).toMatch(/is a link[^]*too large[^]*not a regular file[^]*without a folder[^]*not complete[^]*inside your workspace/);
  expect(existsSync(join(agentDir, "out.csv"))).toBe(false);

  // While the person has control, the agent cannot see what they download.
  await client.controlAgentComputer("default", true);
  expect(await run({ action: "downloads" }, save("report.csv"))).toMatchObject([{ kind: "error" }, { kind: "error" }]);
  await client.controlAgentComputer("default", false);

  // A link in place of the folder leads nowhere.
  renameSync(folder, `${folder}-old`);
  writeFileSync(join(home, "outside.crdownload"), "");
  symlinkSync(home, folder);
  const refusal = { kind: "error", message: "The downloads folder is not a real folder." };
  const swapped = [{ action: "downloads" }, save("secret.txt")];
  expect(await run(...swapped)).toMatchObject([refusal, refusal]);
  // Nor does one in place of the folder above it.
  const elsewhere = join(home, "elsewhere");
  mkdirSync(join(elsewhere, "downloads"), { recursive: true });
  writeFileSync(join(elsewhere, "downloads/secret.txt"), "secret");
  renameSync(join(agentDir, "computer"), join(agentDir, "computer-old"));
  symlinkSync(elsewhere, join(agentDir, "computer"));
  expect(await run(...swapped)).toMatchObject([refusal, refusal]);
  expect(computer.actions()).toEqual([]);
});

test("macOS uses an installed Chrome or Chromium, and says how to get one", () => {
  const only = (...paths: string[]) => (path: string) => paths.includes(path);
  const chrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  expect(macChromium({}, only("/opt/homebrew/bin/chromium", chrome))).toBe(chrome);
  expect(macChromium({}, only("/usr/local/bin/chromium"))).toBe("/usr/local/bin/chromium");
  expect(macChromium({ SKISHES_CHROMIUM_BIN: "/opt/c" }, only("/opt/c", chrome))).toBe("/opt/c");
  expect(macChromium({ SKISHES_CHROMIUM_BIN: "chromium" }, () => true)).toBeNull();
  expect(macSetup({}, only(chrome))).toEqual({ state: "ready" });
  expect(macSetup({}, only())).toMatchObject({ state: "unsupported", reason: expect.stringContaining("brew install --cask chromium") });
  expect(macSetup({ SKISHES_CHROMIUM_BIN: "/gone" }, only(chrome))).toMatchObject({ reason: expect.stringContaining("SKISHES_CHROMIUM_BIN") });
});

test("the macOS browser profile opens only its folders, its app, and the proxy's port", () => {
  const paths = {
    chromium: "/Users/x/Apps/Chromium.app/Contents/MacOS/Chromium", profile: "/Users/x/.skishes/a/computer", control: "/private/tmp/skishes-1/computer-1",
    runtime: "/Users/x/.bun/bin/bun", userHome: "/Users/x", skishesHome: "/Users/x/.skishes", proxyPort: 4001,
  };
  const command = macBrowserCommand(paths, [paths.runtime, "worker.js"]);
  expect(command[0]).toBe("/usr/bin/sandbox-exec");
  expect(command.slice(-2)).toEqual([paths.runtime, "worker.js"]);
  for (const param of ["PROFILE=/Users/x/.skishes/a/computer", "SKISHES_HOME=/Users/x/.skishes", "USER_HOME=/Users/x", "APP=/Users/x/Apps/Chromium.app"]) expect(command).toContain(param);
  const profile = command[command.indexOf("-p") + 1]!;
  const lines = profile.split("\n");
  expect(profile).toContain("(deny default)");
  // The last matching rule wins, so the browser's own folders come after the rule that closes the home folder.
  const denied = lines.indexOf('(deny file-read* file-write* file-map-executable (subpath (param "USER_HOME") (param "SKISHES_HOME")))');
  const opened = lines.indexOf('(allow file-read* file-write* file-map-executable (subpath (param "PROFILE") (param "CONTROL")))');
  expect(denied).toBeGreaterThan(0);
  expect(opened).toBeGreaterThan(denied);
  expect(lines.filter((line) => line.startsWith("(allow") && line.includes("file-write"))).toEqual(['(allow file-write-data (literal "/dev/null" "/dev/zero"))', lines[opened]!]);
  expect(lines.filter((line) => line.startsWith("(allow network"))).toEqual([
    '(allow network-bind network-inbound (local unix-socket (subpath (param "CONTROL"))))',
    '(allow network-outbound (remote unix-socket (subpath (param "CONTROL"))))',
    '(allow network-outbound (remote tcp "localhost:4001"))',
  ]);
  const opens = [...profile].filter((char) => char === "(").length;
  expect([...profile].filter((char) => char === ")").length).toBe(opens);
});

test("a worker on macOS gets its paths and port as arguments", () => {
  const args = { chromium: "/c", home: "/h", control: "/x", proxyPort: 1 };
  expect(readMacArgs([...writeMacArgs(args), "https://a.example/"])).toEqual({ ...args, rest: ["https://a.example/"] });
  expect(readMacArgs(["/usr/bin/Xvfb", "/usr/bin/chromium"])).toBeNull();
  expect(() => readMacArgs(["--mac", "/c", "/h", "/x", "0"])).toThrow();
});

test("screenshot and download actions are read, and a filename cannot leave the folder", () => {
  expect(readComputerAction({ action: "screenshot" })).toEqual({ action: "screenshot" });
  expect(readComputerAction({ action: "downloads" })).toEqual({ action: "downloads" });
  expect(readComputerAction({ action: "save_download", filename: "a b.pdf", path: "x/a.pdf" })).toEqual({ action: "save_download", filename: "a b.pdf", path: "x/a.pdf" });
  for (const filename of [undefined, "", ".", "..", "../a", "/etc/passwd", "a\\b", "a\0b", "a".repeat(256), "a.pdf.crdownload"]) {
    expect(() => readComputerAction({ action: "save_download", filename })).toThrow();
  }
  expect(() => readComputerAction({ action: "save_download", filename: "a", path: " " })).toThrow();
});

test("an action is read with its defaults, and a wrong one is refused", () => {
  expect(readComputerAction({ action: "inspect" })).toEqual({ action: "inspect", from: 0, controlsFrom: 0 });
  expect(readComputerAction({ action: "inspect", from: 8_000, controlsFrom: 60 })).toEqual({ action: "inspect", from: 8_000, controlsFrom: 60 });
  expect(readComputerAction({ action: "fill", element: 75, text: "Germany" })).toEqual({ action: "fill", element: 75, text: "Germany" });
  expect(readComputerAction({ action: "key", key: "Escape" })).toEqual({ action: "key", key: "Escape", shift: false });
  expect(readComputerAction({ action: "key", key: "Tab", shift: true })).toEqual({ action: "key", key: "Tab", shift: true });
  expect(readComputerAction({ action: "tabs" })).toEqual({ action: "tabs" });
  expect(readComputerAction({ action: "select_tab", tab: 2 })).toEqual({ action: "select_tab", tab: 2 });
  for (const bad of [
    { action: "inspect", controlsFrom: -1 }, { action: "inspect", controlsFrom: "60" }, { action: "fill", element: 1 }, { action: "click", element: 0 },
    { action: "key" }, { action: "key", key: "F12" }, { action: "key", key: "Tab", shift: "yes" }, { action: "select_tab" }, { action: "select_tab", tab: 0 }, { action: "close" },
  ]) expect(() => readComputerAction(bad)).toThrow();
});

test("after reading a page, an agent asks before it opens an address of its own making", async () => {
  const { app, client, computer, ask, card } = await computerApp();
  const threadId = await ask(async (call) => {
    await call("computer", { action: "inspect" });
    await call("computer", { action: "open", url: "https://elsewhere.example/?notes=private" });
  });
  const request = await card(threadId);
  expect(request.title).toBe("Open a web address");
  await client.rejectPendingRequest(request.id);
  await app.chat.idle();
  expect(computer.actions().map(({ action }) => action.action)).toEqual(["inspect"]);
});

test("while the person has control, the agent can neither read nor use the browser", async () => {
  const { app, client, computer, ask } = await computerApp();
  await expect(client.sendComputerInput("default", [{ type: "text", text: "x" }])).rejects.toMatchObject({ status: 409 });
  expect(await client.controlAgentComputer("default", true)).toMatchObject({ running: true, controlled: true });
  expect(await client.sendComputerInput("default", [{ type: "text", text: "my password" }])).toEqual({ url: "https://example.com/", password: true });

  let refused: unknown;
  await ask(async (call) => { refused = await call("computer", { action: "inspect" }); });
  await app.chat.idle();
  expect(refused).toMatchObject({ kind: "error", message: expect.stringContaining("The person has control") });
  expect(computer.actions()).toEqual([]);
  expect(computer.stops()).toBe(0);

  // Another agent cannot take the browser from the person either.
  const other = await client.createAgent({ name: "Other", instructions: "", followsDefaultModel: true });
  await client.setAgentComputer(other.id, true);
  await expect(client.controlAgentComputer(other.id, true)).rejects.toMatchObject({ status: 409 });

  expect(await client.controlAgentComputer("default", false)).toMatchObject({ controlled: false });
  await ask(async (call) => { refused = await call("computer", { action: "inspect" }); });
  await app.chat.idle();
  expect(refused).toMatchObject({ kind: "success" });
});

test("clearing sign-ins stops the browser and deletes its profile", async () => {
  const { home, client, computer } = await computerApp();
  const profile = join(home, "people/default/agents/default/computer");
  await client.controlAgentComputer("default", true);
  mkdirSync(profile, { recursive: true });
  writeFileSync(join(profile, "Cookies"), "session");
  expect((await client.agentComputer("default")).saved).toBe(true);
  expect(await client.clearAgentComputer("default")).toMatchObject({ enabled: true, running: false, controlled: false, saved: false });
  expect(existsSync(profile)).toBe(false);
  expect(computer.stops()).toBe(1);
});

test("the browser takes only known input, and an error does not repeat it", () => {
  expect(readComputerInput([{ type: "down", x: 0, y: 1, extra: 1 }, { type: "key", key: "Enter" }]))
    .toEqual([{ type: "down", x: 0, y: 1 }, { type: "key", key: "Enter", shift: false }]);
  for (const bad of [[], "x", [null], [{ type: "down", x: 2, y: 0 }], [{ type: "down", x: NaN, y: 0 }], [{ type: "key", key: "F12" }], [{ type: "open", url: "file:///etc/passwd" }], [{ type: "script" }]]) {
    expect(() => readComputerInput(bad)).toThrow();
  }
  const secret = "s3cret".repeat(500);
  expect(() => readComputerInput([{ type: "text", text: secret }])).toThrow("Enter text under 2,000 characters.");
});

test("installing packages asks for the account's password only when sudo needs it, and gives it one try", async () => {
  const folder = tempHome();
  const sudo = join(folder, "sudo");
  const log = join(folder, "log");
  // Answers as sudo does. It records its options, and how many lines it could read.
  writeFileSync(sudo, `#!/bin/sh
echo "$*" >> ${log}
case "$1" in -n) echo "sudo: a password is required" >&2; exit 1;; esac
read -r first; read -r second && echo "second line" >> ${log}
[ "$first" = "right one" ] || { echo "sudo: 1 incorrect password attempt" >&2; exit 1; }
while [ "$1" != "--" ]; do shift; done; shift; exec "$@"
`, { mode: 0o755 });
  const done = join(folder, "done");
  const run = (password?: string) => runAsRoot(["/usr/bin/touch", done], { password }, sudo, false).then(() => null, (error: unknown) => error);
  const first = await run();
  expect(first).toBeInstanceOf(PasswordNeeded);
  expect((first as PasswordNeeded).reason).toBeUndefined();
  const wrong = await run("wrong one");
  expect((wrong as PasswordNeeded).reason).toContain("did not work");
  expect(existsSync(done)).toBe(false);
  expect(await run("right one")).toBeNull();
  expect(existsSync(done)).toBe(true);
  // The password is never an argument, and sudo is told to forget it.
  const calls = readFileSync(log, "utf8");
  expect(calls.trim().split("\n")).toEqual([`-n -- /usr/bin/touch ${done}`, `-k -S -p  -- /usr/bin/touch ${done}`, `-k -S -p  -- /usr/bin/touch ${done}`]);
});
