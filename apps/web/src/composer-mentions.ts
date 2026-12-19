import type { AgentSummary, SkillSummary } from "@skishes/protocol";
import { closeHistory, history } from "prosemirror-history";
import { Schema } from "prosemirror-model";
import { EditorState, TextSelection } from "prosemirror-state";

/** An agent that the person can mention. Everyone in a group has no avatar. */
export type MentionAgent = Pick<AgentSummary, "id" | "name"> & Partial<Pick<AgentSummary, "avatar">>;

export type MentionSkill = Pick<SkillSummary, "name" | "description">;

/** What the person is typing after @ (an agent) or / (a skill), and where it sits in the document. */
export type MentionQuery = { trigger: "@" | "/"; start: number; end: number; text: string };

const INLINE_ATOM = "\uFFFC";
const QUERY_CHARACTER = String.raw`[^\s@.,!?;:()[\]{}\uFFFC]`;
const QUERY_BEFORE_CARET = new RegExp(String.raw`(?:^|[\s([{])@(${QUERY_CHARACTER}+(?: ${QUERY_CHARACTER}+)*)?$`, "u");
const QUERY_AFTER_CARET = new RegExp(`^${QUERY_CHARACTER}+`, "u");
// A skill query has no spaces, so a / in a path or a sentence closes the menu after one word.
const SKILL_CHARACTER = String.raw`[^\s@/.,!?;:()[\]{}\uFFFC]`;
const SKILL_BEFORE_CARET = new RegExp(String.raw`(?:^|[\s([{])\/(${SKILL_CHARACTER}*)$`, "u");
const SKILL_AFTER_CARET = new RegExp(`^${SKILL_CHARACTER}+`, "u");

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
    skill: {
      group: "inline",
      inline: true,
      atom: true,
      attrs: { name: {} },
      // The message carries /name, which the host reads to load the skill.
      leafText: (node) => `/${node.attrs.name}`,
      toDOM: (node) => ["span", `/${node.attrs.name}`],
    },
  },
});

export function createComposerState() {
  return EditorState.create({ schema, plugins: [history()] });
}

export function queryAt({ doc, selection }: EditorState): MentionQuery | null {
  if (!(selection instanceof TextSelection) || !selection.empty) return null;
  const caret = selection.from;
  const before = doc.textBetween(0, caret, "", INLINE_ATOM);
  const after = () => doc.textBetween(caret, doc.content.size, "", INLINE_ATOM);
  const skill = SKILL_BEFORE_CARET.exec(before);
  if (skill) {
    const text = skill[1] ?? "";
    const suffix = SKILL_AFTER_CARET.exec(after())?.[0];
    return { trigger: "/", start: caret - text.length - 1, end: caret + (suffix?.length ?? 0), text };
  }
  const match = QUERY_BEFORE_CARET.exec(before);
  if (!match) return null;
  const text = match[1] ?? "";
  const start = caret - text.length - 1;
  const suffix = text ? QUERY_AFTER_CARET.exec(after())?.[0] : undefined;
  return { trigger: "@", start, end: caret + (suffix?.length ?? 0), text };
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

/**
 * Skills whose name matches the query best, then skills whose description contains it. Hyphens
 * in a name count as spaces, so "meal plan" finds meal-plan.
 */
export function matchSkills<T extends MentionSkill>(skills: readonly T[], query: string): T[] {
  if (!query) return [...skills].sort((a, b) => a.name.localeCompare(b.name));
  const needle = searchable(query).replace(/-/g, " ");
  return skills
    .map((skill) => {
      const byName = matchRank(skill.name.replace(/-/g, " "), needle);
      const rank = Number.isFinite(byName) ? byName : searchable(skill.description).includes(needle) ? 4 : Infinity;
      return { skill, rank };
    })
    .filter(({ rank }) => Number.isFinite(rank))
    .sort((a, b) => a.rank - b.rank || a.skill.name.localeCompare(b.skill.name))
    .map(({ skill }) => skill);
}

export function insertMention(state: EditorState, query: MentionQuery, agent: MentionAgent) {
  return insertAtom(state, query, schema.nodes.mention.create({ agent }));
}

export function insertSkill(state: EditorState, query: MentionQuery, skill: MentionSkill) {
  return insertAtom(state, query, schema.nodes.skill.create({ name: skill.name }));
}

function insertAtom(state: EditorState, query: MentionQuery, mention: ReturnType<typeof schema.node>) {
  const following = state.doc.textBetween(query.end, query.end < state.doc.content.size ? query.end + 1 : query.end);
  const addSpace = !/^[\s.,!?;:)\]}]/u.test(following);
  const content = addSpace ? [mention, schema.text(" ")] : mention;
  const transaction = closeHistory(state.tr).replaceWith(query.start, query.end, content);
  const caret = query.start + mention.nodeSize + (addSpace || following === " " ? 1 : 0);
  return transaction.setSelection(TextSelection.create(transaction.doc, caret)).scrollIntoView();
}
