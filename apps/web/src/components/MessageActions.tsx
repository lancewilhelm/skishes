import { QUICK_REACTIONS, type Message } from "@skishes/protocol";
import { useEffect, useId, useRef, useState } from "react";
import { useDismiss } from "../hooks.ts";
import { selectMessageText } from "../select-text.ts";
import { reactToMessage } from "../store.ts";
import { Icon } from "./Icon.tsx";

/** The reaction on a message, which reads "You reacted" when `mine` is set. */
export function ReactionBadge({ reaction, mine = false }: { reaction: string | null | undefined; mine?: boolean }) {
  if (!reaction) return null;
  return (
    <span className="reaction-badge" role="img" aria-label={`${mine ? "You reacted" : "Reacted"} ${reaction}`}>
      {reaction}
    </span>
  );
}

/**
 * A message's reaction and copy actions. With a mouse or keyboard they sit in a footer that
 * hover reveals. On a touch screen, a long press on the message sets `menuOpen`, and they open
 * in a sheet at the bottom of the screen instead.
 */
export function MessageActions({
  message,
  menuOpen,
  onMenuClose,
}: {
  message: Pick<Message, "id" | "threadId" | "role" | "status" | "text" | "reaction" | "card">;
  menuOpen: boolean;
  onMenuClose: () => void;
}) {
  const assistant = message.role === "assistant";
  const report = message.role === "card" && message.card?.kind === "report";
  const canReact = (assistant && message.status === "complete") || report;
  const canCopy =
    (message.role === "user" || report || (assistant && message.status !== "streaming")) &&
    message.text.trim().length > 0;
  const [picking, setPicking] = useState(false);
  const [copyStatus, setCopyStatus] = useState<"idle" | "copying" | "copied" | "failed">("idle");
  const pickerId = useId();
  const reactionControl = useRef<HTMLDivElement>(null);
  const reactionButton = useRef<HTMLButtonElement>(null);
  const sheet = useRef<HTMLDialogElement>(null);

  useDismiss(picking, reactionControl, () => setPicking(false));
  useEffect(() => {
    if (!picking) return;
    const row = reactionControl.current?.closest(".message");
    if (!row) return;
    const closeOnLeave = () => {
      if (!reactionControl.current?.querySelector(":focus-visible")) setPicking(false);
    };
    row.addEventListener("mouseleave", closeOnLeave);
    return () => row.removeEventListener("mouseleave", closeOnLeave);
  }, [picking]);
  useEffect(() => {
    const element = sheet.current;
    if (menuOpen && element && !element.open) element.showModal();
  }, [menuOpen]);
  useEffect(() => {
    if (copyStatus !== "copied") return;
    const timer = window.setTimeout(() => setCopyStatus("idle"), 2500);
    return () => window.clearTimeout(timer);
  }, [copyStatus]);

  if (!canReact && !canCopy) return null;

  const reactionLabel = message.reaction ? `Change reaction (${message.reaction})` : "Add reaction";
  const copyFeedback = copyStatus === "copied" ? "Copied" : copyStatus === "failed" ? "Couldn’t copy" : "";

  function closePicker() {
    setPicking(false);
    reactionButton.current?.focus({ preventScroll: true });
  }

  function react(emoji: string) {
    void reactToMessage(message.threadId, message.id, emoji === message.reaction ? null : emoji);
  }

  async function copy(): Promise<boolean> {
    if (copyStatus === "copying") return false;
    setCopyStatus("copying");
    try {
      const copied = await copyText(message.text);
      setCopyStatus(copied ? "copied" : "failed");
      return copied;
    } catch {
      setCopyStatus("failed");
      return false;
    }
  }

  if (menuOpen) {
    return (
      <dialog
        ref={sheet}
        className="message-sheet"
        aria-label="Message actions"
        onCancel={(event) => {
          event.preventDefault();
          onMenuClose();
        }}
        onKeyDown={(event) => event.stopPropagation()}
        onClick={(event) => {
          if (event.target === event.currentTarget) onMenuClose();
        }}
      >
        {canReact && (
          <QuickReactions
            current={message.reaction}
            onPick={(emoji) => {
              onMenuClose();
              react(emoji);
            }}
          />
        )}
        {canCopy && (
          <div className="message-sheet-items">
            <button
              type="button"
              className="menu-item"
              onClick={() => {
                void copy().then((copied) => copied && onMenuClose());
              }}
            >
              <Icon name="copy" size={18} />
              <span className="menu-label">{copyStatus === "failed" ? "Couldn’t copy" : "Copy"}</span>
            </button>
            <button
              type="button"
              className="menu-item"
              onClick={() => {
                const row = sheet.current?.closest(".message");
                onMenuClose();
                // Selects once the sheet has closed, so that the selection shows above the page.
                if (row) requestAnimationFrame(() => selectMessageText(row));
              }}
            >
              <Icon name="text-cursor" size={18} />
              <span className="menu-label">Select text</span>
            </button>
          </div>
        )}
      </dialog>
    );
  }

  return (
    <div className="message-actions">
      {canReact && (
        <div
          ref={reactionControl}
          onBlur={(event) => {
            if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setPicking(false);
          }}
          onKeyDown={(event) => {
            if (event.key !== "Escape" || !picking) return;
            event.preventDefault();
            event.stopPropagation();
            closePicker();
          }}
        >
          <button
            ref={reactionButton}
            type="button"
            className="message-action"
            aria-label={reactionLabel}
            aria-expanded={picking}
            aria-controls={picking ? pickerId : undefined}
            title={reactionLabel}
            onClick={(event) => {
              event.currentTarget.focus({ preventScroll: true });
              setPicking(!picking);
            }}
          >
            <Icon name="reaction" size={16} />
          </button>
          {picking && (
            <QuickReactions
              id={pickerId}
              current={message.reaction}
              onPick={(emoji) => {
                closePicker();
                react(emoji);
              }}
            />
          )}
        </div>
      )}
      {canCopy && (
        <div className="message-copy">
          <button
            type="button"
            className="message-action"
            aria-label="Copy message"
            aria-disabled={copyStatus === "copying"}
            title="Copy message"
            onClick={() => void copy()}
          >
            <Icon name={copyStatus === "copied" ? "check" : "copy"} size={16} />
          </button>
          <span className={`message-copy-status ${copyStatus}`} role="status">{copyFeedback}</span>
        </div>
      )}
    </div>
  );
}

function QuickReactions({
  id,
  current,
  onPick,
}: {
  id?: string;
  current: string | undefined;
  onPick: (emoji: string) => void;
}) {
  return (
    <div className="reaction-picker" id={id} role="group" aria-label="Quick reactions">
      {QUICK_REACTIONS.map((emoji) => (
        <button
          key={emoji}
          type="button"
          aria-label={`React ${emoji}`}
          aria-pressed={emoji === current}
          onClick={() => onPick(emoji)}
        >
          {emoji}
        </button>
      ))}
    </div>
  );
}

async function copyText(text: string): Promise<boolean> {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return true;
  }

  // On HTTP, supply the text to the copy event without moving focus or selecting the message.
  let copied = false;
  const onCopy = (event: ClipboardEvent) => {
    if (!event.clipboardData) return;
    event.clipboardData.setData("text/plain", text);
    event.preventDefault();
    copied = true;
  };
  document.addEventListener("copy", onCopy, { once: true, capture: true });
  try {
    return document.execCommand("copy") && copied;
  } finally {
    document.removeEventListener("copy", onCopy, true);
  }
}
