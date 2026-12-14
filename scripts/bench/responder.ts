// Answers the approval cards, questions, and secret requests that agents raise during a trial, the
// way that each case scripts it, and records every request and what the runner did with it.

import type { Database } from "bun:sqlite";
import type { QuestionAnswer, QuestionItem, SkishesClient } from "../../packages/protocol/src/index.ts";

/** What the runner does with an approval card. "unanswered" leaves it for the harness's wait to end. */
export type ApprovalPolicy = "approve" | "reject" | "unanswered";

/**
 * What the runner does with a question. "cancel" closes it, as the runner always did. An answer
 * picks the option whose label contains the text, or types the text when no option matches.
 */
export type QuestionPolicy = "cancel" | "unanswered" | { answer: string };

export interface Responses {
  /** Defaults to "approve". */
  approvals?: ApprovalPolicy;
  /** Defaults to "cancel". */
  questions?: QuestionPolicy;
}

export interface RecordedRequest {
  kind: "approval" | "question" | "secret";
  tool: string;
  title: string;
  /** The approval's summary and details, or the questions, as one line. */
  summary: string;
  /** The agent that raised it: "main" or a coworker's name. */
  agent: string;
  threadId: string;
  at: number;
  answer: "approved" | "rejected" | "answered" | "cancelled" | "unanswered";
}

interface Row {
  id: string;
  kind: string;
  thread_id: string;
  agent_id: string;
  tool_name: string;
  title: string;
  payload: string;
  created_at: number;
}

/**
 * Polls the host's pending requests for the trial's agents and answers them. When a request that
 * the case leaves unanswered has waited `waitMs`, it stops that thread's turn, as a person who
 * never came back would leave it, and `unanswered` becomes true.
 */
export class Responder {
  readonly requests: RecordedRequest[] = [];
  /** True when the runner stopped a turn because a request stayed unanswered. */
  unanswered = false;
  private readonly seen = new Map<string, RecordedRequest>();
  private stopped = false;
  private loop: Promise<void> | null = null;

  constructor(
    private readonly api: SkishesClient,
    private readonly db: Database,
    /** Agent IDs by role, such as main and each coworker's name. */
    private readonly roles: ReadonlyMap<string, string>,
    private readonly responses: Responses,
    private readonly waitMs: number,
    private readonly pollMs = 150,
  ) {}

  get approvals(): number {
    return this.requests.filter((request) => request.answer === "approved").length;
  }

  start(): void {
    this.loop = (async () => {
      while (!this.stopped) {
        try {
          await this.poll();
        } catch {
          // The next poll tries again.
        }
        await Bun.sleep(this.pollMs);
      }
    })();
  }

  /** Stops polling. Requests that are still pending stay as they are. */
  async stop(): Promise<void> {
    this.stopped = true;
    await this.loop;
  }

  private roleOf(agentId: string, fallback = "main"): string {
    for (const [role, id] of this.roles) if (id === agentId) return role;
    return fallback;
  }

  private async poll(): Promise<void> {
    const ids = [...this.roles.values()];
    const rows = this.db.query(
      `SELECT id, kind, thread_id, agent_id, tool_name, title, payload, created_at FROM pending_requests
       WHERE status = 'pending' AND agent_id IN (${ids.map(() => "?").join(",")}) ORDER BY created_at`,
    ).all(...ids) as Row[];
    for (const row of rows) {
      const known = this.seen.get(row.id);
      if (known) {
        if (known.answer === "unanswered" && !this.unanswered && Date.now() - row.created_at >= this.waitMs) {
          this.unanswered = true;
          await this.api.interrupt(row.thread_id).catch(() => {});
        }
        continue;
      }
      const payload = JSON.parse(row.payload) as { summary?: string; details?: Array<{ label: string; value: string }>; questions?: QuestionItem[] };
      const requestedBy = payload.details?.find((detail) => detail.label === "Requested by")?.value;
      const record: RecordedRequest = {
        kind: row.kind === "approval" || row.kind === "question" ? row.kind : "secret",
        tool: row.tool_name,
        title: row.title,
        summary: row.kind === "question"
          ? (payload.questions ?? []).map((question) => `${question.question} [${question.options.map((option) => option.label).join(" / ")}]`).join(" ")
          : [payload.summary ?? "", ...(payload.details ?? []).map((detail) => `${detail.label}: ${detail.value}`)].join(" · "),
        agent: requestedBy ? this.roleByName(requestedBy) : this.roleOf(row.agent_id),
        threadId: row.thread_id,
        at: row.created_at,
        answer: "unanswered",
      };
      try {
        record.answer = await this.answer(row.id, record.kind, payload.questions ?? []);
      } catch {
        // The next poll tries again while the request is still pending.
        continue;
      }
      this.seen.set(row.id, record);
      this.requests.push(record);
    }
  }

  /** The role of an agent named on a delegated card. Coworker roles are their names. */
  private roleByName(name: string): string {
    for (const role of this.roles.keys()) if (role === name) return role;
    return "main";
  }

  private async answer(id: string, kind: RecordedRequest["kind"], questions: QuestionItem[]): Promise<RecordedRequest["answer"]> {
    if (kind === "secret") {
      await this.api.cancelPendingRequest(id);
      return "cancelled";
    }
    if (kind === "approval") {
      const policy = this.responses.approvals ?? "approve";
      if (policy === "unanswered") return "unanswered";
      if (policy === "approve") {
        await this.api.approvePendingRequest(id);
        return "approved";
      }
      await this.api.rejectPendingRequest(id, { note: "Not now." });
      return "rejected";
    }
    const policy = this.responses.questions ?? "cancel";
    if (policy === "unanswered") return "unanswered";
    if (policy === "cancel") {
      await this.api.cancelPendingRequest(id);
      return "cancelled";
    }
    await this.api.answerQuestions(id, { answers: answersFor(questions, policy.answer) });
    return "answered";
  }
}

/** Picks the option whose label contains the text in each question, or types the text. */
export function answersFor(questions: readonly QuestionItem[], text: string): Record<string, QuestionAnswer> {
  const wanted = text.toLowerCase();
  return Object.fromEntries(questions.map((question) => {
    const index = question.options.findIndex((option) => option.label.toLowerCase().includes(wanted) || wanted.includes(option.label.toLowerCase()));
    return [question.id, index >= 0 ? { selected: [index], text: null } : { selected: [], text }];
  }));
}
