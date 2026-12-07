import { QUICK_REACTIONS, type Message } from "@staf/protocol";
import { useEffect, useId, useRef, useState } from "react";
import { useDismiss } from "../hooks.ts";
import { reactToMessage } from "../store.ts";
import { Icon } from "./Icon.tsx";

export function MessageActions({
  message,
}: {
  message: Pick<Message, "id" | "threadId" | "role" | "status" | "text" | "reaction">;
}) {
  const assistant = message.role === "assistant";
  const canReact = assistant && message.status === "complete";
  const canCopy =
    (message.role === "user" || (assistant && message.status !== "streaming")) &&
    message.text.trim().length > 0;
  const [picking, setPicking] = useState(false);
  const [copyStatus, setCopyStatus] = useState<"idle" | "copying" | "copied" | "failed">("idle");
  const pickerId = useId();
  const reactionControl = useRef<HTMLDivElement>(null);
  const reactionButton = useRef<HTMLButtonElement>(null);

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

  async function copy() {
    if (copyStatus === "copying") return;
    setCopyStatus("copying");
    try {
      const copied = await copyText(message.text);
      setCopyStatus(copied ? "copied" : "failed");
    } catch {
      setCopyStatus("failed");
    }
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
            {message.reaction && <span className="message-reaction" aria-hidden="true">{message.reaction}</span>}
          </button>
          {picking && (
            <div className="reaction-picker" id={pickerId} role="group" aria-label="Quick reactions">
              {QUICK_REACTIONS.map((emoji) => (
                <button
                  key={emoji}
                  type="button"
                  aria-label={`React ${emoji}`}
                  aria-pressed={emoji === message.reaction}
                  onClick={() => {
                    closePicker();
                    void reactToMessage(message.threadId, message.id, emoji === message.reaction ? null : emoji);
                  }}
                >
                  {emoji}
                </button>
              ))}
            </div>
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
