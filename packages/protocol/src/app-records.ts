// The records that a personal app keeps, shared by the host, the web app, and the CLI.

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
