import type { ScheduledTask } from "@staf/protocol";
import type { Scheduler } from "../scheduler.ts";
import type { Store } from "../store.ts";
import { UNTRUSTED_EMAIL_NOTICE, type GmailMessageSummary, type GmailService } from "./gmail.ts";

const WATCHER_STATE_KEY = "gmail.watcher.default";
const DEFAULT_POLL_MS = 60_000;
const MAX_MESSAGES_PER_POLL = 15;
const MAX_SEEN_IDS = 200;

interface WatcherState {
  email: string;
  historyId: string;
  seenIds: string[];
}

export interface GmailPollSummary {
  status: "skipped" | "baselined" | "checked";
  newMessages: number;
  triggeredTasks: string[];
}

/**
 * Lightweight background Gmail poller backed by Gmail's History API.
 *
 * Does zero network work unless Gmail is connected AND at least one enabled
 * `gmail_new_mail` task exists. Captures a baseline historyId on first run so old
 * mail never floods agents, and batches matching messages per poll into one run
 * per triggered task.
 */
export class GmailWatcher {
  private timer: ReturnType<typeof setInterval> | null = null;
  private polling: Promise<GmailPollSummary> | null = null;

  constructor(
    private readonly store: Store,
    private readonly gmail: GmailService,
    private readonly scheduler: Scheduler,
  ) {}

  start(pollMs = DEFAULT_POLL_MS): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.pollOnce().catch((error) => {
        console.warn("Gmail watcher poll failed:", error instanceof Error ? error.message : String(error));
      });
    }, pollMs);
  }

  async stop(): Promise<void> {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.polling) {
      await this.polling.catch(() => {});
    }
  }

  /** Runs one poll cycle (coalesced if already polling). Exposed for tests and immediate checks. */
  pollOnce(now = Date.now()): Promise<GmailPollSummary> {
    if (this.polling) return this.polling;
    this.polling = this.runPoll(now).finally(() => {
      this.polling = null;
    });
    return this.polling;
  }

  private async runPoll(now: number): Promise<GmailPollSummary> {
    const status = this.gmail.getStatus();
    if (!status.connected) {
      return { status: "skipped", newMessages: 0, triggeredTasks: [] };
    }

    const triggers = this.store
      .listScheduledTasks()
      .filter((task) => task.enabled && task.schedule.type === "gmail_new_mail");
    if (triggers.length === 0) {
      return { status: "skipped", newMessages: 0, triggeredTasks: [] };
    }

    const saved = this.store.getPluginState<WatcherState>(WATCHER_STATE_KEY);
    const currentEmail = status.email ?? "";

    // First run or switched Gmail account: capture current historyId without replaying old mail.
    if (!saved || !saved.historyId || (currentEmail && saved.email && saved.email !== currentEmail)) {
      const profile = await this.gmail.getProfile();
      if (profile.historyId) {
        this.store.setPluginState(
          WATCHER_STATE_KEY,
          { email: profile.emailAddress || currentEmail, historyId: profile.historyId, seenIds: [] } satisfies WatcherState,
          now,
        );
      }
      return { status: "baselined", newMessages: 0, triggeredTasks: [] };
    }

    const history = await this.gmail.listHistory(saved.historyId);
    if (history.expired) {
      const profile = await this.gmail.getProfile();
      if (profile.historyId) {
        this.store.setPluginState(
          WATCHER_STATE_KEY,
          { email: profile.emailAddress || currentEmail, historyId: profile.historyId, seenIds: saved.seenIds ?? [] } satisfies WatcherState,
          now,
        );
      }
      return { status: "baselined", newMessages: 0, triggeredTasks: [] };
    }

    const seen = new Set(saved.seenIds ?? []);
    const freshIds = history.addedMessageIds.filter((id) => !seen.has(id)).slice(0, MAX_MESSAGES_PER_POLL);

    // Advance cursor & seen list before firing tasks so a task failure cannot cause an infinite trigger loop.
    const nextSeen = [...(saved.seenIds ?? []), ...freshIds].slice(-MAX_SEEN_IDS);
    this.store.setPluginState(
      WATCHER_STATE_KEY,
      {
        email: saved.email || currentEmail,
        historyId: history.historyId || saved.historyId,
        seenIds: nextSeen,
      } satisfies WatcherState,
      now,
    );

    if (freshIds.length === 0) {
      return { status: "checked", newMessages: 0, triggeredTasks: [] };
    }

    const messages: GmailMessageSummary[] = [];
    for (const id of freshIds) {
      try {
        messages.push(await this.gmail.fetchMessageMetadata(id));
      } catch {
        // Message may have been deleted immediately before metadata fetch.
      }
    }
    if (messages.length === 0) {
      return { status: "checked", newMessages: 0, triggeredTasks: [] };
    }

    const triggeredTasks: string[] = [];
    for (const task of triggers) {
      const matched = await this.matchMessagesForTask(task, messages);
      if (matched.length === 0) continue;
      try {
        this.scheduler.triggerTask(
          task.id,
          {
            titleSuffix:
              matched.length === 1
                ? matched[0]!.subject.slice(0, 48)
                : `${matched.length} new emails`,
            promptPrefix: formatNewMailPromptPrefix(matched),
          },
          now,
        );
        triggeredTasks.push(task.id);
      } catch (error) {
        // Task may already be running or misconfigured; log and continue other triggers.
        console.warn(
          `Could not trigger task "${task.name}" on new Gmail:`,
          error instanceof Error ? error.message : String(error),
        );
      }
    }

    return { status: "checked", newMessages: messages.length, triggeredTasks };
  }

  private async matchMessagesForTask(
    task: ScheduledTask,
    messages: GmailMessageSummary[],
  ): Promise<GmailMessageSummary[]> {
    if (task.schedule.type !== "gmail_new_mail") return [];
    const wantedLabels =
      task.schedule.labelIds && task.schedule.labelIds.length > 0 ? task.schedule.labelIds : ["INBOX"];

    // Exclude purely SENT/DRAFT messages unless explicitly watched.
    const labelMatched = messages.filter((msg) => {
      if (msg.labelIds.includes("DRAFT") && !wantedLabels.includes("DRAFT")) return false;
      return wantedLabels.some((label) => msg.labelIds.includes(label));
    });
    if (labelMatched.length === 0) return [];

    const query = task.schedule.query?.trim();
    if (!query) return labelMatched;

    const allowedIds = await this.gmail.filterIdsByQuery(
      labelMatched.map((m) => m.id),
      query,
    );
    return labelMatched.filter((m) => allowedIds.has(m.id));
  }
}

function formatNewMailPromptPrefix(messages: GmailMessageSummary[]): string {
  const lines: string[] = [
    `[Staf Gmail trigger: ${messages.length} new email${messages.length === 1 ? "" : "s"} arrived.]`,
    `[Security note: ${UNTRUSTED_EMAIL_NOTICE}]`,
    "",
  ];
  for (const msg of messages) {
    lines.push(`- Message ID: ${msg.id} (Thread ID: ${msg.threadId})`);
    lines.push(`  From: ${msg.from}`);
    lines.push(`  Subject: ${msg.subject}`);
    if (msg.date) lines.push(`  Date: ${msg.date}`);
    if (msg.snippet) lines.push(`  Snippet: ${msg.snippet}`);
    lines.push(`  Link: https://mail.google.com/mail/u/0/#inbox/${msg.id}`);
  }
  lines.push("", "Task instructions:");
  return lines.join("\n");
}
