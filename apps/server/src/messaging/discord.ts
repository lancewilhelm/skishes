import { VERSION } from "../config.ts";
import {
  type AdapterListener,
  backoffMs,
  FatalConnectionError,
  type InboundFile,
  type MessageRef,
  type MessagingAdapter,
  type Posted,
  type ReplyTarget,
} from "./adapter.ts";

const API = "https://discord.com/api/v10";
/** The one Gateway intent that Skishes needs. Discord sends a bot the text of its DMs without the privileged message content intent. */
const DIRECT_MESSAGES = 1 << 12;
/** Close codes after which reconnecting cannot help. */
const FATAL_CLOSE: Record<number, string> = {
  4004: "Discord rejected the bot token. Copy it again from the Bot page in the Developer Portal.",
  4010: "Discord refused the connection (invalid shard).",
  4011: "Discord asked for sharding, which a personal bot should never need.",
  4012: "Discord refused the Gateway version that Skishes uses.",
  4013: "Discord refused the intents that Skishes asked for.",
  4014: "Discord refused the intents that Skishes asked for.",
};
/** Close codes after which the session cannot be resumed. */
const NEW_SESSION_CLOSE = new Set([4007, 4009]);
/** A close code that Discord treats as resumable, unlike 1000 and 1001. */
const RESUMABLE_CLOSE = 4000;
const MAX_RATE_LIMIT_RETRIES = 3;

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

interface GatewayFrame {
  op: number;
  t?: string | null;
  s?: number | null;
  d?: any;
}

/** A Discord bot over the Gateway (a WebSocket) for events, and the REST API for posts. */
export class DiscordAdapter implements MessagingAdapter {
  readonly maxLength = 2000;
  readonly editIntervalMs: number;
  private readonly api: string;
  private readonly fetchImpl: FetchLike;
  private listener: AdapterListener | null = null;
  private socket: WebSocket | null = null;
  private heartbeat: ReturnType<typeof setTimeout> | null = null;
  private reconnect: ReturnType<typeof setTimeout> | null = null;
  private session: { id: string; resumeUrl: string } | null = null;
  private seq: number | null = null;
  private botUserId: string | null = null;
  private attempt = 0;
  private stopped = false;

  constructor(
    private readonly options: {
      token: string;
      apiBase?: string | null;
      commandDescription: string;
      editIntervalMs?: number;
      fetchImpl?: FetchLike;
    },
  ) {
    this.api = (options.apiBase ?? API).replace(/\/$/, "");
    this.editIntervalMs = options.editIntervalMs ?? 1500;
    this.fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
  }

  start(listener: AdapterListener): void {
    this.listener = listener;
    this.stopped = false;
    void this.connect();
  }

  stop(): void {
    this.stopped = true;
    this.clearTimers();
    const socket = this.socket;
    this.socket = null;
    socket?.close(1000, "Skishes stopped this bot.");
  }

  async post(target: ReplyTarget, text: string): Promise<Posted> {
    return this.send(target, { content: text });
  }

  async postApproval(target: ReplyTarget, text: string, requestId: string): Promise<Posted> {
    return this.send(target, {
      content: text,
      components: [
        {
          type: 1,
          components: [
            { type: 2, style: 3, label: "Approve", custom_id: `skishes:approve:${requestId}` },
            { type: 2, style: 4, label: "Reject", custom_id: `skishes:reject:${requestId}` },
          ],
        },
      ],
    });
  }

  async edit(message: MessageRef, text: string): Promise<void> {
    await this.rest("PATCH", `/channels/${message.channelId}/messages/${message.messageId}`, {
      content: text,
      components: [],
      allowed_mentions: { parse: [] },
    });
  }

  async direct(userId: string): Promise<ReplyTarget> {
    const channel = (await this.rest("POST", "/users/@me/channels", { recipient_id: userId })) as { id: string };
    return { channelId: channel.id };
  }

  async download(file: InboundFile): Promise<Uint8Array> {
    const res = await this.fetchImpl(file.url);
    if (!res.ok) throw new Error(`Discord returned ${res.status} for an attachment.`);
    return new Uint8Array(await res.arrayBuffer());
  }

  footnote(line: string): string {
    return `-# ${line}`;
  }

  private async send(target: ReplyTarget, body: Record<string, unknown>): Promise<Posted> {
    const message = (await this.rest("POST", `/channels/${target.channelId}/messages`, {
      ...body,
      allowed_mentions: { parse: [] },
      ...(target.replyTo ? { message_reference: { message_id: target.replyTo, fail_if_not_exists: false } } : {}),
    })) as { id: string; channel_id: string };
    return {
      channelId: message.channel_id,
      messageId: message.id,
      keys: [`message:${message.id}`],
      next: { channelId: message.channel_id },
    };
  }

  private async connect(): Promise<void> {
    if (this.stopped) return;
    this.listener?.state("connecting");
    let url: string;
    try {
      url = this.session?.resumeUrl ?? ((await this.rest("GET", "/gateway/bot")) as { url: string }).url;
    } catch (error) {
      this.retry(error);
      return;
    }
    if (this.stopped) return;
    const socket = new WebSocket(`${url.replace(/\/$/, "")}/?v=10&encoding=json`);
    this.socket = socket;
    let acknowledged = true;

    const beat = () => {
      if (!acknowledged) {
        // No answer to the last heartbeat: the connection is dead, so resume on a new one.
        socket.close(RESUMABLE_CLOSE, "Heartbeat was not acknowledged.");
        return;
      }
      acknowledged = false;
      socket.send(JSON.stringify({ op: 1, d: this.seq }));
    };

    socket.onmessage = (message) => {
      if (this.socket !== socket) return;
      const frame = JSON.parse(String(message.data)) as GatewayFrame;
      if (typeof frame.s === "number") this.seq = frame.s;
      switch (frame.op) {
        case 10: {
          const interval = Number(frame.d?.heartbeat_interval) || 41_250;
          const loop = () => {
            this.heartbeat = setTimeout(() => {
              beat();
              loop();
            }, interval);
          };
          this.heartbeat = setTimeout(() => {
            beat();
            loop();
          }, Math.floor(interval * Math.random()));
          socket.send(
            JSON.stringify(
              this.session
                ? { op: 6, d: { token: this.options.token, session_id: this.session.id, seq: this.seq } }
                : {
                    op: 2,
                    d: {
                      token: this.options.token,
                      intents: DIRECT_MESSAGES,
                      properties: { os: process.platform, browser: "skishes", device: "skishes" },
                    },
                  },
            ),
          );
          return;
        }
        case 11:
          acknowledged = true;
          return;
        case 1:
          socket.send(JSON.stringify({ op: 1, d: this.seq }));
          return;
        case 7:
          socket.close(RESUMABLE_CLOSE, "Discord asked Skishes to reconnect.");
          return;
        case 9:
          if (!frame.d) {
            this.session = null;
            this.seq = null;
          }
          socket.close(RESUMABLE_CLOSE, "Discord invalidated the session.");
          return;
        case 0:
          this.dispatch(frame.t ?? "", frame.d);
          return;
      }
    };

    socket.onclose = (event) => {
      if (this.socket !== socket) return;
      this.socket = null;
      this.clearTimers();
      if (this.stopped) return;
      const fatal = FATAL_CLOSE[event.code];
      if (fatal) {
        this.session = null;
        this.listener?.state("error", { error: fatal });
        return;
      }
      if (NEW_SESSION_CLOSE.has(event.code)) {
        this.session = null;
        this.seq = null;
      }
      this.retry(new Error("Lost the connection to Discord. Skishes is reconnecting."));
    };
  }

  private dispatch(type: string, data: any): void {
    switch (type) {
      case "READY":
        this.session = { id: String(data.session_id), resumeUrl: String(data.resume_gateway_url) };
        this.botUserId = String(data.user?.id ?? "");
        this.attempt = 0;
        this.listener?.state("connected", { botName: String(data.user?.username ?? "") });
        void this.registerCommands(String(data.application?.id ?? ""));
        return;
      case "RESUMED":
        this.attempt = 0;
        this.listener?.state("connected");
        return;
      case "MESSAGE_CREATE":
        this.onMessage(data);
        return;
      case "INTERACTION_CREATE":
        this.onInteraction(data);
        return;
    }
  }

  private onMessage(data: any): void {
    // Skishes answers in direct messages only, and never answers bots, itself included.
    if (data.guild_id || data.author?.bot || data.author?.id === this.botUserId) return;
    const channel = String(data.channel_id);
    const replyTo = data.message_reference?.message_id ? String(data.message_reference.message_id) : null;
    this.listener?.event({
      kind: "message",
      id: `message:${data.id}`,
      userId: String(data.author?.id ?? ""),
      text: String(data.content ?? ""),
      files: (Array.isArray(data.attachments) ? data.attachments : []).map((file: any) => ({
        name: String(file.filename ?? "file"),
        mimeType: typeof file.content_type === "string" ? file.content_type : null,
        size: typeof file.size === "number" ? file.size : null,
        url: String(file.url),
      })),
      // A reply continues the replied-to answer's thread. Anything else continues the latest one.
      continues: replyTo ? [`message:${replyTo}`, `dm:${channel}`] : [`dm:${channel}`],
      binds: [`dm:${channel}`, `message:${data.id}`],
      reply: { channelId: channel, replyTo: String(data.id) },
    });
  }

  private onInteraction(data: any): void {
    if (data.guild_id) return;
    const userId = String(data.user?.id ?? data.member?.user?.id ?? "");
    const callback = (body: unknown) => this.rest("POST", `/interactions/${data.id}/${data.token}/callback`, body).then(() => {});
    if (data.type === 2 && data.data?.name === "new") {
      this.listener?.event({
        kind: "new",
        id: `interaction:${data.id}`,
        userId,
        forgets: [`dm:${data.channel_id}`],
        respond: (text) => callback({ type: 4, data: { content: text } }),
      });
      return;
    }
    const match = data.type === 3 ? /^(?:skishes|staf):(approve|reject):(.+)$/.exec(String(data.data?.custom_id ?? "")) : null;
    if (!match) return;
    this.listener?.event({
      kind: "decision",
      id: `interaction:${data.id}`,
      userId,
      requestId: match[2]!,
      approve: match[1] === "approve",
      // Acknowledge without changing the message. Skishes edits the card when the request settles.
      acknowledge: () => callback({ type: 6 }),
    });
  }

  /** Registers `/new` for direct messages with the bot. Overwriting the list makes this safe to repeat. */
  private async registerCommands(applicationId: string): Promise<void> {
    try {
      await this.rest("PUT", `/applications/${applicationId}/commands`, [
        {
          name: "new",
          type: 1,
          description: this.options.commandDescription.slice(0, 100),
          contexts: [1],
          integration_types: [0],
        },
      ]);
    } catch (error) {
      console.error(`Skishes could not register Discord's /new command: ${error instanceof Error ? error.message : error}`);
    }
  }

  private retry(error: unknown): void {
    if (this.stopped) return;
    if (error instanceof FatalConnectionError) {
      this.listener?.state("error", { error: error.message });
      return;
    }
    this.listener?.state("connecting", {
      error: error instanceof Error ? error.message : "Lost the connection to Discord. Skishes is reconnecting.",
    });
    this.reconnect = setTimeout(() => void this.connect(), backoffMs(this.attempt));
    this.attempt += 1;
  }

  private clearTimers(): void {
    if (this.heartbeat) clearTimeout(this.heartbeat);
    if (this.reconnect) clearTimeout(this.reconnect);
    this.heartbeat = null;
    this.reconnect = null;
  }

  private async rest(method: string, path: string, body?: unknown): Promise<unknown> {
    for (let attempt = 0; ; attempt++) {
      const res = await this.fetchImpl(`${this.api}${path}`, {
        method,
        headers: {
          authorization: `Bot ${this.options.token}`,
          "content-type": "application/json",
          "user-agent": `DiscordBot (skishes, ${VERSION})`,
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      if (res.status === 429 && attempt < MAX_RATE_LIMIT_RETRIES) {
        const info = (await res.json().catch(() => ({}))) as { retry_after?: number };
        await Bun.sleep(Math.ceil((info.retry_after ?? 1) * 1000));
        continue;
      }
      if (res.status === 401) {
        throw new FatalConnectionError(
          "Discord rejected the bot token. Copy it again from the Bot page in the Developer Portal.",
        );
      }
      if (!res.ok) {
        const info = (await res.json().catch(() => ({}))) as { message?: string };
        throw new Error(`Discord answered ${res.status}${info.message ? `: ${info.message}` : ""}.`);
      }
      return res.status === 204 ? null : res.json();
    }
  }
}
