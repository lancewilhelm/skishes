import { splitMentions } from "@skishes/protocol";
import { expect, test } from "bun:test";
import { redo, undo } from "prosemirror-history";
import { TextSelection } from "prosemirror-state";
import {
  createComposerState,
  insertMention,
  insertSkill,
  matchMentionAgents,
  matchSkills,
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

test("opens a skill query after / anywhere in the message, but not inside a word or a path", () => {
  const at = (text: string, caret = text.length) => {
    const state = createComposerState();
    const typed = state.tr.insertText(text);
    return queryAt(state.apply(typed.setSelection(TextSelection.create(typed.doc, caret))));
  };
  expect(at("/")).toEqual({ trigger: "/", start: 0, end: 1, text: "" });
  expect(at("plan dinner with /me")).toMatchObject({ trigger: "/", text: "me" });
  expect(at("plan (/meal) now", "plan (/me".length)).toEqual({ trigger: "/", start: 6, end: 11, text: "me" });
  expect(at("and/or")).toBeNull();
  expect(at("look in /usr/bin")).toBeNull();
  expect(at("/meal plan")).toBeNull();
});

test("matches skills by name first, with hyphens as spaces, then by description", () => {
  const skills = [
    { name: "weekly-review", description: "Reviews the week's plans." },
    { name: "meal-plan", description: "Plans dinners." },
    { name: "groceries", description: "Builds a shopping list for the meal plan." },
  ];
  expect(matchSkills(skills, "").map(({ name }) => name)).toEqual(["groceries", "meal-plan", "weekly-review"]);
  expect(matchSkills(skills, "meal").map(({ name }) => name)).toEqual(["meal-plan", "groceries"]);
  expect(matchSkills(skills, "meal plan").map(({ name }) => name)).toEqual(["meal-plan", "groceries"]);
  expect(matchSkills(skills, "wr").map(({ name }) => name)).toEqual(["weekly-review"]);
  expect(matchSkills(skills, "zzz")).toEqual([]);
});

test("inserts a skill as one unit that sends as /name", () => {
  let state = createComposerState();
  state = state.apply(state.tr.insertText("use /me please"));
  state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, "use /me".length)));
  const query = queryAt(state);
  if (!query) throw new Error("Expected a skill query");
  state = state.apply(insertSkill(state, query, { name: "meal-plan", description: "Plans dinners." }));
  expect(state.doc.textContent).toBe("use /meal-plan please");
  expect(queryAt(state)).toBeNull();
});

test("splits sent text at each @name of a known agent, preferring the longest name", () => {
  const edgar = agent("1", "Edgar");
  const edgarL1 = agent("2", "Edgar (L1)");
  const parts = splitMentions("Please tell @Edgar (L1) and @Edgar, not me@Edgar or @Edgars.", [edgar, edgarL1]);
  expect(parts).toEqual([
    "Please tell ",
    { agent: edgarL1, text: "@Edgar (L1)" },
    " and ",
    { agent: edgar, text: "@Edgar" },
    ", not me@Edgar or @Edgars.",
  ]);
  expect(splitMentions("no mentions", [edgar])).toEqual(["no mentions"]);
});
