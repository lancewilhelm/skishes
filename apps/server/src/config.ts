import { homedir } from "node:os";
import { join } from "node:path";

export const VERSION = "0.1.0";
export const DEFAULT_HOST = "127.0.0.1";
export const DEFAULT_PORT = 4280;

export interface Paths {
  /** Root of all Staf data, usually ~/.staf. */
  home: string;
  db: string;
  /** Legacy single-user agents folder (~/.staf/agents), migrated to people/default/agents on startup. */
  agents: string;
  /** Per-person folders (~/.staf/people/<personId>/agents/<agentId>/). */
  people: string;
  /** Stored message attachments, grouped by thread ID. */
  attachments: string;
  /** Host-only secret store file (mode 0600, never exposed to agent workspaces). */
  secrets: string;
  /** Saved CLI authentication token (mode 0600) when sign-in is enabled. */
  cliSession: string;
  /** CODEX_HOME for Staf's own Codex sign-in and configuration. */
  codexHome: string;
  /** Staf's own Antigravity data folder (agy's --gemini-dir). */
  antigravityHome: string;
}

export function resolvePaths(env: Record<string, string | undefined> = process.env): Paths {
  const home = env.STAF_HOME ?? join(homedir(), ".staf");
  return {
    home,
    db: join(home, "staf.db"),
    agents: join(home, "agents"),
    people: join(home, "people"),
    attachments: join(home, "attachments"),
    secrets: join(home, "secrets.json"),
    cliSession: join(home, "cli-session.json"),
    codexHome: join(home, "harness", "codex"),
    antigravityHome: join(home, "harness", "antigravity"),
  };
}

export function resolvePort(env: Record<string, string | undefined> = process.env): number {
  const raw = env.STAF_PORT;
  if (!raw) return DEFAULT_PORT;
  const port = Number(raw);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error(`STAF_PORT must be a port number, not "${raw}".`);
  }
  return port;
}

/** Extracts a normalized lowercase hostname (without port or path) from a host header or URL. */
export function normalizeHostEntry(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      return parsed.hostname.toLowerCase() || null;
    } catch {
      return null;
    }
  }
  // Bracketed IPv6, with optional :port.
  if (trimmed.startsWith("[")) {
    const end = trimmed.indexOf("]");
    if (end === -1) return null;
    return trimmed.slice(0, end + 1).toLowerCase();
  }
  // Unbracketed IPv6 (contains more than one colon) -> normalize with brackets.
  const firstColon = trimmed.indexOf(":");
  if (firstColon !== -1 && trimmed.indexOf(":", firstColon + 1) !== -1) {
    return `[${trimmed.toLowerCase()}]`;
  }
  const withoutPath = trimmed.split("/")[0]!;
  const withoutPort = withoutPath.replace(/:\d+$/, "");
  const clean = withoutPort.trim().toLowerCase();
  return clean || null;
}

/** Returns true when a bind address or Host header points only to this machine. */
export function isLoopbackHost(raw: string): boolean {
  const host = normalizeHostEntry(raw);
  if (!host) return false;
  if (host === "localhost" || host === "[::1]" || host === "127.0.0.1") return true;
  if (/^127\.(?:25[0-5]|2[0-4]\d|1?\d?\d)\.(?:25[0-5]|2[0-4]\d|1?\d?\d)\.(?:25[0-5]|2[0-4]\d|1?\d?\d)$/.test(host)) {
    return true;
  }
  return false;
}

/** The bind address that the host listens on (default 127.0.0.1). */
export function resolveHost(env: Record<string, string | undefined> = process.env): string {
  const raw = env.STAF_HOST?.trim();
  return raw || DEFAULT_HOST;
}

/** Optional public origin (such as https://mac-mini.tail12345.ts.net) for invite links and remote setup. */
export function resolvePublicUrl(env: Record<string, string | undefined> = process.env): string | null {
  const raw = env.STAF_PUBLIC_URL?.trim();
  if (!raw) return null;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`STAF_PUBLIC_URL must be a full http:// or https:// address, not "${raw}".`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`STAF_PUBLIC_URL must start with http:// or https://, not "${raw}".`);
  }
  return parsed.origin;
}

/** Additional allowed Host header hostnames from STAF_ALLOWED_HOSTS and STAF_PUBLIC_URL. */
export function resolveAllowedHosts(env: Record<string, string | undefined> = process.env): string[] {
  const hosts = new Set<string>();
  for (const part of (env.STAF_ALLOWED_HOSTS ?? "").split(",")) {
    const normalized = normalizeHostEntry(part);
    if (normalized) hosts.add(normalized);
  }
  const publicUrl = resolvePublicUrl(env);
  if (publicUrl) {
    const publicHost = normalizeHostEntry(publicUrl);
    if (publicHost) hosts.add(publicHost);
  }
  return [...hosts];
}

/**
 * How the host runs a scheduled task's script. macOS confines it with Apple's sandbox. Other
 * systems have no confined runner yet, so a script would run with the host user's full access.
 * There it runs only when the host owner sets STAF_ALLOW_UNSANDBOXED_SCRIPTS=1.
 */
export type ScriptRunner = "mac-sandbox" | "unsandboxed" | "refused";

export function resolveScriptRunner(
  platform: NodeJS.Platform = process.platform,
  env: Record<string, string | undefined> = process.env,
): ScriptRunner {
  if (platform === "darwin") return "mac-sandbox";
  return env.STAF_ALLOW_UNSANDBOXED_SCRIPTS === "1" ? "unsandboxed" : "refused";
}

/** The address that CLI commands use to reach the running host. */
export function resolveServerUrl(env: Record<string, string | undefined> = process.env): string {
  return env.STAF_URL ?? `http://${DEFAULT_HOST}:${resolvePort(env)}`;
}
