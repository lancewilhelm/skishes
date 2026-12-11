// Compaction keeps an agent's feed going after its model context fills up. Skishes writes a
// summary of the conversation, and the next turn starts a fresh session from that summary
// and the most recent messages.

/** The host owner's compaction settings, under Settings → Conversations. */
export interface CompactionSettings {
  /** Whether Skishes compacts a feed by itself when its context passes the budget. */
  enabled: boolean;
  /** The budget, as a percentage of the model's context window. */
  percent: number;
  /** The budget in tokens for a model whose context window Skishes does not know. */
  fallbackTokens: number;
}

export type CompactionSettingsPatch = Partial<CompactionSettings>;

export const DEFAULT_COMPACTION_SETTINGS: CompactionSettings = {
  enabled: true,
  percent: 60,
  fallbackTokens: 100_000,
};

export const COMPACTION_PERCENT_RANGE = { min: 20, max: 90 } as const;
export const COMPACTION_FALLBACK_RANGE = { min: 1_000, max: 2_000_000 } as const;

/** How many tokens a feed's context may hold before Skishes compacts it. */
export function compactionBudget(settings: CompactionSettings, contextWindow: number | undefined): number {
  return contextWindow && contextWindow > 0
    ? Math.floor((contextWindow * settings.percent) / 100)
    : settings.fallbackTokens;
}
