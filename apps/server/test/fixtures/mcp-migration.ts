import type { Database } from "bun:sqlite";

/** Prepares the MCP part of an old database fixture made from today's schema. */
export function removeMcpSchema(db: Database): void {
  db.run("DROP TABLE mcp_grants");
  db.run("DROP TABLE mcp_connections");
  db.run("ALTER TABLE people DROP COLUMN mcp_enabled");
}
