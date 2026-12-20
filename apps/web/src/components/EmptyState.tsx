import type { ReactNode } from "react";
import { Icon, type IconName } from "./Icon.tsx";

/** The one button that a page-size empty state may offer, such as "Create a scheduled task". */
export interface EmptyAction {
  label: string;
  onClick: () => void;
}

/**
 * What an empty message shows. The page size is the only content of a page or tab, so it can
 * carry an icon, a title, and a button. The inline size sits in a card, list, popup, or pane
 * next to other content, so it is only the sentence.
 */
export type EmptyStateProps =
  | { size: "page"; icon?: IconName; title?: string; action?: EmptyAction; children: ReactNode }
  | { size: "inline"; children: ReactNode };

export function EmptyState(props: EmptyStateProps) {
  if (props.size === "inline") return <p className="empty-note">{props.children}</p>;
  const { icon, title, action, children } = props;
  return (
    <div className="empty-page">
      {icon && (
        <span className="empty-page-icon" aria-hidden="true">
          <Icon name={icon} size={22} />
        </span>
      )}
      {title && <h2 className="empty-page-title">{title}</h2>}
      <p className="empty-page-text">{children}</p>
      {action && (
        <button type="button" className="button" onClick={action.onClick}>
          {action.label}
        </button>
      )}
    </div>
  );
}

/** A loading message in the inline size, with a spinner before the text. */
export function Loading({ children = "Loading…" }: { children?: ReactNode }) {
  return (
    <p className="empty-note empty-loading" role="status">
      <Icon name="spinner" size={14} />
      <span>{children}</span>
    </p>
  );
}
