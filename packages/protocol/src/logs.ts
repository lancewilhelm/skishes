// The host log records what went wrong on the host, such as a failed answer or a provider
// that would not start. Only the host owner can read it, under Settings → Logs, and it never
// leaves the host.

export type HostLogLevel = "info" | "warn" | "error";

export interface HostLogEntry {
  /** Milliseconds since the epoch. */
  time: number;
  level: HostLogLevel;
  /** What wrote the entry, such as "turn" for a failed answer or "host" for other host output. */
  source: string;
  message: string;
  /** Short labeled details, such as the agent, harness, and model of a failed answer. */
  context?: Record<string, string>;
}

export interface HostLogQuery {
  /** "problems" returns only warnings and errors. */
  filter?: "all" | "problems";
  limit?: number;
}

export const HOST_LOG_LIMIT = 500;
