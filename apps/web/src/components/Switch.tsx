import type { ReactNode } from "react";

/** A labeled on and off switch, with its explanation beside it. */
export function Switch(props: {
  label: string;
  on: boolean;
  disabled?: boolean;
  onChange: (on: boolean) => void;
  children: ReactNode;
}) {
  return (
    <div className="connection-switch">
      <div className="connection-switch-text">{props.children}</div>
      <button
        type="button"
        role="switch"
        aria-checked={props.on}
        aria-label={props.label}
        className="task-switch"
        disabled={props.disabled}
        onClick={() => props.onChange(!props.on)}
      >
        <span className={`toggle${props.on ? " on" : ""}`} aria-hidden="true" />
      </button>
    </div>
  );
}
