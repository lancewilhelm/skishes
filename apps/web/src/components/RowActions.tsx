import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { useDismiss } from "../hooks.ts";
import { Icon } from "./Icon.tsx";
import { errorMessage } from "../errors.ts";

export function RowActionsMenu({
  name,
  open,
  onOpenChange,
  children,
}: {
  name: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
}) {
  const root = useRef<HTMLSpanElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  useDismiss(open, root, () => onOpenChange(false));

  useEffect(() => {
    if (open) menu.current?.querySelector<HTMLButtonElement>("[role=menuitem]")?.focus();
  }, [open]);

  return (
    <span className="thread-actions" ref={root}>
      <button
        ref={button}
        type="button"
        className="thread-action"
        aria-label={`More actions for "${name}"`}
        aria-haspopup="menu"
        aria-expanded={open}
        title="More actions"
        onClick={() => onOpenChange(!open)}
      >
        <Icon name="more" size={16} />
      </button>
      {open && (
        <div
          ref={menu}
          className="menu down thread-menu"
          role="menu"
          aria-label={`Actions for "${name}"`}
          onClick={(event) => {
            if (event.target instanceof Element && event.target.closest("[role=menuitem]")) {
              button.current?.focus();
              onOpenChange(false);
            }
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape") button.current?.focus();
            if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
            event.preventDefault();
            const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("[role=menuitem]")];
            const index = items.findIndex((item) => item === document.activeElement);
            const step = event.key === "ArrowDown" ? 1 : -1;
            items[(index + step + items.length) % items.length]?.focus();
          }}
        >
          {children}
        </div>
      )}
    </span>
  );
}

export function RenameDialog({
  kind,
  name,
  maxLength,
  onRename,
  onClose,
}: {
  kind: "page" | "thread" | "group";
  name: string;
  maxLength: number;
  onRename: (name: string) => Promise<void>;
  onClose: () => void;
}) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState(name);
  const [submission, setSubmission] = useState<
    { kind: "idle" } | { kind: "saving" } | { kind: "error"; message: string }
  >({ kind: "idle" });
  const saving = submission.kind === "saving";

  useEffect(() => {
    dialog.current?.showModal();
    field.current?.select();
  }, []);

  return (
    <dialog
      ref={dialog}
      className="confirm-dialog"
      aria-labelledby={id}
      onClose={onClose}
      onCancel={(event) => { if (saving) event.preventDefault(); }}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <form className="confirm-content rename-form" onSubmit={async (event) => {
        event.preventDefault();
        if (saving || !value.trim()) return;
        setSubmission({ kind: "saving" });
        try {
          await onRename(value);
          dialog.current?.close();
        } catch (error) {
          setSubmission({
            kind: "error",
            message: errorMessage(error, `Skishes could not rename the ${kind}.`),
          });
        }
      }}>
        <h2 id={id}>Rename {kind}</h2>
        <label className="field">
          <span>{{ page: "Page name", thread: "Thread title", group: "Group name" }[kind]}</span>
          <input
            ref={field}
            value={value}
            maxLength={maxLength}
            onChange={(event) => setValue(event.target.value)}
            disabled={saving}
            required
          />
        </label>
        {submission.kind === "error" && <p className="field-note error" role="alert">{submission.message}</p>}
        <div className="confirm-actions">
          <button type="button" className="button" onClick={() => dialog.current?.close()} disabled={saving}>Cancel</button>
          <button type="submit" className="button primary" disabled={saving || !value.trim()}>Save</button>
        </div>
      </form>
    </dialog>
  );
}
