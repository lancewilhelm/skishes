import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { lanAuthority, type CommandAccess } from "./command-proxy.ts";

/** Read from a person's host-owned folder, outside the workspaces their agents can write. */
export function readCommandAccess(people: string, personId: string): CommandAccess | undefined {
  const path = join(people, personId, "command-access.json");
  if (!existsSync(path)) return undefined;
  const value: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("command-access.json must contain an object.");
  }
  const fullAccess = "fullAccess" in value ? value.fullAccess : false;
  const lan = "lan" in value ? value.lan : [];
  if (typeof fullAccess !== "boolean" || !Array.isArray(lan) || !lan.every((entry): entry is string => typeof entry === "string")) {
    throw new Error("command-access.json expects a boolean fullAccess and a list of private addresses in lan.");
  }
  return { fullAccess, lan: lan.map(lanAuthority) };
}
