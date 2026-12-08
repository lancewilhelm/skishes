import type { AgentSummary } from "@staf/protocol";
import { closeHistory, history } from "prosemirror-history";
import { Schema } from "prosemirror-model";
import { EditorState, TextSelection } from "prosemirror-state";

export type MentionAgent = Pick<AgentSummary, "id" | "name" | "avatar">;

export type MentionQuery = { start: number; end: number; text: string };

const INLINE_ATOM = "\uFFFC";
const QUERY_CHARACTER = String.raw`[^\s@.,!?;:()[\]{}\uFFFC]`;
const QUERY_BEFORE_CARET = new RegExp(String.raw`(?:^|[\s([{])@(${QUERY_CHARACTER}+(?: ${QUERY_CHARACTER}+)*)?$`, "u");
const QUERY_AFTER_CARET = new RegExp(`^${QUERY_CHARACTER}+`, "u");

const schema = new Schema({
  nodes: {
    doc: { content: "inline*", whitespace: "pre" },
    text: { group: "inline" },
    mention: {
      group: "inline",
      inline: true,
      atom: true,
      attrs: { agent: {} },
      leafText: (node) => `@${node.attrs.agent.name}`,
      toDOM: (node) => ["span", `@${node.attrs.agent.name}`],
    },
  },
});

export function createComposerState() {
  return EditorState.create({ schema, plugins: [history()] });
}

export function queryAt({ doc, selection }: EditorState): MentionQuery | null {
  if (!(selection instanceof TextSelection) || !selection.empty) return null;
  const caret = selection.from;
  const match = QUERY_BEFORE_CARET.exec(doc.textBetween(0, caret, "", INLINE_ATOM));
  if (!match) return null;
  const text = match[1] ?? "";
  const start = caret - text.length - 1;
  const suffix = text ? QUERY_AFTER_CARET.exec(doc.textBetween(caret, doc.content.size, "", INLINE_ATOM))?.[0] : undefined;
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

export function insertMention(state: EditorState, query: MentionQuery, agent: MentionAgent) {
  const following = state.doc.textBetween(query.end, query.end < state.doc.content.size ? query.end + 1 : query.end);
  const addSpace = !/^[\s.,!?;:)\]}]/u.test(following);
  const mention = schema.nodes.mention.create({ agent });
  const content = addSpace ? [mention, schema.text(" ")] : mention;
  const transaction = closeHistory(state.tr).replaceWith(query.start, query.end, content);
  const caret = query.start + mention.nodeSize + (addSpace || following === " " ? 1 : 0);
  return transaction.setSelection(TextSelection.create(transaction.doc, caret)).scrollIntoView();
}
