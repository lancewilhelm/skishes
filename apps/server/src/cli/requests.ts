import {
  type ApprovalFile,
  type ApprovalPendingRequest,
  lineDiff,
  type PendingRequest,
  type QuestionAnswer,
  type QuestionItem,
  type QuestionPendingRequest,
  type SecretPendingRequest,
  type SkillScan,
  SkishesApiError,
  type SkishesClient,
} from "@skishes/protocol";
import { CancelledError, plainText, type Prompts } from "./terminal.ts";

/** Sends the person's answer to the host. Resolves with a line that says what happened. */
type Send = () => Promise<string>;

/**
 * Asks the person for the approvals, answers, and secrets that a running answer waits for, one
 * at a time. While it asks, `show` holds other output back so that it does not run into the question.
 */
export class RequestPrompter {
  private readonly queue: PendingRequest[] = [];
  private readonly seen = new Set<string>();
  private readonly held: (() => void)[] = [];
  private current: { id: string; abort: AbortController; settledAs: PendingRequest["status"] | null } | null = null;
  private running: Promise<void> | null = null;

  constructor(
    private readonly options: {
      api: SkishesClient;
      threadId: string;
      /** Null when nobody can type an answer, such as in a script. */
      prompts: Prompts | null;
      write: (text: string) => void;
      /** Stops the answer, as Ctrl-C does. */
      stop: () => void;
    },
  ) {}

  /** Takes requests as they are now: new ones to ask, and ones that were settled somewhere else. */
  update(requests: readonly PendingRequest[]): void {
    for (const request of requests) {
      if (request.status === "pending") {
        if (this.seen.has(request.id)) continue;
        this.seen.add(request.id);
        this.queue.push(request);
        continue;
      }
      this.seen.add(request.id);
      const index = this.queue.findIndex((item) => item.id === request.id);
      if (index >= 0) this.queue.splice(index, 1);
      if (this.current?.id === request.id) {
        this.current.settledAs = request.status;
        this.current.abort.abort();
      }
    }
    if (this.queue.length > 0) this.running ??= this.run();
  }

  /** Runs `print` now, or after the open question is answered. */
  show(print: () => void): void {
    if (this.running) this.held.push(print);
    else print();
  }

  /** Closes an open question, because the answer ended, and prints what was held back. */
  async finish(): Promise<void> {
    this.queue.length = 0;
    this.current?.abort.abort();
    await this.running;
  }

  private async run(): Promise<void> {
    for (let request = this.queue.shift(); request; request = this.queue.shift()) await this.handle(request);
    this.options.prompts?.release();
    this.running = null;
    for (const print of this.held.splice(0)) print();
  }

  private async handle(request: PendingRequest): Promise<void> {
    const { prompts, write } = this.options;
    if (!prompts) return this.pointElsewhere(request);
    const current = { id: request.id, abort: new AbortController(), settledAs: null as PendingRequest["status"] | null };
    const { signal } = current.abort;
    this.current = current;
    try {
      write(`\n${describeRequest(request)}\n`);
      for (;;) {
        const send = await this.ask(request, prompts, signal);
        try {
          write(`${await send()}\n\n`);
          return;
        } catch (error) {
          if (error instanceof SkishesApiError && (error.status === 404 || error.status === 409)) {
            write("This request was already answered or cancelled.\n\n");
            return;
          }
          write(`${error instanceof Error ? error.message : String(error)}\n`);
        }
      }
    } catch (error) {
      if (signal.aborted) {
        // A cancelled request needs no line: the answer stopped, and the CLI says so.
        if (current.settledAs && current.settledAs !== "cancelled") {
          write(current.settledAs === "expired" ? "\nNobody answered in time, so this expired.\n\n" : `\nAnswered somewhere else: ${current.settledAs}.\n\n`);
        } else write("\n");
      } else if (error instanceof CancelledError) this.options.stop();
      else this.pointElsewhere(request);
    } finally {
      this.current = null;
    }
  }

  private pointElsewhere(request: PendingRequest): void {
    const { api, threadId, write } = this.options;
    write(
      `Waiting for you: ${oneLine(request.title)}\n` +
        `Answer at ${api.baseUrl}/t/${threadId}, or run \`skishes chat ${threadId}\` in a terminal.\n`,
    );
  }

  private ask(request: PendingRequest, prompts: Prompts, signal: AbortSignal): Promise<Send> {
    if (request.kind === "approval") return this.askApproval(request, prompts, signal);
    if (request.kind === "question") return this.askQuestions(request, prompts, signal);
    return this.askSecrets(request, prompts, signal);
  }

  private async askApproval(request: ApprovalPendingRequest, prompts: Prompts, signal: AbortSignal): Promise<Send> {
    const { api, write } = this.options;
    const always = request.always ?? [];
    const files = request.files ?? [];
    const yes = request.link ? "Done" : request.scan?.verdict === "dangerous" ? "Approve anyway" : "Approve";
    write(
      [
        `  y  ${yes}`,
        ...always.map((option, index) => `  ${index + 1}  ${oneLine(option.label)}: ${oneLine(option.description)}`),
        `  n  ${request.link ? "Decline" : "Reject"}`,
        ...(files.length > 0 ? ["  v  View the files"] : []),
      ].join("\n") + "\n",
    );
    const keys = ["y", ...always.map((_, index) => String(index + 1)), "n", ...(files.length > 0 ? ["v"] : [])].join("/");
    for (;;) {
      const answer = (await prompts.question(`${keys}: `, signal)).trim().toLowerCase();
      if (answer === "y" || answer === "yes") return async () => (await api.approvePendingRequest(request.id), "Approved.");
      if (answer === "n" || answer === "no") return async () => (await api.rejectPendingRequest(request.id), "Rejected.");
      if (answer === "v" && files.length > 0) {
        write(`${files.map(describeFile).join("\n\n")}\n\n`);
        continue;
      }
      const option = /^\d+$/.test(answer) ? always[Number(answer) - 1] : undefined;
      if (option) return async () => (await api.approvePendingRequest(request.id, { always: option.id }), `Approved. ${oneLine(option.label)}.`);
    }
  }

  private async askQuestions(request: QuestionPendingRequest, prompts: Prompts, signal: AbortSignal): Promise<Send> {
    const answers: Record<string, QuestionAnswer> = {};
    const count = request.questions.length;
    for (const [index, question] of request.questions.entries()) {
      this.options.write(`${describeQuestion(question, count > 1 ? `${index + 1} of ${count} · ` : "")}\n`);
      answers[question.id] = readAnswer(question, await prompts.question("Answer: ", signal));
    }
    return async () => (await this.options.api.answerQuestions(request.id, { answers }), "Sent.");
  }

  private async askSecrets(request: SecretPendingRequest, prompts: Prompts, signal: AbortSignal): Promise<Send> {
    const { api, write } = this.options;
    const values: Record<string, string> = {};
    for (const field of request.fields) {
      write(`  ${secretDestination(request, field)}\n`);
      const label = `${oneLine(field.label)} (${field.secret ? "hidden, " : ""}Enter ${field.optional ? "skips" : "cancels"}): `;
      const value = field.secret ? await prompts.hidden(label, signal) : await prompts.question(label, signal);
      if (value.trim()) values[field.name] = value;
      else if (!field.optional) return async () => (await api.cancelPendingRequest(request.id), "Cancelled.");
    }
    return async () => (await api.submitSecretRequest(request.id, { values }), Object.keys(values).length > 0 ? "Sent privately." : "Sent with no values.");
  }
}

/**
 * Reads a typed line as an answer: option numbers, the person's own words, or nothing, which
 * skips the question. A number that is not an option counts as words, because it can be the answer.
 */
export function readAnswer(question: QuestionItem, line: string): QuestionAnswer {
  const text = line.trim();
  if (!text) return { selected: [], text: null };
  const parts = question.multiSelect ? text.split(/[\s,]+/).filter(Boolean) : [text];
  const numbers = parts.map((part) => (/^\d+$/.test(part) ? Number(part) : 0));
  if (numbers.length > 0 && numbers.every((number) => number >= 1 && number <= question.options.length)) {
    return { selected: [...new Set(numbers)].sort((a, b) => a - b).map((number) => number - 1), text: null };
  }
  return { selected: [], text };
}

function describeRequest(request: PendingRequest): string {
  if (request.kind === "question") return request.questions.length > 1 ? "Your Skish has questions for you." : "Your Skish has a question for you.";
  if (request.kind === "secret") {
    return [
      `Private values needed · ${oneLine(request.title)}`,
      ...(request.reason ? [indent(request.reason)] : []),
      ...(request.url ? [`  Setup page: ${oneLine(request.url)}`] : []),
      "  Values go directly to Skishes. They are never added to the chat or sent to the model.",
    ].join("\n");
  }
  return [
    `Approval needed · ${oneLine(request.title)}`,
    ...(request.summary ? [indent(request.summary)] : []),
    ...(request.expiresAt ? [`  If nobody answers by ${new Date(request.expiresAt).toLocaleTimeString()}, this expires and nothing is done.`] : []),
    ...(request.link ? [`  ${oneLine(request.link.label)}: ${oneLine(request.link.url)}`] : []),
    // A value's later lines are indented further, so that they cannot pass for another row.
    ...request.details.map((row) => `  ${oneLine(row.label)}: ${indent(row.value, "      ").trimStart()}`),
    ...(request.scan ? [describeScan(request.scan)] : []),
    ...(request.files?.length ? ["  Files:", ...request.files.map((file) => `    ${fileHeading(file)}`)] : []),
  ].join("\n");
}

function describeQuestion(question: QuestionItem, position: string): string {
  const own = question.options.length === 0
    ? "Type your answer"
    : question.multiSelect
      ? "Type one or more numbers, such as 1,2, or your own words"
      : "Type a number or your own words";
  return [
    `\n${position}${oneLine(question.header)}`,
    plainText(question.question),
    ...question.options.map((option, index) => `  ${index + 1}. ${oneLine(option.label)}${option.description ? `: ${oneLine(option.description)}` : ""}`),
    `${own}. Enter skips the question.`,
  ].join("\n");
}

function secretDestination(request: SecretPendingRequest, field: SecretPendingRequest["fields"][number]): string {
  if (field.saveAs) return `Skishes saves this as ${oneLine(field.saveAs)}.`;
  if (request.toolName === "mcp_connect") return "Skishes saves this for the connection after it tests the server.";
  if (request.toolName === "mcp_add_server") return "Skishes saves this for the server after it starts. Only the server can read it.";
  return "This is used once and not saved.";
}

const SCAN_TEXT: Record<SkillScan["verdict"], string> = {
  clean: "The scan found no risky patterns, but it cannot prove that this is safe. Read the files before you approve.",
  caution: "The scan found things to check:",
  dangerous: "WARNING: The scan found patterns that can harm this computer or leak your data:",
};

function describeScan(scan: SkillScan): string {
  return [
    `  ${SCAN_TEXT[scan.verdict]}`,
    ...scan.findings.map((finding) =>
      `    ${finding.severity === "danger" ? "!" : "-"} ${oneLine(finding.file)}${finding.line ? `:${finding.line}` : ""} ${oneLine(finding.message)}${finding.excerpt ? `  ${oneLine(finding.excerpt)}` : ""}`),
  ].join("\n");
}

function fileHeading(file: ApprovalFile): string {
  const state = file.change === "remove" ? "removed" : file.change === "replace" ? "changed" : `${file.size} bytes`;
  return `${oneLine(file.path)} (${state})`;
}

function describeFile(file: ApprovalFile): string {
  const heading = `── ${fileHeading(file)}`;
  const text = file.change === "remove" ? file.before : file.text;
  if (text === undefined) return `${heading}\nThis file is not text, so Skishes cannot show it.`;
  if (file.change !== "replace") return `${heading}\n${indent(text)}`;
  if (file.before === undefined) return `${heading}\nThis replaces a file that is not text.\n${indent(text)}`;
  const marks = { added: "+", removed: "-", same: " ", gap: "⋯" };
  return [heading, ...lineDiff(file.before, text).map((line) => `  ${marks[line.kind]} ${plainText(line.text)}`)].join("\n");
}

function indent(text: string, space = "  "): string {
  return plainText(text).split("\n").map((line) => space + line).join("\n");
}

function oneLine(text: string): string {
  return plainText(text).replace(/\s+/g, " ").trim();
}
