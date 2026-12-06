import { MAX_THREAD_TITLE_LENGTH, type ThreadSummary } from "@staf/protocol";
import { useEffect, useRef, useState } from "react";
import { confirmAction } from "../confirm.ts";
import { useDismiss } from "../hooks.ts";
import { deleteThread, renameThread, settleThread } from "../store.ts";
import { Icon } from "./Icon.tsx";

/**
 * The ⋯ button on a thread row and its menu: Rename, Settle or Move back to open, and
 * Delete. The row owns `open`, so that a long press on the row can open the menu too.
 */
export function ThreadActions({
  thread,
  open,
  onOpenChange,
}: {
  thread: ThreadSummary;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [renaming, setRenaming] = useState(false);
  const root = useRef<HTMLSpanElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const settled = thread.settledAt !== null;

  useDismiss(open, root, () => onOpenChange(false));

  useEffect(() => {
    if (open) menu.current?.querySelector<HTMLButtonElement>("[role=menuitem]")?.focus();
  }, [open]);

  const choose = (action: () => void) => {
    onOpenChange(false);
    action();
  };

  const remove = async () => {
    const ok = await confirmAction({
      title: `Delete "${thread.title}"?`,
      body: "Staf deletes the conversation and its attachments.",
      confirmLabel: "Delete",
      danger: true,
    });
    if (ok) void deleteThread(thread.id);
  };

  return (
    <>
      <span className="thread-actions" ref={root}>
        <button
          ref={button}
          type="button"
          className="thread-action"
          aria-label={`More actions for "${thread.title}"`}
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
            aria-label={`Actions for "${thread.title}"`}
            onKeyDown={(event) => {
              if (event.key === "Escape") button.current?.focus();
              if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
              event.preventDefault();
              const items = [...(menu.current?.querySelectorAll<HTMLButtonElement>("[role=menuitem]") ?? [])];
              const index = items.indexOf(document.activeElement as HTMLButtonElement);
              const step = event.key === "ArrowDown" ? 1 : -1;
              items[(index + step + items.length) % items.length]?.focus();
            }}
          >
            <button type="button" role="menuitem" className="menu-item" onClick={() => choose(() => setRenaming(true))}>
              <Icon name="edit" size={15} />
              <span className="menu-label">Rename</span>
            </button>
            <button
              type="button"
              role="menuitem"
              className="menu-item"
              onClick={() => choose(() => void settleThread(thread.id, !settled))}
            >
              <Icon name={settled ? "inbox" : "check"} size={15} />
              <span className="menu-label">{settled ? "Move back to open" : "Settle"}</span>
            </button>
            <button type="button" role="menuitem" className="menu-item danger" onClick={() => choose(() => void remove())}>
              <Icon name="trash" size={15} />
              <span className="menu-label">Delete</span>
            </button>
          </div>
        )}
      </span>
      {renaming && <RenameThreadDialog thread={thread} onClose={() => setRenaming(false)} />}
    </>
  );
}

function RenameThreadDialog({ thread, onClose }: { thread: ThreadSummary; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const [title, setTitle] = useState(thread.title);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();

  useEffect(() => {
    dialog.current?.showModal();
    field.current?.select();
  }, []);

  return (
    <dialog
      ref={dialog}
      className="confirm-dialog"
      aria-labelledby="rename-thread-title"
      onClose={onClose}
      onCancel={(event) => { if (saving) event.preventDefault(); }}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <form className="confirm-content rename-thread-form" onSubmit={async (event) => {
        event.preventDefault();
        if (saving || !title.trim()) return;
        setSaving(true);
        setError(undefined);
        try {
          await renameThread(thread.id, title);
          dialog.current?.close();
        } catch (failure) {
          setError(failure instanceof Error ? failure.message : "Staf could not rename the thread.");
          setSaving(false);
        }
      }}>
        <h2 id="rename-thread-title">Rename thread</h2>
        <label className="field">
          <span>Thread title</span>
          <input
            ref={field}
            value={title}
            maxLength={MAX_THREAD_TITLE_LENGTH}
            onChange={(event) => setTitle(event.target.value)}
            disabled={saving}
            required
          />
        </label>
        {error && <p className="field-note error" role="alert">{error}</p>}
        <div className="confirm-actions">
          <button type="button" className="button" onClick={() => dialog.current?.close()} disabled={saving}>Cancel</button>
          <button type="submit" className="button primary" disabled={saving || !title.trim()}>Save</button>
        </div>
      </form>
    </dialog>
  );
}
