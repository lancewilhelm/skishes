import type { AgentMemorySettings, MemoryBlock } from "./types.ts";

/**
 * Default per-agent memory settings. The memory benchmarks showed that a reminder on every
 * message and a larger About you block help agents keep facts said in passing.
 */
export const DEFAULT_MEMORY_SETTINGS: AgentMemorySettings = {
  notesLimit: 2200,
  profileLimit: 4000,
  nudgeInterval: 1,
};

/** The defaults before 2026-12-10, which came from Hermes. Agents that still have them move to the new defaults once. */
export const PREVIOUS_MEMORY_DEFAULTS: AgentMemorySettings = {
  notesLimit: 2200,
  profileLimit: 1375,
  nudgeInterval: 10,
};

export const MIN_MEMORY_LIMIT = 200;
export const MAX_MEMORY_LIMIT = 20_000;
export const MAX_NUDGE_INTERVAL = 100;

export function isMemoryBlock(value: unknown): value is MemoryBlock {
  return value === "notes" || value === "profile";
}

export function memoryBlockLabel(block: MemoryBlock): string {
  return block === "notes" ? "Agent notes" : "About you";
}
