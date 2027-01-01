import type { Activity, Message } from "@skishes/protocol";

/** How long Skishes waits for a summary before it gives up and leaves the conversation uncompacted. */
export const SUMMARY_TIMEOUT_MS = 3 * 60_000;
/** The most characters of conversation that one summary request reads. */
const SUMMARY_INPUT_LENGTH = 200_000;
/**
 * The most summary requests in one compaction. A longer stretch of conversation is summarized
 * oldest part first, each request folding its part into the summary so far. Past this many
 * parts, the oldest messages are left out.
 */
export const MAX_SUMMARY_PARTS = 8;
const MIN_SUMMARY_INPUT_LENGTH = 8_000;
const TOOL_CALL_ARGS_LIMIT = 1_600;
const TOOL_OUTPUT_LIMIT = 4_000;
/** The share of a long tool output's limit that goes to its start. The rest goes to its end. */
const TOOL_OUTPUT_HEAD_SHARE = 0.6;
const ACTIVITY_DETAIL_LIMIT = 300;
const IMAGE_TOKEN_ESTIMATE = 1_000;
const DEFAULT_KEEP_TAIL_TOKENS = 16_000;

export const SUMMARY_INSTRUCTIONS = [
  "You summarize a long conversation between a person and their AI assistant, so that the assistant can continue it in a fresh session that sees only your summary and the last few messages.",
  "",
  "Write Markdown, at most about 800 words, in the third person (\"The person asked…\", \"The assistant agreed to…\"). Keep:",
  "- lasting facts about the person and the people in their life, even when they came up in passing: names and relationships, health limits, allergies, diet, schedules, and standing preferences about how the assistant should work. Keep each detail exact (who has which allergy, which exercises to avoid) and carry these forward from the earlier summary unless the new messages changed them;",
  "- what the person is working on and cares about right now;",
  "- decisions and the reasons for them;",
  "- facts, names, dates, numbers, and links that later turns may need;",
  "- key tool actions, file paths changed, and findings that later turns may need;",
  "- tasks that the assistant promised, and anything still open or waiting for an answer.",
  "",
  "Leave out greetings, small talk, and settled matters that will not come up again. When an earlier summary is given, merge it with the new messages into one summary, and drop what the new messages made obsolete. Write only what the conversation says. Answer with the summary alone.",
].join("\n");

/** Instructions for the summary of a conversation between two of the person's agents. */
export const SHARED_SUMMARY_INSTRUCTIONS = [
  "You summarize a long conversation between AI agents that work for the same person, who can write in it too, so that each agent can continue it in a fresh session that sees only your summary and the last few messages.",
  "",
  "Write Markdown, at most about 600 words, in the third person, naming each agent (\"Walter asked Nora to…\", \"Nora agreed to…\"). Keep:",
  "- standing requests and instructions between the agents, and what the person asked for or decided, with dates;",
  "- what each agent changed or promised, such as a routine, a schedule, or a message to the person;",
  "- facts, names, dates, numbers, and links that later messages may need;",
  "- anything still open or waiting for an answer.",
  "",
  "When a later message overrides an earlier one, keep only the latest. Leave out greetings and settled matters that will not come up again. When an earlier summary is given, merge it with the new messages into one summary. Write only what the conversation says. Answer with the summary alone.",
].join("\n");

function truncateBlock(text: string, limit: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= limit) return trimmed;
  return `${trimmed.slice(0, limit)}… [truncated]`;
}

/**
 * Shortens a tool output to `limit` characters from its start and its end, because errors and
 * final results are often in the last lines. The note about what was left out is extra.
 */
function truncateMiddle(text: string, limit: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= limit) return trimmed;
  const headLength = Math.floor(limit * TOOL_OUTPUT_HEAD_SHARE);
  const head = trimmed.slice(0, headLength);
  const tail = trimmed.slice(trimmed.length - (limit - headLength));
  // A cut can split an emoji in two, and some providers refuse a request with half of one.
  return `${head}\n[... ${trimmed.length - limit} chars omitted ...]\n${tail}`.toWellFormed();
}

function formatActivities(activities: readonly Activity[] | undefined): string[] {
  if (!activities?.length) return [];
  const lines: string[] = [];
  for (const activity of activities) {
    if (activity.kind === "reasoning") continue;
    const status = activity.status && activity.status !== "done" ? ` (${activity.status})` : "";
    const detail = activity.detail ? `: ${truncateBlock(activity.detail, ACTIVITY_DETAIL_LIMIT)}` : "";
    lines.push(`<tool-step>${activity.title}${status}${detail}</tool-step>`);
  }
  return lines;
}

/**
 * The most characters that one request of a feed's summary reads: about half of the model's
 * context window (four characters a token), so that a small local model can read it.
 */
export function summaryInputLength(contextWindow: number): number {
  return Math.min(SUMMARY_INPUT_LENGTH, Math.max(MIN_SUMMARY_INPUT_LENGTH, Math.floor(contextWindow * 2)));
}

/**
 * The messages since the last summary as tagged turns, oldest first, split into parts that
 * each fit one summary request. Keeps the newest `MAX_SUMMARY_PARTS` parts.
 */
export function summaryParts(
  messages: Array<Pick<Message, "role" | "text" | "createdAt" | "fromAgentId"> & { activities?: readonly Activity[] }>,
  limit = SUMMARY_INPUT_LENGTH,
  /** Names the agent that wrote each message, for a conversation between two agents. */
  speaker?: (message: Pick<Message, "role" | "fromAgentId">) => string,
): string[][] {
  const turns: string[] = [];
  for (const message of messages) {
    const tag = speaker ? "message" : message.role === "user" ? "person" : message.role === "card" ? "skishes-update" : "assistant";
    const steps = formatActivities(message.activities);
    const body = [...steps, ...(message.text.trim() ? [message.text.trim()] : [])].join("\n");
    if (!body) continue;
    const from = speaker ? ` from="${speaker(message).replaceAll('"', "'")}"` : "";
    const open = `<${tag}${from} at="${new Date(message.createdAt).toISOString()}">\n`;
    const close = `\n</${tag}>`;
    const turn = `${open}${body}${close}`;
    turns.push(turn.length > limit ? `${open}${truncateBlock(body, limit - open.length - close.length - 20)}${close}` : turn);
  }
  return groupParts(turns, limit);
}

/**
 * Groups turns, oldest first, into parts of at most `limit` characters each. Every turn must
 * already fit in a part. Past `MAX_SUMMARY_PARTS` parts, the oldest turns are left out.
 */
function groupParts(turns: readonly string[], limit: number): string[][] {
  const parts: string[][] = [];
  let part: string[] = [];
  let length = 0;
  for (let index = turns.length - 1; index >= 0; index--) {
    const turn = turns[index]!;
    if (length + turn.length > limit && part.length > 0) {
      parts.unshift(part);
      if (parts.length >= MAX_SUMMARY_PARTS) return parts;
      part = [];
      length = 0;
    }
    part.unshift(turn);
    length += turn.length;
  }
  if (part.length > 0 || parts.length === 0) parts.unshift(part);
  return parts;
}

/** The input of one summary request: the summary so far, if any, and the next part of the conversation. */
export function summaryInput(previous: string, turns: readonly string[]): string {
  return [
    ...(previous.trim() ? [`<earlier-summary>\n${previous.trim()}\n</earlier-summary>`] : []),
    `<conversation>\n${turns.join("\n")}\n</conversation>`,
    previous.trim() ? "Write the updated summary." : "Write the summary.",
  ].join("\n\n");
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function extractMessageText(item: Record<string, unknown>): string {
  if (!Array.isArray(item.content)) return "";
  const parts: string[] = [];
  for (const raw of item.content) {
    const part = asRecord(raw);
    if (!part) continue;
    if ((part.type === "input_text" || part.type === "output_text" || part.type === "text") && typeof part.text === "string") {
      if (part.text.trim()) parts.push(part.text.trim());
    } else if (part.type === "input_image" || part.type === "skishes_image" || part.type === "staf_image") {
      parts.push("[attached image]");
    }
  }
  return parts.join("\n");
}

/** Deterministic token estimate for LoopItem[] history, used to size splits and verify shrinkage. */
export function estimateItemsTokens(items: readonly unknown[]): number {
  let chars = 0;
  let extraTokens = 0;
  for (const raw of items) {
    const item = asRecord(raw);
    if (!item) continue;
    if (item.type === "message" && Array.isArray(item.content)) {
      for (const rawPart of item.content) {
        const part = asRecord(rawPart);
        if (!part) continue;
        if (typeof part.text === "string") chars += part.text.length;
        else if (part.type === "input_image" || part.type === "skishes_image" || part.type === "staf_image") extraTokens += IMAGE_TOKEN_ESTIMATE;
      }
      if ("reasoning_details" in item && item.reasoning_details !== undefined) {
        chars += JSON.stringify(item.reasoning_details).length;
      }
    } else if (item.type === "function_call") {
      if (typeof item.name === "string") chars += item.name.length;
      if (typeof item.arguments === "string") chars += item.arguments.length;
    } else if (item.type === "function_call_output") {
      if (typeof item.output === "string") chars += item.output.length;
    } else if (item.type === "reasoning" || item.type === "anthropic_thinking" || item.type === "compaction") {
      chars += JSON.stringify(item).length;
    }
  }
  return Math.ceil(chars / 4) + extraTokens;
}

function isUserItem(item: Record<string, unknown> | null): boolean {
  return item?.type === "message" && item.role === "user";
}

function isToolOutputItem(item: Record<string, unknown> | null): boolean {
  return item?.type === "function_call_output";
}

function isCompactionItem(item: Record<string, unknown> | null): boolean {
  return item?.type === "compaction";
}

/**
 * Splits a session's LoopItem[] into an untouched `prefix` (such as an opaque provider
 * compaction checkpoint or a single-turn active user request), an older `head` to summarize,
 * and a recent `tail` to keep verbatim. Never breaks a function_call / function_call_output
 * pair, never detaches a reasoning block from its assistant step, never puts an opaque
 * compaction item in `head`, and never puts `preserveItem` (the active user request) in `head`.
 */
export function splitHistoryForCompaction<T>(
  items: readonly T[],
  options?: { keepTailTokens?: number; preserveItem?: T },
): { prefix: T[]; head: T[]; tail: T[] } | null {
  if (items.length <= 1) return null;

  let prefixEnd = 0;
  for (let index = 0; index < items.length; index++) {
    if (isCompactionItem(asRecord(items[index]))) prefixEnd = index + 1;
  }

  const preserveIndex =
    options?.preserveItem !== undefined ? items.indexOf(options.preserveItem) : -1;

  if (preserveIndex === prefixEnd) {
    prefixEnd = preserveIndex + 1;
  }

  const prefix = items.slice(0, prefixEnd);
  const working = items.slice(prefixEnd);
  if (working.length === 0) return null;

  const workingTokens = estimateItemsTokens(working);
  if (workingTokens <= 0) return null;

  const maxCutExclusive =
    preserveIndex > prefixEnd ? preserveIndex - prefixEnd : working.length;

  const safeCuts: number[] = [];
  const pendingCalls = new Set<string>();
  for (let index = 0; index < working.length; index++) {
    const current = asRecord(working[index]);
    if (index > 0 && index <= maxCutExclusive && pendingCalls.size === 0 && !isToolOutputItem(current)) {
      const previous = asRecord(working[index - 1]);
      if (isUserItem(current) || isUserItem(previous) || isToolOutputItem(previous) || isCompactionItem(previous)) {
        safeCuts.push(index);
      }
    }
    if (current?.type === "function_call" && typeof current.call_id === "string") {
      pendingCalls.add(current.call_id);
    } else if (current?.type === "function_call_output" && typeof current.call_id === "string") {
      pendingCalls.delete(current.call_id);
    }
  }

  const targetTailTokens = Math.min(
    options?.keepTailTokens ?? DEFAULT_KEEP_TAIL_TOKENS,
    Math.floor(workingTokens * 0.35),
  );

  let chosenCut: number | null = null;
  if (targetTailTokens > 0) {
    for (const cut of safeCuts) {
      const tailTokens = estimateItemsTokens(working.slice(cut));
      if (tailTokens <= targetTailTokens) {
        chosenCut = cut;
        break;
      }
    }
    if (chosenCut !== null && !isUserItem(asRecord(working[chosenCut]))) {
      const userCut = safeCuts.find((cut) => {
        if (cut < chosenCut!) return false;
        if (!isUserItem(asRecord(working[cut]))) return false;
        const tailTokens = estimateItemsTokens(working.slice(cut));
        return tailTokens > 0 && tailTokens <= targetTailTokens;
      });
      if (userCut !== undefined) chosenCut = userCut;
    }
    if (chosenCut === null && safeCuts.length > 0) {
      const lastCut = safeCuts.at(-1)!;
      const headTokens = estimateItemsTokens(working.slice(0, lastCut));
      if (headTokens >= Math.floor(workingTokens * 0.2)) {
        chosenCut = lastCut;
      }
    }
  } else if (preserveIndex > prefixEnd) {
    const atPreserve = safeCuts.findLast((cut) => cut <= maxCutExclusive);
    if (atPreserve !== undefined) chosenCut = atPreserve;
  }

  if (chosenCut === null) {
    if (preserveIndex > prefixEnd) return null;
    if (prefix.length === 0 && working.length <= 1) return null;
    if (pendingCalls.size > 0) return null;
    return { prefix, head: [...working], tail: [] };
  }
  return {
    prefix,
    head: working.slice(0, chosenCut),
    tail: working.slice(chosenCut),
  };
}

/**
 * Formats LoopItem[] history for summarization, keeping condensed tool calls and the start
 * and end of long tool outputs, in parts that each fit one summary request. A part takes up to about half
 * of the model's context window (four characters a token), so that an overflowing
 * conversation needs only a few requests. Returns null when there is nothing to summarize.
 */
export function summaryPartsFromLoopItems(
  items: readonly unknown[],
  options?: { contextWindow?: number },
): string[][] | null {
  const limit =
    options?.contextWindow && Number.isFinite(options.contextWindow) && options.contextWindow > 0
      ? Math.max(MIN_SUMMARY_INPUT_LENGTH, Math.floor(options.contextWindow * 2))
      : SUMMARY_INPUT_LENGTH;

  const entries: string[] = [];
  for (const raw of items) {
    const item = asRecord(raw);
    if (!item) continue;
    if (isCompactionItem(item)) return null;
    if (item.type === "message" && (item.role === "user" || item.role === "assistant")) {
      const text = extractMessageText(item);
      if (!text) continue;
      const tag = item.role === "user" ? "person" : "assistant";
      entries.push(`<${tag}>\n${text}\n</${tag}>`);
    } else if (item.type === "function_call" && typeof item.name === "string") {
      const args = typeof item.arguments === "string" ? truncateBlock(item.arguments, TOOL_CALL_ARGS_LIMIT) : "{}";
      entries.push(`<tool-call name="${item.name}">${args}</tool-call>`);
    } else if (item.type === "function_call_output" && typeof item.output === "string") {
      entries.push(`<tool-result>${truncateMiddle(item.output, TOOL_OUTPUT_LIMIT)}</tool-result>`);
    }
  }
  if (entries.length === 0) return null;
  return groupParts(entries.map((entry) => (entry.length > limit ? truncateBlock(entry, limit - 20) : entry)), limit);
}

/**
 * True when a provider error message indicates context-window or prompt-length overflow. llama.cpp
 * says "exceeds the available context size", and LM Studio "is greater than the context length".
 */
export function isOverflowErrorMessage(text: string): boolean {
  if (/max_(?:output_)?tokens/i.test(text)) return false;
  return /(?:context_length_exceeded|exceed_context_size|available context size|max context size|greater than the context length|maximum context length|(?:prompt|input) is too long(?![^\n]{0,15}\bfor\b)|too many tokens|exceeds? (?:the )?(?:max(?:imum)? )?(?:context|token|input) (?:length|limit|window|size)|request too large|tokens? (?:exceed|above|over) (?:the )?(?:max|limit|window)|(?:exceed|exceeds|exceeded|limit|full|overflow|too large|too long)[^\n]{0,40}context window|context window[^\n]{0,40}(?:exceed|exceeds|exceeded|limit|full|overflow|too large|too long))/i.test(
    text,
  );
}
