import type {
  ApprovalDetailRow,
  PendingRequest,
  SecretRequestField,
} from "@skishes/protocol";
import type { EventBus } from "./bus.ts";
import { ChatError } from "./chat.ts";
import type { RunContext } from "./mcp/tokens.ts";
import { isValidSecretKey, SecretError, type SecretStore } from "./secrets.ts";
import { DEFAULT_PERSON_ID, publicThread, type Store, type StoredPendingRequest } from "./store.ts";

export interface ApprovalDecision {
  decision: "approved" | "rejected" | "cancelled";
  note?: string | null;
}

export interface SecretRequestOutcome {
  status: "submitted" | "cancelled";
  /** Keys saved permanently into the person's Skishes secret store (never plaintext values). */
  savedKeys?: string[];
  /** Per-field confirmation containing either a saved key + redacted hint or a one-use secretRef. */
  fields?: Record<string, { savedKey?: string; hint?: string; secretRef?: string }>;
  reason?: string;
}

interface ActiveWaiter {
  kind: "approval" | "secret";
  threadId: string;
  agentId: string;
  resolve: (value: unknown) => void;
}

const MAX_FIELDS = 8;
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
   * approves or rejects it, or until the thread is interrupted/deleted or Skishes stops.
   */
  requestApproval(
    run: RunContext,
    input: {
      toolName: string;
      title: string;
      summary: string;
      details?: ApprovalDetailRow[];
    },
  ): Promise<ApprovalDecision> {
    run.signal?.throwIfAborted();
    const id = crypto.randomUUID();
    const surfaceThreadId = run.surfaceThreadId ?? run.threadId;
    const surfaceMessageId = run.surfaceMessageId ?? run.messageId;
    const surfaceAgentId = run.surfaceAgentId ?? run.agentId;
    const delegated = surfaceThreadId !== run.threadId;
    const requesterLabel = run.agentName ?? run.agentId;
    const baseTitle = input.title.trim() || "Approval required";
    const title = delegated ? `${requesterLabel} · ${baseTitle}` : baseTitle;
    const details = [
      ...(delegated ? [{ label: "Requested by", value: requesterLabel }] : []),
      ...(input.details ?? []),
    ].slice(0, 16);
    const created = this.store.createPendingRequest({
      id,
      personId: run.personId,
      kind: "approval",
      threadId: surfaceThreadId,
      messageId: surfaceMessageId,
      agentId: surfaceAgentId,
      toolName: input.toolName,
      title,
      payload: {
        summary: input.summary.trim(),
        details,
      },
    });
    this.store.publishReport(surfaceThreadId);
    this.publishChange(run.personId, surfaceThreadId, surfaceAgentId, [created]);
    this.onCreated?.(publicPendingRequest(created), run.personId);

    return new Promise<ApprovalDecision>((resolve) => {
      const onAbort = () => {
        if (!this.waiters.has(id)) return;
        const cancelled = this.store.resolvePendingRequest(id, { status: "cancelled", resolutionNote: "The turn was stopped." });
        this.finishWaiter(id, { decision: "cancelled", note: "The turn was stopped." } satisfies ApprovalDecision);
        this.publishChange(run.personId, surfaceThreadId, surfaceAgentId, cancelled ? [cancelled] : []);
      };
      if (run.signal) run.signal.addEventListener("abort", onAbort, { once: true });
      this.waiters.set(id, {
        kind: "approval",
        threadId: surfaceThreadId,
        agentId: surfaceAgentId,
        resolve: (value: unknown) => {
          if (run.signal) run.signal.removeEventListener("abort", onAbort);
          resolve(value as ApprovalDecision);
        },
      });
    });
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
      toolName?: "mcp_connect";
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

    let url: string | null = null;
    if (input.url !== undefined && input.url !== null && input.url.trim() !== "") {
      url = validateHttpsUrl(input.url.trim());
    }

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

    const id = crypto.randomUUID();
    const created = this.store.createPendingRequest({
      id,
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
    this.store.publishReport(run.threadId);
    this.publishChange(run.personId, run.threadId, run.agentId, [created]);
    this.onCreated?.(publicPendingRequest(created), run.personId);

    return new Promise<SecretRequestOutcome>((resolve) => {
      this.waiters.set(id, {
        kind: "secret",
        threadId: run.threadId,
        agentId: run.agentId,
        resolve: resolve as (value: unknown) => void,
      });
    });
  }

  /** Approves a pending approval request and resumes the waiting tool call. */
  approve(id: string, note?: string, personId = DEFAULT_PERSON_ID): PendingRequest {
    const req = this.requirePending(id, "approval", personId);
    const cleanNote = note?.trim() || null;
    const updated = this.store.resolvePendingRequest(id, {
      status: "approved",
      resolutionNote: cleanNote,
    })!;
    this.finishWaiter(id, { decision: "approved", note: cleanNote } satisfies ApprovalDecision);
    this.publishChange(req.personId, req.threadId, req.agentId, [updated]);
    return publicPendingRequest(updated);
  }

  /** Rejects a pending approval request and notifies the waiting tool call. */
  reject(id: string, note?: string, personId = DEFAULT_PERSON_ID): PendingRequest {
    const req = this.requirePending(id, "approval", personId);
    const cleanNote = note?.trim() || null;
    const updated = this.store.resolvePendingRequest(id, {
      status: "rejected",
      resolutionNote: cleanNote,
    })!;
    this.finishWaiter(id, { decision: "rejected", note: cleanNote } satisfies ApprovalDecision);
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
    }

    const savedKeys: string[] = [];
    const fieldResults: Record<string, { savedKey?: string; hint?: string; secretRef?: string }> = {};
    let persistedAny = false;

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
          persistedAny = true;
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
    if (persistedAny) {
      this.bus.publish({ type: "secrets.changed" }, req.personId);
    }
    return publicPendingRequest(updated);
  }

  /** Cancels a pending approval or secret request by ID. */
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
  cancelForThread(threadId: string, reason = "The turn was stopped."): void {
    const existing = this.store.listPendingRequestsForThread(threadId);
    const cancelled: StoredPendingRequest[] = [];
    let agentId = "";
    let personId = DEFAULT_PERSON_ID;
    for (const req of existing) {
      if (req.status !== "pending") continue;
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

  private requirePending(id: string, expectedKind: "approval" | "secret", personId: string): StoredPendingRequest {
    const req = this.store.getPendingRequest(id);
    if (!req || req.personId !== personId) throw new ChatError(404, "That request does not exist.");
    if (req.kind !== expectedKind) {
      throw new ChatError(
        400,
        expectedKind === "approval"
          ? "That request is a secret request, not an approval."
          : "That request is an approval, not a secret request.",
      );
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

  private resolveCancelledWaiter(id: string, kind: "approval" | "secret", reason: string): void {
    if (kind === "approval") {
      this.finishWaiter(id, { decision: "cancelled", note: reason } satisfies ApprovalDecision);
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
