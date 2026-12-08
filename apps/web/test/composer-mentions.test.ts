import { expect, test } from "bun:test";
import { redo, undo } from "prosemirror-history";
import { TextSelection } from "prosemirror-state";
import {
  createComposerState,
  insertMention,
  matchMentionAgents,
  type MentionAgent,
  queryAt,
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
  let state = createComposerState();
  const text = state.tr.insertText("ask (@maya), then report");
  state = state.apply(text.setSelection(TextSelection.create(text.doc, "ask (@ma".length)));
  const query = queryAt(state);
  expect(query?.text).toBe("ma");
  if (!query) throw new Error("Expected a mention query");
  state = state.apply(insertMention(state, query, agent("maya", "Maya Chen")));
  expect(state.doc.textContent).toBe("ask (@Maya Chen), then report");
  expect(state.selection.from).toBe("ask (".length + 1);
  expect(queryAt(state)).toBeNull();

  const empty = createComposerState();
  expect(queryAt(empty.apply(empty.tr.insertText("me@example")))).toBeNull();
});

test("treats a mention as one unit and restores it with undo and redo", () => {
  let state = createComposerState();
  state = state.apply(state.tr.insertText("@maya"));
  const query = queryAt(state);
  if (!query) throw new Error("Expected a mention query");
  state = state.apply(insertMention(state, query, agent("maya", "Maya Chen")));
  expect(state.doc.textContent).toBe("@Maya Chen ");
  expect(state.selection.from).toBe(2);

  const undoSelection = undo(state, (transaction) => { state = state.apply(transaction); });
  expect(undoSelection).toBe(true);
  expect(state.doc.textContent).toBe("@maya");
  const redoSelection = redo(state, (transaction) => { state = state.apply(transaction); });
  expect(redoSelection).toBe(true);
  expect(state.doc.textContent).toBe("@Maya Chen ");

  state = state.apply(state.tr.insertText("\nCould you help?"));
  state = state.apply(state.tr.delete(0, 1));
  expect(state.doc.textContent).toBe(" \nCould you help?");
});
