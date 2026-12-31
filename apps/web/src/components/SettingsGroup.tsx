import type { ReactNode } from "react";
import { Icon } from "./Icon.tsx";

/** A row in a settings card that stays collapsed until the person opens it. */
export function SettingsGroup({ name, note, value, children }: {
  name: string;
  /** A line under the name. */
  note?: string | null;
  /** What is chosen inside, so that the person can read it without opening the group. */
  value?: string | null;
  children: ReactNode;
}) {
  return (
    <details className="settings-group">
      <summary>
        <span className="settings-group-name">
          {name}
          {note && <span className="settings-group-note">{note}</span>}
        </span>
        <span className="settings-group-value">{value}</span>
        <Icon name="chevron" size={16} />
      </summary>
      <div className="settings-group-body">{children}</div>
    </details>
  );
}
