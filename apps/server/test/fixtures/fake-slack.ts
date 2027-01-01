// A fake Slack for tests and verify-skishes: Socket Mode over a WebSocket and the few Web API methods
// that Skishes calls. It speaks to one app, keeps everything in memory, and never reaches Slack.
import type { Server, ServerWebSocket } from "bun";
import { FakeService } from "./fake-service.ts";

interface FakeSlackMessage {
  channel: string;
  ts: string;
  /** The parent message's ts for a reply in a thread. */
  thread_ts?: string;
  user?: string;
  bot_id?: string;
  text: string;
  blocks: unknown[];
  /** Whether Slack may fetch the links in the message to draw previews. */
  previews?: boolean;
  files?: Array<{ id: string; name: string; mimetype: string; size: number; url_private_download: string }>;
  /** Every text that this message had, oldest first. Bot messages grow as Skishes edits them. */
  history: string[];
}

interface Envelope {
  envelope_id: string;
  type: string;
  payload: unknown;
  accepts_response_payload: boolean;
  retry_attempt?: number;
  retry_reason?: string;
}

export class FakeSlack extends FakeService {
  readonly botUserId = "UBOT0001";
  readonly botId = "BBOT0001";
  readonly botName = "skishes-test-bot";
  readonly messages: FakeSlackMessage[] = [];
  readonly calls: string[] = [];
  /** Display names for users.info, by user ID. An unknown user gets an error. */
  readonly names = new Map<string, string>();
  readonly files = new Map<string, { bytes: Uint8Array; type: string }>();
  private readonly envelopes: Envelope[] = [];
  private readonly server: Server<undefined>;
  private readonly sockets = new Set<ServerWebSocket<undefined>>();
  private clock = 1_800_000_000;
  private counter = 0;

  constructor(private readonly options: { botToken: string; appToken: string; port?: number }) {
    super("Slack");
    this.server = Bun.serve<undefined>({
      hostname: "127.0.0.1",
      port: options.port ?? 0,
      fetch: (req, server) => this.handle(req, server),
      websocket: {
        open: (ws) => {
          this.sockets.add(ws);
          ws.send(JSON.stringify({ type: "hello", num_connections: this.sockets.size, connection_info: { app_id: "AFAKE" } }));
          this.changed();
        },
        message: () => this.changed(),
        close: (ws) => {
          this.sockets.delete(ws);
          this.changed();
        },
      },
    });
  }

  /** The Web API base URL, for SKISHES_SLACK_API_BASE. */
  get apiBase(): string {
    return `http://127.0.0.1:${this.server.port}/api`;
  }

  get openSockets(): number {
    return this.sockets.size;
  }

  dmChannelFor(userId: string): string {
    return `D${userId}`;
  }

  /** The person sends the bot a direct message, at the top level or in a thread. Returns the message. */
  sendDm(
    userId: string,
    text: string,
    options: { threadTs?: string; file?: { name: string; type: string; bytes: Uint8Array } } = {},
  ): FakeSlackMessage {
    const message: FakeSlackMessage = {
      channel: this.dmChannelFor(userId),
      ts: this.ts(),
      user: userId,
      text,
      blocks: [],
      history: [text],
      ...(options.threadTs ? { thread_ts: options.threadTs } : {}),
    };
    if (options.file) {
      const id = `F${++this.counter}`;
      this.files.set(id, { bytes: options.file.bytes, type: options.file.type });
      message.files = [
        {
          id,
          name: options.file.name,
          mimetype: options.file.type,
          size: options.file.bytes.byteLength,
          url_private_download: `http://127.0.0.1:${this.server.port}/files/${id}/${encodeURIComponent(options.file.name)}`,
        },
      ];
    }
    this.messages.push(message);
    const { history: _history, ...event } = message;
    this.deliver("events_api", {
      type: "event_callback",
      event_id: `Ev${++this.counter}`,
      event: {
        type: "message",
        channel_type: "im",
        ...event,
        ...(message.files ? { subtype: "file_share" } : {}),
      },
    });
    return message;
  }

  /** Someone writes in a channel. Slack sends each event type that the app subscribed to. */
  sendChannel(
    channel: string,
    userId: string,
    text: string,
    options: { threadTs?: string; events?: Array<"message" | "app_mention"> } = {},
  ): FakeSlackMessage {
    const message: FakeSlackMessage = {
      channel, ts: this.ts(), user: userId, text, blocks: [], history: [text],
      ...(options.threadTs ? { thread_ts: options.threadTs } : {}),
    };
    this.messages.push(message);
    const { history: _history, ...event } = message;
    for (const type of options.events ?? ["message"]) {
      this.deliver("events_api", {
        type: "event_callback",
        event_id: `Ev${++this.counter}`,
        event: { type, ...(type === "message" ? { channel_type: "channel" } : {}), ...event },
      });
    }
    return message;
  }

  /** The person presses a button on a bot message. */
  pressButton(userId: string, messageTs: string, actionId: string, value: string): void {
    const message = this.messages.find((m) => m.ts === messageTs);
    this.deliver("interactive", {
      type: "block_actions",
      user: { id: userId },
      channel: { id: message?.channel ?? this.dmChannelFor(userId) },
      container: { type: "message", message_ts: messageTs, channel_id: message?.channel },
      message: { ts: messageTs, ...(message?.thread_ts ? { thread_ts: message.thread_ts } : {}) },
      actions: [{ action_id: actionId, value, type: "button", action_ts: `${this.clock}.${++this.counter}` }],
    });
  }

  /** Sends a message's event again with a retry attempt, as Slack does when it doubts the ack. */
  redeliver(ts: string): void {
    const earlier = this.envelopes.find(
      (envelope) => (envelope.payload as { event?: { ts?: string } }).event?.ts === ts,
    );
    if (!earlier) return;
    const retry = { ...earlier, retry_attempt: (earlier.retry_attempt ?? 0) + 1, retry_reason: "timeout" };
    for (const ws of this.sockets) ws.send(JSON.stringify(retry));
  }

  /** Bot messages in a channel, oldest first. */
  botMessages(channel?: string): FakeSlackMessage[] {
    return this.messages.filter((m) => m.bot_id === this.botId && (!channel || m.channel === channel));
  }

  stop(): void {
    this.server.stop(true);
  }

  private ts(): string {
    this.counter += 1;
    return `${this.clock}.${String(this.counter).padStart(6, "0")}`;
  }

  private deliver(type: string, payload: unknown): void {
    const envelope: Envelope = {
      envelope_id: `env-${++this.counter}`,
      type,
      payload,
      accepts_response_payload: type !== "events_api",
    };
    this.envelopes.push(envelope);
    for (const ws of this.sockets) ws.send(JSON.stringify(envelope));
    this.changed();
  }

  private async handle(req: Request, server: Server<undefined>): Promise<Response | undefined> {
    const url = new URL(req.url);
    if (url.pathname === "/socket") {
      return server.upgrade(req, { data: undefined }) ? undefined : new Response("Upgrade failed", { status: 400 });
    }
    if (url.pathname.startsWith("/files/")) {
      if (req.headers.get("authorization") !== `Bearer ${this.options.botToken}`) return new Response(null, { status: 403 });
      const file = this.files.get(url.pathname.split("/")[2] ?? "");
      return file ? new Response(file.bytes, { headers: { "content-type": file.type } }) : new Response(null, { status: 404 });
    }
    if (url.pathname.startsWith("/_control/")) return this.control(url.pathname.slice("/_control/".length), req);
    if (!url.pathname.startsWith("/api/")) return new Response(null, { status: 404 });

    const method = url.pathname.slice("/api/".length);
    this.calls.push(method);
    const auth = req.headers.get("authorization");
    const body = ((await req.json().catch(() => ({}))) ?? {}) as any;

    if (method === "apps.connections.open") {
      if (auth !== `Bearer ${this.options.appToken}`) return Response.json({ ok: false, error: "invalid_auth" });
      return Response.json({ ok: true, url: `ws://127.0.0.1:${this.server.port}/socket?ticket=${++this.counter}` });
    }
    if (auth !== `Bearer ${this.options.botToken}`) return Response.json({ ok: false, error: "invalid_auth" });

    switch (method) {
      case "auth.test":
        return Response.json({ ok: true, user_id: this.botUserId, user: this.botName, bot_id: this.botId, team: "Fake team" });
      case "conversations.open":
        return Response.json({ ok: true, channel: { id: this.dmChannelFor(String(body.users)) } });
      case "users.info": {
        const name = this.names.get(url.searchParams.get("user") ?? "");
        return Response.json(name ? { ok: true, user: { profile: { display_name: name } } } : { ok: false, error: "user_not_found" });
      }
      case "chat.postMessage": {
        const text = String(body.text ?? "");
        const message: FakeSlackMessage = {
          channel: String(body.channel),
          ts: this.ts(),
          bot_id: this.botId,
          user: this.botUserId,
          text,
          blocks: body.blocks ?? [],
          history: [text],
          previews: body.unfurl_links !== false || body.unfurl_media !== false,
          ...(body.thread_ts ? { thread_ts: String(body.thread_ts) } : {}),
        };
        this.messages.push(message);
        this.changed();
        // Slack sends the bot's own messages back as events, which the app must skip.
        const { history: _history, previews: _previews, ...event } = message;
        this.deliver("events_api", {
          type: "event_callback",
          event_id: `Ev${++this.counter}`,
          event: { type: "message", channel_type: "im", ...event },
        });
        return Response.json({ ok: true, channel: message.channel, ts: message.ts });
      }
      case "chat.update": {
        const message = this.messages.find((m) => m.ts === body.ts && m.channel === body.channel);
        if (!message) return Response.json({ ok: false, error: "message_not_found" });
        message.text = String(body.text ?? "");
        message.blocks = body.blocks ?? [];
        message.history.push(message.text);
        this.changed();
        return Response.json({ ok: true, channel: message.channel, ts: message.ts });
      }
      default:
        return Response.json({ ok: false, error: "unknown_method" });
    }
  }

  private async control(action: string, req: Request): Promise<Response> {
    const body = req.method === "POST" ? ((await req.json().catch(() => ({}))) as any) : {};
    switch (action) {
      case "dm":
        return Response.json(this.sendDm(String(body.userId), String(body.text), body.threadTs ? { threadTs: String(body.threadTs) } : {}));
      case "channel":
        return Response.json(this.sendChannel(String(body.channelId), String(body.userId), String(body.text), body.threadTs ? { threadTs: String(body.threadTs) } : {}));
      case "press":
        this.pressButton(String(body.userId), String(body.messageTs), String(body.actionId), String(body.value));
        return Response.json({ ok: true });
      case "state":
        return Response.json({ openSockets: this.openSockets, messages: this.messages, calls: this.calls });
      default:
        return Response.json({ error: "Unknown control action." }, { status: 404 });
    }
  }
}
