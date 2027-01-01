import type { ConnectionState } from "@skishes/protocol";

/** Where a bot posts: a channel, and for Slack a thread in it, or for Discord a message to reply to. */
export interface ReplyTarget {
  channelId: string;
  /** Slack's thread (`thread_ts`). */
  threadId?: string;
  /** Discord's message that the post replies to. */
  replyTo?: string;
}

export interface MessageRef {
  channelId: string;
  messageId: string;
}

export interface Posted extends MessageRef {
  /** Conversation keys that lead back to this post's Skishes thread when the person replies to it. */
  keys: string[];
  /** Where a long answer's next part goes. */
  next: ReplyTarget;
}

/** What an Approve or Reject button answers: a pending request, or a memory proposal. */
export type DecisionSubject = "request" | "memory";

export interface InboundFile {
  name: string;
  mimeType: string | null;
  size: number | null;
  url: string;
}

/** The server channels that the person let a bot answer in. With no channels, it answers only direct messages. */
export interface SharedChannels {
  channelIds: readonly string[];
  /** Whether a message there has to mention the bot. */
  mentionOnly: boolean;
}

/** Where a message in a shared channel came from. */
export interface SharedOrigin {
  channelId: string;
  /** The speaker's name, when the event has it. */
  speaker: string | null;
  /** Whether the message mentioned the bot. */
  mentioned: boolean;
}

/**
 * What a person did in a bot conversation, the same for every platform. Every event has the
 * platform's own ID for it, which Skishes records so that a redelivery is handled once.
 */
export type InboundEvent =
  | {
      kind: "message";
      id: string;
      userId: string;
      text: string;
      files: InboundFile[];
      /** An explicit reply takes precedence over the channel's latest conversation. */
      replyKey: string | null;
      latestKey: string | null;
      /** Keys that lead to this message's thread from now on. */
      binds: string[];
      /** Where the answer goes. */
      reply: ReplyTarget;
      /** Set for a message in a shared channel, which other people can read and write. */
      shared?: SharedOrigin;
    }
  | {
      /** Start a fresh conversation, such as Discord's `/new`. */
      kind: "new";
      id: string;
      userId: string;
      /** Keys that stop leading to the current thread. */
      forgets: string[];
      respond(text: string): Promise<void>;
    }
  | {
      /** The person pressed Approve or Reject on an approval card or a memory card. */
      kind: "decision";
      id: string;
      userId: string;
      subject: DecisionSubject;
      /** The pending request's ID, or the memory proposal's ID. */
      requestId: string;
      approve: boolean;
      /** The card that the person pressed, when the platform says which one it was. */
      message: MessageRef | null;
      /** Tells the platform that the press was received. */
      acknowledge(): Promise<void>;
    };

export interface AdapterListener {
  event(event: InboundEvent): void;
  state(state: Exclude<ConnectionState, "off">, detail?: { error?: string; botName?: string }): void;
}

/**
 * One messaging platform behind the same small interface. An adapter keeps its own socket
 * open, reconnects with backoff, and turns the platform's events into `InboundEvent`s.
 */
export interface MessagingAdapter {
  /** The longest message that the platform accepts, in characters. */
  readonly maxLength: number;
  /** How often a streaming answer may be edited, within the platform's rate limits. */
  readonly editIntervalMs: number;
  start(listener: AdapterListener): void;
  /** Closes the socket. The adapter does not reconnect after this. */
  stop(): void;
  post(target: ReplyTarget, text: string): Promise<Posted>;
  /** Posts a card with Approve and Reject buttons for a pending request or a memory proposal. */
  postApproval(target: ReplyTarget, text: string, requestId: string, subject?: DecisionSubject): Promise<Posted>;
  /** Replaces a post's text and removes its buttons. */
  edit(message: MessageRef, text: string): Promise<void>;
  /** The person's direct message with the bot. */
  direct(userId: string): Promise<ReplyTarget>;
  download(file: InboundFile): Promise<Uint8Array>;
  /** Looks up a speaker's name when the platform's events do not carry it. */
  displayName?(userId: string): Promise<string | null>;
  /** Formats the small step summary line under an answer. */
  footnote(line: string): string;
}

/** An error that retrying cannot fix, such as a rejected token. */
export class FatalConnectionError extends Error {}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

/** The socket, the reconnect timer, and the backoff that the Discord and Slack adapters share. */
export abstract class SocketAdapter {
  readonly editIntervalMs: number;
  protected readonly api: string;
  protected readonly fetchImpl: FetchLike;
  protected listener: AdapterListener | null = null;
  protected socket: WebSocket | null = null;
  protected reconnect: ReturnType<typeof setTimeout> | null = null;
  protected attempt = 0;
  protected stopped = false;

  constructor(
    private readonly platform: string,
    defaultApi: string,
    options: { apiBase?: string | null; editIntervalMs?: number; fetchImpl?: FetchLike },
  ) {
    this.api = (options.apiBase ?? defaultApi).replace(/\/$/, "");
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

  protected abstract connect(): Promise<void>;

  protected clearTimers(): void {
    if (this.reconnect) clearTimeout(this.reconnect);
    this.reconnect = null;
  }

  protected retry(error: unknown, delayMs?: number): void {
    if (this.stopped) return;
    if (error instanceof FatalConnectionError) {
      this.listener?.state("error", { error: error.message });
      return;
    }
    this.listener?.state("connecting", {
      error: error instanceof Error ? error.message : `Lost the connection to ${this.platform}. Skishes is reconnecting.`,
    });
    this.reconnect = setTimeout(() => void this.connect(), delayMs ?? backoffMs(this.attempt));
    this.attempt += 1;
  }
}

/** Waits before the next reconnect: 1 s, 2 s, 4 s, up to a minute, with some jitter. */
export function backoffMs(attempt: number): number {
  return Math.min(60_000, 1000 * 2 ** attempt) + Math.floor(Math.random() * 500);
}

/** Removes a bot's own mention from a message, and the comma or colon after one that opens it. */
export function withoutMention(text: string, mention: RegExp): string {
  const opening = new RegExp(`^\\s*(?:${mention.source})+\\s*[,:]?`);
  return text.replace(opening, "").replace(mention, " ").trim();
}

/** Splits text into parts no longer than `max`, at a line break or a space where it can. */
export function splitText(text: string, max: number): string[] {
  const parts: string[] = [];
  let rest = text;
  while (rest.length > max) {
    let cut = rest.lastIndexOf("\n", max);
    let skip = 1;
    if (cut <= 0) {
      cut = rest.lastIndexOf(" ", max);
    }
    if (cut <= 0) {
      cut = max;
      skip = 0;
    }
    parts.push(rest.slice(0, cut));
    rest = rest.slice(cut + skip);
  }
  parts.push(rest);
  return parts.filter((part) => part.trim() !== "");
}
