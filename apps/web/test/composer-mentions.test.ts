import { expect, test } from "bun:test";
import {
  insertMention,
  matchMentionAgents,
  type MentionAgent,
  queryAt,
  removeMention,
  updateMentionDraft,
} from "../src/composer-mentions.ts";

function agent(id: string, name: string): MentionAgent {
  return { id, name, avatar: { kind: "letters", text: "A", color: "#ffb075" } };
}

test("ranks exact, prefix, substring, and fuzzy matches, and matches names with spaces", () => {
  const roster = [agent("1", "Nóra Park"), agent("2", "Senior Np"), agent("3", "Npc"), agent("4", "NP")];
  expect(matchMentionAgents(roster, "np").map(({ id }) => id)).toEqual(["4", "3", "2", "1"]);
  expect(matchMentionAgents(roster, "nora p").map(({ id }) => id)).toEqual(["1"]);
  expect(matchMentionAgents(roster, "nora write")).toEqual([]);
});

test("replaces the whole query at the caret and keeps text and punctuation around it", () => {
  const text = "ask (@maya), then report";
  const draft = { text, mentions: [] };
  const query = queryAt(draft, "ask (@ma".length);
  expect(query?.text).toBe("ma");
  if (!query) throw new Error("Expected a mention query");
  const edit = insertMention(draft, query, agent("maya", "Maya Chen"));
  expect(edit.draft.text).toBe("ask (@Maya Chen), then report");
  expect(edit.caret).toBe("ask (@Maya Chen".length);
  expect(queryAt(edit.draft, edit.caret)).toBeNull();
  expect(queryAt({ text: "me@example", mentions: [] }, "me@example".length)).toBeNull();
});

test("keeps the selected agent for the other occurrence after cutting an identical name", () => {
  const text = "@Nora @Nora help";
  const first = { start: 0, end: 5, agent: agent("nora", "Nora") };
  const second = { start: 6, end: 11, agent: agent("nora-2", "Nora") };
  const draft = updateMentionDraft({ text, mentions: [first, second] }, "@Nora help", 0);
  expect(draft.mentions).toEqual([{ ...second, start: 0, end: 5 }]);

  const remaining = draft.mentions[0];
  if (!remaining) throw new Error("Expected the second mention to remain");
  const removed = removeMention(draft, remaining);
  expect(removed.draft).toEqual({ text: "help", mentions: [] });
  expect(removed.caret).toBe(0);
});
