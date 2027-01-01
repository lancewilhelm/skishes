// The records that a personal app keeps and what its page may reach, shared by the host, the web app, and the CLI.

/** A collection name for app records: lowercase letters, digits, `_`, and `-`, up to 40 characters. */
export const APP_RECORD_COLLECTION = /^[a-z0-9][a-z0-9_-]{0,39}$/;

/**
 * Whether a value can be an app record's ID: well-formed text of 1 to 100 characters, and not
 * "." or "..", which a URL would drop. A lone surrogate would not survive UTF-8 storage.
 */
export function isAppRecordId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length >= 1 &&
    value.length <= 100 &&
    value !== "." &&
    value !== ".." &&
    value.isWellFormed()
  );
}

/** One record in a personal app's collection, which the app's page and its agent both read and write. */
export interface AppRecord {
  id: string;
  data: Record<string, unknown>;
  createdAt: number;
  updatedAt: number;
}

/** A collection of an app's records and how many records it holds. */
export interface AppRecordCollection {
  collection: string;
  count: number;
}

/** A write that replaces the whole record. */
export interface PutAppRecordRequest {
  data: Record<string, unknown>;
}

/** The most origins that one app's page may reach. */
export const MAX_APP_ORIGINS = 10;

/**
 * What the person lets an app's page reach beyond its own records. Both lists are empty until the
 * person fills them. An agent cannot change them.
 */
export interface AppPermissions {
  /** Origins that the page may fetch from and load images from, such as `https://api.example.com`. */
  allowedOrigins?: string[];
  /** Aliases of the agent's MCP tools that the page may call with `window.skishes.callMcp`. */
  allowedMcpTools?: string[];
}

/** One MCP call from an app's page. */
export interface AppMcpCallRequest {
  /** The bridge token of the page's current load. */
  token: string;
  alias: string;
  args: Record<string, unknown>;
}

/** An MCP server's answer to an app's page. */
export interface AppMcpCallResult {
  /** Whether the tool itself reported an error. */
  isError: boolean;
  data: Record<string, unknown>;
  /** How many images or files the answer also had, which the page does not get. */
  omittedFiles?: number;
}
