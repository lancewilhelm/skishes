import type {
  ApprovalAlwaysOption,
  ApprovalDetailRow,
  ApprovalFile,
  PendingRequest,
  QuestionAnswer,
  QuestionItem,
  SecretRequestField,
  SkillScan,
} from "@skishes/protocol";
import type { EventBus } from "./bus.ts";
import { ChatError } from "./chat.ts";
import type { RunContext } from "./mcp/tokens.ts";
import { isValidSecretKey, SecretError, type SecretStore } from "./secrets.ts";
import { DEFAULT_PERSON_ID, publicThread, type Store, type StoredPendingRequest } from "./store.ts";

export interface ApprovalDecision {
  /** "expired" means that nobody answered an approval in a scheduled run in time. */
  decision: "approved" | "rejected" | "cancelled" | "expired";
  note?: string | null;
  /** With "approved", the `always` option that the person chose, if any. */
  always?: string;
}

/** The time source for approval expiry. Tests pass a fake one instead of waiting. */
export interface Clock {
  now(): number;
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

const SYSTEM_CLOCK: Clock = {
  now: () => Date.now(),
  setTimeout: (callback, ms) => setTimeout(callback, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/** The longest that an approval inside a scheduled run waits for an answer. */
export const UNATTENDED_APPROVAL_MS = 30 * 60_000;

/** The scheduled task whose run a turn belongs to, directly or through messages between agents. */
export function scheduledTaskOf(run: Pick<RunContext, "trigger" | "taskId" | "scheduledTaskId">): string | null {
  return run.scheduledTaskId ?? (run.trigger === "schedule" ? run.taskId : null);
}

interface SecretRequestOutcome {
  status: "submitted" | "cancelled";
  /** Keys saved permanently into the person's Skishes secret store (never plaintext values). */
  savedKeys?: string[];
  /** Per-field confirmation containing either a saved key + redacted hint or a one-use secretRef. */
  fields?: Record<string, { savedKey?: string; hint?: string; secretRef?: string }>;
  reason?: string;
}

/** One answered question, as the asking tool call receives it. */
export interface QuestionResult {
  header: string;
  question: string;
  /** The labels of the options that the person chose. */
  chosen: string[];
  /** The person's own words, when they typed an answer instead of choosing. */
  text?: string;
  skipped: boolean;
}

export interface QuestionOutcome {
  status: "answered" | "cancelled";
  answers?: QuestionResult[];
  reason?: string;
}

interface ActiveWaiter {
  kind: PendingRequest["kind"];
  /** For an approval, the turn that asked and the tool that it asked for. */
  approval?: { run: RunContext; toolName: string; options: string[] };
  resolve: (value: unknown) => void;
}

/** Why a request ended when the turn that raised it stopped. */
const STOPPED = "The turn was stopped.";
const MAX_FIELDS = 8;
const MAX_QUESTIONS = 4;
const MIN_OPTIONS = 2;
const MAX_OPTIONS = 6;
const MAX_HEADER = 24;
const MAX_QUESTION = 300;
const MAX_LABEL = 80;
const MAX_DESCRIPTION = 160;
const MAX_ANSWER_TEXT = 2000;
const FIELD_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;

/**
 * Coordinates blocking interactive requests initiated by Skishes tools:
 * - Approval requests (risky external actions such as sending email)
 * - Secret requests (`request_secret` private cards that save directly to the host secret store)
 */
export class PendingRequestService {
  private readonly waiters = new Map<string, ActiveWaiter>();

  constructor(
    private readonly store: Store,
    private readonly secrets: SecretStore,
    private readonly bus: EventBus,
    private readonly onCreated?: (request: PendingRequest, personId: string) => void,
    private readonly clock: Clock = SYSTEM_CLOCK,
  ) {}

  listForThread(threadId: string): PendingRequest[] {
    return this.store.listPendingRequestsForThread(threadId).map(publicPendingRequest);
  }

  /** The requests that belong with one page of a thread's messages. */
  listForPage(threadId: string, messageIds: readonly string[], newest: boolean): PendingRequest[] {
    return this.store.listPendingRequestsForPage(threadId, messageIds, newest).map(publicPendingRequest);
  }

  /**
   * Creates a pending approval request for an active tool call and pauses until the person
   * approves or rejects it, or until the thread is interrupted/deleted or Skishes stops. Inside a
   * scheduled run, nobody may be there, so the request also expires at the sooner of 30 minutes
   * or the task's next occurrence, which then no longer waits behind this run.
   */
  requestApproval(
    run: RunContext,
    input: {
      toolName: string;
      title: string;
      summary: string;
      details?: ApprovalDetailRow[];
      link?: { url: string; label: string };
      /** Files that approving installs, which the card shows for the person to read. */
      files?: ApprovalFile[];
      scan?: SkillScan;
      /** Ways to approve and stop being asked. The caller acts on the one that the person chose. */
      always?: ApprovalAlwaysOption[];
    },
  ): Promise<ApprovalDecision> {
    run.signal?.throwIfAborted();
    // The person may not see the check-in at all, so nothing in it can wait for them.
    if (run.trigger === "check-in") {
      throw new ChatError(403, "A check-in cannot ask for approval. Write to the person about it instead.");
    }
    const surfaceThreadId = run.surfaceThreadId ?? run.threadId;
    const surfaceAgentId = run.surfaceAgentId ?? run.agentId;
    const delegated = surfaceThreadId !== run.threadId;
    const requesterLabel = run.agentName ?? run.agentId;
    const baseTitle = input.title.trim() || "Approval required";
    const title = delegated ? `${requesterLabel} · ${baseTitle}` : baseTitle;
    const details = [
      ...(delegated ? [{ label: "Requested by", value: requesterLabel }] : []),
      ...(input.details ?? []),
    ].slice(0, 16);
    const now = this.clock.now();
    const expiry = this.expiryFor(run, now);
    const request = this.open({
      personId: run.personId,
      kind: "approval",
      threadId: surfaceThreadId,
      messageId: run.surfaceMessageId ?? run.messageId,
      agentId: surfaceAgentId,
      toolName: input.toolName,
      title,
      payload: {
        summary: input.summary.trim(),
        details,
        ...(input.link ? { link: { url: validateHttpsUrl(input.link.url), label: input.link.label } } : {}),
        ...(expiry ? { expiresAt: expiry.at } : {}),
        ...(input.files ? { files: input.files } : {}),
        ...(input.scan ? { scan: input.scan } : {}),
        ...(input.always?.length ? { always: input.always } : {}),
      },
      createdAt: now,
    });
    const approval = { run, toolName: input.toolName, options: (input.always ?? []).map((option) => option.id) };
    const stopped: ApprovalDecision = { decision: "cancelled", note: STOPPED };
    if (!expiry) return this.wait(request, { signal: run.signal, stopped, approval });

    const timer = this.clock.setTimeout(() => {
      const note = `Nobody answered ${expiry.reason}, so it expired and nothing was done.`;
      this.settle(request, { status: "expired", resolutionNote: note, resolvedAt: this.clock.now() }, { decision: "expired", note } satisfies ApprovalDecision);
    }, Math.max(0, expiry.at - now));
    return this.wait(request, { signal: run.signal, stopped, approval, onSettled: () => this.clock.clearTimeout(timer) });
  }

  /** When an approval in a scheduled run expires, and why then. Null outside a scheduled run. */
  private expiryFor(run: RunContext, now: number): { at: number; reason: string } | null {
    const taskId = scheduledTaskOf(run);
    if (!taskId) return null;
    const limit = now + UNATTENDED_APPROVAL_MS;
    const next = this.store.getScheduledTask(taskId)?.nextRunAt ?? null;
    // An occurrence that is already due waits behind this run, so the card expires at once.
    if (next !== null && next < limit) return { at: Math.max(now, next), reason: "before the task's next run" };
    return { at: limit, reason: "within 30 minutes" };
  }

  /**
   * Opens a private secret-input card in the thread and pauses until the person submits or cancels.
   * Submitted values go straight into Skishes' host secret store and NEVER enter chat or tool outputs.
   */
  requestSecret(
    run: RunContext,
    input: {
      title: string;
      reason: string;
      url?: string | null;
      fields: SecretRequestField[];
      toolName?: "mcp_connect" | "mcp_add_server";
    },
  ): Promise<SecretRequestOutcome> {
    run.signal?.throwIfAborted();
    if (run.trigger !== "chat") {
      throw new ChatError(
        403,
        "Secrets can only be requested during an interactive chat, not during a scheduled run.",
      );
    }

    const title = input.title.trim();
    const reason = input.reason.trim();
    if (!title) throw new ChatError(400, "Give the secret request a short title.");
    if (!reason) throw new ChatError(400, "Explain why this secret is needed.");

    const url = input.url?.trim() ? validateHttpsUrl(input.url.trim()) : null;

    if (!Array.isArray(input.fields) || input.fields.length === 0) {
      throw new ChatError(400, "Include at least one field in the secret request.");
    }
    if (input.fields.length > MAX_FIELDS) {
      throw new ChatError(400, `A secret request can include at most ${MAX_FIELDS} fields.`);
    }

    const seen = new Set<string>();
    const fields: SecretRequestField[] = input.fields.map((field) => {
      const name = typeof field.name === "string" ? field.name.trim() : "";
      if (!FIELD_NAME_RE.test(name)) {
        throw new ChatError(400, `Invalid secret field name "${name}".`);
      }
      if (seen.has(name)) {
        throw new ChatError(400, `Duplicate secret field name "${name}".`);
      }
      seen.add(name);

      const label = typeof field.label === "string" ? field.label.trim() : "";
      if (!label) throw new ChatError(400, `Give field "${name}" a label.`);

      const saveAsRaw = typeof field.saveAs === "string" ? field.saveAs.trim().toLowerCase() : null;
      if (saveAsRaw !== null && saveAsRaw !== "" && !isValidSecretKey(saveAsRaw)) {
        throw new ChatError(
          400,
          `Invalid saveAs key "${saveAsRaw}". Use lowercase letters, numbers, ".", "_", or "-".`,
        );
      }

      return {
        name,
        label,
        ...(typeof field.placeholder === "string" && field.placeholder.trim()
          ? { placeholder: field.placeholder.trim() }
          : {}),
        secret: field.secret !== false,
        ...(field.optional === true ? { optional: true } : {}),
        ...(saveAsRaw ? { saveAs: saveAsRaw } : {}),
      };
    });

    const request = this.open({
      personId: run.personId,
      kind: "secret",
      threadId: run.threadId,
      messageId: run.messageId,
      agentId: run.agentId,
      toolName: input.toolName ?? "request_secret",
      title,
      payload: {
        reason,
        ...(url ? { url } : {}),
        fields,
      },
    });
    return this.wait<SecretRequestOutcome>(request);
  }

  /**
   * Shows one to four questions above the person's message box and pauses until they send
   * their answers, or until the turn stops. Only an interactive chat can ask, and only the
   * agent that the person is talking to, so a contacted agent or a scheduled run cannot.
   */
  requestQuestions(run: RunContext, input: { questions: unknown }): Promise<QuestionOutcome> {
    run.signal?.throwIfAborted();
    if (run.trigger !== "chat") {
      throw new ChatError(403, "Questions can only be asked during an interactive chat, not during a scheduled run.");
    }
    if ((run.surfaceThreadId ?? run.threadId) !== run.threadId) {
      throw new ChatError(403, "Only the agent that the person is talking to can ask them questions. Reply to the agent that messaged you instead.");
    }
    const questions = readQuestions(input.questions);
    const title = questions.length === 1 ? questions[0]!.question : `${questions.length} questions`;
    return this.openQuestions(run, "ask_questions", title, questions);
  }

  /**
   * Shows questions that Skishes built itself, such as a form that an MCP server asked for, and
   * pauses until the person answers. It skips the limits on an agent's questions.
   */
  requestFormQuestions(run: RunContext, input: { toolName: string; title: string; questions: QuestionItem[] }): Promise<QuestionOutcome> {
    run.signal?.throwIfAborted();
    if (run.trigger !== "chat" || (run.surfaceThreadId ?? run.threadId) !== run.threadId) {
      throw new ChatError(403, "Only an interactive chat with the person can show questions.");
    }
    return this.openQuestions(run, input.toolName, input.title, input.questions);
  }

  private openQuestions(run: RunContext, toolName: string, title: string, questions: QuestionItem[]): Promise<QuestionOutcome> {
    const request = this.open({
      personId: run.personId,
      kind: "question",
      threadId: run.threadId,
      messageId: run.messageId,
      agentId: run.agentId,
      toolName,
      title,
      payload: { questions },
    });
    return this.wait<QuestionOutcome>(request, { signal: run.signal, stopped: { status: "cancelled", reason: STOPPED } });
  }

  /** Saves a new request and shows it to the person. */
  private open(input: Omit<Parameters<Store["createPendingRequest"]>[0], "id">): StoredPendingRequest {
    const request = this.store.createPendingRequest({ ...input, id: crypto.randomUUID() });
    this.store.publishReport(request.threadId);
    this.publishChange(request.personId, request.threadId, request.agentId, [request]);
    this.onCreated?.(publicPendingRequest(request), request.personId);
    return request;
  }

  /** Pauses until the request is settled. When `until.signal` aborts first, the request is cancelled and this returns `until.stopped`. */
  private wait<T>(request: StoredPendingRequest, until?: { signal?: AbortSignal; stopped: T; approval?: ActiveWaiter["approval"]; onSettled?: () => void }): Promise<T> {
    return new Promise<T>((resolve) => {
      const onAbort = () => this.settle(request, { status: "cancelled", resolutionNote: STOPPED }, until!.stopped);
      until?.signal?.addEventListener("abort", onAbort, { once: true });
      this.waiters.set(request.id, {
        kind: request.kind,
        ...(until?.approval ? { approval: until.approval } : {}),
        resolve: (value) => {
          until?.signal?.removeEventListener("abort", onAbort);
          until?.onSettled?.();
          resolve(value as T);
        },
      });
    });
  }

  /** Ends a request that the person did not answer, and resumes the waiting tool call with `result`. */
  private settle(request: StoredPendingRequest, patch: Parameters<Store["resolvePendingRequest"]>[1], result: unknown): void {
    if (!this.waiters.has(request.id)) return;
    const settled = this.store.resolvePendingRequest(request.id, patch);
    this.finishWaiter(request.id, result);
    this.publishChange(request.personId, request.threadId, request.agentId, settled ? [settled] : []);
  }

  /** Records the person's answers to a question request and resumes the waiting tool call. */
  answerQuestions(id: string, raw: unknown, personId = DEFAULT_PERSON_ID): PendingRequest {
    const req = this.requirePending(id, "question", personId);
    if (req.kind !== "question") throw new ChatError(400, "That request is not a question.");
    const answers = readAnswers(req.questions, raw);
    const updated = this.store.resolvePendingRequest(id, {
      status: "submitted",
      payload: { questions: req.questions, answers },
    })!;
    this.finishWaiter(id, {
      status: "answered",
      answers: req.questions.map((question) => questionResult(question, answers[question.id]!)),
    } satisfies QuestionOutcome);
    this.publishChange(req.personId, req.threadId, req.agentId, [updated]);
    return publicPendingRequest(updated);
  }

  /** Approves a pending approval request and resumes the waiting tool call. */
  approve(id: string, note?: string, personId = DEFAULT_PERSON_ID, always?: string): PendingRequest {
    return this.decide(id, "approved", note, personId, always);
  }

  /**
   * Approves the cards for one tool that already wait, after the person chose to stop being asked for these turns.
   * `covers` also gets the IDs of the card's `always` options.
   */
  approveWaiting(toolName: string, covers: (run: RunContext, options: string[]) => boolean): void {
    for (const [id, { approval }] of [...this.waiters]) {
      if (approval?.toolName === toolName && covers(approval.run, approval.options)) this.approve(id, undefined, approval.run.personId);
    }
  }

  /** Rejects a pending approval request and notifies the waiting tool call. */
  reject(id: string, note?: string, personId = DEFAULT_PERSON_ID): PendingRequest {
    return this.decide(id, "rejected", note, personId);
  }

  private decide(id: string, decision: "approved" | "rejected", note: string | undefined, personId: string, always?: string): PendingRequest {
    const req = this.requirePending(id, "approval", personId);
    const option = always === undefined ? undefined : req.kind === "approval" ? req.always?.find((item) => item.id === always) : undefined;
    if (always !== undefined && !option) throw new ChatError(400, "That request has no such option.");
    const cleanNote = note?.trim() || null;
    const updated = this.store.resolvePendingRequest(id, {
      status: decision,
      resolutionNote: cleanNote ?? (option ? option.label : null),
    })!;
    this.finishWaiter(id, { decision, note: cleanNote, ...(option ? { always: option.id } : {}) } satisfies ApprovalDecision);
    this.publishChange(req.personId, req.threadId, req.agentId, [updated]);
    return publicPendingRequest(updated);
  }

  /**
   * Saves values submitted through a private secret card directly into the host secret store
   * (or as one-use ephemeral `secretRef` handles) and resumes the waiting tool call with
   * safe metadata only. Plaintext values never touch SQLite, SSE, or the LLM response.
   */
  submitSecrets(id: string, values: Record<string, string>, personId = DEFAULT_PERSON_ID): PendingRequest {
    const req = this.requirePending(id, "secret", personId);
    if (req.kind !== "secret") {
      throw new ChatError(400, "That request is not a secret request.");
    }

    for (const field of req.fields) {
      const value = values[field.name];
      if (field.optional && (value === undefined || !value.trim())) continue;
      if (typeof value !== "string" || !value.trim()) {
        throw new ChatError(400, `Enter a value for "${field.label}".`);
      }
      // Check every value before the first one is saved, so that a card is saved whole or not at all.
      try {
        this.secrets.checkValue(value);
      } catch (error) {
        if (error instanceof SecretError) throw new ChatError(error.status, `${field.label}: ${error.message}`);
        throw error;
      }
    }

    const savedKeys: string[] = [];
    const fieldResults: Record<string, { savedKey?: string; hint?: string; secretRef?: string }> = {};

    try {
      for (const field of req.fields) {
        const value = values[field.name];
        if (value === undefined || (field.optional && !value.trim())) continue;
        if (field.saveAs) {
          const summary = this.secrets.set(
            {
              key: field.saveAs,
              label: field.label,
              value,
              source: "request_secret",
            },
            req.personId,
          );
          savedKeys.push(summary.key);
          fieldResults[field.name] = { savedKey: summary.key, hint: summary.hint };
        } else {
          const secretRef = this.secrets.issueEphemeralRef(
            {
              threadId: req.threadId,
              label: field.label,
              value,
            },
            req.personId,
          );
          fieldResults[field.name] = { secretRef };
        }
      }
    } catch (error) {
      if (error instanceof SecretError) {
        throw new ChatError(error.status, error.message);
      }
      throw error;
    }

    const updated = this.store.resolvePendingRequest(id, {
      status: "submitted",
      payload: {
        reason: req.reason,
        ...(req.url ? { url: req.url } : {}),
        fields: req.fields,
        savedKeys,
      },
    })!;

    this.finishWaiter(id, {
      status: "submitted",
      savedKeys,
      fields: fieldResults,
    } satisfies SecretRequestOutcome);
    this.publishChange(req.personId, req.threadId, req.agentId, [updated]);
    if (savedKeys.length) {
      this.bus.publish({ type: "secrets.changed" }, req.personId);
    }
    return publicPendingRequest(updated);
  }

  /** Cancels a pending approval, secret request, or question by ID. */
  cancel(id: string, reason = "Cancelled by the person.", personId = DEFAULT_PERSON_ID): PendingRequest {
    const req = this.store.getPendingRequest(id);
    if (!req || req.personId !== personId) throw new ChatError(404, "That pending request does not exist.");
    if (req.status !== "pending") {
      throw new ChatError(409, "That request has already been answered.");
    }
    const cleanReason = reason.trim() || "Cancelled.";
    const updated = this.store.resolvePendingRequest(id, {
      status: "cancelled",
      resolutionNote: cleanReason,
    })!;
    this.resolveCancelledWaiter(id, req.kind, cleanReason);
    this.publishChange(req.personId, req.threadId, req.agentId, [updated]);
    return publicPendingRequest(updated);
  }

  /** Cancels all pending requests belonging to a thread (called on interrupt or thread deletion). */
  cancelForThread(threadId: string, reason = STOPPED): void {
    const existing = this.store.listPendingRequestsForThread(threadId, "unanswered");
    const cancelled: StoredPendingRequest[] = [];
    let agentId = "";
    let personId = DEFAULT_PERSON_ID;
    for (const req of existing) {
      agentId = req.agentId;
      personId = req.personId;
      const updated = this.store.resolvePendingRequest(req.id, {
        status: "cancelled",
        resolutionNote: reason,
      });
      if (updated) cancelled.push(updated);
      this.resolveCancelledWaiter(req.id, req.kind, reason);
    }
    this.secrets.clearThreadRefs(threadId);
    if (cancelled.length) {
      this.publishChange(personId, threadId, agentId, cancelled);
    }
  }

  /** Cancels every active waiter during host shutdown. */
  cancelAll(reason = "Skishes is shutting down."): void {
    for (const [id, waiter] of [...this.waiters]) {
      this.store.resolvePendingRequest(id, {
        status: "cancelled",
        resolutionNote: reason,
      });
      this.resolveCancelledWaiter(id, waiter.kind, reason);
    }
  }

  private requirePending(id: string, expectedKind: PendingRequest["kind"], personId: string): StoredPendingRequest {
    const req = this.store.getPendingRequest(id);
    if (!req || req.personId !== personId) throw new ChatError(404, "That request does not exist.");
    if (req.kind !== expectedKind) {
      throw new ChatError(400, `That request is ${KIND_NAMES[req.kind]}, not ${KIND_NAMES[expectedKind]}.`);
    }
    if (req.status !== "pending") {
      throw new ChatError(409, "That request has already been answered.");
    }
    return req;
  }

  private finishWaiter(id: string, result: unknown): void {
    const waiter = this.waiters.get(id);
    if (!waiter) return;
    this.waiters.delete(id);
    waiter.resolve(result);
  }

  private resolveCancelledWaiter(id: string, kind: PendingRequest["kind"], reason: string): void {
    if (kind === "approval") {
      this.finishWaiter(id, { decision: "cancelled", note: reason } satisfies ApprovalDecision);
    } else if (kind === "question") {
      this.finishWaiter(id, { status: "cancelled", reason } satisfies QuestionOutcome);
    } else {
      this.finishWaiter(id, { status: "cancelled", reason } satisfies SecretRequestOutcome);
    }
  }

  private publishChange(personId: string, threadId: string, agentId: string, changed: StoredPendingRequest[]): void {
    this.bus.publish({ type: "requests.changed", threadId, agentId, requests: changed.map(publicPendingRequest) }, personId);
    const thread = this.store.getThread(threadId);
    if (thread) {
      this.bus.publish({ type: "thread.upserted", thread: publicThread(thread) }, personId);
    }
  }
}

const KIND_NAMES: Record<PendingRequest["kind"], string> = {
  approval: "an approval",
  secret: "a secret request",
  question: "a question",
};

/** Checks the questions that an agent wants to ask and gives each one an ID. */
export function readQuestions(raw: unknown): QuestionItem[] {
  if (!Array.isArray(raw) || raw.length === 0) throw new ChatError(400, "Ask at least one question.");
  if (raw.length > MAX_QUESTIONS) throw new ChatError(400, `Ask at most ${MAX_QUESTIONS} questions at a time.`);
  return raw.map((item, index): QuestionItem => {
    const at = `Question ${index + 1}`;
    if (typeof item !== "object" || item === null) throw new ChatError(400, `${at} must be an object.`);
    const entry = item as Record<string, unknown>;
    const question = boundedText(entry.question, MAX_QUESTION, `${at} needs question text`);
    const header = boundedText(entry.header, MAX_HEADER, `${at} needs a short header, such as "Time"`);
    if (!Array.isArray(entry.options) || entry.options.length < MIN_OPTIONS || entry.options.length > MAX_OPTIONS) {
      throw new ChatError(400, `${at} needs ${MIN_OPTIONS} to ${MAX_OPTIONS} options. The person can always type their own answer.`);
    }
    const labels = new Set<string>();
    const options = entry.options.map((option, optionIndex) => {
      const where = `${at}, option ${optionIndex + 1}`;
      if (typeof option !== "object" || option === null) throw new ChatError(400, `${where} must be an object.`);
      const fields = option as Record<string, unknown>;
      const label = boundedText(fields.label, MAX_LABEL, `${where} needs a label`);
      if (labels.has(label.toLowerCase())) throw new ChatError(400, `${at} has two options labeled "${label}".`);
      labels.add(label.toLowerCase());
      const description = typeof fields.description === "string" && fields.description.trim()
        ? boundedText(fields.description, MAX_DESCRIPTION, `${where} needs a description`)
        : undefined;
      return description ? { label, description } : { label };
    });
    return { id: `q${index + 1}`, header, question, multiSelect: entry.multiSelect === true, options };
  });
}

/** Checks the person's answers against the questions. A missing answer counts as skipped. */
function readAnswers(questions: QuestionItem[], raw: unknown): Record<string, QuestionAnswer> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new ChatError(400, "Include an answers object keyed by question ID.");
  }
  const given = raw as Record<string, unknown>;
  for (const key of Object.keys(given)) {
    if (!questions.some((question) => question.id === key)) throw new ChatError(400, `Unknown question "${key}".`);
  }
  const answers: Record<string, QuestionAnswer> = {};
  for (const question of questions) {
    const entry = given[question.id];
    if (entry === undefined || entry === null) {
      answers[question.id] = { selected: [], text: null };
      continue;
    }
    if (typeof entry !== "object" || Array.isArray(entry)) throw new ChatError(400, `The answer to "${question.header}" must be an object.`);
    const { selected: rawSelected, text: rawText } = entry as Record<string, unknown>;
    if (rawText !== undefined && rawText !== null && typeof rawText !== "string") {
      throw new ChatError(400, `The answer to "${question.header}" must have text as a string.`);
    }
    const text = typeof rawText === "string" && rawText.trim() ? rawText.trim() : null;
    if (text && text.length > MAX_ANSWER_TEXT) throw new ChatError(400, `Keep the answer to "${question.header}" under ${MAX_ANSWER_TEXT} characters.`);
    const list = rawSelected === undefined ? [] : rawSelected;
    if (!Array.isArray(list) || list.some((n) => !Number.isInteger(n) || n < 0 || n >= question.options.length)) {
      throw new ChatError(400, `The answer to "${question.header}" chose an option that does not exist.`);
    }
    const selected = text ? [] : [...new Set(list as number[])].sort((a, b) => a - b);
    if (!question.multiSelect && selected.length > 1) {
      throw new ChatError(400, `Choose only one option for "${question.header}".`);
    }
    answers[question.id] = { selected, text };
  }
  return answers;
}

function questionResult(question: QuestionItem, answer: QuestionAnswer): QuestionResult {
  const chosen = answer.selected.map((index) => question.options[index]!.label);
  return {
    header: question.header,
    question: question.question,
    chosen,
    ...(answer.text ? { text: answer.text } : {}),
    skipped: chosen.length === 0 && !answer.text,
  };
}

function boundedText(raw: unknown, max: number, missing: string): string {
  const text = typeof raw === "string" ? raw.trim().replace(/\s+/g, " ") : "";
  if (!text) throw new ChatError(400, `${missing}.`);
  if (text.length > max) throw new ChatError(400, `${missing} of at most ${max} characters.`);
  return text;
}

function publicPendingRequest(req: StoredPendingRequest): PendingRequest {
  const { personId: _personId, ...rest } = req;
  return rest;
}

function validateHttpsUrl(raw: string): string {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new ChatError(400, "The setup link must be a valid https:// URL.");
  }
  if (parsed.protocol !== "https:") {
    throw new ChatError(400, "Only https:// URLs are allowed on secret request cards.");
  }
  return parsed.toString();
}
