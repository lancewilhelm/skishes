import { useEffect, useRef, useState } from "react";
import { confirmAction } from "../confirm.ts";
import { useDismiss } from "../hooks.ts";
import { startFresh, useStore } from "../store.ts";
import { Icon } from "./Icon.tsx";

/** The ⋯ button in a feed's header and its menu, which holds Start fresh. */
export function FeedActions({ threadId, name }: { threadId: string; name: string }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const root = useRef<HTMLSpanElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const running = useStore((s) => s.threads.find((t) => t.id === threadId)?.status === "running");
  // Nothing to summarize: an empty feed, or one whose newest message is already a summary.
  const nothingNew = useStore((s) => {
    const last = s.messages[threadId]?.at(-1);
    return !last || last.card?.kind === "summary";
  });

  useDismiss(open, root, () => setOpen(false));

  useEffect(() => {
    if (open) menu.current?.querySelector<HTMLButtonElement>("[role=menuitem]")?.focus();
  }, [open]);

  const fresh = async () => {
    setOpen(false);
    const ok = await confirmAction({
      title: "Start fresh?",
      body: `Staf summarizes your conversation with ${name}, and your next message starts a new session from the summary and the most recent messages. Every message stays in the feed.`,
      confirmLabel: "Start fresh",
    });
    if (!ok) return;
    setBusy(true);
    await startFresh(threadId);
    setBusy(false);
  };

  return (
    <span className="feed-actions" ref={root}>
      {busy && (
        <span className="feed-actions-status" role="status">
          Summarizing…
        </span>
      )}
      <button
        ref={button}
        type="button"
        className="icon-button"
        aria-label={`More actions for ${name}'s feed`}
        aria-haspopup="menu"
        aria-expanded={open}
        title="More actions"
        onClick={() => setOpen(!open)}
      >
        <Icon name="more" size={16} />
      </button>
      {open && (
        <div
          ref={menu}
          className="menu down thread-menu"
          role="menu"
          aria-label={`Actions for ${name}'s feed`}
          onKeyDown={(event) => {
            if (event.key === "Escape") button.current?.focus();
          }}
        >
          <button
            type="button"
            role="menuitem"
            className="menu-item"
            disabled={busy || running || nothingNew}
            title={running ? "Wait for the answer to finish." : nothingNew ? "Nothing new since the feed last started fresh." : undefined}
            onClick={() => void fresh()}
          >
            <Icon name="compose" size={15} />
            <span className="menu-label">Start fresh</span>
          </button>
        </div>
      )}
    </span>
  );
}
