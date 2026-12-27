import { CONTEXT_WINDOW_RANGE, isContextWindow, type AgentSummary } from "@skishes/protocol";
import { useEffect, useId, useState } from "react";
import { saveAgentContextWindow } from "../store.ts";

/** Reads a number of tokens, with or without separators. Empty means the default. */
export function readContextWindow(text: string): number | null {
  const digits = text.replace(/[\s,]/g, "");
  if (!digits) return null;
  if (!/^\d+$/.test(digits)) throw new Error("Enter the context window as a number of tokens, such as 32768.");
  return Number(digits);
}

function problemWith(text: string): string | null {
  try {
    const value = readContextWindow(text);
    if (value === null || isContextWindow(value)) return null;
    const { min, max } = CONTEXT_WINDOW_RANGE;
    return `Enter a number from ${min.toLocaleString("en-US")} to ${max.toLocaleString("en-US")}.`;
  } catch (error) {
    return (error as Error).message;
  }
}

/** An agent's own context window, for a model on an endpoint. It saves when the person leaves the field or presses Enter. */
export function ContextWindowField({ agent }: { agent: AgentSummary }) {
  const saved = agent.contextWindow?.toString() ?? "";
  const [text, setText] = useState(saved);
  const [error, setError] = useState<string | null>(null);
  const labelId = useId();
  const errorId = useId();
  useEffect(() => setText(saved), [saved]);

  const save = async () => {
    const problem = problemWith(text);
    setError(problem);
    if (problem) return;
    const value = readContextWindow(text);
    if (value !== agent.contextWindow) await saveAgentContextWindow(agent.id, value);
  };

  return (
    <div className="field">
      <span id={labelId}>Context window in tokens (optional)</span>
      <input
        inputMode="numeric"
        autoComplete="off"
        placeholder="Default"
        value={text}
        aria-labelledby={labelId}
        aria-invalid={error !== null}
        aria-describedby={error ? errorId : undefined}
        onChange={(event) => {
          setText(event.target.value);
          setError(null);
        }}
        onBlur={() => void save()}
        onKeyDown={(event) => {
          if (event.key === "Enter") void save();
        }}
      />
      {error && <span id={errorId} className="field-note error" role="alert">{error}</span>}
    </div>
  );
}
