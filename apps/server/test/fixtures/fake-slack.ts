// A fake Slack for tests and verify-skishes: Socket Mode over a WebSocket and the few Web API methods
// that Skishes calls. It speaks to one app, keeps everything in memory, and never reaches Slack.
// Run it on its own with `bun fake-slack.ts --port <n> --bot-token <xoxb-…> --app-token <xapp-…>`.
import type { Server, ServerWebSocket } from "bun";

export interface FakeSlackMessage {
  channel: string;
  ts: string;
  /** The parent message's ts for a reply in a thread. */
  thread_ts?: string;
  user?: string;
  bot_id?: string;
  text: string;
  blocks: unknown[];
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

export class FakeSlack {
  readonly botUserId = "UBOT0001";
  readonly botId = "BBOT0001";
  readonly botName = "skishes-test-bot";
  readonly messages: FakeSlackMessage[] = [];
  readonly calls: string[] = [];
  /** Envelope IDs that the app acknowledged. */
  readonly acked = new Set<string>();
  readonly files = new Map<string, { bytes: Uint8Array; type: string }>();
  private readonly envelopes: Envelope[] = [];
  private readonly server: Server<undefined>;
  private readonly sockets = new Set<ServerWebSocket<undefined>>();
  private readonly waiters = new Set<() => void>();
  private clock = 1_800_000_000;
  private counter = 0;

  constructor(private readonly options: { botToken: string; appToken: string; port?: number }) {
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
        message: (_ws, raw) => {
          const frame = JSON.parse(String(raw)) as { envelope_id?: string };
          if (frame.envelope_id) this.acked.add(frame.envelope_id);
          this.changed();
        },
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

  /** Asks the app to reconnect, as Slack does every few hours. */
  requestRefresh(): void {
    for (const ws of this.sockets) ws.send(JSON.stringify({ type: "disconnect", reason: "refresh_requested" }));
  }

  /** Bot messages in a channel, oldest first. */
  botMessages(channel?: string): FakeSlackMessage[] {
    return this.messages.filter((m) => m.bot_id === this.botId && (!channel || m.channel === channel));
  }

  async waitFor<T>(check: () => T | undefined | null | false, timeoutMs = 5000): Promise<T> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const value = check();
      if (value !== undefined && value !== null && value !== false) return value;
      if (Date.now() > deadline) throw new Error("Timed out waiting on the fake Slack.");
      await new Promise<void>((resolve) => {
        const done = () => {
          this.waiters.delete(done);
          clearTimeout(timer);
          resolve();
        };
        const timer = setTimeout(done, 25);
        this.waiters.add(done);
      });
    }
  }

  stop(): void {
    this.server.stop(true);
  }

  private changed(): void {
    for (const waiter of [...this.waiters]) waiter();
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
          ...(body.thread_ts ? { thread_ts: String(body.thread_ts) } : {}),
        };
        this.messages.push(message);
        this.changed();
        // Slack sends the bot's own messages back as events, which the app must skip.
        const { history: _history, ...event } = message;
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

if (import.meta.main) {
  const args = process.argv.slice(2);
  const read = (name: string) => {
    const index = args.indexOf(`--${name}`);
    return index >= 0 ? args[index + 1] : undefined;
  };
  const fake = new FakeSlack({
    botToken: read("bot-token") ?? "xoxb-fake",
    appToken: read("app-token") ?? "xapp-fake",
    port: Number(read("port") ?? 0),
  });
  process.stdout.write(`Fake Slack is ready. SKISHES_SLACK_API_BASE=${fake.apiBase}\n`);
}
