import { describe, expect, test } from "bun:test";
import type { Activity, QuestionItem } from "@skishes/protocol";
import { advance, answerText, buildAnswers, canAdvance, goTo, initialDock, isAnswered, splitAroundQuestions, splitAroundText, toggleOption } from "../src/question-dock.ts";

const QUESTIONS: QuestionItem[] = [
  { id: "q1", header: "Restaurant", question: "Where?", multiSelect: false, options: [{ label: "Lucia's" }, { label: "Kin Thai" }] },
  { id: "q2", header: "Time", question: "When?", multiSelect: false, options: [{ label: "5:30" }, { label: "7:00" }] },
  { id: "q3", header: "Diet", question: "Anything else?", multiSelect: true, options: [{ label: "Vegetarian" }, { label: "Nut allergy" }, { label: "Gluten-free" }] },
];

describe("question dock", () => {
  test("a single-choice question keeps one option, and a multi-select question toggles", () => {
    let state = initialDock(QUESTIONS);
    expect(canAdvance(state, QUESTIONS)).toBe(false);
    state = toggleOption(state, QUESTIONS, 0);
    state = toggleOption(state, QUESTIONS, 1);
    expect(state.selected[0]).toEqual([1]);
    expect(canAdvance(state, QUESTIONS)).toBe(true);
    // An option that does not exist changes nothing.
    expect(toggleOption(state, QUESTIONS, 7)).toBe(state);

    state = goTo(state, 2, QUESTIONS.length);
    expect(state.seen).toEqual([true, false, false]);
    // A multi-select question can go on with nothing chosen, which skips it.
    expect(canAdvance(state, QUESTIONS)).toBe(true);
    state = toggleOption(state, QUESTIONS, 2);
    state = toggleOption(state, QUESTIONS, 0);
    state = toggleOption(state, QUESTIONS, 2);
    expect(state.selected[2]).toEqual([0]);
  });

  test("typed words replace the choices, and choosing again clears the words", () => {
    let state = toggleOption(initialDock(QUESTIONS), QUESTIONS, 0);
    const typed = advance(state, QUESTIONS.length, { typed: "  Somewhere quiet " });
    expect(typed.done).toBe(false);
    state = typed.state;
    expect(state.step).toBe(1);
    expect(state.typed[0]).toBe("Somewhere quiet");
    expect(state.selected[0]).toEqual([]);
    expect(isAnswered(state, 0)).toBe(true);

    state = goTo(state, 0, QUESTIONS.length);
    state = toggleOption(state, QUESTIONS, 1);
    expect(state.typed[0]).toBeNull();
    expect(state.selected[0]).toEqual([1]);
  });

  test("skipping clears the answer, and the last question finishes the dock", () => {
    let state = toggleOption(initialDock(QUESTIONS), QUESTIONS, 0);
    state = advance(state, QUESTIONS.length).state;
    state = toggleOption(state, QUESTIONS, 1);
    state = advance(state, QUESTIONS.length, { skip: true }).state;
    expect(state.selected[1]).toEqual([]);
    const last = advance(toggleOption(state, QUESTIONS, 1), QUESTIONS.length);
    expect(last.done).toBe(true);
    expect(last.state.seen).toEqual([true, true, true]);

    const answers = buildAnswers(QUESTIONS, last.state);
    expect(answers).toEqual({
      q1: { selected: [0], text: null },
      q2: { selected: [], text: null },
      q3: { selected: [1], text: null },
    });
    expect(answerText(QUESTIONS[0]!, answers.q1)).toBe("Lucia's");
    expect(answerText(QUESTIONS[1]!, answers.q2)).toBeNull();
    expect(answerText(QUESTIONS[2]!, { selected: [0, 2], text: null })).toBe("Vegetarian, Gluten-free");
    expect(answerText(QUESTIONS[2]!, { selected: [], text: "No onions" })).toBe("No onions");
  });
});

describe("splitAroundQuestions", () => {
  const step = (id: string, startedAt: number): Activity => ({ id, kind: "tool", title: id, status: "done", startedAt });

  test("places each set of answers after the steps that started before it was asked", () => {
    const steps = [step("search", 10), step("ask", 20), step("book", 40), step("ask again", 50), step("calendar", 70)];
    const first = { id: "r1", createdAt: 21 };
    const second = { id: "r2", createdAt: 51 };
    const segments = splitAroundQuestions(steps, [second, first]);
    expect(segments.map((segment) => (segment.kind === "steps" ? segment.activities.map((a) => a.id) : segment.request.id))).toEqual([
      ["search", "ask"],
      "r1",
      ["book", "ask again"],
      "r2",
      ["calendar"],
    ]);
  });

  test("keeps every step together when no question was answered, and answers last when nothing followed", () => {
    const steps = [step("search", 10), step("ask", 20)];
    expect(splitAroundQuestions(steps, [])).toEqual([{ kind: "steps", activities: steps }]);
    expect(splitAroundQuestions(steps, [{ createdAt: 25 }]).map((segment) => segment.kind)).toEqual(["steps", "answers"]);
    expect(splitAroundQuestions([], [{ createdAt: 5 }]).map((segment) => segment.kind)).toEqual(["answers"]);
  });
});

describe("splitAroundText", () => {
  test("puts answered requests before the text, and waiting or later ones after it", () => {
    const approved = { id: "approved", status: "approved", createdAt: 10 };
    const submitted = { id: "submitted", status: "submitted", createdAt: 20 };
    const waiting = { id: "waiting", status: "pending", createdAt: 30 };
    const late = { id: "late", status: "approved", createdAt: 50 };
    expect(splitAroundText([approved, submitted, waiting, late], 40)).toEqual({ before: [approved, submitted], after: [waiting, late] });
    // While the answer streams, its answered requests already come before the text.
    expect(splitAroundText([approved, waiting], undefined)).toEqual({ before: [approved], after: [waiting] });
  });
});
