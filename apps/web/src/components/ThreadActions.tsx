import { MAX_THREAD_TITLE_LENGTH, type ThreadSummary } from "@skishes/protocol";
import { useState } from "react";
import { confirmAction } from "../confirm.ts";
import { deleteThread, renameThread, settleThread } from "../store.ts";
import { Icon } from "./Icon.tsx";
import { RenameDialog, RowActionsMenu } from "./RowActions.tsx";

/** The row owns `open` so that a long press can open the menu. */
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
  const settled = thread.settledAt !== null;

  const remove = async () => {
    const ok = await confirmAction({
      title: `Delete "${thread.title}"?`,
      body: "Skishes deletes the conversation and its attachments.",
      confirmLabel: "Delete",
      danger: true,
    });
    if (ok) void deleteThread(thread.id);
  };

  return (
    <>
      <RowActionsMenu name={thread.title} open={open} onOpenChange={onOpenChange}>
        <button type="button" role="menuitem" className="menu-item" onClick={() => setRenaming(true)}>
          <Icon name="edit" size={15} />
          <span className="menu-label">Rename</span>
        </button>
        <button
          type="button"
          role="menuitem"
          className="menu-item"
          onClick={() => void settleThread(thread.id, !settled)}
        >
          <Icon name={settled ? "inbox" : "check"} size={15} />
          <span className="menu-label">{settled ? "Move back to open" : "Settle"}</span>
        </button>
        <button type="button" role="menuitem" className="menu-item danger" onClick={() => void remove()}>
          <Icon name="trash" size={15} />
          <span className="menu-label">Delete</span>
        </button>
      </RowActionsMenu>
      {renaming && (
        <RenameDialog
          kind="thread"
          name={thread.title}
          maxLength={MAX_THREAD_TITLE_LENGTH}
          onRename={(title) => renameThread(thread.id, title)}
          onClose={() => setRenaming(false)}
        />
      )}
    </>
  );
}
