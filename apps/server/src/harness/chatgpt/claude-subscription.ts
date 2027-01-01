import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HarnessInfo, LoginStart, ModelInfo, ProviderUsage, UsageWindow } from "@skishes/protocol";
import { isOverflowErrorMessage } from "../../compaction.ts";
import { encodeAnthropic, readAnthropicRound } from "./anthropic-codec.ts";
import { OMITTED_DOCUMENT_NOTE } from "./documents.ts";
import { OMITTED_IMAGE_NOTE } from "./images.ts";
import type { LoopItem, ModelCallbacks, ModelRequest, ModelRound, ModelSettings } from "./model-codec.ts";

/** Environment variables that keep Claude Code from sending product telemetry or error reports. */
export const CLAUDE_QUIET_ENV: Record<string, string> = {
  DISABLE_TELEMETRY: "1",
  DISABLE_ERROR_REPORTING: "1",
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
};

const ALL_EFFORTS = ["low", "medium", "high", "xhigh", "max"];
const NO_XHIGH = ["low", "medium", "high", "max"];

/**
 * The models that a Claude plan can use through Claude Code, newest first in each family. Claude Code
 * has no command that lists them, so Skishes keeps this list by hand. Each entry gives the levels that
 * Claude Code passes on as `output_config.effort`, and the level that it sends when none is picked.
 * Haiku 4.5 has no levels: Claude Code gives it a thinking budget instead. No model has a fast mode,
 * because Claude Code turns fast mode off in print mode. The Fable models need usage credits on the
 * Claude account, and Claude Code explains that when a plan has none.
 */
const CLAUDE_MODELS: ModelInfo[] = [
  { id: "claude-fable-5-2", name: "Fable 5.2", efforts: ALL_EFFORTS },
  { id: "claude-opus-5-6", name: "Opus 5.6", efforts: ALL_EFFORTS, defaultEffort: "medium" },
  { id: "claude-opus-5-5", name: "Opus 5.5", efforts: ALL_EFFORTS, defaultEffort: "medium" },
  { id: "claude-opus-5", name: "Opus 5", efforts: ALL_EFFORTS, defaultEffort: "high" },
  { id: "claude-opus-4-8", name: "Opus 4.8", efforts: ALL_EFFORTS, defaultEffort: "high" },
  { id: "claude-opus-4-7", name: "Opus 4.7", efforts: ALL_EFFORTS, defaultEffort: "xhigh" },
  { id: "claude-opus-4-6", name: "Opus 4.6", efforts: NO_XHIGH, defaultEffort: "high" },
  { id: "claude-sonnet-5-5", name: "Sonnet 5.5", efforts: ALL_EFFORTS, defaultEffort: "medium" },
  { id: "claude-sonnet-5", name: "Sonnet 5", efforts: ALL_EFFORTS, defaultEffort: "high" },
  { id: "claude-sonnet-4-6", name: "Sonnet 4.6", efforts: NO_XHIGH, defaultEffort: "high" },
  { id: "claude-haiku-5-5", name: "Haiku 5.5", efforts: ALL_EFFORTS, defaultEffort: "medium" },
  { id: "claude-haiku-4-5", name: "Haiku 4.5" },
];
const DEFAULT_MODEL = "claude-sonnet-5-5";

/**
 * Claude Code's aliases, which Skishes offered before it listed each model. Saved choices of an alias
 * move to the model that the alias pointed to at the time.
 */
const CLAUDE_ALIASES: Record<string, string> = {
  opus: "claude-opus-5-5",
  sonnet: "claude-sonnet-5-5",
  haiku: "claude-haiku-5-5",
};

/** The listed model for a saved Claude Subscription model, which may be an old alias. */
export function claudeModelId(model: string): string {
  return CLAUDE_ALIASES[model] ?? model;
}

const MIN_VERSION = "2.1.337";
const USAGE_TIMEOUT_MS = 15_000;
/** How long Claude Code may go without any output during an answer. */
const IDLE_TIMEOUT_MS = 180_000;
/** The longest that one answer may take, even while Claude Code still writes output. */
const ANSWER_TIMEOUT_MS = 30 * 60_000;
/** Claude Code refuses a settings file over 2 MiB. */
const MAX_SETTINGS_BYTES = 2 * 1024 * 1024;
/** How much of Claude Code's own error text Skishes shows. */
const MAX_DETAIL = 500;
const LOGIN_TIMEOUT_MS = 15 * 60_000;
/** How long Claude Code may take to print its sign-in link, or to check a pasted code. */
const LOGIN_STEP_TIMEOUT_MS = 45_000;
const LOGIN_HINT = "Sign in under Settings → Providers, or run `claude auth login` on the host as the user running Skishes.";
const CLEAN_ENV = ["HOME", "PATH", "USER", "LOGNAME", "SHELL", "TMPDIR", "LANG", "LC_ALL", "CLAUDE_CONFIG_DIR"];

/** Uses the official Claude Code binary as a model client, with history and tools owned by Skishes. */
export class ClaudeSubscription {
  readonly id = "claude-subscription";
  readonly label = "Claude Subscription";
  readonly listModels = CLAUDE_MODELS.map((model) => model.id === DEFAULT_MODEL ? { ...model, isDefault: true } : model);
  private probe?: { expires: number; status: Promise<HarnessInfo> };
  private login?: PendingLogin;

  constructor(private readonly command?: string[], private readonly idleTimeoutMs = IDLE_TIMEOUT_MS) {}

  status(): Promise<HarnessInfo> {
    if (!this.probe || this.probe.expires <= Date.now()) {
      this.probe = { expires: Date.now() + 5_000, status: this.checkStatus() };
    }
    return this.probe.status;
  }

  private async checkStatus(): Promise<HarnessInfo> {
    const base: HarnessInfo = {
      id: this.id,
      label: this.label,
      program: "Claude Code",
      signIn: "machine",
      note: "Uses your Claude plan.",
      ready: false,
    };
    const command = this.command ?? (Bun.which("claude") ? ["claude"] : undefined);
    if (!command) return { ...base, detail: "Install Claude Code on the Skishes host." };
    try {
      const options = { env: claudeEnvironment(), stderr: "ignore" as const, signal: AbortSignal.timeout(5_000) };
      const version = Bun.spawn([...command, "--version"], options);
      const installed = /^\d+\.\d+\.\d+/.exec(await new Response(version.stdout).text())?.[0];
      if (await version.exited !== 0 || !installed) {
        return { ...base, detail: "Skishes could not check the version of Claude Code on the host." };
      }
      if (!Bun.semver.satisfies(installed, `>=${MIN_VERSION}`)) {
        return { ...base, detail: `Claude Code on the Skishes host is ${installed}. Update it to ${MIN_VERSION} or newer.` };
      }
      const auth = Bun.spawn([...command, "auth", "status"], options);
      const status: unknown = await new Response(auth.stdout).json();
      const signedIn = await auth.exited === 0 && Boolean(status && typeof status === "object" &&
        "loggedIn" in status && status.loggedIn === true && "authMethod" in status && status.authMethod === "claude.ai" &&
        "apiProvider" in status && status.apiProvider === "firstParty");
      return signedIn
        ? { ...base, ready: true, signedIn }
        : { ...base, signedIn: false, detail: `Claude Code is not signed in, or its sign-in expired. ${LOGIN_HINT}` };
    } catch {
      return { ...base, detail: `Skishes could not check Claude Code. ${LOGIN_HINT}` };
    }
  }

  /**
   * Starts `claude auth login` and returns its sign-in page. The page shows a code, which
   * `finishLogin` passes to Claude Code. Claude Code gets the tokens and keeps them, so Skishes
   * never sees them. A new sign-in replaces one that is still waiting for its code.
   */
  async startLogin(): Promise<LoginStart> {
    const status = await this.status();
    if (status.signedIn === undefined) throw new Error(status.detail);
    this.cancelLogin();
    const proc = Bun.spawn([...(this.command ?? ["claude"]), "auth", "login", "--claudeai"], {
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
      // The person signs in from their own browser, so Claude Code must not open one on the host.
      env: { ...claudeEnvironment(), BROWSER: "true" },
    });
    const timer = setTimeout(() => proc.kill("SIGKILL"), LOGIN_TIMEOUT_MS);
    const login: PendingLogin = { proc, errors: new Response(proc.stderr).text() };
    this.login = login;
    void proc.exited.then(() => {
      clearTimeout(timer);
      if (this.login === login) this.login = undefined;
    });
    const url = await within(LOGIN_STEP_TIMEOUT_MS, signInPage(proc.stdout));
    if (!url) {
      proc.kill("SIGKILL");
      throw new Error("Claude Code did not give a sign-in link. Run `claude auth login` on the host instead.");
    }
    return { url, pasteCode: true };
  }

  /** Passes the code from the sign-in page to Claude Code, which ends the sign-in either way. */
  async finishLogin(code: string): Promise<void> {
    const login = this.login;
    if (!login) throw new Error("This sign-in is no longer waiting for a code. Start it again.");
    this.login = undefined;
    login.proc.stdin.write(`${code}\n`);
    await login.proc.stdin.end();
    const exit = await within(LOGIN_STEP_TIMEOUT_MS, login.proc.exited);
    if (exit === undefined) {
      login.proc.kill("SIGKILL");
      throw new Error("Claude Code took too long to check the code. Start the sign-in again.");
    }
    this.probe = undefined;
    if (exit !== 0) throw new Error((await login.errors).trim().slice(0, MAX_DETAIL) || "Claude Code did not accept the code. Start the sign-in again.");
  }

  cancelLogin(): void {
    this.login?.proc.kill("SIGKILL");
    this.login = undefined;
  }

  /**
   * Asks Claude Code how much of the plan is used, with the `get_usage` control request that
   * the Agent SDK sends. Claude Code reads it from the Claude account and runs no model.
   */
  async usage(): Promise<ProviderUsage | null> {
    const root = mkdtempSync(join(tmpdir(), "skishes-claude-usage-"));
    const proc = Bun.spawn([
      ...(this.command ?? ["claude"]), "-p",
      "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
      "--setting-sources", "", "--safe-mode", "--strict-mcp-config", "--tools", "",
      "--disable-slash-commands", "--no-session-persistence",
    ], {
      cwd: root,
      stdin: "pipe",
      stdout: "pipe",
      stderr: "ignore",
      signal: AbortSignal.timeout(USAGE_TIMEOUT_MS),
      env: claudeEnvironment(),
    });
    try {
      proc.stdin.write(JSON.stringify({ type: "control_request", request_id: "usage", request: { subtype: "get_usage" } }) + "\n");
      await proc.stdin.flush();
      for await (const line of lines(proc.stdout)) {
        const row: unknown = JSON.parse(line);
        if (!row || typeof row !== "object" || !("type" in row) || row.type !== "control_response") continue;
        const response = "response" in row && row.response && typeof row.response === "object" ? row.response as Record<string, unknown> : {};
        if (response.request_id !== "usage") continue;
        if (response.subtype !== "success") {
          throw new Error(typeof response.error === "string" ? `Claude Code could not read the plan's usage: ${response.error}` : "Claude Code could not read the plan's usage.");
        }
        return claudeUsage(response.response, Date.now());
      }
      throw new Error("Claude Code stopped before it reported the plan's usage.");
    } finally {
      proc.kill("SIGKILL");
      await proc.exited;
      rmSync(root, { recursive: true, force: true });
    }
  }

  async respond(input: ModelRequest, options: ModelSettings, signal: AbortSignal, callbacks: ModelCallbacks): Promise<ModelRound> {
    signal.throwIfAborted();
    const root = mkdtempSync(join(tmpdir(), "skishes-claude-subscription-"));
    const settings = join(root, "settings.json");
    const system = join(root, "system.md");
    const deadline = new AbortController();
    const timers: Timer[] = [];
    try {
      // Replay Skishes' history in the request so that Claude receives the original tool calls and results.
      // Keep the CLI's account, endpoint, and authentication intact.
      writeFileSync(settings, requestSettings(input), { mode: 0o600 });
      writeFileSync(system, input.instructions, { mode: 0o600 });
      const idle = setTimeout(() => deadline.abort(), this.idleTimeoutMs);
      timers.push(idle, setTimeout(() => deadline.abort(), ANSWER_TIMEOUT_MS));
      const proc = Bun.spawn([
        ...(this.command ?? ["claude"]), "-p", "--model", input.model,
        ...(options.effort ? ["--effort", options.effort] : []),
        "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--include-partial-messages",
        "--system-prompt-file", system, "--settings", settings, "--setting-sources", "",
        "--safe-mode", "--restricted", "--strict-mcp-config", "--tools", "", "--disable-slash-commands",
        "--max-turns", "1", "--permission-mode", "dontAsk", "--no-session-persistence",
      ], {
        cwd: root,
        stdin: new Blob([JSON.stringify({
          type: "user", text_not_typed: true,
          message: { role: "user", content: "Continue the supplied Skishes conversation." },
        }) + "\n"]),
        stdout: "pipe",
        stderr: "pipe",
        signal: AbortSignal.any([signal, deadline.signal]),
        env: claudeEnvironment(),
      });
      const errors = new Response(proc.stderr).text();
      try {
        const items: LoopItem[] = [];
        const round = await readAnthropicRound(claudeEvents(onEachChunk(proc.stdout, () => idle.refresh()), errors), { ...callbacks, item: (item) => items.push(item) });
        signal.throwIfAborted();
        const offered = (name: string) => input.tools.some((tool) => tool.name === name) || (input.callable?.includes(name) ?? false);
        if (round.calls.some((call) => !input.allowTools || !offered(call.name))) {
          throw new Error("Claude requested a tool that Skishes did not offer.");
        }
        for (const item of items) callbacks.item(item);
        return round;
      } catch (error) {
        if (deadline.signal.aborted) throw new Error("Claude Code took too long to answer.");
        throw error;
      } finally {
        proc.kill("SIGKILL");
        await proc.exited;
      }
    } finally {
      for (const timer of timers) clearTimeout(timer);
      rmSync(root, { recursive: true, force: true });
    }
  }
}

/**
 * The settings file that carries the conversation. When it is too large, the oldest images and PDFs make
 * way first, and the newest PDF goes last, because its copy in the workspace stays readable. The newest
 * image stays, and the loop then summarizes earlier messages, as for a full context window.
 */
function requestSettings(input: ModelRequest): string {
  const { messages, tools } = encodeAnthropic(input);
  const attachments = messages.flatMap(({ content }) =>
    content.flatMap((block, index) => block.type === "image" || block.type === "document" ? [{ content, index, type: block.type }] : []));
  const newestImage = attachments.findLast(({ type }) => type === "image");
  const newestDocument = attachments.findLast(({ type }) => type === "document");
  const removable = attachments.filter((entry) => entry !== newestImage && entry !== newestDocument);
  if (newestDocument) removable.push(newestDocument);
  for (;;) {
    markForCache(messages.at(-1)?.content ?? []);
    const settings = JSON.stringify({
      fastMode: false,
      env: { CLAUDE_CODE_EXTRA_BODY: JSON.stringify({ messages, tools: tools ?? [] }) },
    });
    if (Buffer.byteLength(settings) <= MAX_SETTINGS_BYTES) return settings;
    const oldest = removable.shift();
    // The loop recognizes "prompt is too long" as a full context window.
    if (!oldest) throw new Error("The prompt is too long. Claude Code takes at most 2 MiB of conversation.");
    oldest.content[oldest.index] = { type: "text", text: oldest.type === "document" ? OMITTED_DOCUMENT_NOTE : OMITTED_IMAGE_NOTE };
  }
}

/**
 * Puts a cache breakpoint on the newest message, so that the next request reads the conversation
 * from the cache. Skishes' messages replace the ones that Claude Code marks itself. The API allows
 * four breakpoints and Claude Code uses two, so Skishes adds only one. Thinking blocks cannot carry one.
 */
function markForCache(content: Record<string, unknown>[]): void {
  const block = content.findLast(({ type }) => type !== "thinking" && type !== "redacted_thinking");
  if (block) block.cache_control = { type: "ephemeral" };
}

/** Claude's allowance windows, in the order that Claude Code shows them. */
const CLAUDE_WINDOWS = [
  { id: "five_hour", label: "5-hour", windowMinutes: 5 * 60 },
  { id: "seven_day", label: "Weekly", windowMinutes: 7 * 24 * 60 },
] as const;

/** The windows in Claude Code's answer to `get_usage`, which gives each one in percent. */
export function claudeUsage(body: unknown, checkedAt: number): ProviderUsage | null {
  const root = body && typeof body === "object" ? body as Record<string, unknown> : {};
  const limits = root.rate_limits && typeof root.rate_limits === "object" ? root.rate_limits as Record<string, unknown> : null;
  if (root.rate_limits_available !== true || !limits) return null;
  const windows: UsageWindow[] = [];
  for (const { id, label, windowMinutes } of CLAUDE_WINDOWS) {
    const window = limits[id] && typeof limits[id] === "object" ? limits[id] as Record<string, unknown> : null;
    const used = typeof window?.utilization_precise === "number" ? window.utilization_precise : window?.utilization;
    if (typeof used !== "number" || !Number.isFinite(used)) continue;
    const resetsAt = typeof window?.resets_at === "string" ? Date.parse(window.resets_at) : NaN;
    windows.push({
      id, label, windowMinutes,
      usedPercent: Math.max(0, Math.min(100, used)),
      ...(Number.isFinite(resetsAt) ? { resetsAt } : {}),
    });
  }
  if (!windows.length) return null;
  const plan = typeof root.subscription_type === "string" ? root.subscription_type : undefined;
  return { harness: "claude-subscription", ...(plan ? { plan } : {}), windows, checkedAt };
}

interface PendingLogin {
  proc: Bun.Subprocess<"pipe", "pipe", "pipe">;
  errors: Promise<string>;
}

/**
 * The link that `claude auth login` prints, or undefined when it ends without one. It keeps
 * reading afterward, so that Claude Code can go on writing to its output.
 */
function signInPage(stdout: ReadableStream<Uint8Array>): Promise<string | undefined> {
  return new Promise((resolve) => {
    void (async () => {
      const decoder = new TextDecoder();
      let text = "";
      for await (const chunk of stdout) {
        text += decoder.decode(chunk, { stream: true });
        // The white space after the link shows that all of it has arrived.
        const url = /(https:\/\/\S+)\s/.exec(text)?.[1];
        if (url) resolve(url);
      }
    })().catch(() => {}).finally(() => resolve(undefined));
  });
}

/** The promise's value, or undefined when it takes longer than `ms`. */
async function within<T>(ms: number, promise: Promise<T>): Promise<T | undefined> {
  let timer: Timer | undefined;
  try {
    return await Promise.race([promise, new Promise<undefined>((resolve) => { timer = setTimeout(resolve, ms); })]);
  } finally {
    clearTimeout(timer);
  }
}

function claudeEnvironment(): Record<string, string | undefined> {
  return {
    ...Object.fromEntries(CLEAN_ENV.map((key) => [key, process.env[key]])),
    ...CLAUDE_QUIET_ENV,
    CLAUDE_CODE_MAX_RETRIES: "0",
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
    CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1",
    CLAUDE_CODE_DISABLE_FILE_MENTIONS: "1",
    DISABLE_AUTO_COMPACT: "1",
    ENABLE_TOOL_SEARCH: "false",
  };
}

/** Passes a byte stream through and calls `onChunk` each time that bytes arrive. */
async function* onEachChunk(stream: ReadableStream<Uint8Array>, onChunk: () => void): AsyncGenerator<Uint8Array> {
  for await (const chunk of stream) {
    onChunk();
    yield chunk;
  }
}

async function* claudeEvents(stdout: AsyncIterable<Uint8Array>, errors: Promise<string>): AsyncGenerator<unknown> {
  for await (const line of lines(stdout)) {
    const row: unknown = JSON.parse(line);
    if (!row || typeof row !== "object" || !("type" in row)) continue;
    if (row.type === "stream_event" && "event" in row) yield row.event;
    if (row.type === "assistant" && "error" in row) {
      const detail = claudeErrorText("message" in row ? row.message : undefined);
      switch (row.error) {
        case "authentication_failed": throw new Error(`Claude Code could not sign in. ${LOGIN_HINT}`);
        case "rate_limit": throw new Error("Claude reached its usage limit. Check your Claude account for the reset time.");
        case "billing_error": throw new Error("Claude Code reported a billing error. Check your Claude plan and usage.");
        default:
          if (detail && isOverflowErrorMessage(detail)) {
            throw new Error("Claude Code rejected the request because the prompt is too long.");
          }
          throw new Error(detail
            ? `Claude Code rejected the request: ${detail}`
            : "Claude Code rejected the request. Check your Claude plan and update Claude Code.");
      }
    }
    if (row.type === "result" && "is_error" in row && row.is_error === true) {
      const resultText = "result" in row && typeof row.result === "string" ? row.result.trim() : "";
      if (resultText && isOverflowErrorMessage(resultText)) {
        throw new Error(`Claude Code stopped because the prompt is too long: ${resultText.slice(0, MAX_DETAIL)}`);
      }
      throw new Error(resultText
        ? `Claude Code stopped before completing the request: ${resultText.slice(0, MAX_DETAIL)}`
        : "Claude Code stopped before completing the request. Check your Claude plan and update Claude Code.");
    }
  }
  // The reader stops at the end of an answer, so Claude Code ended early if the output runs out.
  const detail = (await errors).trim().slice(0, MAX_DETAIL);
  throw new Error(`Claude Code stopped before completing the request${detail ? `: ${detail}` : "."}`);
}

/** The text that Claude Code put in its error message, such as "API Error: 400 ...". */
function claudeErrorText(message: unknown): string {
  if (!message || typeof message !== "object" || !("content" in message) || !Array.isArray(message.content)) return "";
  const text = message.content
    .map((block: unknown) => block && typeof block === "object" && "text" in block && typeof block.text === "string" ? block.text : "")
    .join(" ")
    .trim();
  return text.slice(0, MAX_DETAIL);
}

/** Yields each non-empty, trimmed line of a byte stream. */
async function* lines(stream: AsyncIterable<Uint8Array>): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let buffer = "";
  for await (const chunk of stream) {
    buffer += decoder.decode(chunk, { stream: true });
    let end: number;
    while ((end = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, end).trim();
      buffer = buffer.slice(end + 1);
      if (line) yield line;
    }
  }
  const rest = buffer.trim();
  if (rest) yield rest;
}
