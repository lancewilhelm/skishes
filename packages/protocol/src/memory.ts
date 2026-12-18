import type { AgentMemorySettings, MemoryBlock } from "./types.ts";

/**
 * Default per-agent memory settings. The memory benchmarks showed that a reminder on every
 * message helps agents keep facts said in passing.
 */
export const DEFAULT_MEMORY_SETTINGS: AgentMemorySettings = {
  notesLimit: 2200,
  nudgeInterval: 1,
  autoSave: false,
};

/**
 * The default limit of a person's About you block, which all of their agents share. The memory
 * benchmarks found that profiles settle at 1,700 to 2,300 characters at this limit.
 */
export const DEFAULT_PROFILE_LIMIT = 4000;

/**
 * An agent's memory settings before 2026-12-10, which came from Hermes. Agents that still have
 * them move to the new defaults once. The About you limit was per agent then.
 */
export const PREVIOUS_MEMORY_DEFAULTS = {
  notesLimit: 2200,
  profileLimit: 1375,
  nudgeInterval: 10,
} as const;

export const MIN_MEMORY_LIMIT = 200;
export const MAX_MEMORY_LIMIT = 20_000;
export const MAX_NUDGE_INTERVAL = 100;

export function isMemoryBlock(value: unknown): value is MemoryBlock {
  return value === "notes" || value === "profile";
}

export function memoryBlockLabel(block: MemoryBlock): string {
  return block === "notes" ? "Skish notes" : "About you";
}
