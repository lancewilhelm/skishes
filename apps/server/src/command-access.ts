import { existsSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import type { EffectiveAccess } from "@skishes/protocol";
import type { Agent, AgentAccess, Agents } from "./agents.ts";
import { lanAuthority, type CommandAccess } from "./command-proxy.ts";
import { hostLimited } from "./host-places.ts";
import type { ScriptRunner } from "./script-runner.ts";

/**
 * Reads a person's grants from their host-owned folder, outside the workspaces that their
 * agents can write. `lan` applies to proxied commands. `extraPaths` and `inheritHostPath` only
 * change where host commands look for programs: they grant no access to a folder, so a limited
 * command still cannot run a program in a private place. `fullAccess` is converted when the host
 * starts (see `migrateFullAccess`) and grants nothing on its own.
 */
export function readCommandAccess(people: string, personId: string): CommandAccess | undefined {
  const value = readFile(join(people, personId, "command-access.json"));
  if (!value) return undefined;
  const lan = "lan" in value ? value.lan : [];
  if (!Array.isArray(lan) || !lan.every((entry): entry is string => typeof entry === "string")) {
    throw new Error("command-access.json expects a list of private addresses in lan.");
  }
  const extraPaths = "extraPaths" in value ? value.extraPaths : [];
  if (!Array.isArray(extraPaths)) throw new Error("command-access.json expects a list of folders in extraPaths.");
  const inheritHostPath = "inheritHostPath" in value ? value.inheritHostPath : false;
  if (typeof inheritHostPath !== "boolean") throw new Error("command-access.json expects true or false in inheritHostPath.");
  return { lan: lan.map(lanAuthority), extraPaths: [...new Set(extraPaths.map(toolFolder))], inheritHostPath };
}

/** Checks one folder for `PATH`. `~` is the host user's home folder. The folder does not have to exist. */
function toolFolder(entry: unknown): string {
  const path = typeof entry === "string" ? entry.replace(/^~(?=\/|$)/, () => homedir()) : "";
  // A colon separates the folders in PATH, so it cannot be part of one.
  if (!isAbsolute(path) || /[:\p{Cc}]/u.test(path)) {
    throw new Error("Each folder in extraPaths in command-access.json needs a full path, or one that starts with ~/, without colons or control characters.");
  }
  return resolve(path);
}

function readFile(path: string): Record<string, unknown> | undefined {
  if (!existsSync(path)) return undefined;
  const value: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("command-access.json must contain an object.");
  }
  return value as Record<string, unknown>;
}

/**
 * Converts a person-wide `"fullAccess": true` into host access for each of that person's agents
 * that had it in effect: an agent whose command networking was on, because full access applied
 * only then. Agents with networking off did not have host access and do not get it. Each grant
 * says that it came from full access, so that the host owner can see it and take it away in
 * Settings → Access. `fullAccess` is then removed from the file, and `lan` stays.
 *
 * It runs at every start, so a `fullAccess` that someone adds by hand later is converted too.
 * Returns what changed, for the host log.
 */
export function migrateFullAccess(people: string, agents: Agents, now = new Date()): Array<{ personId: string; agentIds: string[] }> {
  if (!existsSync(people)) return [];
  const changed: Array<{ personId: string; agentIds: string[] }> = [];
  for (const personId of readdirSync(people)) {
    const path = join(people, personId, "command-access.json");
    let value: Record<string, unknown> | undefined;
    try {
      value = readFile(path);
    } catch {
      // A broken file grants nothing. Commands report the problem when they read it.
      continue;
    }
    if (!value || !("fullAccess" in value)) continue;
    const agentIds: string[] = [];
    if (value.fullAccess === true) {
      for (const agent of safeList(agents, personId)) {
        if (!agent.access.network || agent.hostAccess) continue;
        agents.setHostAccess(agent.id, { source: "fullAccess", grantedAt: now.toISOString(), level: "full", protectSkishes: false, allowed: [] }, personId);
        agentIds.push(agent.id);
      }
    }
    // The grants are written first, so that a crash here converts the same agents again next time.
    const { fullAccess: _removed, ...rest } = value;
    const staged = `${path}.${crypto.randomUUID()}.tmp`;
    try {
      writeFileSync(staged, JSON.stringify(rest, null, 2) + "\n", { mode: statSync(path).mode & 0o777 });
      renameSync(staged, path);
    } finally {
      rmSync(staged, { force: true });
    }
    changed.push({ personId, agentIds });
  }
  return changed;
}

function safeList(agents: Agents, personId: string): Agent[] {
  try {
    return agents.list(personId);
  } catch {
    return [];
  }
}

/** Where an agent's commands run and what they reach, from its settings and the host's sandbox. */
export function effectiveAccess(agent: Pick<Agent, "hostAccess"> & { access: Omit<AgentAccess, "builtInTools"> }, lan: readonly string[], runner: ScriptRunner): EffectiveAccess {
  const { hostCommands, network } = agent.access;
  const sandboxed = runner.kind === "mac-sandbox" || runner.kind === "bubblewrap";
  const base = {
    lan: network && !hostCommands ? [...lan] : [],
    writableFolders: [...agent.access.writableFolders],
    readOnlyFolders: [...(agent.access.readOnlyFolders ?? [])],
    hostAccess: agent.hostAccess,
  };
  const limited = hostCommands && hostLimited(agent.hostAccess);
  if (hostCommands && network && !limited) return { ...base, commands: "host", network: "direct" };
  // Taking a host command offline, or limiting what it reaches, needs a sandbox.
  if (sandboxed) return { ...base, commands: hostCommands ? "host" : "sandbox", network: !network ? "off" : hostCommands ? "direct" : "proxy" };
  return {
    ...base,
    commands: "unavailable",
    unavailableReason: limited
      ? "Host commands that Skishes limits need bubblewrap on this computer. Install bubblewrap, or give this agent everything on this computer."
      : hostCommands
      ? "Host commands with networking off need bubblewrap on this computer. Turn networking on, or install bubblewrap."
      : runner.kind === "refused" ? runner.reason : "Skishes can run this agent's commands only in its sandbox.",
    network: "off",
  };
}
