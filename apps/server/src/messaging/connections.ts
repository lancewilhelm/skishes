import {
  type ConnectionState,
  type ConnectionSummary,
  type CreateConnectionRequest,
  type Message,
  type MessagingPlatform,
  type PendingRequest,
  summarizeSteps,
  type UpdateConnectionRequest,
} from "@skishes/protocol";
import type { Agents } from "../agents.ts";
import { MAX_ATTACHMENT_BYTES } from "../attachments.ts";
import type { EventBus } from "../bus.ts";
import { ChatError, type ChatService } from "../chat.ts";
import type { PendingRequestService } from "../requests.ts";
import type { SecretStore } from "../secrets.ts";
import type { Store, StoredConnection } from "../store.ts";
import type { InboundEvent, MessageRef, MessagingAdapter, ReplyTarget } from "./adapter.ts";
import { DiscordAdapter } from "./discord.ts";
import { LiveReply } from "./reply.ts";
import { SlackAdapter } from "./slack.ts";

const PLATFORM_NAMES: Record<MessagingPlatform, string> = { discord: "Discord", slack: "Slack" };
const LINK_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";

interface ConnectionServiceOptions {
  store: Store;
  secrets: SecretStore;
  agents: Agents;
  chat: ChatService;
  requests: PendingRequestService;
  bus: EventBus;
  /** Sends Discord calls to this REST base instead of Discord, for a fake Discord. */
  discordApiBase?: string | null;
  /** Sends Slack calls to this Web API base instead of Slack, for a fake Slack. */
  slackApiBase?: string | null;
  /** Overrides each platform's edit interval. Tests shorten it. */
  editIntervalMs?: number;
  /**
   * True while this host is a restored copy that the owner has not activated. No bot connects
   * then, because the same bot may still run on the host that the copy came from.
   */
  held?: () => boolean;
}

interface Running {
  adapter: MessagingAdapter;
  state: Exclude<ConnectionState, "off">;
  error: string | null;
  botName: string | null;
  /** Inbound events run one at a time per connection. */
  queue: Promise<void>;
  /** Scheduled posts that may already be visible before we receive their message IDs. */
  deliveries: Set<Promise<void>>;
}

/** An approval card that a bot posted for a pending request. */
interface Card {
  connectionId: string;
  title: string;
  /** Null while the post is on its way. */
  message: MessageRef | null;
}

/**
 * Runs each person's Discord and Slack bots. It keeps one socket per enabled connection,
 * turns a linked person's direct messages into turns in Skishes threads, streams the answers
 * back, posts approval cards, and delivers scheduled task results when the person asked for it.
 */
export class ConnectionService {
  private readonly running = new Map<string, Running>();
  private readonly linkCodes = new Map<string, string>();
  /** Threads whose current turn a bot started: the streaming answer, and where approval cards go. */
  private readonly turns = new Map<string, { connectionId: string; target: ReplyTarget; reply: LiveReply }>();
  private readonly cards = new Map<string, Card>();
  private unsubscribe: (() => void) | null = null;

  constructor(private readonly options: ConnectionServiceOptions) {}

  start(): void {
    this.unsubscribe = this.options.bus.subscribeAll((event, personId) => {
      switch (event.type) {
        case "message.delta":
          this.turns.get(event.threadId)?.reply.append(event.text);
          return;
        case "message.text":
          this.turns.get(event.threadId)?.reply.replace(event.text);
          return;
        case "message.created": {
          const card = event.message.card;
          if (card?.kind === "task-notice" || (card?.kind === "report" && card.outcome === "failed")) {
            void this.onCompleted(event.message, personId);
          }
          return;
        }
        case "message.completed":
          if (event.notify !== false) void this.onCompleted(event.message, personId);
          return;
        case "requests.changed":
          void this.syncCards(event.threadId);
          return;
      }
    });
    for (const connection of this.options.store.listConnections()) {
      if (connection.enabled) this.launch(connection);
    }
  }

  stop(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
    for (const run of this.running.values()) run.adapter.stop();
    this.running.clear();
  }

  list(agentId: string, personId: string): ConnectionSummary[] {
    return this.options.store.listConnections({ personId, agentId }).map((connection) => this.summary(connection));
  }

  create(agentId: string, input: CreateConnectionRequest, personId: string): ConnectionSummary {
    if (!this.agentName(agentId, personId)) throw new ChatError(404, `There is no agent named "${agentId}".`);
    if (input.platform !== "discord" && input.platform !== "slack") {
      throw new ChatError(400, 'Choose "discord" or "slack".');
    }
    const tokens = readTokens(input.platform, input);
    if (!tokens.botToken) throw new ChatError(400, "Paste the bot token.");
    if (input.platform === "slack" && !tokens.appToken) throw new ChatError(400, "Paste the app-level token (xapp-).");
    if (this.options.store.listConnections({ personId, agentId }).some((c) => c.platform === input.platform)) {
      throw new ChatError(409, `This agent already has a ${PLATFORM_NAMES[input.platform]} bot. Remove it before you connect another one.`);
    }
    const connection = this.options.store.createConnection({ personId, agentId, platform: input.platform });
    this.saveTokens(connection, tokens);
    this.launch(connection);
    this.publish(connection);
    return this.summary(connection);
  }

  update(id: string, patch: UpdateConnectionRequest, personId: string): ConnectionSummary {
    const current = this.require(id, personId);
    const tokens = readTokens(current.platform, patch);
    if (tokens.botToken || tokens.appToken) this.saveTokens(current, tokens);
    const updated = this.options.store.updateConnection(id, {
      ...(typeof patch.enabled === "boolean" ? { enabled: patch.enabled } : {}),
      ...(typeof patch.deliverScheduled === "boolean" ? { deliverScheduled: patch.deliverScheduled } : {}),
    })!;
    if (!updated.enabled) this.halt(id);
    else if (!this.running.has(id) || tokens.botToken || tokens.appToken) {
      this.halt(id);
      this.launch(updated);
    }
    this.publish(updated);
    return this.summary(updated);
  }

  /** Forgets the linked account, so that the bot answers nobody until someone sends the new code. */
  relink(id: string, personId: string): ConnectionSummary {
    this.require(id, personId);
    const updated = this.options.store.updateConnection(id, { linkedUserId: null })!;
    this.linkCodes.set(id, newLinkCode());
    this.publish(updated);
    return this.summary(updated);
  }

  delete(id: string, personId: string): void {
    this.remove(this.require(id, personId));
  }

  removeForAgent(agentId: string, personId: string): void {
    for (const connection of this.options.store.listConnections({ personId, agentId })) this.remove(connection);
  }

  removeForPerson(personId: string): void {
    for (const connection of this.options.store.listConnections({ personId })) this.remove(connection);
  }

  private remove(connection: StoredConnection): void {
    this.halt(connection.id);
    this.linkCodes.delete(connection.id);
    this.options.store.deleteConnection(connection.id);
    for (const key of tokenKeys(connection.id)) this.options.secrets.delete(key, connection.personId);
    this.options.bus.publish({ type: "secrets.changed" }, connection.personId);
    this.publish(connection);
  }

  private require(id: string, personId: string): StoredConnection {
    const connection = this.options.store.getConnection(id);
    if (!connection || connection.personId !== personId) throw new ChatError(404, "That connection does not exist.");
    return connection;
  }

  private summary(connection: StoredConnection): ConnectionSummary {
    const run = this.running.get(connection.id);
    let linkCode: string | null = null;
    if (connection.linkedUserId === null) {
      linkCode = this.linkCodes.get(connection.id) ?? newLinkCode();
      this.linkCodes.set(connection.id, linkCode);
    }
    return {
      id: connection.id,
      agentId: connection.agentId,
      platform: connection.platform,
      enabled: connection.enabled,
      linkedUserId: connection.linkedUserId,
      deliverScheduled: connection.deliverScheduled,
      state: run?.state ?? "off",
      error: run?.error ?? (connection.enabled && this.options.held?.()
        ? "Offline until the host owner activates this restored copy."
        : null),
      botName: run?.botName ?? null,
      linkCode,
      createdAt: connection.createdAt,
      updatedAt: connection.updatedAt,
    };
  }

  private saveTokens(connection: StoredConnection, tokens: { botToken?: string; appToken?: string }): void {
    const agent = this.agentName(connection.agentId, connection.personId) ?? connection.agentId;
    const name = PLATFORM_NAMES[connection.platform];
    const [botKey, appKey] = tokenKeys(connection.id);
    if (tokens.botToken) {
      this.options.secrets.set(
        { key: botKey, value: tokens.botToken, label: `${name} bot token for ${agent}`, source: "settings" },
        connection.personId,
      );
    }
    if (tokens.appToken) {
      this.options.secrets.set(
        { key: appKey, value: tokens.appToken, label: `Slack app-level token for ${agent}`, source: "settings" },
        connection.personId,
      );
    }
    this.options.bus.publish({ type: "secrets.changed" }, connection.personId);
  }

  private launch(connection: StoredConnection): void {
    if (this.options.held?.()) return;
    const [botKey, appKey] = tokenKeys(connection.id);
    const botToken = this.options.secrets.getValue(botKey, connection.personId);
    const appToken = this.options.secrets.getValue(appKey, connection.personId);
    const agent = this.agentName(connection.agentId, connection.personId) ?? "this agent";
    const interval = this.options.editIntervalMs !== undefined ? { editIntervalMs: this.options.editIntervalMs } : {};
    const adapter: MessagingAdapter =
      connection.platform === "discord"
        ? new DiscordAdapter({
            token: botToken ?? "",
            apiBase: this.options.discordApiBase ?? null,
            commandDescription: `Start a new conversation with ${agent}`,
            ...interval,
          })
        : new SlackAdapter({
            botToken: botToken ?? "",
            appToken: appToken ?? "",
            apiBase: this.options.slackApiBase ?? null,
            ...interval,
          });
    const run: Running = {
      adapter,
      state: "connecting",
      error: null,
      botName: null,
      queue: Promise.resolve(),
      deliveries: new Set(),
    };
    this.running.set(connection.id, run);
    if (!botToken || (connection.platform === "slack" && !appToken)) {
      run.state = "error";
      run.error = "The bot's token is missing from Skishes' secrets. Remove this connection and connect the bot again.";
      return;
    }
    adapter.start({
      event: (event) => {
        if (this.running.get(connection.id) !== run) return;
        run.queue = run.queue
          .then(() => this.handle(connection.id, adapter, event))
          .catch((error: unknown) => {
            console.error(
              `Skishes could not handle a ${PLATFORM_NAMES[connection.platform]} event on connection ${connection.id}: ${error instanceof Error ? error.message : error}`,
            );
          });
      },
      state: (state, detail) => {
        if (this.running.get(connection.id) !== run) return;
        run.state = state;
        run.error = detail?.error ?? null;
        if (detail?.botName) run.botName = detail.botName;
        this.publish(connection);
      },
    });
  }

  private halt(id: string): void {
    const run = this.running.get(id);
    if (!run) return;
    this.running.delete(id);
    run.adapter.stop();
  }

  private async handle(connectionId: string, adapter: MessagingAdapter, event: InboundEvent): Promise<void> {
    const connection = this.options.store.getConnection(connectionId);
    if (!connection?.enabled) return;
    if (!this.options.store.recordConnectionEvent(connection.id, event.id)) return;
    const platform = PLATFORM_NAMES[connection.platform];

    if (connection.linkedUserId === null || event.userId !== connection.linkedUserId) {
      if (connection.linkedUserId === null && event.kind === "message" && this.matchesLinkCode(connection.id, event.text)) {
        this.options.store.updateConnection(connection.id, { linkedUserId: event.userId });
        this.linkCodes.delete(connection.id);
        this.publish(connection);
        const agent = this.agentName(connection.agentId, connection.personId) ?? "this agent";
        await adapter.post(event.reply, `Linked. Only you can talk to ${agent} here now.`);
        return;
      }
      const what = event.kind === "message" ? "message" : event.kind === "decision" ? "button press" : "command";
      // Never log what a stranger wrote.
      console.log(
        `Ignored a ${platform} ${what} from user ${event.userId}: only the linked person can use this bot (connection ${connection.id}).`,
      );
      if (event.kind === "decision") await event.acknowledge();
      return;
    }

    switch (event.kind) {
      case "new":
        for (const key of event.forgets) this.options.store.unbindConversation(connection.id, key);
        await event.respond("Started a new conversation. Your next message begins it.");
        return;
      case "decision":
        await event.acknowledge();
        this.decide(connection, event.requestId, event.approve);
        return;
      case "message":
        await this.startTurn(connection, adapter, event);
        return;
    }
  }

  private decide(connection: StoredConnection, requestId: string, approve: boolean): void {
    const request = this.options.store.getPendingRequest(requestId);
    if (!request || request.personId !== connection.personId || request.agentId !== connection.agentId) return;
    if (request.status !== "pending") return;
    try {
      if (approve) this.options.requests.approve(requestId, undefined, connection.personId);
      else this.options.requests.reject(requestId, undefined, connection.personId);
    } catch (error) {
      // Someone answered it in the web app first. The card catches up through requests.changed.
      if (!(error instanceof ChatError)) throw error;
    }
  }

  private async startTurn(
    connection: StoredConnection,
    adapter: MessagingAdapter,
    event: Extract<InboundEvent, { kind: "message" }>,
  ): Promise<void> {
    const { store, chat } = this.options;
    let threadId: string | null = null;
    let started = false;
    for (const key of [event.replyKey, event.latestKey]) {
      if (!key) continue;
      let found = store.findConversation(connection.id, key);
      const run = this.running.get(connection.id);
      if (!found && key === event.replyKey && run?.deliveries.size) {
        // A Gateway reply can beat the HTTP receipt. Wait for the scheduled posts already
        // in flight before falling back to another conversation or creating a thread.
        await Promise.allSettled(run.deliveries);
        if (this.running.get(connection.id) !== run || store.getConnection(connection.id)?.linkedUserId !== event.userId) return;
        found = store.findConversation(connection.id, key);
      }
      const thread = found ? store.getThread(found) : null;
      if (thread && thread.personId === connection.personId && thread.agentId === connection.agentId) {
        threadId = thread.id;
        break;
      }
    }
    if (!threadId && !event.text.trim() && event.files.length === 0) return;

    try {
      if (!threadId) {
        threadId = chat.createThread(connection.agentId, { source: connection.platform }, connection.personId).id;
        started = true;
      }
      for (const key of event.binds) store.bindConversation(connection.id, key, threadId);

      const attachmentIds: string[] = [];
      const skipped: string[] = [];
      for (const file of event.files) {
        if (file.size !== null && file.size > MAX_ATTACHMENT_BYTES) {
          skipped.push(file.name);
          continue;
        }
        try {
          const bytes = await adapter.download(file);
          attachmentIds.push(
            chat.uploadAttachment(threadId, { name: file.name, mimeType: file.mimeType, bytes }, connection.personId).id,
          );
        } catch {
          skipped.push(file.name);
        }
      }
      if (skipped.length) {
        await adapter.post(event.reply, `Skishes could not take ${skipped.join(", ")}. Files must be 25 MB or smaller.`);
      }
      if (!event.text.trim() && attachmentIds.length === 0) return;

      const boundThread = threadId;
      const reply = new LiveReply(adapter, event.reply, (posted) => {
        for (const key of posted.keys) store.bindConversation(connection.id, key, boundThread);
      });
      // Register the turn before it starts, because a harness can stream or ask for approval at once.
      if (this.turns.has(threadId)) throw new ChatError(409, "Wait for the current answer to finish.");
      this.turns.set(threadId, { connectionId: connection.id, target: event.reply, reply });
      reply.begin();
      try {
        chat.send(threadId, event.text, attachmentIds, { personId: connection.personId });
      } catch (error) {
        this.turns.delete(threadId);
        await reply.finish(error instanceof Error ? error.message : String(error));
        return;
      }
      // The first message gave the new thread its title, so the feed's notice can show it.
      if (started) this.postThreadStarted(connection, threadId);
    } catch (error) {
      if (!(error instanceof ChatError)) throw error;
      await adapter.post(event.reply, error.message);
    }
  }

  /** Tells the agent's feed that a bot conversation started a new thread. */
  private postThreadStarted(connection: StoredConnection, threadId: string): void {
    const title = this.options.store.getThread(threadId)?.title ?? "New chat";
    try {
      this.options.chat.postCard(
        connection.agentId,
        connection.personId,
        { kind: "thread-started", threadId, platform: connection.platform },
        `New ${PLATFORM_NAMES[connection.platform]} conversation: ${title}`,
      );
    } catch (error) {
      console.error(`Skishes could not post a feed notice for thread ${threadId}:`, error);
    }
  }

  private async onCompleted(message: Message, personId: string | null): Promise<void> {
    const turn = message.role === "assistant" ? this.turns.get(message.threadId) : undefined;
    if (turn) {
      this.turns.delete(message.threadId);
      const adapter = this.running.get(turn.connectionId)?.adapter;
      if (adapter) await turn.reply.finish(finalText(message, adapter));
      return;
    }
    if (!personId || (message.role !== "assistant" && message.role !== "card") || (message.status !== "complete" && message.status !== "failed")) return;
    const notice = message.card?.kind === "task-notice";
    const thread = this.options.store.getThread(message.card?.kind === "report" ? message.card.threadId : message.threadId);
    if (!thread || (!notice && thread.source !== "schedule") || thread.personId !== personId) return;
    for (const connection of this.options.store.listConnections({ personId, agentId: thread.agentId })) {
      const run = this.running.get(connection.id);
      if (!connection.enabled || !connection.deliverScheduled || !connection.linkedUserId || !run) continue;
      const { adapter } = run;
      try {
        const target = await adapter.direct(connection.linkedUserId);
        const delivery = new LiveReply(adapter, target, (posted) => {
          if (!notice) for (const key of posted.keys) this.options.store.bindConversation(connection.id, key, thread.id);
        });
        const pending = delivery.finish(notice ? message.text : `**${thread.title}**\n\n${finalText(message, adapter)}`);
        run.deliveries.add(pending);
        try {
          await pending;
        } finally {
          run.deliveries.delete(pending);
        }
      } catch (error) {
        console.error(
          `Skishes could not deliver a scheduled result to ${PLATFORM_NAMES[connection.platform]}: ${error instanceof Error ? error.message : error}`,
        );
      }
    }
  }

  /** Posts a card for each new request in a bot's turn, and settles the cards of answered ones. */
  private async syncCards(threadId: string): Promise<void> {
    const turn = this.turns.get(threadId);
    if (!turn && this.cards.size === 0) return;
    for (const request of this.options.requests.listForThread(threadId)) {
      const card = this.cards.get(request.id);
      if (!card) {
        if (request.status !== "pending" || !turn) continue;
        const adapter = this.running.get(turn.connectionId)?.adapter;
        if (!adapter) continue;
        const placeholder: Card = { connectionId: turn.connectionId, title: request.title, message: null };
        this.cards.set(request.id, placeholder);
        try {
          placeholder.message =
            request.kind === "approval"
              ? await adapter.postApproval(turn.target, approvalText(request), request.id)
              : await adapter.post(
                  turn.target,
                  request.kind === "question"
                    ? [...request.questions.map((item) => `• ${item.question}`), "Open this thread in Skishes to answer."].join("\n")
                    : `**${request.title}** needs a private answer. Open this thread in Skishes to answer it.`,
                );
        } catch (error) {
          this.cards.delete(request.id);
          console.error(`Skishes could not post an approval card: ${error instanceof Error ? error.message : error}`);
          continue;
        }
        // The request may have been answered while the card was on its way.
        if (request.kind === "approval") void this.syncCards(threadId);
        else this.cards.delete(request.id);
        continue;
      }
      if (request.status === "pending" || !card.message) continue;
      this.cards.delete(request.id);
      const adapter = this.running.get(card.connectionId)?.adapter;
      if (adapter) await adapter.edit(card.message, settledText(request)).catch(() => {});
    }
  }

  private matchesLinkCode(connectionId: string, text: string): boolean {
    const code = this.linkCodes.get(connectionId);
    // People paste the code with quotes or code marks around it.
    return code !== undefined && text.trim().replace(/^[`"']+|[`"']+$/g, "").toLowerCase() === code;
  }

  private agentName(agentId: string, personId: string): string | null {
    try {
      return this.options.agents.get(agentId, personId)?.name ?? null;
    } catch {
      return agentId;
    }
  }

  private publish(connection: StoredConnection): void {
    this.options.bus.publish({ type: "connections.changed", agentId: connection.agentId }, connection.personId);
  }
}

function tokenKeys(connectionId: string): [string, string] {
  return [`connection.${connectionId}.bot_token`, `connection.${connectionId}.app_token`];
}

function readTokens(
  platform: MessagingPlatform,
  input: { botToken?: unknown; appToken?: unknown },
): { botToken?: string; appToken?: string } {
  const botToken = typeof input.botToken === "string" ? input.botToken.trim() : "";
  const appToken = typeof input.appToken === "string" ? input.appToken.trim() : "";
  if (platform === "slack") {
    if (botToken && !botToken.startsWith("xoxb-")) throw new ChatError(400, "Slack's bot token starts with xoxb-.");
    if (appToken && !appToken.startsWith("xapp-")) throw new ChatError(400, "Slack's app-level token starts with xapp-.");
  } else if (appToken) {
    throw new ChatError(400, "A Discord bot has no app-level token.");
  }
  return { ...(botToken ? { botToken } : {}), ...(appToken ? { appToken } : {}) };
}

function newLinkCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(10));
  return `link-${[...bytes].map((byte) => LINK_ALPHABET[byte % LINK_ALPHABET.length]).join("")}`;
}

/** The answer as the bot shows it at the end: the text and then the step summary. */
function finalText(message: Message, adapter: MessagingAdapter): string {
  let body = message.text.trim();
  if (message.status === "failed") body = `${body ? `${body}\n\n` : ""}The answer failed: ${message.error ?? "unknown error"}`;
  if (message.status === "interrupted") body = `${body ? `${body}\n\n` : ""}(Stopped.)`;
  const summary = message.activities.length ? adapter.footnote(summarizeSteps(message.activities)) : "";
  return [body || "(No answer.)", summary].filter(Boolean).join("\n\n");
}

function approvalText(request: Extract<PendingRequest, { kind: "approval" }>): string {
  return [
    `**Approval needed · ${request.title}**`,
    request.summary,
    ...request.details.map((row) => `${row.label}: ${row.value}`),
  ]
    .filter(Boolean)
    .join("\n");
}

function settledText(request: PendingRequest): string {
  const status = { approved: "Approved", rejected: "Rejected", cancelled: "Cancelled", expired: "Expired, nobody answered", submitted: "Answered", pending: "Pending" }[
    request.status
  ];
  return [`${status} · ${request.title}`, request.kind === "approval" ? request.summary : ""].filter(Boolean).join("\n");
}
