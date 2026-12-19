import { useRef, useState } from "react";
import { useDismiss } from "../hooks.ts";
import { openAgentPanel, useStore } from "../store.ts";
import { Icon } from "./Icon.tsx";

/** The + button, which creates a Skish or starts a group. With fewer than two Skishes, it only creates one. */
export function NewChatMenu({ className, iconSize }: { className: string; iconSize: number }) {
  const canGroup = useStore((s) => s.agents.length >= 2);
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useDismiss(open, root, () => setOpen(false));

  const choose = (mode: "create" | "group") => {
    setOpen(false);
    openAgentPanel({ mode });
  };
  const label = canGroup ? "New Skish or group" : "New Skish";

  return (
    <div
      className="new-chat"
      ref={root}
      onKeyDown={(event) => {
        if (event.key === "Escape") button.current?.focus();
      }}
    >
      <button
        type="button"
        ref={button}
        className={className}
        aria-label={label}
        title={label}
        {...(canGroup ? { "aria-haspopup": "menu" as const, "aria-expanded": open } : {})}
        onClick={() => (canGroup ? setOpen((value) => !value) : choose("create"))}
      >
        <Icon name="plus" size={iconSize} />
      </button>
      {open && (
        <div className="menu down new-chat-menu" role="menu" aria-label={label}>
          <button type="button" role="menuitem" className="menu-item" autoFocus onClick={() => choose("create")}>
            <Icon name="user" size={15} />
            <span className="menu-label">New Skish</span>
          </button>
          <button type="button" role="menuitem" className="menu-item" onClick={() => choose("group")}>
            <Icon name="users" size={15} />
            <span className="menu-label">New group</span>
          </button>
        </div>
      )}
    </div>
  );
}
