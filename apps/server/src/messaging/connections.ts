import {
  type ConnectionState,
  type ConnectionSummary,
  type CreateConnectionRequest,
  MAX_SHARED_CHANNELS,
  type MemoryEntry,
  memoryBlockLabel,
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
import type { MemoryBackend, ProposalSettled } from "../memory.ts";
import type { PendingRequestService } from "../requests.ts";
import type { SecretStore } from "../secrets.ts";
import type { Store, StoredConnection } from "../store.ts";
import type { InboundEvent, MessageRef, MessagingAdapter, Posted, ReplyTarget, SharedChannels } from "./adapter.ts";
import { DiscordAdapter } from "./discord.ts";
import { LiveReply } from "./reply.ts";
import { SlackAdapter } from "./slack.ts";

const PLATFORM_NAMES: Record<MessagingPlatform, string> = { discord: "Discord", slack: "Slack" };
/** A Discord ID is a number. A Slack channel's ID starts with C, or G for an older private channel, and never D, a direct message. */
const CHANNEL_IDS: Record<MessagingPlatform, RegExp> = { discord: /^\d{15,25}$/, slack: /^[CG][A-Z0-9]{6,20}$/ };
/** The longest speaker name that goes in front of a message from a shared channel. */
const MAX_SPEAKER_LENGTH = 80;
const LINK_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";
/** At most this many memory cards follow one answer. More would crowd the conversation. */
const MAX_MEMORY_CARDS = 5;
/** Each quoted text on a memory card is cut to this length, so that a card stays inside Discord's 2,000 characters. */
const MEMORY_QUOTE_LIMIT = 700;

interface ConnectionServiceOptions {
  store: Store;
  secrets: SecretStore;
  agents: Agents;
  chat: ChatService;
  requests: PendingRequestService;
  memory: MemoryBackend;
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
  /** Scheduled results and memory cards that may already be visible before we receive their message IDs. */
  deliveries: Set<Promise<unknown>>;
}

/** An approval card that a bot posted for a pending request. */
interface Card {
  connectionId: string;
  title: string;
  /** Null while the post is on its way. */
  message: MessageRef | null;
}

/** A memory card that a bot posted for a proposal. */
interface MemoryCard {
  connectionId: string;
  /** Null while the post is on its way. */
  message: MessageRef | null;
  /** Set when the proposal settled before the post returned. */
  settled: ProposalSettled | null;
}

/** A bot conversation's current turn. */
interface BotTurn {
  connectionId: string;
  target: ReplyTarget;
  reply: LiveReply;
  /** Whether other people can read the conversation. Cards then go to the person's direct message. */
  shared: boolean;
}

/**
 * Runs each person's Discord and Slack bots. It keeps one socket per enabled connection,
 * turns a linked person's direct messages into turns in Skishes threads, streams the answers
 * back, posts approval cards, and delivers scheduled task results when the person asked for it.
 * It also answers in the shared channels that the person listed, where anyone may talk to the bot.
 */
export class ConnectionService {
  private readonly running = new Map<string, Running>();
  private readonly linkCodes = new Map<string, string>();
  /** Threads whose current turn a bot started: the streaming answer, and where approval cards go. */
  private readonly turns = new Map<string, BotTurn>();
  private readonly cards = new Map<string, Card>();
  /** Memory cards by proposal ID. A proposal can have one card on each of the agent's bots. */
  private readonly memoryCards = new Map<string, MemoryCard[]>();
  private unsubscribe: (() => void) | null = null;
  private unsubscribeMemory: (() => void) | null = null;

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
          // A turn for someone else in a shared channel notifies nobody, but its answer still goes to the channel.
          if (event.notify !== false || (event.message.role === "assistant" && this.turns.has(event.message.threadId))) {
            void this.onCompleted(event.message, personId);
          }
          return;
        case "requests.changed":
          void this.syncCards(event.threadId);
          return;
      }
    });
    this.unsubscribeMemory = this.options.memory.onProposalSettled((settled) => void this.settleMemoryCards(settled));
    for (const connection of this.options.store.listConnections()) {
      if (connection.enabled) this.launch(connection);
    }
  }

  stop(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.unsubscribeMemory?.();
    this.unsubscribeMemory = null;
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
    const before = this.sharedChannels(id);
    const channels: SharedChannels = {
      channelIds: patch.allowedChannelIds === undefined ? before.channelIds : readChannelIds(current.platform, patch.allowedChannelIds),
      mentionOnly: typeof patch.channelMentionOnly === "boolean" ? patch.channelMentionOnly : before.mentionOnly,
    };
    if (patch.allowedChannelIds !== undefined && channels.channelIds.length && !this.mayShare(current)) {
      throw new ChatError(400, "A private Skish cannot answer in shared channels.");
    }
    const channelsChanged = JSON.stringify(channels) !== JSON.stringify(before);
    if (channelsChanged) this.options.store.saveHostSetting(channelsKey(id), channels);
    if (tokens.botToken || tokens.appToken) this.saveTokens(current, tokens);
    const updated = this.options.store.updateConnection(id, {
      ...(typeof patch.enabled === "boolean" ? { enabled: patch.enabled } : {}),
      ...(typeof patch.deliverScheduled === "boolean" ? { deliverScheduled: patch.deliverScheduled } : {}),
    })!;
    if (!updated.enabled) this.halt(id);
    else if (!this.running.has(id) || tokens.botToken || tokens.appToken || channelsChanged) {
      // Discord learns which messages the bot wants only when it connects.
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
    this.options.store.db.run("DELETE FROM host_settings WHERE key = ?", [channelsKey(connection.id)]);
    for (const key of tokenKeys(connection.id)) this.options.secrets.delete(key, connection.personId);
    this.options.bus.publish({ type: "secrets.changed" }, connection.personId);
    this.publish(connection);
  }

  private require(id: string, personId: string): StoredConnection {
    const connection = this.options.store.getConnection(id);
    if (!connection || connection.personId !== personId) throw new ChatError(404, "That connection does not exist.");
    return connection;
  }

  /** The shared channels that the person listed for a connection, or none. */
  private sharedChannels(id: string): SharedChannels {
    const saved = this.options.store.hostSetting(channelsKey(id));
    return saved === null ? { channelIds: [], mentionOnly: true } : (JSON.parse(saved) as SharedChannels);
  }

  /** A private Skish never talks in a shared channel, and neither does one that Skishes cannot read. */
  private mayShare(connection: StoredConnection): boolean {
    try {
      return this.options.agents.get(connection.agentId, connection.personId)?.locked === false;
    } catch {
      return false;
    }
  }

  private summary(connection: StoredConnection): ConnectionSummary {
    const channels = this.sharedChannels(connection.id);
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
      allowedChannelIds: [...channels.channelIds],
      channelMentionOnly: channels.mentionOnly,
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
    const channels = this.sharedChannels(connection.id);
    const interval = this.options.editIntervalMs !== undefined ? { editIntervalMs: this.options.editIntervalMs } : {};
    const adapter: MessagingAdapter =
      connection.platform === "discord"
        ? new DiscordAdapter({
            token: botToken ?? "",
            apiBase: this.options.discordApiBase ?? null,
            commandDescription: `Start a new conversation with ${agent}`,
            channels,
            ...interval,
          })
        : new SlackAdapter({
            botToken: botToken ?? "",
            appToken: appToken ?? "",
            channels,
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
    const platform = PLATFORM_NAMES[connection.platform];
    const shared = event.kind === "message" ? event.shared : undefined;
    if (shared) {
      // The person may have changed the list, or unlinked their account, since the adapter took the message.
      // A link code never works here, because everyone in the channel can read it.
      const { channelIds } = this.sharedChannels(connection.id);
      if (connection.linkedUserId === null || !channelIds.includes(shared.channelId) || !this.mayShare(connection)) return;
    }
    const links = !shared && connection.linkedUserId === null && event.kind === "message" && this.matchesLinkCode(connection.id, event.text);

    // Anyone who finds the bot can write to it, so an event from a stranger ends here, before Skishes saves anything.
    if (!shared && !links && (connection.linkedUserId === null || event.userId !== connection.linkedUserId)) {
      const what = event.kind === "message" ? "message" : event.kind === "decision" ? "button press" : "command";
      // Never log what a stranger wrote.
      console.log(
        `Ignored a ${platform} ${what} from user ${event.userId}: only the linked person can use this bot (connection ${connection.id}).`,
      );
      if (event.kind === "decision") await event.acknowledge();
      return;
    }
    if (!this.options.store.recordConnectionEvent(connection.id, event.id)) return;

    if (links) {
      this.options.store.updateConnection(connection.id, { linkedUserId: event.userId });
      this.linkCodes.delete(connection.id);
      this.publish(connection);
      const agent = this.agentName(connection.agentId, connection.personId) ?? "this agent";
      await adapter.post(event.reply, `Linked. Only you can talk to ${agent} here now.`);
      return;
    }

    switch (event.kind) {
      case "new":
        for (const key of event.forgets) this.options.store.unbindConversation(connection.id, key);
        await event.respond("Started a new conversation. Your next message begins it.");
        return;
      case "decision":
        await event.acknowledge();
        if (event.subject === "memory") await this.decideMemory(connection, adapter, event.requestId, event.approve, event.message);
        else this.decide(connection, event.requestId, event.approve);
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

  /**
   * Approves or rejects a memory proposal from a bot's card. The card changes through
   * `settleMemoryCards`, as it does when the person answers in the web app.
   */
  private async decideMemory(
    connection: StoredConnection,
    adapter: MessagingAdapter,
    proposalId: string,
    approve: boolean,
    pressed: MessageRef | null,
  ): Promise<void> {
    const proposal = this.options.store.getMemory(proposalId);
    if (proposal && (proposal.personId !== connection.personId || proposal.agentId !== connection.agentId)) return;
    const cards = this.memoryCards.get(proposalId) ?? [];
    let card = cards.find((item) => item.connectionId === connection.id);
    if (!card && pressed) {
      // The host restarted since it posted this card, so it no longer tracks it. Track it again,
      // so that the card changes when the proposal settles.
      card = { connectionId: connection.id, message: pressed, settled: null };
      this.memoryCards.set(proposalId, [...cards, card]);
    }
    if (!proposal || proposal.status !== "proposed") {
      // Answered somewhere else first. A card that Skishes tracked has changed already or soon will.
      if (card?.message && !card.settled) {
        this.forgetMemoryCard(proposalId, card);
        await adapter.edit(card.message, "This memory proposal is no longer waiting.").catch(() => {});
      }
      return;
    }
    try {
      if (approve) this.options.memory.approveProposal(proposalId, {}, connection.personId);
      else this.options.memory.rejectProposal(proposalId, connection.personId);
    } catch (error) {
      if (!(error instanceof ChatError)) throw error;
      // Such as a full block. The proposal still waits, and a later answer in Skishes changes the card again.
      if (card?.message) {
        const text = [`Not saved yet · ${memoryHeading(proposal)}`, error.message, "Open Skishes to answer it there."].join("\n");
        await adapter.edit(card.message, text).catch(() => {});
      }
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
        // A Gateway reply can beat the HTTP receipt. Wait for the posts already
        // in flight before falling back to another conversation or creating a thread.
        await Promise.allSettled(run.deliveries);
        if (this.running.get(connection.id) !== run || store.getConnection(connection.id)?.linkedUserId !== event.userId) return;
        found = store.findConversation(connection.id, key);
      }
      const thread = found ? store.getThread(found) : null;
      // A channel never continues a private thread, and a direct message never continues a channel's.
      const sameAudience = thread?.sharedChannel === (event.shared ? true : undefined);
      if (thread && sameAudience && thread.personId === connection.personId && thread.agentId === connection.agentId) {
        threadId = thread.id;
        break;
      }
    }
    if (!threadId && !event.text.trim() && event.files.length === 0) return;
    const { shared } = event;
    // People talk over an answer in a channel. Only someone who asked the bot hears that it is busy.
    if (shared && !shared.mentioned && threadId && this.turns.has(threadId)) return;

    try {
      if (!threadId) {
        threadId = chat.createThread(connection.agentId, { source: connection.platform, sharedChannel: shared !== undefined }, connection.personId).id;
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
        await adapter.post(event.reply, `Skishes could not take ${skipped.join(", ")}. Files must be uploaded to the chat and be 25 MB or smaller.`);
      }
      if (!event.text.trim() && attachmentIds.length === 0) return;

      const boundThread = threadId;
      const reply = new LiveReply(adapter, event.reply, (posted) => {
        // A channel's posts are found by the channel alone, so a forwarded one cannot carry its thread into a direct message.
        if (!shared) for (const key of posted.keys) store.bindConversation(connection.id, key, boundThread);
      });
      // Register the turn before it starts, because a harness can stream or ask for approval at once.
      if (this.turns.has(threadId)) throw new ChatError(409, "Wait for the current answer to finish.");
      this.turns.set(threadId, { connectionId: connection.id, target: event.reply, reply, shared: shared !== undefined });
      reply.begin();
      try {
        const spoken = shared ? await this.channelMessage(connection, adapter, event, threadId) : { text: event.text };
        chat.send(threadId, spoken.text, attachmentIds, { personId: connection.personId, ...(spoken.trigger ? { trigger: spoken.trigger } : {}) });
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

  /**
   * A shared channel's message as the agent reads it, and who started its turn. Skishes puts the
   * name of anyone but the linked person in front. The thread is marked as a shared channel's from
   * its start, so each of its turns has reduced trust, whoever speaks: memory changes and changes to
   * tasks and agents wait for the person, and granted MCP tools and past conversations are off.
   */
  private async channelMessage(
    connection: StoredConnection,
    adapter: MessagingAdapter,
    event: Extract<InboundEvent, { kind: "message" }>,
    threadId: string,
  ): Promise<{ text: string; trigger?: "agent" }> {
    const { store } = this.options;
    if (event.userId === connection.linkedUserId) return { text: event.text };
    const found = event.shared?.speaker ?? (await adapter.displayName?.(event.userId)) ?? "";
    // A name cannot close its own brackets and pass for another speaker's.
    const name = found.replace(/[[\]\p{C}\s]+/gu, " ").trim().slice(0, MAX_SPEAKER_LENGTH) || event.userId;
    const text = `[${name}]: ${event.text}`.trim();
    // Someone else wrote this, so later steps in the thread treat it as they treat a web page.
    store.recordOutsideRead({ threadId, kind: "web", tool: "shared_channel", text });
    return { text, trigger: "agent" };
  }

  /** Where a turn's cards go. A card can quote private details, so a shared channel never shows one. */
  private async cardTarget(turn: BotTurn, adapter: MessagingAdapter): Promise<ReplyTarget | null> {
    if (!turn.shared) return turn.target;
    const linked = this.options.store.getConnection(turn.connectionId)?.linkedUserId;
    return linked ? adapter.direct(linked) : null;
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
      if (!adapter) return;
      await turn.reply.finish(finalText(message, adapter));
      await this.postMemoryCards(turn.connectionId, adapter, () => this.cardTarget(turn, adapter), message.threadId, message.id, !turn.shared);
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
        await track(run, delivery.finish(notice ? message.text : `**${thread.title}**\n\n${finalText(message, adapter)}`));
        // The run's memory proposals follow its result. A failed run's card stands in for its answer.
        if (!notice) await this.postMemoryCards(connection.id, adapter, async () => target, thread.id, message.role === "assistant" ? message.id : null);
      } catch (error) {
        console.error(
          `Skishes could not deliver a scheduled result to ${PLATFORM_NAMES[connection.platform]}: ${error instanceof Error ? error.message : error}`,
        );
      }
    }
  }

  /**
   * Posts a card with Approve and Reject for each memory proposal that an answer made, after the
   * answer. `messageId` null takes every waiting proposal in the thread. Without `continues`, a reply
   * to a card does not continue the thread, so that a private reply stays out of a shared channel's.
   */
  private async postMemoryCards(
    connectionId: string,
    adapter: MessagingAdapter,
    findTarget: () => Promise<ReplyTarget | null>,
    threadId: string,
    messageId: string | null,
    continues = true,
  ): Promise<void> {
    // The bot stopped, or the host shut down, while the answer was posted.
    const run = this.running.get(connectionId);
    if (run?.adapter !== adapter) return;
    try {
      const proposals = this.options.memory
        .listThreadProposals(threadId)
        .filter((proposal) => messageId === null || sourceMessage(proposal) === messageId)
        .filter((proposal) => !this.memoryCards.get(proposal.id)?.some((card) => card.connectionId === connectionId));
      const target = proposals.length ? await findTarget() : null;
      if (!target) return;
      for (const proposal of proposals.slice(0, MAX_MEMORY_CARDS)) {
        const card: MemoryCard = { connectionId, message: null, settled: null };
        this.memoryCards.set(proposal.id, [...(this.memoryCards.get(proposal.id) ?? []), card]);
        const post = async () => {
          const posted = await postCard(adapter, target, memoryCardText(proposal, Infinity), memoryCardText(proposal), proposal.id, "memory");
          card.message = posted;
          // A reply to the card continues the answer's thread.
          if (continues) for (const key of posted.keys) this.options.store.bindConversation(connectionId, key, threadId);
          return posted;
        };
        let posted: Posted;
        try {
          posted = await track(run, post());
        } catch (error) {
          this.forgetMemoryCard(proposal.id, card);
          throw error;
        }
        // The person may have answered in the web app while the card was on its way.
        if (card.settled) {
          this.forgetMemoryCard(proposal.id, card);
          await adapter.edit(posted, settledMemoryText(card.settled)).catch(() => {});
        }
      }
      const more = proposals.length - MAX_MEMORY_CARDS;
      if (more > 0) {
        await adapter.post(target, `${more} more memory ${more === 1 ? "proposal waits" : "proposals wait"} for you in Skishes.`);
      }
    } catch (error) {
      console.error(`Skishes could not post a memory card: ${error instanceof Error ? error.message : error}`);
    }
  }

  /** Changes each bot card of a proposal that was approved, rejected, or deleted, wherever that happened. */
  private async settleMemoryCards(settled: ProposalSettled): Promise<void> {
    const cards = this.memoryCards.get(settled.proposal.id) ?? [];
    for (const card of cards) card.settled = settled;
    // A card that is still on its way changes when its post returns.
    const posted = cards.filter((card) => card.message);
    for (const card of posted) this.forgetMemoryCard(settled.proposal.id, card);
    for (const card of posted) {
      const adapter = this.running.get(card.connectionId)?.adapter;
      if (adapter) await adapter.edit(card.message!, settledMemoryText(settled)).catch(() => {});
    }
  }

  private forgetMemoryCard(proposalId: string, card: MemoryCard): void {
    const rest = (this.memoryCards.get(proposalId) ?? []).filter((item) => item !== card);
    if (rest.length) this.memoryCards.set(proposalId, rest);
    else this.memoryCards.delete(proposalId);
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
          const target = await this.cardTarget(turn, adapter);
          if (!target) {
            this.cards.delete(request.id);
            continue;
          }
          placeholder.message =
            request.kind === "approval"
              ? await postCard(adapter, target, approvalText(request), approvalText(request, CUT_ROW), request.id, "request")
              : await adapter.post(
                  target,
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

/** Counts a post as in flight until its message IDs are known, so that a fast reply to it can wait for them. */
async function track<T>(run: Running, post: Promise<T>): Promise<T> {
  run.deliveries.add(post);
  try {
    return await post;
  } finally {
    run.deliveries.delete(post);
  }
}

function tokenKeys(connectionId: string): [string, string] {
  return [`connection.${connectionId}.bot_token`, `connection.${connectionId}.app_token`];
}

/** The host setting that holds a connection's shared channels. */
function channelsKey(connectionId: string): string {
  return `connection-channels:${connectionId}`;
}

function readChannelIds(platform: MessagingPlatform, value: unknown): string[] {
  if (!Array.isArray(value) || !value.every((id): id is string => typeof id === "string")) {
    throw new ChatError(400, "Give the shared channels as a list of channel IDs.");
  }
  const ids = [...new Set(value.map((id) => id.trim()).filter(Boolean))];
  if (ids.length > MAX_SHARED_CHANNELS) throw new ChatError(400, `A bot can answer in at most ${MAX_SHARED_CHANNELS} shared channels.`);
  const wrong = ids.find((id) => !CHANNEL_IDS[platform].test(id));
  if (wrong !== undefined) {
    throw new ChatError(400, `"${wrong.slice(0, 40)}" is not a ${PLATFORM_NAMES[platform]} channel ID. ${
      platform === "discord" ? "It is a long number, such as 123456789012345678." : "It starts with C or G, such as C0123456789."
    }`);
  }
  return ids;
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

/**
 * Posts a card with its buttons when the platform's message holds all of its text. Otherwise it posts
 * a shorter one without buttons, so that nobody approves text that the card does not show.
 */
async function postCard(adapter: MessagingAdapter, target: ReplyTarget, full: string, short: string, id: string, subject: "request" | "memory"): Promise<Posted> {
  if (full.length <= adapter.maxLength) return adapter.postApproval(target, full, id, subject);
  const note = "\n**This is too long to show here. Open Skishes to read all of it and answer.**";
  return adapter.post(target, `${short.slice(0, adapter.maxLength - note.length)}${note}`);
}

/** The most text of one row on an approval that is too long for one message. */
const CUT_ROW = 300;

function approvalText(request: Extract<PendingRequest, { kind: "approval" }>, rowLimit = Infinity): string {
  return [
    `**Approval needed · ${request.title}**`,
    request.summary,
    ...request.details.map((row) => `${row.label}: ${row.value.length > rowLimit ? `${row.value.slice(0, rowLimit)}…` : row.value}`),
    request.scan?.verdict === "dangerous" ? "**The scan found dangerous patterns.**" : "",
    request.files?.length ? "Open this thread in Skishes to read the files before you approve." : "",
  ]
    .filter(Boolean)
    .join("\n");
}

function sourceMessage(entry: Pick<MemoryEntry, "source">): string | null {
  return entry.source.kind === "person" ? null : (entry.source.messageId ?? null);
}

/** Says what a proposal changes, such as "Add to About you". */
function memoryHeading(entry: Pick<MemoryEntry, "block" | "proposedAction">): string {
  const block = memoryBlockLabel(entry.block);
  switch (entry.proposedAction ?? "add") {
    case "remove":
      return `Remove from ${block}`;
    case "replace":
      return `Replace in ${block}`;
    default:
      return `Add to ${block}`;
  }
}

/** Quotes text on a card. The usual limit lets a card with two quotes fit in one Discord message. */
function quote(text: string, limit = MEMORY_QUOTE_LIMIT): string {
  const flat = text.trim().replace(/\n{2,}/g, "\n");
  const quoted = flat.split("\n").map((line) => `> ${line}`).join("\n");
  return quoted.length > limit ? `${quoted.slice(0, limit - 1).trimEnd()}…` : quoted;
}

function memoryCardText(proposal: MemoryEntry, limit?: number): string {
  const lines = [`**Memory proposal · ${memoryHeading(proposal)}**`, quote(proposal.text, limit)];
  if (proposal.proposedAction === "replace" && proposal.targetText) lines.push("Replaces:", quote(proposal.targetText, limit));
  if (proposal.flaggedReason) lines.push(`Skishes flagged this text: ${proposal.flaggedReason}`);
  return lines.join("\n");
}

function settledMemoryText({ proposal, saved, text }: ProposalSettled): string {
  return [`${saved ? "Saved" : "Not saved"} · ${memoryHeading(proposal)}`, quote(text ?? proposal.text)].join("\n");
}

function settledText(request: PendingRequest): string {
  const status = { approved: "Approved", rejected: "Rejected", cancelled: "Cancelled", expired: "Expired, nobody answered", submitted: "Answered", pending: "Pending" }[
    request.status
  ];
  return [`${status} · ${request.title}`, request.kind === "approval" ? request.summary : ""].filter(Boolean).join("\n");
}
