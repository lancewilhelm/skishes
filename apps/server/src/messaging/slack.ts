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

const API = "https://slack.com/api";
const MAX_RATE_LIMIT_RETRIES = 3;
const BOT_TOKEN_ERRORS = new Set(["invalid_auth", "not_authed", "account_inactive", "token_revoked", "token_expired"]);

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

/** A Slack app over Socket Mode (a WebSocket) for events, and the Web API for posts. */
export class SlackAdapter implements MessagingAdapter {
  /** Slack takes far longer messages, but a shorter part reads better and fits a markdown block. */
  readonly maxLength = 3900;
  readonly editIntervalMs: number;
  private readonly api: string;
  private readonly fetchImpl: FetchLike;
  private listener: AdapterListener | null = null;
  private socket: WebSocket | null = null;
  private reconnect: ReturnType<typeof setTimeout> | null = null;
  private bot: { userId: string; name: string } | null = null;
  private attempt = 0;
  private stopped = false;

  constructor(
    private readonly options: {
      botToken: string;
      appToken: string;
      apiBase?: string | null;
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
    if (this.reconnect) clearTimeout(this.reconnect);
    this.reconnect = null;
    const socket = this.socket;
    this.socket = null;
    socket?.close(1000, "Skishes stopped this bot.");
  }

  async post(target: ReplyTarget, text: string): Promise<Posted> {
    return this.send(target, text, [markdown(text)]);
  }

  async postApproval(target: ReplyTarget, text: string, requestId: string): Promise<Posted> {
    return this.send(target, text, [
      markdown(text),
      {
        type: "actions",
        elements: [
          { type: "button", text: { type: "plain_text", text: "Approve" }, style: "primary", action_id: "skishes_approve", value: requestId },
          { type: "button", text: { type: "plain_text", text: "Reject" }, style: "danger", action_id: "skishes_reject", value: requestId },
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
    const res = await this.fetchImpl(file.url, { headers: { authorization: `Bearer ${this.options.botToken}` } });
    if (!res.ok) throw new Error(`Slack returned ${res.status} for a file.`);
    return new Uint8Array(await res.arrayBuffer());
  }

  footnote(line: string): string {
    return `_${line}_`;
  }

  private async send(target: ReplyTarget, text: string, blocks: unknown[]): Promise<Posted> {
    const result = (await this.call("chat.postMessage", this.options.botToken, {
      channel: target.channelId,
      text,
      blocks,
      unfurl_links: false,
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

  private async connect(): Promise<void> {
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
    if (event?.type !== "message" || event.channel_type !== "im") return;
    // Skip the bot's own posts, other bots, and edits or deletions.
    if (event.bot_id || event.user === this.bot?.userId) return;
    if (event.subtype && event.subtype !== "file_share") return;
    const channel = String(event.channel);
    const root = String(event.thread_ts ?? event.ts);
    this.listener?.event({
      kind: "message",
      id: `event:${payload.event_id}`,
      userId: String(event.user ?? ""),
      text: String(event.text ?? ""),
      files: (Array.isArray(event.files) ? event.files : []).map((file: any) => ({
        name: String(file.name ?? "file"),
        mimeType: typeof file.mimetype === "string" ? file.mimetype : null,
        size: typeof file.size === "number" ? file.size : null,
        url: String(file.url_private_download ?? file.url_private),
      })),
      // A top-level message starts a new Skishes thread. A reply in a Slack thread continues its thread.
      continues: event.thread_ts ? [`thread:${channel}:${root}`] : [],
      binds: [`thread:${channel}:${root}`],
      reply: { channelId: channel, threadId: root },
    });
  }

  private onInteraction(payload: any): void {
    if (payload?.type !== "block_actions") return;
    const action = Array.isArray(payload.actions) ? payload.actions[0] : null;
    // Cards sent before Staf became Skishes still carry the old action names.
    const approve = action?.action_id === "skishes_approve" || action?.action_id === "staf_approve";
    if (!approve && action?.action_id !== "skishes_reject" && action?.action_id !== "staf_reject") return;
    this.listener?.event({
      kind: "decision",
      id: `action:${action.action_ts}`,
      userId: String(payload.user?.id ?? ""),
      requestId: String(action.value),
      approve,
      // The envelope's acknowledgement already told Slack that the press arrived.
      acknowledge: async () => {},
    });
  }

  private retry(error: unknown, delayMs?: number): void {
    if (this.stopped) return;
    if (error instanceof FatalConnectionError) {
      this.listener?.state("error", { error: error.message });
      return;
    }
    this.listener?.state("connecting", {
      error: error instanceof Error ? error.message : "Lost the connection to Slack. Skishes is reconnecting.",
    });
    this.reconnect = setTimeout(() => void this.connect(), delayMs ?? backoffMs(this.attempt));
    this.attempt += 1;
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
