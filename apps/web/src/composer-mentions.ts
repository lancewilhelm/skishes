import type { AgentSummary } from "@staf/protocol";

export type MentionAgent = Pick<AgentSummary, "id" | "name" | "avatar">;

type Range = { start: number; end: number };
export type Mention = Range & { agent: MentionAgent };
export type MentionQuery = Range & { text: string };
export type MentionDraft = { text: string; mentions: Mention[] };

const TRIGGER_BOUNDARY = /[\s([{]/u;
const CONTINUES_NAME = /^[\p{L}\p{N}_]/u;
const QUERY_CHARACTER = String.raw`[^\s@.,!?;:()[\]{}]`;
const QUERY_BEFORE_CARET = new RegExp(String.raw`(?:^|[\s([{])@(${QUERY_CHARACTER}+(?: ${QUERY_CHARACTER}+)*)?$`, "u");
const QUERY_AFTER_CARET = new RegExp(`^${QUERY_CHARACTER}+`, "u");

export function queryAt(draft: MentionDraft, caret: number): MentionQuery | null {
  const match = QUERY_BEFORE_CARET.exec(draft.text.slice(0, caret));
  if (!match) return null;
  const text = match[1] ?? "";
  const start = caret - text.length - 1;
  if (draft.mentions.some((mention) => mention.start <= start && start < mention.end)) return null;
  const suffix = text ? QUERY_AFTER_CARET.exec(draft.text.slice(caret))?.[0] : undefined;
  return { start, end: caret + (suffix?.length ?? 0), text };
}

function searchable(text: string): string {
  return text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
}

function matchRank(name: string, query: string): number {
  if (name === query) return 0;
  if (name.startsWith(query)) return 1;
  if (name.includes(query)) return 2;
  if (query.includes(" ")) return Infinity;
  let position = 0;
  for (const character of query) {
    position = name.indexOf(character, position);
    if (position === -1) return Infinity;
    position += character.length;
  }
  return 3;
}

export function matchMentionAgents(agents: readonly MentionAgent[], query: string): MentionAgent[] {
  if (!query) return [...agents];
  const needle = searchable(query);
  return agents
    .map((agent) => ({ agent, rank: matchRank(searchable(agent.name), needle) }))
    .filter(({ rank }) => Number.isFinite(rank))
    .sort((a, b) => a.rank - b.rank)
    .map(({ agent }) => agent);
}

function replace(draft: MentionDraft, range: Range, replacement: string): MentionDraft {
  const text = draft.text.slice(0, range.start) + replacement + draft.text.slice(range.end);
  const delta = replacement.length - (range.end - range.start);
  const mentions = draft.mentions.flatMap((mention) => {
    if (mention.start < range.end && mention.end > range.start) return [];
    const moved = mention.start < range.end || delta === 0
      ? mention
      : { ...mention, start: mention.start + delta, end: mention.end + delta };
    const startsAtBoundary = moved.start === 0 || TRIGGER_BOUNDARY.test(text.slice(moved.start - 1, moved.start));
    return startsAtBoundary && !CONTINUES_NAME.test(text.slice(moved.end)) ? [moved] : [];
  });
  return { text, mentions };
}

export function updateMentionDraft(draft: MentionDraft, text: string, caretAfterEdit: number): MentionDraft {
  if (draft.text === text) return draft;
  if (draft.mentions.length === 0) return { text, mentions: [] };
  let previousSuffixStart = draft.text.length;
  let nextSuffixStart = text.length;
  while (
    previousSuffixStart > 0 &&
    nextSuffixStart > caretAfterEdit &&
    draft.text[previousSuffixStart - 1] === text[nextSuffixStart - 1]
  ) {
    previousSuffixStart--;
    nextSuffixStart--;
  }
  let start = 0;
  while (start < previousSuffixStart && start < nextSuffixStart && draft.text[start] === text[start]) start++;
  return replace(draft, { start, end: previousSuffixStart }, text.slice(start, nextSuffixStart));
}

export function insertMention(draft: MentionDraft, query: MentionQuery, agent: MentionAgent) {
  const label = `@${agent.name}`;
  const suffix = draft.text.slice(query.end);
  const separator = /^[\s.,!?;:)\]}]/u.test(suffix) ? "" : " ";
  const next = replace(draft, query, label + separator);
  const end = query.start + label.length;
  const mention = { start: query.start, end, agent };
  const caret = end + (separator || suffix.startsWith(" ") ? 1 : 0);
  return {
    draft: { ...next, mentions: [...next.mentions, mention].sort((a, b) => a.start - b.start) },
    caret,
  };
}

export function removeMention(draft: MentionDraft, mention: Mention) {
  const { start, end } = mention;
  const trimSpace = draft.text[end] === " " && (start === 0 || draft.text[start - 1] === " ");
  return {
    draft: replace(draft, { start, end: end + (trimSpace ? 1 : 0) }, ""),
    caret: start,
  };
}
