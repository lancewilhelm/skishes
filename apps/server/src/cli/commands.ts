import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { createInterface } from "node:readline/promises";
import {
  isMemoryBlock,
  memoryBlockLabel,
  type Activity,
  type HarnessInfo,
  type Message,
  SkishesApiError,
  SkishesClient,
} from "@skishes/protocol";
import { resolvePaths, resolveServerUrl } from "../config.ts";
import { ChatGptAuth } from "../harness/chatgpt/auth.ts";
import { streamAnswer, type AnswerOutput } from "./stream.ts";

const tty = process.stdout.isTTY === true;
const dim = (text: string) => (tty ? `\x1b[2m${text}\x1b[22m` : text);
const bold = (text: string) => (tty ? `\x1b[1m${text}\x1b[22m` : text);

function readSavedCliToken(): string | null {
  if (process.env.SKISHES_TOKEN?.trim()) return process.env.SKISHES_TOKEN.trim();
  const path = resolvePaths().cliSession;
  if (!existsSync(path)) return null;
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as { token?: unknown };
    return typeof parsed.token === "string" && parsed.token.trim() ? parsed.token.trim() : null;
  } catch {
    return null;
  }
}

function saveCliToken(token: string, username: string): void {
  const path = resolvePaths().cliSession;
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, JSON.stringify({ token, username, savedAt: Date.now() }, null, 2) + "\n", { mode: 0o600 });
  try {
    chmodSync(path, 0o600);
  } catch {
    // Best-effort on filesystems that ignore chmod.
  }
}

function clearCliToken(): void {
  const path = resolvePaths().cliSession;
  if (existsSync(path)) rmSync(path, { force: true });
}

function client(url = resolveServerUrl()): SkishesClient {
  return new SkishesClient(url, undefined, { token: readSavedCliToken() });
}

/** Fails with a helpful message when the host is not running. */
export async function connect(url?: string): Promise<SkishesClient> {
  const api = client(url);
  try {
    await api.health();
  } catch (error) {
    if (error instanceof SkishesApiError) throw error;
    throw new CliError(`Skishes is not running at ${api.baseUrl}. Start it with \`skishes serve\`.`);
  }
  return api;
}

export class CliError extends Error {}

const terminalOutput: AnswerOutput = {
  text: (chunk) => process.stdout.write(chunk),
  activity: (activity: Activity) => {
    const mark = activity.status === "failed" ? "✗" : "·";
    process.stderr.write(dim(`${mark} ${activity.title}\n`));
  },
};

function finishAnswer(message: Message): void {
  if (message.text && !message.text.endsWith("\n")) process.stdout.write("\n");
  if (message.status === "failed") process.stderr.write(`Skishes could not answer: ${message.error}\n`);
  if (message.status === "interrupted") process.stderr.write(dim("Stopped.\n"));
}

/** Reads --agent, --harness, and --model, which choose who answers a new conversation. */
interface CliChoice {
  agentId?: string;
  harness?: string;
  model?: string;
  effort?: string;
  fast?: boolean;
}

function readChoice(args: string[], i: number, choice: CliChoice): number {
  const flag = args[i];
  if (flag === "--agent") choice.agentId = args[++i];
  else if (flag === "--harness") choice.harness = args[++i];
  else if (flag === "--model") choice.model = args[++i];
  else if (flag === "--effort") choice.effort = args[++i];
  else if (flag === "--fast") choice.fast = true;
  else if (flag === "--no-fast") choice.fast = false;
  else return -1;
  return i;
}

/**
 * Opens a locked Skish for this CLI session, asking for the private passcode in the terminal.
 * Does nothing for any other Skish. A Skish locks again after 5 idle minutes, as in the web app.
 */
async function unlockIfLocked(api: SkishesClient, agentId: string | undefined): Promise<void> {
  if (!agentId) return;
  const agent = (await api.listAgents()).find((item) => item.id === agentId);
  if (!agent?.locked || agent.unlocked) return;
  if (!process.stdin.isTTY) throw new CliError(`${agent.name} is locked. Run this in a terminal to type your private passcode.`);
  for (;;) {
    const passcode = await readHidden(`Private passcode for ${agent.name}: `);
    try {
      await api.unlockAgent(agent.id, passcode);
      return;
    } catch (error) {
      if (!(error instanceof SkishesApiError) || error.status !== 400) throw error;
      process.stderr.write(`${error.message}\n`);
    }
  }
}

/** A thread that this session cannot find may belong to a locked Skish, which `--agent` unlocks. */
async function lockedThreadHint(api: SkishesClient, error: unknown): Promise<never> {
  if (error instanceof SkishesApiError && error.status === 404 && (await api.listAgents()).some((agent) => agent.locked && !agent.unlocked)) {
    throw new CliError("That conversation does not exist, or it belongs to a locked Skish. Pass --agent <id> to unlock that Skish first.");
  }
  throw error;
}

/** Reads a line without showing it, for a passcode. */
function readHidden(prompt: string): Promise<string> {
  process.stdout.write(prompt);
  const stdin = process.stdin;
  stdin.setRawMode(true);
  stdin.resume();
  stdin.setEncoding("utf8");
  return new Promise((resolve, reject) => {
    let value = "";
    const finish = () => {
      stdin.off("data", onData);
      stdin.setRawMode(false);
      stdin.pause();
      process.stdout.write("\n");
    };
    const onData = (chunk: string) => {
      for (const char of chunk) {
        if (char === "\r" || char === "\n") {
          finish();
          resolve(value);
          return;
        }
        if (char === "\u0003") {
          finish();
          reject(new CliError("Cancelled."));
          return;
        }
        value = char === "\u007f" || char === "\b" ? value.slice(0, -1) : value + char;
      }
    };
    stdin.on("data", onData);
  });
}

export async function ask(args: string[]): Promise<number> {
  let threadId: string | null = null;
  const choice: CliChoice = {};
  const words: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--thread") {
      threadId = args[++i]?.trim() || null;
      if (!threadId) throw new CliError("--thread needs a thread ID. Run skishes threads to list them.");
    } else {
      const next = readChoice(args, i, choice);
      if (next >= 0) i = next;
      else words.push(args[i]!);
    }
  }
  const question = words.join(" ").trim() || (process.stdin.isTTY ? "" : await Bun.stdin.text());
  if (!question.trim()) throw new CliError('Ask a question, for example: skishes ask "Is it going to rain today?"');

  const api = await connect();
  await unlockIfLocked(api, choice.agentId);
  if (threadId) {
    const { agentId: _agentId, ...change } = choice;
    if (Object.keys(change).length > 0) await api.updateThread(threadId, change).catch((error) => lockedThreadHint(api, error));
    else await api.getThread(threadId).catch((error) => lockedThreadHint(api, error));
  }
  threadId ??= (await api.createThread(choice)).id;
  const stop = new AbortController();
  process.once("SIGINT", () => stop.abort());
  const message = await streamAnswer(api, threadId, question, terminalOutput, stop.signal);
  finishAnswer(message);
  process.stderr.write(dim(`Continue with: skishes chat ${threadId}\n`));
  return message.status === "failed" ? 1 : 0;
}

export async function chat(args: string[]): Promise<number> {
  const api = await connect();
  const choice: CliChoice = {};
  let threadId: string | null = null;
  for (let i = 0; i < args.length; i++) {
    const next = readChoice(args, i, choice);
    if (next >= 0) i = next;
    else threadId = args[i] ?? null;
  }
  await unlockIfLocked(api, choice.agentId);
  if (threadId) {
    const detail = await api.getThread(threadId).catch((error) => lockedThreadHint(api, error));
    process.stdout.write(dim(`Continuing "${detail.thread.title}"\n`));
  }
  process.stdout.write(dim("Type a message. /new starts a new chat, /exit quits.\n"));

  const rl = createInterface({ input: process.stdin, output: process.stdout });
  let current: AbortController | null = null;
  rl.on("SIGINT", () => {
    if (current) current.abort();
    else rl.close();
  });

  try {
    for (;;) {
      let line: string;
      try {
        line = (await rl.question(bold("› "))).trim();
      } catch {
        break;
      }
      if (!line) continue;
      if (line === "/exit" || line === "/quit") break;
      if (line === "/new") {
        threadId = null;
        process.stdout.write(dim("Started a new chat.\n"));
        continue;
      }
      current = new AbortController();
      try {
        threadId ??= (await api.createThread(choice)).id;
        finishAnswer(await streamAnswer(api, threadId, line, terminalOutput, current.signal));
      } catch (error) {
        // A locked Skish that locked itself while idle asks for the passcode again.
        const agentId = choice.agentId;
        const locked = error instanceof SkishesApiError && (error.status === 423 || error.status === 404) && agentId !== undefined &&
          (await api.listAgents()).some((agent) => agent.id === agentId && agent.locked && !agent.unlocked);
        if (locked) {
          rl.pause();
          try {
            await unlockIfLocked(api, choice.agentId);
          } finally {
            rl.resume();
          }
          process.stderr.write(dim("Unlocked. Send your message again.\n"));
          continue;
        }
        process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      } finally {
        current = null;
      }
    }
  } finally {
    rl.close();
  }
  return 0;
}

export async function threads(): Promise<number> {
  const api = await connect();
  const list = await api.listThreads();
  if (list.length === 0) {
    process.stdout.write("No conversations yet.\n");
    return 0;
  }
  for (const thread of list) {
    const when = new Date(thread.updatedAt).toLocaleString();
    process.stdout.write(`${thread.id}  ${dim(when)}  ${thread.title}\n`);
  }
  return 0;
}

export async function status(): Promise<number> {
  const api = client();
  try {
    const health = await api.health();
    process.stdout.write(`Skishes ${health.version} is running at ${api.baseUrl}\n`);
  } catch {
    process.stdout.write(`Skishes is not running at ${api.baseUrl}.\n`);
    return 1;
  }
  let harnesses: HarnessInfo[];
  try {
    harnesses = await api.listHarnesses();
  } catch (error) {
    if (error instanceof SkishesApiError && error.status === 401) {
      process.stdout.write(dim("  Sign in with `skishes auth login` to see the providers.\n"));
      return 0;
    }
    throw error;
  }
  for (const harness of harnesses) {
    const state = harness.ready ? "ready" : `not ready: ${harness.detail ?? "unknown reason"}`;
    process.stdout.write(`  ${harness.label} via ${harness.program}: ${state}\n`);
    if (harness.note) process.stdout.write(dim(`    ${harness.note}\n`));
  }
  return 0;
}

/** Signs Skishes' own agent loop in to ChatGPT with a device code, which works over SSH too. */
export async function login(args: string[]): Promise<number> {
  if (args[0] !== "chatgpt") throw new CliError("Usage: skishes login chatgpt");
  const auth = new ChatGptAuth({ file: resolvePaths().chatgptAuth });
  const { url, code, done } = await auth.startLogin();
  process.stdout.write(`To sign Skishes in to ChatGPT, open ${url}\nand enter the code ${code}\n\nWaiting for you to finish…\n`);
  try {
    await done;
  } catch (error) {
    throw new CliError(error instanceof Error ? error.message : String(error));
  }
  const account = auth.account();
  process.stdout.write(`Signed in${account ? ` as ${account}` : ""}.\n`);
  return 0;
}

const MEMORY_HELP = `Usage:
  skishes memory [list] [--agent <id>]
  skishes memory add [--agent <id>] <notes|profile> "<text>"
  skishes memory edit <id> "<text>"
  skishes memory rm <id>
  skishes memory approve <id> ["<text>"]
  skishes memory reject <id>
  skishes memory limits [--agent <id>] [--notes <chars>] [--profile <chars>] [--nudge <count>]

About you is yours, and all of your agents share it, so --profile changes it for every agent.
Skish notes, --notes, and --nudge belong to one agent.
`;

export async function memory(args: string[]): Promise<number> {
  let chosenAgent: string | undefined;
  let notesLimit: number | undefined;
  let profileLimit: number | undefined;
  let nudgeInterval: number | undefined;
  const rest: string[] = [];

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--agent") chosenAgent = args[++i] ?? chosenAgent;
    else if (arg === "--notes") notesLimit = parseIntFlag("--notes", args[++i]);
    else if (arg === "--profile") profileLimit = parseIntFlag("--profile", args[++i]);
    else if (arg === "--nudge") nudgeInterval = parseIntFlag("--nudge", args[++i]);
    else rest.push(arg);
  }

  const [sub = "list", ...subArgs] = rest;
  if (sub === "help" || sub === "--help" || sub === "-h") {
    process.stdout.write(MEMORY_HELP);
    return 0;
  }

  const api = await connect();
  // Without --agent, the command uses the person's first agent, as the web app lists them.
  const agentId = chosenAgent ?? (await api.listAgents())[0]?.id;
  if (!agentId) throw new CliError("You have no agents yet. Create one in the web app first.");
  // Runs a subcommand on the memory that its first argument names, and reports what it did.
  const change = async (usage: string, ready: boolean, run: (id: string) => Promise<unknown>, done: string) => {
    if (!subArgs[0] || !ready) throw new CliError(usage);
    const id = await resolveMemoryId(api, agentId, subArgs[0]);
    await run(id);
    process.stdout.write(`${done} ${id.slice(0, 8)}.\n`);
    return 0;
  };

  switch (sub) {
    case "list": {
      const snap = await api.getAgentMemory(agentId);
      process.stdout.write(
        bold(`Memory for ${snap.agentId}`) +
          dim(
            `  (About you ${snap.usage.profile.used}/${snap.usage.profile.limit} chars · Skish notes ${snap.usage.notes.used}/${snap.usage.notes.limit} chars · Reminder ${reminderLabel(snap.settings.nudgeInterval)})\n`,
          ),
      );
      if (snap.proposed.length > 0) {
        process.stdout.write(`\n${bold("Pending proposals")}\n`);
        for (const item of snap.proposed) {
          const action = item.proposedAction ?? "add";
          process.stdout.write(
            `  ${item.id.slice(0, 8)}  [${action} · ${memoryBlockLabel(item.block)}]  ${item.text}\n`,
          );
          if (item.targetText) process.stdout.write(dim(`    replaces: ${item.targetText}\n`));
          if (item.flaggedReason) process.stdout.write(dim(`    warning: ${item.flaggedReason}\n`));
        }
      }
      for (const block of ["profile", "notes"] as const) {
        const items = snap.active.filter((e) => e.block === block);
        process.stdout.write(`\n${bold(memoryBlockLabel(block))}${block === "profile" ? dim("  (shared by all of your agents)") : ""}\n`);
        if (items.length === 0) {
          process.stdout.write(dim("  (empty)\n"));
        } else {
          for (const item of items) {
            process.stdout.write(`  ${item.id.slice(0, 8)}  ${item.text}\n`);
            if (item.flaggedReason) {
              process.stdout.write(dim(`    [withheld from model: ${item.flaggedReason}]\n`));
            }
          }
        }
      }
      return 0;
    }
    case "add": {
      const [block, ...words] = subArgs;
      const text = words.join(" ").trim();
      if (!isMemoryBlock(block) || !text) {
        throw new CliError('Usage: skishes memory add [--agent <id>] <notes|profile> "<text>"');
      }
      const created = await api.createMemory(agentId, { block, text });
      process.stdout.write(`Saved ${created.id.slice(0, 8)} in ${memoryBlockLabel(block)}.\n`);
      return 0;
    }
    case "edit": {
      const text = subArgs.slice(1).join(" ").trim();
      return change('Usage: skishes memory edit <id> "<text>"', text !== "", (id) => api.updateMemory(id, { text }), "Updated");
    }
    case "rm":
    case "remove":
    case "delete":
      return change("Usage: skishes memory rm <id>", true, (id) => api.deleteMemory(id), "Removed");
    case "approve": {
      const edited = subArgs.slice(1).join(" ").trim();
      return change('Usage: skishes memory approve <id> ["<text>"]', true, (id) => api.approveMemory(id, edited ? { text: edited } : {}), "Approved");
    }
    case "reject":
      return change("Usage: skishes memory reject <id>", true, (id) => api.rejectMemory(id), "Rejected");
    case "limits": {
      const patch = {
        ...(notesLimit !== undefined ? { notesLimit } : {}),
        ...(nudgeInterval !== undefined ? { nudgeInterval } : {}),
      };
      if (profileLimit !== undefined) await api.updateMemorySettings({ profileLimit });
      if (Object.keys(patch).length > 0) {
        await api.updateAgent(agentId, { memory: patch });
      }
      const snap = await api.getAgentMemory(agentId);
      process.stdout.write(
        `About you limit: ${snap.settings.profileLimit} chars (shared by all of your agents)\nSkish notes limit: ${snap.settings.notesLimit} chars\nReminder: ${reminderLabel(snap.settings.nudgeInterval)}\n`,
      );
      return 0;
    }
    default:
      throw new CliError(`Unknown memory subcommand "${sub}".\n\n${MEMORY_HELP}`);
  }
}

function parseIntFlag(flag: string, value: string | undefined): number {
  const n = Number(value);
  if (!value || !Number.isInteger(n)) throw new CliError(`${flag} requires a whole number.`);
  return n;
}

/** Resolves a full memory ID or unique short prefix (such as the 8-char ID printed by `skishes memory list`). */
async function resolveMemoryId(api: SkishesClient, agentId: string, idOrPrefix: string): Promise<string> {
  if (idOrPrefix.length >= 32) return idOrPrefix;
  const snap = await api.getAgentMemory(agentId);
  const all = [...snap.active, ...snap.proposed];
  const matches = all.filter((entry) => entry.id === idOrPrefix || entry.id.startsWith(idOrPrefix));
  if (matches.length === 1) return matches[0]!.id;
  if (matches.length > 1) throw new CliError(`Multiple memories start with "${idOrPrefix}". Pass more characters.`);
  return idOrPrefix;
}

const AUTH_HELP = `Usage:
  skishes auth whoami                           Show the signed-in Skishes account
  skishes auth login [--username <u>] [--password <p>]   Sign the CLI in to a Skishes account
  skishes auth logout                           Sign the CLI out and remove its saved token
`;

export async function auth(args: string[]): Promise<number> {
  const sub = args[0] ?? "whoami";
  if (sub === "help" || sub === "--help" || sub === "-h") {
    process.stdout.write(AUTH_HELP);
    return 0;
  }

  const api = await connect();

  if (sub === "whoami") {
    const status = await api.authStatus();
    if (!status.authenticated || !status.person) {
      process.stdout.write("Not signed in. Run `skishes auth login` to sign in.\n");
      return 1;
    }
    const mode = status.authRequired ? "signed in" : "local single-user mode";
    process.stdout.write(`${status.person.name} (@${status.person.username}, ${status.person.role}) — ${mode}\n`);
    return 0;
  }

  if (sub === "logout") {
    try {
      await api.logout();
    } catch {
      // Clear local token even if server session already expired.
    }
    clearCliToken();
    process.stdout.write("Signed out of the Skishes CLI.\n");
    return 0;
  }

  if (sub === "login") {
    let username = "";
    let password = "";
    for (let i = 1; i < args.length; i++) {
      if (args[i] === "--username") username = args[++i] ?? "";
      else if (args[i] === "--password") password = args[++i] ?? "";
    }
    if (!username || !password) {
      if (!process.stdin.isTTY) {
        throw new CliError("Pass --username and --password when running without a TTY.");
      }
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      try {
        if (!username) username = (await rl.question("Username: ")).trim();
        if (!password) password = await rl.question("Password: ");
      } finally {
        rl.close();
      }
    }
    const result = await api.login({ username, password, mode: "cli", label: "Skishes CLI" });
    if (!result.token) throw new CliError("Skishes did not return a CLI session token.");
    saveCliToken(result.token, result.person.username);
    process.stdout.write(`Signed in as ${result.person.name} (@${result.person.username}).\n`);
    return 0;
  }

  throw new CliError(`Unknown auth subcommand "${sub}".\n\n${AUTH_HELP}`);
}

function reminderLabel(interval: number): string {
  if (interval === 0) return "off";
  return interval === 1 ? "every message" : `every ${interval} messages`;
}
