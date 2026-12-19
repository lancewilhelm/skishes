import { MAX_THREAD_TITLE_LENGTH, type ThreadSummary } from "@skishes/protocol";
import { useState } from "react";
import { confirmAction } from "../confirm.ts";
import { canPinThread } from "../sidebar.ts";
import { deleteThread, pinThread, renameThread, settleThread } from "../store.ts";
import { Icon } from "./Icon.tsx";
import { RenameDialog, RowActionsMenu } from "./RowActions.tsx";
import { useThreadTitle } from "./ThreadMark.tsx";

/** Deletes a thread after the person confirms it. */
async function confirmDeleteThread(threadId: string, name: string): Promise<void> {
  const ok = await confirmAction({
    title: `Delete "${name}"?`,
    body: "Skishes deletes the conversation and its attachments.",
    confirmLabel: "Delete",
    danger: true,
  });
  if (ok) void deleteThread(threadId);
}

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
  const pinned = thread.pinnedAt !== undefined;
  const title = useThreadTitle(thread) ?? thread.title;
  // A conversation between two agents always takes their names.
  const canRename = !thread.memberIds || thread.source === "group";

  return (
    <>
      <RowActionsMenu name={title} open={open} onOpenChange={onOpenChange}>
        {canPinThread(thread) && (
          <button type="button" role="menuitem" className="menu-item" onClick={() => void pinThread(thread.id, !pinned)}>
            <Icon name={pinned ? "pin-off" : "pin"} size={15} />
            <span className="menu-label">{pinned ? "Unpin thread" : "Pin thread"}</span>
          </button>
        )}
        {canRename && (
          <button type="button" role="menuitem" className="menu-item" onClick={() => setRenaming(true)}>
            <Icon name="edit" size={15} />
            <span className="menu-label">Rename</span>
          </button>
        )}
        <button
          type="button"
          role="menuitem"
          className="menu-item"
          onClick={() => void settleThread(thread.id, !settled)}
        >
          <Icon name={settled ? "inbox" : "check"} size={15} />
          <span className="menu-label">{settled ? "Move back to open" : "Settle"}</span>
        </button>
        <button type="button" role="menuitem" className="menu-item danger" onClick={() => void confirmDeleteThread(thread.id, title)}>
          <Icon name="trash" size={15} />
          <span className="menu-label">Delete</span>
        </button>
      </RowActionsMenu>
      {renaming && (
        <RenameDialog
          kind={thread.source === "group" ? "group" : "thread"}
          name={thread.title}
          maxLength={MAX_THREAD_TITLE_LENGTH}
          onRename={(title) => renameThread(thread.id, title)}
          onClose={() => setRenaming(false)}
        />
      )}
    </>
  );
}
