import { customEmojiName, type Message } from "@skishes/protocol";
import { type ReactNode, type RefObject, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { useDismiss } from "../hooks.ts";
import { quickReactions, reactionChips, recentReactions, rememberReaction } from "../reactions.ts";
import { selectMessageText } from "../select-text.ts";
import { reactToMessage, useStore } from "../store.ts";
import { Deferred, lazyView } from "./Deferred.tsx";
import { EmojiGlyph } from "./EmojiGlyph.tsx";
import { Icon } from "./Icon.tsx";

/** The whole emoji list is large, so it loads when someone first asks for it. */
const EmojiPicker = lazyView(() => import("./EmojiPicker.tsx").then((module) => module.EmojiPicker));

type ReactableMessage = Pick<Message, "id" | "threadId" | "role" | "status" | "text" | "reactions" | "card">;

/** The reactions on a message, as chips. Choosing one of the person's own removes it. */
function Reactions({ message }: { message: ReactableMessage }) {
  const agents = useStore((s) => s.agents);
  const custom = useStore((s) => s.emoji);
  const chips = reactionChips(message.reactions);
  if (!chips.length) return null;
  return (
    <div className="reactions">
      {chips.map(({ emoji, mine, agentIds }) => {
        const names = agentIds.map((id) => agents.find((agent) => agent.id === id)?.name ?? "A Skish");
        const people = mine ? ["You", ...names] : names;
        const name = customEmojiName(emoji);
        const meaning = name && custom.find((item) => item.name === name)?.description;
        const title = `${people.join(", ")} reacted ${emoji}${meaning ? ` — ${meaning}` : ""}`;
        const content = (
          <>
            <EmojiGlyph emoji={emoji} />
            {people.length > 1 && <span className="reaction-count">{people.length}</span>}
          </>
        );
        return mine ? (
          <button
            key={emoji}
            type="button"
            className="reaction mine"
            aria-label={`Remove your reaction ${emoji}`}
            title={title}
            onClick={() => void reactToMessage(message.threadId, message.id, emoji, false)}
          >
            {content}
          </button>
        ) : (
          <span key={emoji} className="reaction" role="img" aria-label={title} title={title}>
            {content}
          </span>
        );
      })}
    </div>
  );
}

/**
 * The line under a message: its reactions, then the buttons to react and to copy. With a mouse or
 * keyboard, hover reveals the buttons. On a touch screen, a long press on the message sets
 * `menuOpen`, and they open in a sheet at the bottom of the screen instead.
 */
export function MessageActions(props: { message: ReactableMessage; menuOpen: boolean; onMenuClose: () => void }) {
  return (
    <div className="message-foot">
      <Reactions message={props.message} />
      <ActionButtons {...props} />
    </div>
  );
}

function ActionButtons({
  message,
  menuOpen,
  onMenuClose,
}: {
  message: ReactableMessage;
  menuOpen: boolean;
  onMenuClose: () => void;
}) {
  const assistant = message.role === "assistant";
  const report = message.role === "card" && message.card?.kind === "report";
  const canReact = (assistant && message.status === "complete") || report;
  const canCopy =
    (message.role === "user" || report || (assistant && message.status !== "streaming")) &&
    message.text.trim().length > 0;
  const [picking, setPicking] = useState<"quick" | "all" | null>(null);
  const [copyStatus, setCopyStatus] = useState<"idle" | "copying" | "copied" | "failed">("idle");
  const pickerId = useId();
  const reactionControl = useRef<HTMLDivElement>(null);
  const reactionButton = useRef<HTMLButtonElement>(null);
  const sheet = useRef<HTMLDialogElement>(null);
  const custom = useStore((s) => s.emoji);

  useDismiss(picking !== null && !menuOpen, reactionControl, () => setPicking(null));
  useEffect(() => {
    // The full picker stays until a choice or a press outside, because it takes longer to use.
    if (picking !== "quick") return;
    const row = reactionControl.current?.closest(".message");
    if (!row) return;
    const closeOnLeave = () => {
      if (!reactionControl.current?.querySelector(":focus-visible")) setPicking(null);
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

  const own = (message.reactions ?? []).filter((reaction) => !reaction.agentId).map((reaction) => reaction.emoji);
  const copyFeedback = copyStatus === "copied" ? "Copied" : copyStatus === "failed" ? "Couldn’t copy" : "";

  function closePicker() {
    setPicking(null);
    reactionButton.current?.focus({ preventScroll: true });
  }

  function react(emoji: string) {
    const on = !own.includes(emoji);
    if (on) rememberReaction(emoji, custom);
    void reactToMessage(message.threadId, message.id, emoji, on);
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

  const closeSheet = () => {
    setPicking(null);
    onMenuClose();
  };

  if (menuOpen) {
    const pick = (emoji: string) => {
      closeSheet();
      react(emoji);
    };
    return (
      <dialog
        ref={sheet}
        className="message-sheet"
        aria-label="Message actions"
        onCancel={(event) => {
          event.preventDefault();
          closeSheet();
        }}
        onKeyDown={(event) => event.stopPropagation()}
        onClick={(event) => {
          if (event.target === event.currentTarget) closeSheet();
        }}
      >
        {canReact && picking !== "all" && <QuickReactions selected={own} onPick={pick} onMore={() => setPicking("all")} />}
        {picking === "all" && <Deferred><EmojiPicker touch selected={own} onPick={pick} /></Deferred>}
        {canCopy && picking !== "all" && (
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

  function pickHere(emoji: string) {
    closePicker();
    react(emoji);
  }

  return (
    <div className="message-actions">
      {canReact && (
        <div
          ref={reactionControl}
          onBlur={(event) => {
            if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setPicking(null);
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
            aria-label="Add reaction"
            aria-expanded={picking !== null}
            aria-controls={picking ? pickerId : undefined}
            title="Add reaction"
            onClick={(event) => {
              event.currentTarget.focus({ preventScroll: true });
              setPicking(picking ? null : "quick");
            }}
          >
            <Icon name="reaction" size={16} />
          </button>
          {picking && (
            <PickerPopup id={pickerId} anchor={reactionButton}>
              {picking === "quick" ? (
                <QuickReactions selected={own} onPick={pickHere} onMore={() => setPicking("all")} />
              ) : (
                <Deferred><EmojiPicker selected={own} onPick={pickHere} /></Deferred>
              )}
            </PickerPopup>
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

/**
 * Shows a picker next to its button. It is a popover, so the edge of the conversation does not
 * cut it off, and it follows the button while the conversation scrolls.
 */
function PickerPopup({ id, anchor, children }: { id: string; anchor: RefObject<HTMLElement | null>; children: ReactNode }) {
  const popup = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = popup.current;
    if (!element) return;
    element.showPopover();
    const place = () => {
      const button = anchor.current?.getBoundingClientRect();
      if (!button) return;
      const { offsetWidth: width, offsetHeight: height } = element;
      const above = button.top - height - 4;
      const top = above >= 8 ? above : Math.min(button.bottom + 4, window.innerHeight - height - 8);
      element.style.left = `${Math.max(8, Math.min(button.left, window.innerWidth - width - 8))}px`;
      element.style.top = `${Math.max(8, top)}px`;
    };
    place();
    const resized = new ResizeObserver(place);
    resized.observe(element);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      resized.disconnect();
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
      // Chrome loses track of which elements the pointer is over when a popover under it is removed
      // before the page is laid out without it. The message would then no longer show its buttons.
      element.hidePopover();
      void element.offsetWidth;
    };
  }, [anchor]);
  return (
    <div ref={popup} id={id} className="reaction-popup" popover="manual">
      {children}
    </div>
  );
}

function QuickReactions({
  selected,
  onPick,
  onMore,
}: {
  selected: readonly string[];
  onPick: (emoji: string) => void;
  onMore: () => void;
}) {
  const custom = useStore((s) => s.emoji);
  return (
    <div className="reaction-picker" role="group" aria-label="Quick reactions">
      {quickReactions(recentReactions(custom)).map((emoji) => (
        <button
          key={emoji}
          type="button"
          aria-label={`React ${emoji}`}
          aria-pressed={selected.includes(emoji)}
          onClick={() => onPick(emoji)}
        >
          <EmojiGlyph emoji={emoji} />
        </button>
      ))}
      <button type="button" aria-label="All emoji" title="All emoji" onClick={onMore}>
        <Icon name="plus" size={18} />
      </button>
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
