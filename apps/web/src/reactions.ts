import { QUICK_REACTIONS, customEmojiName, type CustomEmoji, type MessageReaction } from "@skishes/protocol";
import { readStorage, writeStorage } from "./storage.ts";

/** One chip under a message: an emoji, whether the person put it there, and the agents that did. */
export interface ReactionChip {
  emoji: string;
  mine: boolean;
  agentIds: string[];
}

/** Joins the reactions that use the same emoji, in the order of the first one. */
export function reactionChips(reactions: readonly MessageReaction[] = []): ReactionChip[] {
  const chips = new Map<string, ReactionChip>();
  for (const { emoji, agentId } of reactions) {
    const chip = chips.get(emoji) ?? { emoji, mine: false, agentIds: [] };
    if (agentId) chip.agentIds.push(agentId);
    else chip.mine = true;
    chips.set(emoji, chip);
  }
  return [...chips.values()];
}

const RECENT_KEY = "skishes.recentReactions";
/** How many places in the quick row go to what the person used last. The others never move. */
const RECENT_SLOTS = 2;

/** The quick row: the usual reactions, with the last places for what the person used last. */
export function quickReactions(recent: readonly string[]): string[] {
  const fixed = QUICK_REACTIONS.slice(0, QUICK_REACTIONS.length - RECENT_SLOTS) as string[];
  const rest = [...recent, ...QUICK_REACTIONS].filter((emoji) => !fixed.includes(emoji));
  return [...new Set([...fixed, ...rest])].slice(0, QUICK_REACTIONS.length);
}

/** What the person used last on this device, without the custom emoji that are gone. */
export function recentReactions(custom: readonly CustomEmoji[]): string[] {
  let saved: unknown;
  try {
    saved = JSON.parse(readStorage("localStorage", RECENT_KEY) ?? "[]");
  } catch {
    return [];
  }
  if (!Array.isArray(saved)) return [];
  return saved.filter((emoji): emoji is string => {
    if (typeof emoji !== "string") return false;
    const name = customEmojiName(emoji);
    return !name || custom.some((item) => item.name === name);
  });
}

export function rememberReaction(emoji: string, custom: readonly CustomEmoji[]): void {
  // The first places of the quick row already hold these, so they would only push others out.
  if (QUICK_REACTIONS.slice(0, -RECENT_SLOTS).some((fixed) => fixed === emoji)) return;
  const recent = [emoji, ...recentReactions(custom).filter((item) => item !== emoji)].slice(0, RECENT_SLOTS);
  writeStorage("localStorage", RECENT_KEY, JSON.stringify(recent));
}
