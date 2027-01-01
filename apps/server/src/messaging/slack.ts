import {
  type DecisionSubject,
  FatalConnectionError,
  type FetchLike,
  type InboundFile,
  type MessageRef,
  type MessagingAdapter,
  type Posted,
  type ReplyTarget,
  type SharedChannels,
  SocketAdapter,
  withoutMention,
} from "./adapter.ts";

const API = "https://slack.com/api";
const MAX_RATE_LIMIT_RETRIES = 3;
const MAX_FILE_REDIRECTS = 3;
const BOT_TOKEN_ERRORS = new Set(["invalid_auth", "not_authed", "account_inactive", "token_revoked", "token_expired"]);

/** A Slack app over Socket Mode (a WebSocket) for events, and the Web API for posts. */
export class SlackAdapter extends SocketAdapter implements MessagingAdapter {
  /** Slack takes far longer messages, but a shorter part reads better and fits a markdown block. */
  readonly maxLength = 3900;
  private bot: { userId: string; name: string } | null = null;
  private readonly names = new Map<string, string | null>();

  constructor(
    private readonly options: {
      botToken: string;
      appToken: string;
      channels?: SharedChannels;
      apiBase?: string | null;
      editIntervalMs?: number;
      fetchImpl?: FetchLike;
    },
  ) {
    super("Slack", API, options);
  }

  async post(target: ReplyTarget, text: string): Promise<Posted> {
    return this.send(target, text, [markdown(text)]);
  }

  async postApproval(target: ReplyTarget, text: string, requestId: string, subject: DecisionSubject = "request"): Promise<Posted> {
    const prefix = subject === "memory" ? "skishes_memory" : "skishes";
    return this.send(target, text, [
      markdown(text),
      {
        type: "actions",
        elements: [
          { type: "button", text: { type: "plain_text", text: "Approve" }, style: "primary", action_id: `${prefix}_approve`, value: requestId },
          { type: "button", text: { type: "plain_text", text: "Reject" }, style: "danger", action_id: `${prefix}_reject`, value: requestId },
        ],
      },
    ]);
  }

  async edit(message: MessageRef, text: string): Promise<void> {
    await this.call("chat.update", this.options.botToken, {
      channel: message.channelId,
      ts: message.messageId,
      text,
      blocks: [markdown(text)],
    });
  }

  async direct(userId: string): Promise<ReplyTarget> {
    const result = (await this.call("conversations.open", this.options.botToken, { users: userId })) as {
      channel: { id: string };
    };
    return { channelId: result.channel.id };
  }

  async download(file: InboundFile): Promise<Uint8Array> {
    let url = file.url;
    for (let redirects = 0; redirects <= MAX_FILE_REDIRECTS; redirects++) {
      // Whoever adds a remote file chooses its address, and the request carries the bot's token.
      if (!this.servesFiles(url)) throw new Error("This file is not on Slack.");
      const res = await this.fetchImpl(url, { headers: { authorization: `Bearer ${this.options.botToken}` }, redirect: "manual" });
      const next = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
      if (next) {
        url = new URL(next, url).href;
        continue;
      }
      if (!res.ok) throw new Error(`Slack returned ${res.status} for a file.`);
      return new Uint8Array(await res.arrayBuffer());
    }
    throw new Error("Slack sent too many redirects for a file.");
  }

  /** A Slack event names only the speaker's ID. Without the `users:read` scope, there is no name. */
  async displayName(userId: string): Promise<string | null> {
    const known = this.names.get(userId);
    if (known !== undefined) return known;
    const name = await this.lookUpName(userId).catch(() => null);
    this.names.set(userId, name);
    return name;
  }

  private async lookUpName(userId: string): Promise<string | null> {
    // Slack's read methods take their arguments in the address, not as JSON.
    const { user } = (await this.call(`users.info?user=${encodeURIComponent(userId)}`, this.options.botToken)) as {
      user?: { name?: string; real_name?: string; profile?: { display_name?: string } };
    };
    return user?.profile?.display_name || user?.real_name || user?.name || null;
  }

  /** Whether an address is on Slack, or on the stand-in for its API that a test uses. */
  private servesFiles(address: string): boolean {
    if (!URL.canParse(address)) return false;
    const url = new URL(address);
    if (this.options.apiBase && url.origin === new URL(this.options.apiBase).origin) return true;
    return url.protocol === "https:" && url.port === "" && /(?:^|\.)slack(?:-gov)?\.com$/.test(url.hostname);
  }

  footnote(line: string): string {
    return `_${line}_`;
  }

  private async send(target: ReplyTarget, text: string, blocks: unknown[]): Promise<Posted> {
    const result = (await this.call("chat.postMessage", this.options.botToken, {
      channel: target.channelId,
      text,
      blocks,
      // A preview makes Slack fetch the address, which would send it to that site with nobody pressing it.
      unfurl_links: false,
      unfurl_media: false,
      ...(target.threadId ? { thread_ts: target.threadId } : {}),
    })) as { channel: string; ts: string };
    // A reply in the post's Slack thread continues the post's Skishes thread.
    const root = target.threadId ?? result.ts;
    return {
      channelId: result.channel,
      messageId: result.ts,
      keys: [`thread:${result.channel}:${root}`],
      next: { channelId: result.channel, threadId: root },
    };
  }

  protected async connect(): Promise<void> {
    if (this.stopped) return;
    this.listener?.state("connecting");
    let url: string;
    try {
      if (!this.bot) {
        const me = (await this.call("auth.test", this.options.botToken)) as { user_id: string; user: string };
        this.bot = { userId: me.user_id, name: me.user };
      }
      url = ((await this.call("apps.connections.open", this.options.appToken)) as { url: string }).url;
    } catch (error) {
      this.retry(error);
      return;
    }
    if (this.stopped) return;
    const socket = new WebSocket(url);
    this.socket = socket;

    socket.onmessage = (message) => {
      if (this.socket !== socket) return;
      const frame = JSON.parse(String(message.data)) as {
        type?: string;
        envelope_id?: string;
        payload?: any;
      };
      // Acknowledge first, so that Slack does not retry while Skishes works. Skishes deduplicates retries anyway.
      if (frame.envelope_id) socket.send(JSON.stringify({ envelope_id: frame.envelope_id }));
      if (frame.type === "hello") {
        this.attempt = 0;
        this.listener?.state("connected", { botName: this.bot?.name ?? "" });
        return;
      }
      if (frame.type === "disconnect") {
        // Slack refreshes Socket Mode connections every few hours. Reconnect at once.
        this.attempt = 0;
        socket.close(1000, "Slack asked Skishes to reconnect.");
        return;
      }
      if (frame.type === "events_api") this.onEvent(frame.payload);
      if (frame.type === "interactive") this.onInteraction(frame.payload);
    };

    socket.onclose = () => {
      if (this.socket !== socket) return;
      this.socket = null;
      if (this.stopped) return;
      this.retry(new Error("Lost the connection to Slack. Skishes is reconnecting."), this.attempt === 0 ? 0 : undefined);
    };
  }

  private onEvent(payload: any): void {
    const event = payload?.event;
    const direct = event?.type === "message" && event.channel_type === "im";
    if (!direct && event?.type !== "message" && event?.type !== "app_mention") return;
    // Skip the bot's own posts, other bots, and edits or deletions.
    if (event.bot_id || event.user === this.bot?.userId) return;
    if (event.subtype && event.subtype !== "file_share") return;
    const channel = String(event.channel);
    const root = String(event.thread_ts ?? event.ts);
    const message = {
      kind: "message" as const,
      userId: String(event.user ?? ""),
      files: (Array.isArray(event.files) ? event.files : []).map((file: any) => ({
        name: String(file.name ?? "file"),
        mimeType: typeof file.mimetype === "string" ? file.mimetype : null,
        size: typeof file.size === "number" ? file.size : null,
        url: String(file.url_private_download ?? file.url_private),
      })),
      reply: { channelId: channel, threadId: root },
    };
    const text = String(event.text ?? "");
    if (direct) {
      this.listener?.event({
        ...message,
        id: `event:${payload.event_id}`,
        text,
        // A top-level message starts a new Skishes thread. A reply in a Slack thread continues its thread.
        replyKey: event.thread_ts ? `thread:${channel}:${root}` : null,
        latestKey: null,
        binds: [`thread:${channel}:${root}`],
      });
      return;
    }

    // Only the channels that the person listed get an answer.
    const { channels } = this.options;
    if (!this.bot || !event.user || !channels?.channelIds.includes(channel)) return;
    const mention = new RegExp(`[ \\t]*<@${this.bot.userId}(?:\\|[^>]*)?>[ \\t]*`, "g");
    const mentioned = event.type === "app_mention" || mention.test(text);
    if (channels.mentionOnly && !mentioned) return;
    this.listener?.event({
      ...message,
      // Slack sends a mention as both a message and an app_mention, with different event IDs.
      id: `message:${channel}:${event.ts}`,
      text: withoutMention(text, mention),
      // The whole channel shares one Skishes thread, and each answer goes in the message's Slack thread.
      replyKey: null,
      latestKey: `channel:${channel}`,
      binds: [`channel:${channel}`],
      shared: { channelId: channel, speaker: null, mentioned },
    });
  }

  private onInteraction(payload: any): void {
    if (payload?.type !== "block_actions") return;
    const action = Array.isArray(payload.actions) ? payload.actions[0] : null;
    // Cards sent before Staf became Skishes still carry the old action names.
    const match = /^(?:skishes_(memory)_|(?:skishes|staf)_)(approve|reject)$/.exec(String(action?.action_id ?? ""));
    if (!match) return;
    const channelId = payload.container?.channel_id ?? payload.channel?.id;
    const messageTs = payload.container?.message_ts ?? payload.message?.ts;
    this.listener?.event({
      kind: "decision",
      id: `action:${action.action_ts}`,
      userId: String(payload.user?.id ?? ""),
      subject: match[1] ? "memory" : "request",
      requestId: String(action.value),
      approve: match[2] === "approve",
      message: channelId && messageTs ? { channelId: String(channelId), messageId: String(messageTs) } : null,
      // The envelope's acknowledgement already told Slack that the press arrived.
      acknowledge: async () => {},
    });
  }

  private async call(method: string, token: string, body?: Record<string, unknown>): Promise<unknown> {
    for (let attempt = 0; ; attempt++) {
      const res = await this.fetchImpl(`${this.api}/${method}`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json; charset=utf-8" },
        body: JSON.stringify(body ?? {}),
      });
      if (res.status === 429 && attempt < MAX_RATE_LIMIT_RETRIES) {
        await Bun.sleep(Number(res.headers.get("retry-after") ?? 1) * 1000);
        continue;
      }
      if (!res.ok) throw new Error(`Slack answered ${res.status} to ${method}.`);
      const result = (await res.json()) as { ok: boolean; error?: string };
      if (result.ok) return result;
      if (result.error === "ratelimited" && attempt < MAX_RATE_LIMIT_RETRIES) {
        await Bun.sleep(1000);
        continue;
      }
      if (method === "apps.connections.open" && (BOT_TOKEN_ERRORS.has(result.error ?? "") || result.error === "not_allowed_token_type")) {
        throw new FatalConnectionError(
          "Slack rejected the app-level token. Generate one with the connections:write scope under Basic Information → App-Level Tokens.",
        );
      }
      if (BOT_TOKEN_ERRORS.has(result.error ?? "")) {
        throw new FatalConnectionError(
          "Slack rejected the bot token. Copy the Bot User OAuth Token again from OAuth & Permissions.",
        );
      }
      throw new Error(`Slack's ${method} failed: ${result.error ?? "unknown error"}.`);
    }
  }
}

/** Slack's markdown block renders standard Markdown, like the web app and Discord. */
function markdown(text: string) {
  return { type: "markdown", text };
}
