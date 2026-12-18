import type { Activity, QuestionAnswer, QuestionItem } from "@skishes/protocol";

/**
 * Where the person is in a question request that is docked on the composer: the question that
 * they see, and their answers so far. Typed words replace the choices for that question.
 */
export interface DockState {
  step: number;
  selected: number[][];
  typed: (string | null)[];
  /** The questions that the person has moved past, which the progress bar marks. */
  seen: boolean[];
}

export function initialDock(questions: readonly QuestionItem[]): DockState {
  return {
    step: 0,
    selected: questions.map(() => []),
    typed: questions.map(() => null),
    seen: questions.map(() => false),
  };
}

export function isAnswered(state: DockState, index: number): boolean {
  return (state.typed[index] ?? null) !== null || (state.selected[index]?.length ?? 0) > 0;
}

/** Chooses an option on the current question. A single-choice question keeps only that one. */
export function toggleOption(state: DockState, questions: readonly QuestionItem[], option: number): DockState {
  const question = questions[state.step];
  if (!question || option < 0 || option >= question.options.length) return state;
  const current = state.selected[state.step] ?? [];
  const next = question.multiSelect
    ? current.includes(option)
      ? current.filter((value) => value !== option)
      : [...current, option].sort((a, b) => a - b)
    : [option];
  return {
    ...state,
    selected: state.selected.map((list, index) => (index === state.step ? next : list)),
    typed: state.typed.map((text, index) => (index === state.step ? null : text)),
  };
}

/** Moves to another question and marks the one that the person leaves as seen. */
export function goTo(state: DockState, step: number, count: number): DockState {
  const target = Math.max(0, Math.min(count - 1, step));
  if (target === state.step) return state;
  return { ...state, step: target, seen: state.seen.map((seen, index) => seen || index === state.step) };
}

/**
 * Finishes the current question, with the person's typed words when they gave any, or skips
 * it. Returns the new state and whether that was the last question, so it is time to send.
 */
export function advance(
  state: DockState,
  count: number,
  input: { typed?: string; skip?: boolean } = {},
): { state: DockState; done: boolean } {
  const text = input.typed?.trim() ?? "";
  const at = state.step;
  const answered: DockState = input.skip
    ? {
        ...state,
        selected: state.selected.map((list, index) => (index === at ? [] : list)),
        typed: state.typed.map((value, index) => (index === at ? null : value)),
      }
    : text
      ? {
          ...state,
          selected: state.selected.map((list, index) => (index === at ? [] : list)),
          typed: state.typed.map((value, index) => (index === at ? text : value)),
        }
      : state;
  const seen = { ...answered, seen: answered.seen.map((value, index) => value || index === at) };
  if (at >= count - 1) return { state: seen, done: true };
  return { state: { ...seen, step: at + 1 }, done: false };
}

/** Whether Next (or Send on the last question) can go ahead without typed words. */
export function canAdvance(state: DockState, questions: readonly QuestionItem[]): boolean {
  const question = questions[state.step];
  if (!question) return false;
  return question.multiSelect || isAnswered(state, state.step);
}

export function buildAnswers(questions: readonly QuestionItem[], state: DockState): Record<string, QuestionAnswer> {
  return Object.fromEntries(
    questions.map((question, index) => {
      const text = state.typed[index] ?? null;
      return [question.id, { selected: text ? [] : [...(state.selected[index] ?? [])], text }];
    }),
  );
}

/** One answer as a line of text, or null when the person skipped the question. */
export function answerText(question: QuestionItem, answer: QuestionAnswer | undefined): string | null {
  if (!answer) return null;
  if (answer.text) return answer.text;
  const labels = answer.selected.map((index) => question.options[index]?.label).filter(Boolean);
  return labels.length ? labels.join(", ") : null;
}

/** A piece of an answer in reading order: a run of steps, or the person's answers to questions. */
export type ReplySegment<R> = { kind: "steps"; activities: Activity[] } | { kind: "answers"; request: R };

/**
 * Splits an answer's steps around the questions that it asked, so each set of answers sits
 * after the steps that came before the question and before the steps that came after it.
 * Every provider reports its steps with start times, so the times place the answers.
 */
export function splitAroundQuestions<R extends { createdAt: number }>(
  activities: readonly Activity[],
  questions: readonly R[],
): ReplySegment<R>[] {
  const segments: ReplySegment<R>[] = [];
  let next = 0;
  for (const request of [...questions].sort((a, b) => a.createdAt - b.createdAt)) {
    let end = next;
    while (end < activities.length && activities[end]!.startedAt <= request.createdAt) end++;
    if (end > next) segments.push({ kind: "steps", activities: activities.slice(next, end) });
    segments.push({ kind: "answers", request });
    next = end;
  }
  if (next < activities.length) segments.push({ kind: "steps", activities: activities.slice(next) });
  return segments;
}

/**
 * Places an answer's approvals and secret requests around its text. Skishes moves text that the
 * agent wrote before a tool call into the steps, so the text that remains came after every
 * request that the turn waited for. A request that still waits stays below the text, where the
 * person looks for it, and so does one that arrived after the answer was complete.
 */
export function splitAroundText<R extends { status: string; createdAt: number }>(
  requests: readonly R[],
  completedAt: number | undefined,
): { before: R[]; after: R[] } {
  const isBefore = (request: R) => request.status !== "pending" && request.createdAt <= (completedAt ?? Infinity);
  return { before: requests.filter(isBefore), after: requests.filter((request) => !isBefore(request)) };
}
