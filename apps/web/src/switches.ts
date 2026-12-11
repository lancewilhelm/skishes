import type { Message } from "@skishes/protocol";

/** The answer that a divider announces: it came from another harness or model than the answer before it. */
export interface SwitchPoint {
  harness: string;
  model: string | null;
  /** True when only the model changed, so the divider names the model alone. */
  sameHarness: boolean;
}

/**
 * Finds the user messages that get a divider: those whose answer came from another harness or
 * model than the answer before them. Returns the dividers by user message ID, in one pass.
 */
export function switchPoints(messages: readonly Message[]): Map<string, SwitchPoint> {
  const points = new Map<string, SwitchPoint>();
  let before: Message | null = null;
  let waiting: string[] = [];
  for (const message of messages) {
    if (message.role === "user") {
      waiting.push(message.id);
      continue;
    }
    if (message.role !== "assistant") continue;
    const point = switchBetween(before, message);
    if (point) for (const id of waiting) points.set(id, point);
    before = message;
    waiting = [];
  }
  return points;
}

function switchBetween(before: Message | null, answer: Message): SwitchPoint | null {
  if (!answer.harness || !before?.harness) return null;
  const model = answer.model ?? null;
  const sameHarness = answer.harness === before.harness;
  if (sameHarness && model === (before.model ?? null)) return null;
  return { harness: answer.harness, model, sameHarness };
}

/**
 * True when two transcripts hold the same messages in the same order. A message's role,
 * harness, and model never change after it is created, so the dividers stay the same while a
 * reply streams in.
 */
export function sameMessageIds(a: readonly Message[], b: readonly Message[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i]!.id !== b[i]!.id) return false;
  }
  return true;
}
