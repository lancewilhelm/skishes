// A fake Discord for tests and verify-skishes: the Gateway over a WebSocket and the few REST routes
// that Skishes calls. It speaks to one bot, keeps everything in memory, and never reaches Discord.
import type { Server, ServerWebSocket } from "bun";
import { FakeService } from "./fake-service.ts";

interface FakeDiscordMessage {
  id: string;
  channel_id: string;
  author: { id: string; username: string; bot?: boolean };
  content: string;
  components: unknown[];
  flags?: number;
  message_reference?: { message_id: string; channel_id: string };
  attachments: Array<{ id: string; filename: string; content_type: string; size: number; url: string }>;
  /** Every content that this message had, oldest first. Bot messages grow as Skishes edits them. */
  history: string[];
}

interface Session {
  id: string;
  seq: number;
  /** Dispatches sent in this session, so a resume can replay what a dropped socket missed. */
  sent: Array<{ s: number; t: string; d: unknown }>;
  socket: ServerWebSocket<SocketData> | null;
}

interface SocketData {
  session: Session | null;
}

const DIRECT_MESSAGES = 1 << 12;
const GUILD_MESSAGES = 1 << 9;
const MESSAGE_CONTENT = 1 << 15;

export class FakeDiscord extends FakeService {
  readonly botId = "900000000000000001";
  readonly applicationId = "900000000000000002";
  readonly botName = "Skishes Test Bot";
  /** Every message in every DM, in order. */
  readonly messages: FakeDiscordMessage[] = [];
  /** Slash commands that the bot registered. */
  commands: unknown[] = [];
  /** Interaction responses that the bot sent, by interaction ID. */
  readonly interactionResponses = new Map<string, unknown>();
  /** Every REST call, as "METHOD /path". */
  readonly calls: string[] = [];
  /** Hold the REST receipt after the Gateway has already shown a post. */
  postReceipt: Promise<void> | null = null;
  resumes = 0;
  /** The intents that the bot last connected with. */
  intents = 0;
  readonly files = new Map<string, { bytes: Uint8Array; type: string }>();
  private readonly server: Server<SocketData>;
  private readonly sessions = new Map<string, Session>();
  private nextId = 1000n;
  private readonly sockets = new Set<ServerWebSocket<SocketData>>();

  constructor(private readonly options: { token: string; port?: number; heartbeatMs?: number }) {
    super("Discord");
    this.server = Bun.serve<SocketData>({
      hostname: "127.0.0.1",
      port: options.port ?? 0,
      fetch: (req, server) => this.handle(req, server),
      websocket: {
        open: (ws) => {
          this.sockets.add(ws);
          ws.send(JSON.stringify({ op: 10, d: { heartbeat_interval: this.options.heartbeatMs ?? 30_000 } }));
          this.changed();
        },
        message: (ws, raw) => this.onGateway(ws, String(raw)),
        close: (ws) => {
          this.sockets.delete(ws);
          if (ws.data.session?.socket === ws) ws.data.session.socket = null;
          this.changed();
        },
      },
    });
  }

  /** The REST base URL, for SKISHES_DISCORD_API_BASE. */
  get apiBase(): string {
    return `http://127.0.0.1:${this.server.port}/api/v10`;
  }

  /** How many Gateway sockets are open. */
  get openSockets(): number {
    return this.sockets.size;
  }

  dmChannelFor(userId: string): string {
    return `dm-${userId}`;
  }

  /** The person sends the bot a direct message. Returns the message. */
  sendDm(
    userId: string,
    content: string,
    options: { replyTo?: string; attachment?: { name: string; type: string; bytes: Uint8Array } } = {},
  ): FakeDiscordMessage {
    const channelId = this.dmChannelFor(userId);
    const attachments: FakeDiscordMessage["attachments"] = [];
    if (options.attachment) {
      const id = this.id();
      this.files.set(id, { bytes: options.attachment.bytes, type: options.attachment.type });
      attachments.push({
        id,
        filename: options.attachment.name,
        content_type: options.attachment.type,
        size: options.attachment.bytes.byteLength,
        url: `http://127.0.0.1:${this.server.port}/attachments/${id}/${encodeURIComponent(options.attachment.name)}`,
      });
    }
    const message: FakeDiscordMessage = {
      id: this.id(),
      channel_id: channelId,
      author: { id: userId, username: `user-${userId}` },
      content,
      components: [],
      attachments,
      history: [content],
      ...(options.replyTo ? { message_reference: { message_id: options.replyTo, channel_id: channelId } } : {}),
    };
    this.messages.push(message);
    this.dispatch("MESSAGE_CREATE", messageEvent(message));
    return message;
  }

  /**
   * Someone writes in a server channel. As on Discord, the bot hears it only with the intent for server
   * messages, and gets the text only when the message mentions it or the bot has the content intent.
   */
  sendChannel(
    channelId: string,
    userId: string,
    content: string,
    options: { nick?: string; forwards?: string; event?: Record<string, unknown> } = {},
  ): FakeDiscordMessage {
    const message: FakeDiscordMessage = {
      id: this.id(),
      channel_id: channelId,
      author: { id: userId, username: `user-${userId}` },
      content,
      components: [],
      attachments: [],
      history: [content],
      ...(options.forwards ? { message_reference: { message_id: options.forwards, channel_id: "elsewhere" } } : {}),
    };
    this.messages.push(message);
    if (!(this.intents & GUILD_MESSAGES)) return message;
    const mentioned = content.includes(`<@${this.botId}>`);
    this.dispatch("MESSAGE_CREATE", {
      ...messageEvent(message),
      content: mentioned || this.intents & MESSAGE_CONTENT ? content : "",
      type: 0,
      guild_id: "800000000000000001",
      member: { nick: options.nick ?? null },
      mentions: mentioned ? [{ id: this.botId }] : [],
      ...options.event,
    });
    return message;
  }

  /** The person presses a button on a bot message. Returns the interaction ID. */
  pressButton(userId: string, messageId: string, customId: string): string {
    const id = this.id();
    this.dispatch("INTERACTION_CREATE", {
      id,
      application_id: this.applicationId,
      type: 3,
      token: `token-${id}`,
      channel_id: this.dmChannelFor(userId),
      user: { id: userId, username: `user-${userId}` },
      message: { id: messageId, channel_id: this.dmChannelFor(userId) },
      data: { custom_id: customId, component_type: 2 },
    });
    return id;
  }

  /** The person runs a slash command, such as `/new`. Returns the interaction ID. */
  runCommand(userId: string, name: string): string {
    const id = this.id();
    this.dispatch("INTERACTION_CREATE", {
      id,
      application_id: this.applicationId,
      type: 2,
      token: `token-${id}`,
      channel_id: this.dmChannelFor(userId),
      user: { id: userId, username: `user-${userId}` },
      data: { id: "cmd-1", name, type: 1 },
    });
    return id;
  }

  /** Sends a message's MESSAGE_CREATE again, as Discord may after a reconnect. */
  redeliver(messageId: string): void {
    for (const session of this.sessions.values()) {
      const earlier = session.sent.find((item) => item.t === "MESSAGE_CREATE" && (item.d as { id: string }).id === messageId);
      if (earlier && session.socket) this.send(session, earlier.t, earlier.d);
    }
  }

  /** Drops every Gateway socket without ending its session, so the bot can resume. */
  dropSockets(code = 4000): void {
    for (const ws of this.sockets) ws.close(code, "Fake Discord dropped the connection.");
  }

  /** Bot messages in a channel, oldest first. */
  botMessages(channelId?: string): FakeDiscordMessage[] {
    return this.messages.filter((m) => m.author.id === this.botId && (!channelId || m.channel_id === channelId));
  }

  stop(): void {
    this.server.stop(true);
  }

  private id(): string {
    this.nextId += 1n;
    return String(this.nextId);
  }

  private dispatch(t: string, d: unknown): void {
    for (const session of this.sessions.values()) {
      session.seq += 1;
      session.sent.push({ s: session.seq, t, d });
      if (session.socket) this.send(session, t, d, session.seq);
    }
    this.changed();
  }

  private send(session: Session, t: string, d: unknown, s?: number): void {
    session.socket?.send(JSON.stringify({ op: 0, t, s: s ?? session.seq, d }));
  }

  private onGateway(ws: ServerWebSocket<SocketData>, raw: string): void {
    const frame = JSON.parse(raw) as { op: number; d: any };
    if (frame.op === 1) {
      ws.send(JSON.stringify({ op: 11 }));
      return;
    }
    if (frame.op === 2) {
      if (frame.d?.token !== this.options.token) {
        ws.close(4004, "Authentication failed.");
        return;
      }
      if (((frame.d?.intents ?? 0) & DIRECT_MESSAGES) === 0) {
        ws.close(4014, "Disallowed intent(s).");
        return;
      }
      this.intents = frame.d.intents;
      const session: Session = { id: `session-${this.id()}`, seq: 0, sent: [], socket: ws };
      // One bot has one session, as with a single shard.
      this.sessions.clear();
      this.sessions.set(session.id, session);
      ws.data = { session };
      session.seq += 1;
      ws.send(
        JSON.stringify({
          op: 0,
          t: "READY",
          s: session.seq,
          d: {
            v: 10,
            session_id: session.id,
            resume_gateway_url: `ws://127.0.0.1:${this.server.port}/gateway`,
            user: { id: this.botId, username: this.botName, bot: true },
            application: { id: this.applicationId },
          },
        }),
      );
      this.changed();
      return;
    }
    if (frame.op === 6) {
      const session = this.sessions.get(frame.d?.session_id);
      if (!session || frame.d?.token !== this.options.token) {
        ws.send(JSON.stringify({ op: 9, d: false }));
        return;
      }
      this.resumes += 1;
      session.socket = ws;
      ws.data = { session };
      for (const missed of session.sent.filter((item) => item.s > (frame.d.seq ?? 0))) {
        this.send(session, missed.t, missed.d, missed.s);
      }
      session.seq += 1;
      ws.send(JSON.stringify({ op: 0, t: "RESUMED", s: session.seq, d: {} }));
      this.changed();
    }
  }

  private async handle(req: Request, server: Server<SocketData>): Promise<Response | undefined> {
    const url = new URL(req.url);
    if (url.pathname.replace(/\/$/, "") === "/gateway") {
      return server.upgrade(req, { data: { session: null } }) ? undefined : new Response("Upgrade failed", { status: 400 });
    }
    if (url.pathname.startsWith("/attachments/")) {
      const file = this.files.get(url.pathname.split("/")[2] ?? "");
      return file ? new Response(file.bytes, { headers: { "content-type": file.type } }) : new Response(null, { status: 404 });
    }
    if (url.pathname.startsWith("/_control/")) return this.control(url.pathname.slice("/_control/".length), req);
    if (!url.pathname.startsWith("/api/v10/")) return new Response(null, { status: 404 });

    const path = url.pathname.slice("/api/v10".length);
    this.calls.push(`${req.method} ${path}`);
    if (req.headers.get("authorization") !== `Bot ${this.options.token}`) {
      return Response.json({ message: "401: Unauthorized", code: 0 }, { status: 401 });
    }
    const body = req.method === "GET" ? null : ((await req.json().catch(() => null)) as any);
    let match: RegExpMatchArray | null;

    if (req.method === "GET" && path === "/gateway/bot") {
      return Response.json({ url: `ws://127.0.0.1:${this.server.port}/gateway`, shards: 1 });
    }
    if (req.method === "GET" && path === "/users/@me") {
      return Response.json({ id: this.botId, username: this.botName, bot: true });
    }
    if (req.method === "POST" && path === "/users/@me/channels") {
      return Response.json({ id: this.dmChannelFor(String(body?.recipient_id)), type: 1 });
    }
    if ((match = path.match(/^\/applications\/([^/]+)\/commands$/)) && req.method === "PUT") {
      this.commands = Array.isArray(body) ? body : [];
      return Response.json(this.commands);
    }
    if ((match = path.match(/^\/channels\/([^/]+)\/typing$/)) && req.method === "POST") {
      return new Response(null, { status: 204 });
    }
    if ((match = path.match(/^\/channels\/([^/]+)\/messages$/)) && req.method === "POST") {
      const content = String(body?.content ?? "");
      if (content.length > 2000) {
        return Response.json({ message: "Invalid Form Body", code: 50035 }, { status: 400 });
      }
      const message: FakeDiscordMessage = {
        id: this.id(),
        channel_id: match[1]!,
        author: { id: this.botId, username: this.botName, bot: true },
        content,
        components: body?.components ?? [],
        ...(body?.flags ? { flags: Number(body.flags) } : {}),
        attachments: [],
        history: [content],
        ...(body?.message_reference?.message_id
          ? { message_reference: { message_id: String(body.message_reference.message_id), channel_id: match[1]! } }
          : {}),
      };
      this.messages.push(message);
      // Discord echoes the bot's own messages through the Gateway.
      this.dispatch("MESSAGE_CREATE", messageEvent(message));
      if (this.postReceipt) await this.postReceipt;
      return Response.json(messageEvent(message));
    }
    if ((match = path.match(/^\/channels\/([^/]+)\/messages\/([^/]+)$/)) && req.method === "PATCH") {
      const message = this.messages.find((m) => m.id === match![2] && m.channel_id === match![1]);
      if (!message) return Response.json({ message: "Unknown Message", code: 10008 }, { status: 404 });
      if (typeof body?.content === "string") {
        if (body.content.length > 2000) {
          return Response.json({ message: "Invalid Form Body", code: 50035 }, { status: 400 });
        }
        message.content = body.content;
        message.history.push(body.content);
      }
      if (Array.isArray(body?.components)) message.components = body.components;
      this.changed();
      return Response.json(messageEvent(message));
    }
    if ((match = path.match(/^\/interactions\/([^/]+)\/([^/]+)\/callback$/)) && req.method === "POST") {
      this.interactionResponses.set(match[1]!, body);
      this.changed();
      return new Response(null, { status: 204 });
    }
    return Response.json({ message: "404: Not Found", code: 0 }, { status: 404 });
  }

  /** A small HTTP control surface for verify-skishes, which drives the fake from the shell. */
  private async control(action: string, req: Request): Promise<Response> {
    const body = req.method === "POST" ? ((await req.json().catch(() => ({}))) as any) : {};
    switch (action) {
      case "dm":
        return Response.json(
          this.sendDm(String(body.userId), String(body.content), {
            ...(body.replyTo ? { replyTo: String(body.replyTo) } : {}),
            ...(body.attachment
              ? {
                  attachment: {
                    name: String(body.attachment.name),
                    type: String(body.attachment.type),
                    bytes: Uint8Array.from(atob(String(body.attachment.base64)), (c) => c.charCodeAt(0)),
                  },
                }
              : {}),
          }),
        );
      case "channel":
        return Response.json(this.sendChannel(String(body.channelId), String(body.userId), String(body.content), body.nick ? { nick: String(body.nick) } : {}));
      case "press":
        return Response.json({ interactionId: this.pressButton(String(body.userId), String(body.messageId), String(body.customId)) });
      case "command":
        return Response.json({ interactionId: this.runCommand(String(body.userId), String(body.name)) });
      case "state":
        return Response.json({
          openSockets: this.openSockets,
          resumes: this.resumes,
          commands: this.commands,
          messages: this.messages,
          calls: this.calls,
        });
      default:
        return Response.json({ error: "Unknown control action." }, { status: 404 });
    }
  }
}

function messageEvent(message: FakeDiscordMessage) {
  const { history: _history, ...event } = message;
  return event;
}
