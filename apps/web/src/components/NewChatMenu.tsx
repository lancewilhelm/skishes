import { useRef, useState } from "react";
import { useDismiss } from "../hooks.ts";
import { inPrivateSpace, openAgentPanel, useStore } from "../store.ts";
import { Icon } from "./Icon.tsx";

/** The + button, which creates a Skish or starts a group. With fewer than two Skishes, it only creates one. */
export function NewChatMenu({ className, iconSize }: { className: string; iconSize: number }) {
  // A private Skish joins no groups, so the private space only makes Skishes.
  const inside = useStore(inPrivateSpace);
  const closed = useStore((s) => !s.privateSpace?.open);
  const canGroup = useStore((s) => s.agents.filter((agent) => !agent.locked).length >= 2) && !inside;
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useDismiss(open, root, () => setOpen(false));

  if (inside && closed) return null;

  const choose = (mode: "create" | "group") => {
    setOpen(false);
    openAgentPanel({ mode });
  };
  const label = canGroup ? "New Skish or group" : inside ? "New private Skish" : "New Skish";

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
