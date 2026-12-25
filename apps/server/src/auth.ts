import { createHash, randomBytes } from "node:crypto";
import type {
  AcceptInviteRequest,
  AuthStatus,
  CreateInviteResponse,
  CreatePersonRequest,
  CreatePersonResponse,
  LoginRequest,
  PersonInviteInfo,
  PersonSummary,
  UpdateAccountRequest,
} from "@skishes/protocol";
import { LEGACY } from "./legacy.ts";
import type { Agents } from "./agents.ts";
import type { EventBus } from "./bus.ts";
import { isLoopbackHost } from "./config.ts";
import { PasswordGate } from "./password-gate.ts";
import type { SecretStore } from "./secrets.ts";
import { DEFAULT_PERSON_ID, type Store, type StoredPerson } from "./store.ts";

const SESSION_COOKIE_NAME = "skishes_session";
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const SESSION_TOUCH_INTERVAL_MS = 60 * 60 * 1000;
const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const USERNAME_RE = /^[a-z0-9][a-z0-9._-]{1,31}$/;
const MIN_PASSWORD_LEN = 8;
const MAX_PASSWORD_LEN = 256;
const MAX_NAME_LEN = 60;

export class AuthError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "AuthError";
  }
}

export interface AuthContext {
  person: StoredPerson;
  sessionId: string | null;
  expiresAt: number;
}

interface AuthServiceOptions {
  store: Store;
  agents: Agents;
  secrets: SecretStore;
  bus: EventBus;
  getServerOrigin: () => string | null;
  onBeforeDeletePerson?: (personId: string) => Promise<void>;
}

/**
 * Manages household people, Argon2id password authentication, opaque session cookies
 * and CLI bearer tokens, and one-time onboarding / password-reset invite links.
 */
export class AuthService {
  private readonly streams = new Set<{ ctx: AuthContext; close: () => void }>();
  private readonly passwords = new PasswordGate();

  constructor(private readonly options: AuthServiceOptions) {}

  /**
   * Returns true once the host owner has set a password OR a second household member exists.
   * Before that, loopback requests auto-authenticate as the host owner for zero-friction setup.
   */
  isAuthRequired(): boolean {
    if (this.options.store.countPeople() > 1) return true;
    return Boolean(this.options.store.getPerson(DEFAULT_PERSON_ID)?.passwordHash);
  }

  /** Resolves the authenticated person from a cookie or bearer token, or auto-authenticates in local single-user mode. */
  authenticate(req: Request, now = Date.now()): AuthContext | null {
    const rawToken = extractAuthToken(req);
    if (rawToken) {
      const session = this.options.store.getAuthSessionByTokenHash(hashToken(rawToken));
      if (session && session.expiresAt > now) {
        const person = this.options.store.getPerson(session.personId);
        if (person) {
          if (now - session.lastUsedAt >= SESSION_TOUCH_INTERVAL_MS) {
            session.expiresAt = now + SESSION_TTL_MS;
            this.options.store.touchAuthSession(session.id, now, session.expiresAt);
          }
          return { person, sessionId: session.id, expiresAt: session.expiresAt };
        }
      }
    }

    if (!this.isAuthRequired() && isLocalRequest(req)) {
      const owner = this.options.store.getPerson(DEFAULT_PERSON_ID);
      if (owner) return { person: owner, sessionId: null, expiresAt: Infinity };
    }

    return null;
  }

  getStatus(req: Request): AuthStatus {
    const authRequired = this.isAuthRequired();
    const owner = this.options.store.getPerson(DEFAULT_PERSON_ID);
    const ctx = this.authenticate(req);
    return {
      authRequired,
      streamScope: ctx ? streamScope(ctx) : null,
      authenticated: ctx !== null,
      ownerHasPassword: Boolean(owner?.passwordHash),
      person: ctx ? this.toSummary(ctx.person) : null,
    };
  }

  /** Whether `text` is the person's account password, which the private space's passcode must not be. */
  async isAccountPassword(personId: string, text: string): Promise<boolean> {
    const hash = this.options.store.getPerson(personId)?.passwordHash;
    if (!hash) return false;
    // Tries count like those at sign-in, but under a name that no account can have, so they never delay the person's sign-in.
    return this.passwords.check(`passcode ${personId}`, text, hash);
  }

  async login(input: LoginRequest): Promise<{ person: PersonSummary; token: string; mode: "browser" | "cli" }> {
    const username = typeof input.username === "string" ? input.username.trim().toLowerCase() : "";
    const password = typeof input.password === "string" ? input.password : "";
    const mode: "browser" | "cli" = input.mode === "cli" ? "cli" : "browser";
    if (!username || !password) {
      throw new AuthError(400, "Enter your username and password.");
    }

    const person = this.options.store.getPersonByUsername(username);
    // Names that nobody can have share one entry, so that long ones do not fill the memory.
    const name = USERNAME_RE.test(username) ? username : "";
    const fits = await this.passwords.check(name, password, person?.passwordHash ?? null);
    if (!fits || !person) {
      throw new AuthError(401, "Invalid username or password.");
    }
    // A reset that finished during the check has already ended this person's sessions, so the old password must not start one.
    if (this.options.store.getPerson(person.id)?.passwordHash !== person.passwordHash) {
      throw new AuthError(401, "Invalid username or password.");
    }

    const token = this.issueSession(person.id, mode, input.label ?? null);
    return { person: this.toSummary(person), token, mode };
  }

  watchStream(ctx: AuthContext, close: () => void): () => void {
    const stream = { ctx, close };
    this.streams.add(stream);
    return () => this.streams.delete(stream);
  }

  private closeStreams(matches: (ctx: AuthContext) => boolean): void {
    for (const { ctx, close } of this.streams) {
      if (matches(ctx)) close();
    }
  }

  // Ordinary API activity may extend the session while the stream is open.
  // Looking up its deadline here must not extend it again.
  streamExpiresAt(sessionId: string): number {
    return this.options.store.authSessionExpiry(sessionId) ?? 0;
  }

  logout(sessionId: string | null): void {
    if (sessionId) {
      this.options.store.deleteAuthSession(sessionId);
      this.closeStreams(ctx => ctx.sessionId === sessionId);
    }
  }

  async updateAccount(
    personId: string,
    input: UpdateAccountRequest,
    /** The session that makes the change, which stays signed in. Null in local mode without a password. */
    sessionId: string | null,
  ): Promise<{ person: PersonSummary; newSessionToken?: string }> {
    const current = this.options.store.getPerson(personId);
    if (!current) throw new AuthError(404, "That account does not exist.");

    const nextName = input.name !== undefined ? validatePersonName(input.name) : undefined;

    let nextUsername: string | undefined;
    if (input.username !== undefined) {
      nextUsername = validateUsername(input.username);
      const conflict = this.options.store.getPersonByUsername(nextUsername);
      if (conflict && conflict.id !== current.id) {
        throw new AuthError(409, `The username "${nextUsername}" is already taken.`);
      }
    }

    let nextHash: string | undefined;
    let newlyProtected = false;
    if (input.newPassword !== undefined && input.newPassword !== "") {
      validatePassword(input.newPassword);
      if (current.passwordHash) {
        const supplied = typeof input.currentPassword === "string" ? input.currentPassword : "";
        if (!supplied) {
          throw new AuthError(400, "Enter your current password to set a new one.");
        }
        const ok = await this.passwords.check(current.username, supplied, current.passwordHash);
        if (!ok) {
          throw new AuthError(401, "Your current password is incorrect.");
        }
      } else {
        newlyProtected = true;
      }
      nextHash = await Bun.password.hash(input.newPassword);
      // The password that this change was checked against may have been replaced meanwhile.
      if (this.options.store.getPerson(current.id)?.passwordHash !== current.passwordHash) {
        throw new AuthError(409, "Your password changed while Skishes saved this. Sign in again and retry.");
      }
    }

    let updated = this.options.store.updatePerson(current.id, {
      ...(nextName !== undefined ? { name: nextName } : {}),
      ...(nextUsername !== undefined ? { username: nextUsername } : {}),
    })!;
    if (nextHash !== undefined) {
      updated = this.options.store.replacePersonPassword(current.id, nextHash, sessionId)!;
      this.closeStreams(ctx => ctx.person.id === current.id && ctx.sessionId !== sessionId);
    }

    if (newlyProtected) this.closeStreams(ctx => ctx.sessionId === null);
    // Owner just enabled password sign-in from an unauthenticated local session; issue a cookie so they stay signed in.
    const newSessionToken =
      newlyProtected && sessionId === null ? this.issueSession(updated.id, "browser", "Owner session") : undefined;

    this.options.bus.publish({ type: "people.changed" }, DEFAULT_PERSON_ID);
    return { person: this.toSummary(updated), ...(newSessionToken ? { newSessionToken } : {}) };
  }

  listPeople(actor: StoredPerson): PersonSummary[] {
    this.requireOwner(actor);
    return this.options.store.listPeople().map((p) => this.toSummary(p, { includeStats: true }));
  }

  async createPerson(
    actor: StoredPerson,
    input: CreatePersonRequest,
    origin?: string | null,
  ): Promise<CreatePersonResponse> {
    this.requireOwner(actor);
    if (!actor.passwordHash) {
      throw new AuthError(
        409,
        "Set your own password on the You page before adding another household member.",
      );
    }

    const name = validatePersonName(input.name);
    const username = validateUsername(input.username);
    if (this.options.store.getPersonByUsername(username)) {
      throw new AuthError(409, `The username "${username}" is already taken.`);
    }

    let passwordHash: string | null = null;
    if (input.password !== undefined && input.password !== "") {
      validatePassword(input.password);
      passwordHash = await Bun.password.hash(input.password);
    }

    const created = this.options.store.createPerson({
      id: crypto.randomUUID(),
      username,
      name,
      role: "member",
      passwordHash,
    });

    const invite = passwordHash ? null : this.issueInvite(created.id, "invite", origin);

    this.options.bus.publish({ type: "people.changed" }, DEFAULT_PERSON_ID);
    return {
      person: this.toSummary(created, { includeStats: true }),
      ...(invite ? { inviteToken: invite.inviteToken, inviteUrl: invite.inviteUrl, inviteExpiresAt: invite.expiresAt } : {}),
    };
  }

  createPersonInvite(
    actor: StoredPerson,
    personId: string,
    origin?: string | null,
  ): CreateInviteResponse {
    this.requireOwner(actor);
    const target = this.options.store.getPerson(personId);
    if (!target) throw new AuthError(404, "That person does not exist.");
    if (target.role === "owner") {
      throw new AuthError(400, "Change the host owner's password on the You page.");
    }
    const kind: "invite" | "reset" = target.passwordHash ? "reset" : "invite";
    const result = this.issueInvite(target.id, kind, origin);
    this.options.bus.publish({ type: "people.changed" }, DEFAULT_PERSON_ID);
    return result;
  }

  /** Lets the host owner type a new password for another person, for example one who forgot theirs. */
  async setPersonPassword(actor: StoredPerson, personId: string, password: unknown): Promise<PersonSummary> {
    this.requireOwner(actor);
    const target = this.options.store.getPerson(personId);
    if (!target) throw new AuthError(404, "That person does not exist.");
    if (target.role === "owner") {
      throw new AuthError(400, "Change the host owner's password on the You page.");
    }
    validatePassword(password);
    const passwordHash = await Bun.password.hash(password);
    const updated = this.options.store.replacePersonPassword(target.id, passwordHash);
    if (!updated) throw new AuthError(404, "That person does not exist.");
    this.closeStreams(ctx => ctx.person.id === updated.id);
    this.options.bus.publish({ type: "people.changed" }, DEFAULT_PERSON_ID);
    return this.toSummary(updated, { includeStats: true });
  }

  getInviteInfo(rawToken: string, now = Date.now()): PersonInviteInfo {
    const { invite, person } = this.requireValidInvite(rawToken, now);
    return {
      valid: true,
      kind: invite.kind,
      name: person.name,
      username: person.username,
      expiresAt: invite.expiresAt,
    };
  }

  async acceptInvite(
    rawToken: string,
    input: AcceptInviteRequest,
    now = Date.now(),
  ): Promise<{ person: PersonSummary; token: string }> {
    const { invite } = this.requireValidInvite(rawToken, now);

    validatePassword(input.password);
    const nextName = input.name !== undefined && input.name.trim() ? validatePersonName(input.name) : undefined;
    const passwordHash = await Bun.password.hash(input.password);

    // Another request may have used the link while the password was being hashed.
    const updated = this.options.store.acceptPersonInvite({
      invite,
      passwordHash,
      ...(nextName ? { name: nextName } : {}),
      now,
    });
    if (!updated) throw new AuthError(404, "That invite link has expired or was already used.");
    if (invite.kind === "reset") this.closeStreams(ctx => ctx.person.id === updated.id);

    const token = this.issueSession(updated.id, "browser", "Browser session");
    this.options.bus.publish({ type: "people.changed" }, DEFAULT_PERSON_ID);
    return { person: this.toSummary(updated), token };
  }

  async deletePerson(actor: StoredPerson, personId: string): Promise<void> {
    this.requireOwner(actor);
    if (personId === DEFAULT_PERSON_ID) {
      throw new AuthError(400, "The host owner cannot be removed.");
    }
    const target = this.options.store.getPerson(personId);
    if (!target) throw new AuthError(404, "That person does not exist.");

    await this.options.onBeforeDeletePerson?.(personId);
    this.options.store.deletePersonData(personId);
    this.closeStreams(ctx => ctx.person.id === personId);
    this.options.secrets.deletePerson(personId);
    this.options.agents.removePerson(personId);
    this.options.bus.publish({ type: "people.changed" }, DEFAULT_PERSON_ID);
  }

  /** Revoke the cookie being replaced, including its streams on other tabs. */
  replaceBrowserSession(token: string, req: Request): string {
    const previous = sessionCookie(req);
    if (previous) {
      const session = this.options.store.getAuthSessionByTokenHash(hashToken(previous));
      if (session) this.logout(session.id);
    }
    const secure = isSecureRequest(req) ? "; Secure" : "";
    const maxAge = Math.floor(SESSION_TTL_MS / 1000);
    return `${SESSION_COOKIE_NAME}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${secure}`;
  }

  /** Formats a Set-Cookie header that clears the browser session cookie. */
  buildClearSessionCookie(req: Request): string {
    const secure = isSecureRequest(req) ? "; Secure" : "";
    return `${SESSION_COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secure}`;
  }

  private requireOwner(actor: StoredPerson): void {
    if (actor.role !== "owner") {
      throw new AuthError(403, "Only the host owner can manage household members.");
    }
  }

  private requireValidInvite(rawToken: string, now: number) {
    const clean = rawToken.trim();
    if (!clean) throw new AuthError(404, "That invite link is not valid.");
    const invite = this.options.store.getPersonInviteByTokenHash(hashToken(clean));
    if (!invite || invite.usedAt !== null || invite.expiresAt <= now) {
      throw new AuthError(404, "That invite link has expired or was already used.");
    }
    const person = this.options.store.getPerson(invite.personId);
    if (!person) throw new AuthError(404, "That invite link is no longer valid.");
    return { invite, person };
  }

  private issueSession(personId: string, kind: "browser" | "cli", label: string | null): string {
    const now = Date.now();
    this.options.store.pruneExpiredAuthSessions(now);
    const rawToken = randomToken();
    this.options.store.createAuthSession({
      id: crypto.randomUUID(),
      personId,
      tokenHash: hashToken(rawToken),
      kind,
      label,
      expiresAt: now + SESSION_TTL_MS,
      now,
    });
    return rawToken;
  }

  private issueInvite(
    personId: string,
    kind: "invite" | "reset",
    origin?: string | null,
  ): CreateInviteResponse {
    const now = Date.now();
    const inviteToken = randomToken();
    const expiresAt = now + INVITE_TTL_MS;
    this.options.store.createPersonInvite({
      id: crypto.randomUUID(),
      personId,
      tokenHash: hashToken(inviteToken),
      kind,
      expiresAt,
      now,
    });
    const base = (origin || this.options.getServerOrigin() || "http://127.0.0.1:4280").replace(/\/$/, "");
    return {
      inviteToken,
      inviteUrl: `${base}/?invite=${encodeURIComponent(inviteToken)}`,
      expiresAt,
      kind,
    };
  }

  private toSummary(person: StoredPerson, options: { includeStats?: boolean } = {}): PersonSummary {
    const summary: PersonSummary = {
      id: person.id,
      username: person.username,
      name: person.name,
      role: person.role,
      hasPassword: Boolean(person.passwordHash),
      createdAt: person.createdAt,
      updatedAt: person.updatedAt,
    };
    if (options.includeStats) {
      summary.agentCount = this.options.agents.list(person.id).length;
      const activeInvite = this.options.store.getActiveInviteForPerson(person.id);
      summary.activeInviteExpiresAt = activeInvite?.expiresAt ?? null;
    }
    return summary;
  }
}

/** A public identifier for matching a view to its authenticated cookie. */
export function streamScope(ctx: AuthContext): string {
  return ctx.sessionId ?? "local-owner";
}

function hashToken(raw: string): string {
  return createHash("sha256").update(raw).digest("hex");
}

function randomToken(): string {
  return randomBytes(32).toString("base64url");
}

function extractAuthToken(req: Request): string | null {
  const auth = req.headers.get("authorization") ?? "";
  const bearer = /^Bearer\s+(.+)$/i.exec(auth);
  if (bearer) {
    const value = bearer[1]!.trim();
    // MCP run tokens only authenticate /api/mcp, never user API routes.
    if (value && !value.startsWith("skishes_run_")) return value;
  }

  return sessionCookie(req);
}

/** The session cookie, or the one that Staf set before the rename, so that nobody is signed out. */
function sessionCookie(req: Request): string | null {
  const cookieHeader = req.headers.get("cookie") ?? "";
  if (!cookieHeader) return null;
  let legacy: string | null = null;
  for (const part of cookieHeader.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    const key = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim() || null;
    if (key === SESSION_COOKIE_NAME) return value;
    if (key === LEGACY.sessionCookie) legacy = value;
  }
  return legacy;
}

/**
 * Returns true only when a request targets a loopback Host directly with no reverse-proxy
 * forwarding headers. Non-local and proxied requests can never auto-authenticate without a password.
 */
export function isLocalRequest(req: Request): boolean {
  if (
    req.headers.has("x-forwarded-for") ||
    req.headers.has("x-forwarded-host") ||
    req.headers.has("x-forwarded-proto") ||
    req.headers.has("forwarded")
  ) {
    return false;
  }
  const host = req.headers.get("host")?.trim() ?? "";
  return isLoopbackHost(host);
}

function isSecureRequest(req: Request): boolean {
  const proto = req.headers.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
  if (proto === "https") return true;
  try {
    return new URL(req.url).protocol === "https:";
  } catch {
    return false;
  }
}

function validatePersonName(raw: string): string {
  const trimmed = raw.replace(/\s+/g, " ").trim();
  if (!trimmed) throw new AuthError(400, "Enter a display name.");
  if (trimmed.length > MAX_NAME_LEN) {
    throw new AuthError(400, `Keep the name under ${MAX_NAME_LEN} characters.`);
  }
  return trimmed;
}

function validateUsername(raw: string): string {
  const normalized = raw.trim().toLowerCase();
  if (!USERNAME_RE.test(normalized)) {
    throw new AuthError(
      400,
      "Usernames must be 2 to 32 characters and use lowercase letters, numbers, '.', '_', or '-'.",
    );
  }
  return normalized;
}

function validatePassword(raw: unknown): asserts raw is string {
  if (typeof raw !== "string" || raw.length < MIN_PASSWORD_LEN) {
    throw new AuthError(400, `Choose a password that is at least ${MIN_PASSWORD_LEN} characters long.`);
  }
  if (raw.length > MAX_PASSWORD_LEN) {
    throw new AuthError(400, `Keep the password under ${MAX_PASSWORD_LEN} characters.`);
  }
}
