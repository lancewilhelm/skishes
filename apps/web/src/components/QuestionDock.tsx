import type { QuestionPendingRequest } from "@skishes/protocol";
import type { MouseEvent } from "react";
import { canAdvance, type DockState, isAnswered } from "../question-dock.ts";
import { Icon } from "./Icon.tsx";

interface Props {
  request: QuestionPendingRequest;
  state: DockState;
  /** True while the person has words in the message box, which will answer this question. */
  typing: boolean;
  minimized: boolean;
  sending: boolean;
  phone: boolean;
  onPick: (option: number) => void;
  onGo: (step: number) => void;
  onSkip: () => void;
  onNext: () => void;
  onMinimize: (minimized: boolean) => void;
}

/** Buttons in the dock keep the focus in the message box, so the keys and typing still answer. */
const keepFocus = (event: MouseEvent) => event.preventDefault();

/**
 * The questions that an agent asked, docked on top of the message box. The person answers one
 * question at a time by choosing options, typing their own words, or skipping it.
 */
export function QuestionDock({ request, state, typing, minimized, sending, phone, onPick, onGo, onSkip, onNext, onMinimize }: Props) {
  const questions = request.questions;
  const question = questions[state.step];
  if (!question) return null;
  const count = questions.length;
  const last = state.step === count - 1;
  const left = questions.filter((_, index) => !isAnswered(state, index) && !state.seen[index]).length;

  if (minimized) {
    return (
      <button type="button" className="question-dock-mini" onMouseDown={keepFocus} onClick={() => onMinimize(false)}>
        <span className="question-dock-dot" aria-hidden="true" />
        <span className="question-dock-mini-text">
          {count === 1 ? question.question : `${left || "No"} question${left === 1 ? "" : "s"} left`}
        </span>
        <span className="question-dock-show">
          Show
          <Icon name="down" size={14} />
        </span>
      </button>
    );
  }

  const typedAnswer = !typing ? (state.typed[state.step] ?? null) : null;
  const ready = typing || canAdvance(state, questions);

  return (
    <div className="question-dock" role="group" aria-label="Questions from the Skish">
      <div className="question-dock-head">
        <div className="question-dock-progress">
          <span className="question-dock-label">
            {count > 1 && (
              <>
                Question <b>{state.step + 1}</b> of {count} ·{" "}
              </>
            )}
            {question.header}
          </span>
          {count > 1 && (
            <div className="question-dock-bars">
              {questions.map((item, index) => (
                <button
                  key={item.id}
                  type="button"
                  className={`question-dock-bar${index === state.step ? " current" : state.seen[index] && isAnswered(state, index) ? " done" : ""}`}
                  aria-label={`Question ${index + 1}: ${item.header}`}
                  aria-current={index === state.step ? "step" : undefined}
                  onMouseDown={keepFocus}
                  onClick={() => onGo(index)}
                />
              ))}
            </div>
          )}
        </div>
        <button
          type="button"
          className="question-dock-hide"
          aria-label="Hide the questions"
          title="Hide the questions"
          onMouseDown={keepFocus}
          onClick={() => onMinimize(true)}
        >
          <Icon name="down" size={16} />
        </button>
      </div>

      <p className="question-dock-question">
        {question.question}
        {question.multiSelect && <span className="question-dock-any"> · choose any</span>}
      </p>

      {question.options.length > 0 && (
      <div className={`question-dock-options${question.multiSelect ? " multi" : ""}`} role={question.multiSelect ? "group" : "radiogroup"}>
        {question.options.map((option, index) => {
          const chosen = !typing && typedAnswer === null && (state.selected[state.step] ?? []).includes(index);
          return (
            <button
              key={option.label}
              type="button"
              role={question.multiSelect ? "checkbox" : "radio"}
              aria-checked={chosen}
              className={`question-dock-option${chosen ? " chosen" : ""}`}
              onMouseDown={keepFocus}
              onClick={() => onPick(index)}
            >
              <span className="question-dock-key" aria-hidden="true">{index + 1}</span>
              <span className="question-dock-option-text">
                <span className="question-dock-option-label">{option.label}</span>
                {option.description && <span className="question-dock-option-description">{option.description}</span>}
              </span>
            </button>
          );
        })}
      </div>
      )}

      {typedAnswer !== null && (
        <p className="question-dock-typed">
          <span>Your answer · </span>
          {typedAnswer}
        </p>
      )}

      <div className="question-dock-foot">
        {!phone && (
          <span className="question-dock-hint">
            {question.options.length > 0 ? (
              <>
                <kbd>1</kbd>–<kbd>{question.options.length}</kbd> to {question.multiSelect ? "toggle" : "choose"} · type your own answer
              </>
            ) : "Type your answer in the message box"}
          </span>
        )}
        {state.step > 0 && (
          <button type="button" className="button proposal-btn" onMouseDown={keepFocus} onClick={() => onGo(state.step - 1)} disabled={sending}>
            Back
          </button>
        )}
        <button type="button" className="button proposal-btn ghost" onMouseDown={keepFocus} onClick={onSkip} disabled={sending}>
          Skip
        </button>
        <button type="button" className="button primary proposal-btn" onMouseDown={keepFocus} onClick={onNext} disabled={!ready || sending}>
          {last ? (sending ? "Sending…" : count === 1 ? "Send answer" : "Send answers") : "Next"}
        </button>
      </div>
    </div>
  );
}
