import { expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SkishesClient, type ApprovalPendingRequest } from "@skishes/protocol";
import { readComputerAction, readComputerInput } from "../src/computers/actions.ts";
import { PasswordNeeded, runAsRoot } from "../src/computers/install.ts";
import type { ComputerHost, DesktopProcess } from "../src/computers/service.ts";
import { FakeHarness } from "../src/harness/fake.ts";
import type { TurnRequest } from "../src/harness/types.ts";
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
