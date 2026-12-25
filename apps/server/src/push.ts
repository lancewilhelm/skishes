import {
  createCipheriv,
  createECDH,
  createPrivateKey,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  sign,
  type KeyObject,
} from "node:crypto";
import type {
  Message,
  PendingRequest,
  PushPreferences,
  PushStatus,
  PushSubscriptionSummary,
  SubscribePushRequest,
  TestPushResponse,
  UnsubscribePushRequest,
} from "@skishes/protocol";
import type { Agents } from "./agents.ts";
import type { EventBus } from "./bus.ts";
import { ChatError } from "./chat.ts";
import type { SecretStore } from "./secrets.ts";
import type { Store, StoredPushSubscription } from "./store.ts";

const HOST_SECRET_BUCKET = "_host";
const VAPID_PUBLIC_KEY = "push.vapid_public_key";
const VAPID_PRIVATE_JWK = "push.vapid_private_jwk";
const RECORD_SIZE = 4096;
const VAPID_TTL_SECONDS = 12 * 3600;
const PUSH_TTL_SECONDS = 24 * 3600;
const PRESENCE_TTL_MS = 45_000;
const MAX_LABEL_LEN = 80;
const MAX_BODY_CHARS = 180;
const PUSH_TIMEOUT_MS = 10_000;
/**
 * The browser push services that Skishes delivers to, each with its subdomains: Chrome and other
 * Chromium browsers (FCM), Firefox (Autopush), Safari (Apple), and Edge on Windows (WNS).
 */
const PUSH_SERVICE_DOMAINS = ["fcm.googleapis.com", "push.services.mozilla.com", "push.apple.com", "notify.windows.com"];

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

/** The alert from a private Skish, which does not say that one exists. */
const PRIVATE_ALERT = "You have a new message";

type PushNotificationKind = "scheduled" | "approval" | "reply" | "test";

interface PushNotificationPayload {
  title: string;
  body: string;
  /** The agent that the alert is about. A private Skish's alert says only that there is a message. */
  agentId?: string;
  url: string;
  threadId?: string;
  tag?: string;
  urgency?: "very-low" | "low" | "normal" | "high";
}

interface VapidJwk {
  kty: string;
  crv: string;
  x: string;
  y: string;
  d: string;
}

interface VapidKeyPair {
  publicKey: string;
  privateJwk: VapidJwk;
  privateKey: KeyObject;
}

interface PushServiceOptions {
  store: Store;
  secrets: SecretStore;
  agents: Agents;
  bus: EventBus;
  getPublicUrl: () => string | null;
  fetchImpl?: FetchLike;
  /** How long one delivery may take before Skishes gives up on it. */
  timeoutMs?: number;
  /** True while this host is a restored copy that the owner has not activated. Nothing is sent then. */
  held?: () => boolean;
}

/** Generates a fresh P-256 VAPID keypair in uncompressed base64url public + JWK private form. */
export function generateVapidKeyPair(): VapidKeyPair {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const { kty, crv, x, y, d } = privateKey.export({ format: "jwk" }) as Partial<VapidJwk>;
  if (!kty || !crv || !x || !y || !d) {
    throw new Error("Could not export P-256 VAPID keypair.");
  }
  const jwk: VapidJwk = { kty, crv, x, y, d };
  const publicKey = Buffer.concat([
    Buffer.from([0x04]),
    Buffer.from(jwk.x, "base64url"),
    Buffer.from(jwk.y, "base64url"),
  ]).toString("base64url");
  return { publicKey, privateJwk: jwk, privateKey };
}

/** Builds an RFC 8292 `Authorization: vapid t=..., k=...` header signed with ES256 (IEEE P1363). */
export function buildVapidAuthHeader(
  endpoint: string,
  subject: string,
  publicKey: string,
  privateKey: KeyObject,
  nowMs = Date.now(),
): string {
  const aud = new URL(endpoint).origin;
  const exp = Math.floor(nowMs / 1000) + VAPID_TTL_SECONDS;
  const header = Buffer.from(JSON.stringify({ typ: "JWT", alg: "ES256" })).toString("base64url");
  const claims = Buffer.from(JSON.stringify({ aud, exp, sub: subject })).toString("base64url");
  const signingInput = `${header}.${claims}`;
  const signature = sign("sha256", Buffer.from(signingInput, "utf8"), {
    key: privateKey,
    dsaEncoding: "ieee-p1363",
  }).toString("base64url");
  return `vapid t=${signingInput}.${signature}, k=${publicKey}`;
}

/**
 * Encrypts a UTF-8 Web Push payload using RFC 8291 (`aes128gcm`) and RFC 8188 framing.
 * Works across Apple Web Push (iOS/macOS Safari), FCM (Chrome/Android), and Mozilla Autopush.
 */
export function encryptWebPushPayload(
  plaintext: string,
  uaPublicBase64Url: string,
  authBase64Url: string,
  options: { salt?: Buffer; ephemeralPrivateKey?: Buffer } = {},
): Uint8Array {
  const uaPublic = decodeBase64Url(uaPublicBase64Url);
  const authSecret = decodeBase64Url(authBase64Url);
  if (uaPublic.length !== 65 || uaPublic[0] !== 0x04) {
    throw new ChatError(400, "Push subscription key (p256dh) must be a 65-byte uncompressed P-256 key.");
  }
  if (authSecret.length !== 16) {
    throw new ChatError(400, "Push subscription auth secret must be 16 bytes.");
  }

  const asEcdh = createECDH("prime256v1");
  if (options.ephemeralPrivateKey) {
    asEcdh.setPrivateKey(options.ephemeralPrivateKey);
  } else {
    asEcdh.generateKeys();
  }
  const asPublic = asEcdh.getPublicKey();
  const ecdhSecret = asEcdh.computeSecret(uaPublic);
  const salt = options.salt ?? randomBytes(16);

  const keyInfo = Buffer.concat([Buffer.from("WebPush: info\0", "utf8"), uaPublic, asPublic]);
  const ikm = Buffer.from(hkdfSync("sha256", ecdhSecret, authSecret, keyInfo, 32));
  const cek = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0", "utf8"), 16));
  const nonce = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0", "utf8"), 12));

  // RFC 8188 §2: final record ends with delimiter byte 0x02.
  const padded = Buffer.concat([Buffer.from(plaintext, "utf8"), Buffer.from([0x02])]);
  const cipher = createCipheriv("aes-128-gcm", cek, nonce);
  const encrypted = Buffer.concat([cipher.update(padded), cipher.final(), cipher.getAuthTag()]);

  // RFC 8188 §2.1 header: salt (16) || rs (4) || idlen (1) || keyid (65).
  const header = Buffer.alloc(16 + 4 + 1 + asPublic.length);
  salt.copy(header, 0);
  header.writeUInt32BE(RECORD_SIZE, 16);
  header.writeUInt8(asPublic.length, 20);
  asPublic.copy(header, 21);

  return new Uint8Array(Buffer.concat([header, encrypted]));
}

/**
 * Self-hosted Web Push notification service.
 *
 * Generates and persists a local P-256 VAPID keypair in `~/.skishes/secrets.json` (never sent
 * to any third-party relay), stores per-person browser subscriptions and notification toggles
 * in SQLite, and sends encrypted RFC 8291 pushes directly to each browser's push endpoint.
 */
export class PushService {
  private readonly fetchImpl: FetchLike;
  private cachedVapid: VapidKeyPair | null = null;
  private unsubscribeBus: (() => void) | null = null;
  private readonly activeViews = new Map<string, { personId: string; threadId: string; expiresAt: number }>();

  constructor(private readonly options: PushServiceOptions) {
    this.fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
  }

  /** Records which thread a visible browser tab is currently viewing so we avoid redundant pushes. */
  setActiveThread(personId: string, clientId: string, threadId: string | null, now = Date.now()): void {
    const key = `${personId}:${clientId}`;
    if (!threadId) {
      this.activeViews.delete(key);
      return;
    }
    this.activeViews.set(key, { personId, threadId, expiresAt: now + PRESENCE_TTL_MS });
  }

  /** Returns true when the person currently has a live visible tab open on the given thread. */
  isViewingThread(personId: string, threadId: string, now = Date.now()): boolean {
    for (const [key, entry] of this.activeViews) {
      if (entry.expiresAt <= now) {
        this.activeViews.delete(key);
        continue;
      }
      if (entry.personId === personId && entry.threadId === threadId) {
        return true;
      }
    }
    return false;
  }

  /** Starts listening to host events so finished runs and replies trigger push notifications. */
  start(): void {
    if (this.unsubscribeBus) return;
    this.unsubscribeBus = this.options.bus.subscribeAll((event, personId) => {
      if (!personId) return;
      if (event.type === "message.created" && event.message.role === "card") {
        const card = event.message.card;
        if (card?.kind === "task-notice" || (card?.kind === "report" && card.outcome === "failed")) {
          void this.handleMessageCompleted(personId, event.message);
        }
      }
      if (event.type === "message.completed" && event.notify !== false) {
        void this.handleMessageCompleted(personId, event.message);
      }
    });
  }

  stop(): void {
    this.unsubscribeBus?.();
    this.unsubscribeBus = null;
  }

  /** Ensures this host has a persistent VAPID keypair stored in `~/.skishes/secrets.json`. */
  ensureVapidKeys(): VapidKeyPair {
    if (this.cachedVapid) return this.cachedVapid;

    const storedPublic = this.options.secrets.getValue(VAPID_PUBLIC_KEY, HOST_SECRET_BUCKET);
    const storedPrivate = this.options.secrets.getValue(VAPID_PRIVATE_JWK, HOST_SECRET_BUCKET);
    if (storedPublic && storedPrivate) {
      try {
        const privateJwk = JSON.parse(storedPrivate) as VapidJwk;
        const privateKey = createPrivateKey({ key: privateJwk, format: "jwk" });
        this.cachedVapid = { publicKey: storedPublic, privateJwk, privateKey };
        return this.cachedVapid;
      } catch {
        // Regenerate cleanly if the stored key was corrupted.
      }
    }

    const generated = generateVapidKeyPair();
    this.options.secrets.set(
      { key: VAPID_PUBLIC_KEY, value: generated.publicKey, label: "Web Push VAPID public key", source: "settings" },
      HOST_SECRET_BUCKET,
    );
    this.options.secrets.set(
      {
        key: VAPID_PRIVATE_JWK,
        value: JSON.stringify(generated.privateJwk),
        label: "Web Push VAPID private key",
        source: "settings",
      },
      HOST_SECRET_BUCKET,
    );
    this.cachedVapid = generated;
    return generated;
  }

  getStatus(personId: string): PushStatus {
    const vapid = this.ensureVapidKeys();
    return {
      vapidPublicKey: vapid.publicKey,
      preferences: this.options.store.getPushPreferences(personId),
      subscriptions: this.options.store.listPushSubscriptions(personId).map(toSummary),
    };
  }

  /** Adds a device. It gets notifications only while the sign-in `sessionId` lasts, or always on a host without sign-in. */
  subscribe(personId: string, input: SubscribePushRequest, sessionId: string | null = null): PushSubscriptionSummary {
    const endpoint = validateEndpoint(input.endpoint);
    const p256dh = validateBase64UrlKey(input.keys?.p256dh, 65, "p256dh", true);
    const auth = validateBase64UrlKey(input.keys?.auth, 16, "auth", false);
    const label = normalizeLabel(input.label);

    const saved = this.options.store.upsertPushSubscription({
      id: crypto.randomUUID(),
      personId,
      endpoint,
      p256dh,
      auth,
      label,
      sessionId,
    });
    this.options.bus.publish({ type: "push.changed" }, personId);
    return toSummary(saved);
  }

  /** Continues notifications on a device that the person added before, after they signed in on it again. */
  resume(personId: string, endpoint: string, sessionId: string | null): void {
    if (this.options.store.resumePushSubscription(personId, endpoint, sessionId)) {
      this.options.bus.publish({ type: "push.changed" }, personId);
    }
  }

  unsubscribe(personId: string, target: UnsubscribePushRequest): void {
    const id = typeof target.id === "string" && target.id.trim() ? target.id.trim() : undefined;
    const endpoint = typeof target.endpoint === "string" && target.endpoint.trim() ? target.endpoint.trim() : undefined;
    if (!id && !endpoint) {
      throw new ChatError(400, "Specify a subscription id or endpoint to remove.");
    }
    const deleted = this.options.store.deletePushSubscription(personId, { id, endpoint });
    if (deleted) {
      this.options.bus.publish({ type: "push.changed" }, personId);
    }
  }

  updatePreferences(personId: string, patch: Partial<PushPreferences>): PushPreferences {
    const updated = this.options.store.updatePushPreferences(patch, personId);
    this.options.bus.publish({ type: "push.changed" }, personId);
    return updated;
  }

  async sendTest(personId: string): Promise<TestPushResponse> {
    if (this.options.held?.()) {
      throw new ChatError(409, "This host is a restored copy that is not active yet, so it sends no notifications. Activate it first.");
    }
    return this.notify(personId, "test", {
      title: "Skishes notifications are on",
      body: "This device will now receive alerts from your Skishes host.",
      url: "/",
      tag: "skishes-test",
      urgency: "normal",
    });
  }

  /** Sends a push alert when an agent creates an approval, a secret request, or a question. */
  async notifyPendingRequest(personId: string, request: PendingRequest): Promise<void> {
    const agentName = this.options.agents.get(request.agentId, personId)?.name ?? "Skishes";
    const title =
      request.kind === "secret" ? "Secret requested" : request.kind === "question" ? `${agentName} has ${request.questions.length === 1 ? "a question" : "questions"}` : "Approval needed";
    const detail =
      request.kind === "secret" ? request.reason : request.kind === "question" ? request.questions[0]?.question : request.summary;
    const body = truncate(
      (request.kind === "question" ? detail : request.title || detail) || "An agent is waiting for your response.",
    );
    await this.notify(personId, "approval", {
      title,
      body,
      agentId: request.agentId,
      url: `/t/${encodeURIComponent(request.threadId)}`,
      threadId: request.threadId,
      tag: `skishes-request-${request.id}`,
      urgency: "high",
    });
  }

  /** Delivers a push notification to all registered devices for one person, respecting their preferences. */
  async notify(
    personId: string,
    kind: PushNotificationKind,
    payload: PushNotificationPayload,
  ): Promise<TestPushResponse> {
    // A restored copy that is not active must not alert the devices of the host that it copies.
    if (this.options.held?.()) return { sent: 0, failed: 0, removed: 0 };
    if (kind !== "test") {
      if (payload.agentId && this.options.agents.get(payload.agentId, personId)?.notifications === false) {
        return { sent: 0, failed: 0, removed: 0 };
      }
      const prefs = this.options.store.getPushPreferences(personId);
      const wanted = { scheduled: prefs.scheduled, approval: prefs.approvals, reply: prefs.replies }[kind];
      if (!wanted || (payload.threadId && this.isViewingThread(personId, payload.threadId))) {
        return { sent: 0, failed: 0, removed: 0 };
      }
    }

    const subs = this.options.store.listPushSubscriptions(personId);
    if (subs.length === 0) return { sent: 0, failed: 0, removed: 0 };

    const vapid = this.ensureVapidKeys();
    const publicUrl = this.options.getPublicUrl();
    const subject = publicUrl && publicUrl.startsWith("https://") ? publicUrl : "mailto:skishes@skishes.local";
    // A push service and a lock screen can show the alert, so a private Skish's alert has no name and no text.
    const locked = payload.agentId !== undefined && this.options.store.isLocked(personId, payload.agentId);
    const jsonPayload = JSON.stringify({
      title: locked ? "Skishes" : truncate(payload.title, 100),
      body: locked ? PRIVATE_ALERT : truncate(payload.body, MAX_BODY_CHARS),
      url: payload.url,
      ...(payload.threadId ? { threadId: payload.threadId } : {}),
      ...(payload.tag ? { tag: payload.tag } : {}),
    });

    let sent = 0;
    let failed = 0;
    let removed = 0;

    await Promise.all(
      subs.map(async (sub) => {
        if (!isPushServiceEndpoint(sub.endpoint)) {
          // Saved before Skishes checked destinations. It can never be delivered, so it is removed.
          removed += 1;
          this.options.store.deletePushSubscriptionById(sub.id);
          return;
        }
        try {
          const encrypted = encryptWebPushPayload(jsonPayload, sub.p256dh, sub.auth);
          const authorization = buildVapidAuthHeader(sub.endpoint, subject, vapid.publicKey, vapid.privateKey);
          const res = await this.fetchImpl(sub.endpoint, {
            method: "POST",
            headers: {
              authorization,
              "content-encoding": "aes128gcm",
              "content-type": "application/octet-stream",
              ttl: String(PUSH_TTL_SECONDS),
              urgency: payload.urgency ?? "normal",
            },
            body: encrypted,
            // A push service answers directly. A redirect could point at the host's own network.
            redirect: "manual",
            signal: AbortSignal.timeout(this.options.timeoutMs ?? PUSH_TIMEOUT_MS),
          });
          if (res.status >= 200 && res.status < 300) {
            sent += 1;
            this.options.store.touchPushSubscription(sub.id);
          } else if (res.status === 404 || res.status === 410) {
            removed += 1;
            this.options.store.deletePushSubscriptionById(sub.id);
          } else {
            failed += 1;
          }
        } catch {
          failed += 1;
        }
      }),
    );

    if (removed > 0) {
      this.options.bus.publish({ type: "push.changed" }, personId);
    }
    return { sent, failed, removed };
  }

  private async handleMessageCompleted(
    personId: string,
    message: Message,
  ): Promise<void> {
    const notice = message.role === "card";
    if (!notice && message.role !== "assistant") return;
    if (message.status !== "complete" && message.status !== "failed") return;
    const thread = this.options.store.getThread(message.card?.kind === "report" ? message.card.threadId : message.threadId);
    if (!thread || thread.personId !== personId) return;

    const kind: PushNotificationKind = notice || thread.source === "schedule" ? "scheduled" : "reply";
    const agentName = this.options.agents.get(message.fromAgentId ?? thread.agentId, personId)?.name ?? "Skishes";
    const title = thread.title ? `${agentName} · ${thread.title}` : agentName;
    const body =
      message.status === "failed"
        ? message.error || "The run stopped with an error."
        : summarizeMarkdown(message.text) || "Finished.";

    await this.notify(personId, kind, {
      title,
      body,
      agentId: message.fromAgentId ?? thread.agentId,
      url: `/t/${encodeURIComponent(thread.id)}`,
      threadId: thread.id,
      tag: message.card?.kind === "task-notice" ? `skishes-task-${message.card.taskId}` : `skishes-thread-${thread.id}`,
      urgency: "normal",
    });
  }
}

function toSummary(sub: StoredPushSubscription): PushSubscriptionSummary {
  return {
    id: sub.id,
    endpoint: sub.endpoint,
    label: sub.label,
    createdAt: sub.createdAt,
    lastUsedAt: sub.lastUsedAt,
  };
}

function validateEndpoint(raw: unknown): string {
  if (typeof raw !== "string" || !raw.trim()) {
    throw new ChatError(400, "Push subscription endpoint is required.");
  }
  let parsed: URL;
  try {
    parsed = new URL(raw.trim());
  } catch {
    throw new ChatError(400, "Push subscription endpoint must be a valid URL.");
  }
  if (!isPushServiceEndpoint(parsed.toString())) {
    throw new ChatError(400, "Push subscription endpoint must be a browser push service over https://.");
  }
  return parsed.toString();
}

function isPushServiceEndpoint(endpoint: string): boolean {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.port !== "" || url.username !== "" || url.password !== "") return false;
  return PUSH_SERVICE_DOMAINS.some((domain) => url.hostname === domain || url.hostname.endsWith(`.${domain}`));
}

function decodeBase64Url(raw: string): Buffer {
  const normalized = raw.trim().replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return Buffer.from(normalized, "base64url");
}

function validateBase64UrlKey(
  raw: unknown,
  expectedBytes: number,
  name: string,
  requireUncompressedP256: boolean,
): string {
  if (typeof raw !== "string" || !raw.trim()) {
    throw new ChatError(400, `Push subscription key "${name}" is required.`);
  }
  const bytes = decodeBase64Url(raw);
  if (bytes.length !== expectedBytes || (requireUncompressedP256 && bytes[0] !== 0x04)) {
    throw new ChatError(400, `Push subscription key "${name}" is not valid.`);
  }
  return bytes.toString("base64url");
}

function normalizeLabel(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.replace(/\s+/g, " ").trim();
  if (!trimmed) return null;
  return trimmed.slice(0, MAX_LABEL_LEN);
}

function summarizeMarkdown(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[`*_#>\[\]()]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function truncate(text: string, max = MAX_BODY_CHARS): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= max) return clean;
  return `${clean.slice(0, max - 1).trimEnd()}…`;
}
