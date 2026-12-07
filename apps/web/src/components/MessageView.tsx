import { type MemoryEntry, type Message, type PendingRequest, QUICK_REACTIONS } from "@staf/protocol";
import { memo, type MouseEvent, type PointerEvent, useEffect, useMemo, useRef, useState } from "react";
import { EXTERNAL_IMAGE_ATTR, renderMarkdown } from "../markdown.ts";
import { formatElapsedVerbose } from "../sidebar.ts";
import { reactToMessage } from "../store.ts";
import { Activities } from "./Activities.tsx";
import { AgentDelegations, ReceivedAgentMessage } from "./AgentDelegations.tsx";
import { Attachments } from "./Attachments.tsx";
import { FeedCard } from "./FeedCard.tsx";
import { Icon } from "./Icon.tsx";
import { MemoryProposalCard } from "./MemoryProposals.tsx";
import { PendingRequestCard } from "./PendingRequestCard.tsx";

export const MessageView = memo(function MessageView({
  message,
  scheduledTrigger,
  proposals,
  requests,
}: {
  message: Message;
  scheduledTrigger?: boolean;
  proposals?: MemoryEntry[];
  requests?: PendingRequest[];
}) {
  if (message.role === "card") {
    if (message.card?.kind === "summary") return <SummaryDivider message={message} />;
    if (message.card?.kind === "agent-message") {
      return <ReceivedAgentMessage message={message} card={message.card} />;
    }
    return message.card ? <FeedCard message={message} card={message.card} /> : null;
  }
  if (message.role === "user") {
    if (scheduledTrigger) {
      return <ScheduledTriggerMessage message={message} />;
    }
    return (
      <div className="message user">
        <div className="user-content">
          {message.attachments.length > 0 && <Attachments attachments={message.attachments} align="right" />}
          {message.text && <div className="bubble">{message.text}</div>}
          {message.reaction && (
            <span className="reaction-badge on-corner" role="img" aria-label={`Reacted ${message.reaction}`}>
              {message.reaction}
            </span>
          )}
        </div>
      </div>
    );
  }
  if (saysNothing(message) && !proposals?.length && !requests?.length) return null;
  return <AssistantMessage message={message} proposals={proposals} requests={requests} />;
});

/** A finished answer with no text, files, or steps beyond reasoning, such as one that was only a reaction. */
function saysNothing(message: Message): boolean {
  return (
    message.status === "complete" &&
    !message.text.trim() &&
    message.attachments.length === 0 &&
    message.activities.every((activity) => activity.kind === "reasoning")
  );
}

const SCRIPT_PREFIX = "[Scheduled check script output]\n";
const SCRIPT_DIVIDER = "\n\nTask instructions:\n";

function parseScheduledInput(text: string): { prompt: string; scriptOutput: string | null } {
  if (text.startsWith(SCRIPT_PREFIX)) {
    const rest = text.slice(SCRIPT_PREFIX.length);
    const splitAt = rest.lastIndexOf(SCRIPT_DIVIDER);
    if (splitAt !== -1) {
      return {
        scriptOutput: rest.slice(0, splitAt).trim() || null,
        prompt: rest.slice(splitAt + SCRIPT_DIVIDER.length).trim(),
      };
    }
  }
  return { prompt: text.trim(), scriptOutput: null };
}

function ScheduledTriggerMessage({ message }: { message: Message }) {
  const [open, setOpen] = useState(false);
  const { prompt, scriptOutput } = useMemo(() => parseScheduledInput(message.text), [message.text]);
  const timeLabel = useMemo(
    () =>
      new Date(message.createdAt).toLocaleTimeString(undefined, {
        hour: "numeric",
        minute: "2-digit",
      }),
    [message.createdAt],
  );

  return (
    <div className="message scheduled-trigger">
      <div className={`activities${open ? " open" : ""}`}>
        <button
          type="button"
          className="activities-toggle"
          onClick={() => setOpen((current) => !current)}
          aria-expanded={open}
        >
          <Icon name="clock" size={15} />
          <span>{scriptOutput ? "Scheduled run · Prompt & script output" : "Scheduled run · Prompt"}</span>
          <span className="activities-time">· {timeLabel}</span>
          <span className="chevron">
            <Icon name="chevron" size={14} />
          </span>
        </button>
        {open && (
          <div className="scheduled-trigger-body">
            {prompt && (
              <div className="scheduled-trigger-section">
                <div className="scheduled-trigger-label">Task prompt</div>
                <p className="scheduled-trigger-prompt">{prompt}</p>
              </div>
            )}
            {scriptOutput && (
              <div className="scheduled-trigger-section">
                <div className="scheduled-trigger-label">Check script output</div>
                <pre className="activity-detail scheduled-trigger-output">{scriptOutput}</pre>
              </div>
            )}
            {message.attachments.length > 0 && <Attachments attachments={message.attachments} />}
          </div>
        )}
      </div>
    </div>
  );
}

function useStreamingElapsed(active: boolean, startedAt: number): number | undefined {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [active, startedAt]);
  return active ? Math.max(0, now - startedAt) : undefined;
}

function AssistantMessage({
  message,
  proposals,
  requests,
}: {
  message: Message;
  proposals?: MemoryEntry[];
  requests?: PendingRequest[];
}) {
  const streaming = message.status === "streaming";
  // External images stay placeholders until the reader loads each one.
  const [loadedImages, setLoadedImages] = useState<ReadonlySet<string>>(() => new Set());
  const html = useMemo(() => renderMarkdown(message.text, loadedImages), [message.text, loadedImages]);
  const thinking = streaming && !message.text && !message.activities.some((a) => a.status === "running");
  const elapsedMs = useStreamingElapsed(streaming, message.createdAt);
  const canReact = message.status === "complete";
  const [picking, setPicking] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const longPress = useLongPress(() => {
    window.getSelection()?.removeAllRanges();
    setPicking(true);
  });

  // A tap outside the answer closes the picker that a long press opened.
  useEffect(() => {
    if (!picking) return;
    const close = (event: Event) => {
      if (!root.current?.contains(event.target as Node)) setPicking(false);
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [picking]);

  const pick = (emoji: string) => {
    setPicking(false);
    void reactToMessage(message.threadId, message.id, emoji === message.reaction ? null : emoji);
  };

  const delegations = useMemo(
    () => message.activities.filter((activity) => activity.kind === "agent" && Boolean(activity.delegation)),
    [message.activities],
  );
  const otherActivities = useMemo(
    () => message.activities.filter((activity) => !(activity.kind === "agent" && Boolean(activity.delegation))),
    [message.activities],
  );

  return (
    <div
      ref={root}
      className={`message assistant${canReact ? " reactable" : ""}${picking ? " picking" : ""}`}
      {...(canReact ? longPress : {})}
    >
      <AgentDelegations activities={delegations} threadId={message.threadId} />
      <Activities
        activities={otherActivities}
        streaming={streaming}
        startedAt={message.createdAt}
        completedAt={message.completedAt}
        elapsedMs={elapsedMs}
      />
      {thinking && (
        <div className="thinking-row">
          <div className="thinking" aria-label="Thinking">
            <span />
            <span />
            <span />
          </div>
          {elapsedMs !== undefined && elapsedMs >= 1000 && (
            <span className="thinking-time">{formatElapsedVerbose(elapsedMs)}</span>
          )}
        </div>
      )}
      {message.text && (
        <div
          className={`prose${streaming ? " streaming" : ""}`}
          onClick={(event) => {
            const url = (event.target as Element).closest(`[${EXTERNAL_IMAGE_ATTR}]`)?.getAttribute(EXTERNAL_IMAGE_ATTR);
            if (!url) return;
            // The placeholder may sit inside a link. Loading the image should not follow it.
            event.preventDefault();
            setLoadedImages((prev) => new Set(prev).add(url));
          }}
          dangerouslySetInnerHTML={{ __html: html }}
        />
      )}
      {message.attachments.length > 0 && <Attachments attachments={message.attachments} />}
      {requests && requests.length > 0 && (
        <div className="message-proposals">
          {requests.map((request) => (
            <PendingRequestCard key={request.id} request={request} />
          ))}
        </div>
      )}
      {proposals && proposals.length > 0 && (
        <div className="message-proposals">
          {proposals.map((proposal) => (
            <MemoryProposalCard key={proposal.id} proposal={proposal} />
          ))}
        </div>
      )}
      {message.status === "failed" && (
        <div className="notice error">
          <Icon name="alert" size={16} />
          <span>{message.error ?? "Staf could not answer."}</span>
        </div>
      )}
      {message.status === "interrupted" && <div className="stopped">{message.error ?? "Stopped"}</div>}
      {canReact && message.reaction && (
        <button
          type="button"
          className="reaction-badge"
          aria-label={`You reacted ${message.reaction}. Change your reaction`}
          onClick={() => setPicking(!picking)}
        >
          {message.reaction}
        </button>
      )}
      {canReact && (
        <div className="reaction-picker" role="toolbar" aria-label="React to this answer">
          {QUICK_REACTIONS.map((emoji) => (
            <button
              key={emoji}
              type="button"
              aria-label={`React ${emoji}`}
              aria-pressed={emoji === message.reaction}
              onClick={() => pick(emoji)}
            >
              {emoji}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** Handlers that call `onLongPress` when a finger rests on the element, as touch screens have no hover. */
function useLongPress(onLongPress: () => void) {
  const timer = useRef<number | null>(null);
  const start = useRef({ x: 0, y: 0 });
  const fired = useRef(false);
  const cancel = () => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
  };
  return {
    onPointerDown: (event: PointerEvent) => {
      fired.current = false;
      if (event.pointerType !== "touch") return;
      start.current = { x: event.clientX, y: event.clientY };
      cancel();
      timer.current = window.setTimeout(() => {
        timer.current = null;
        fired.current = true;
        onLongPress();
      }, 450);
    },
    onPointerMove: (event: PointerEvent) => {
      if (Math.hypot(event.clientX - start.current.x, event.clientY - start.current.y) > 10) cancel();
    },
    onPointerUp: cancel,
    onPointerCancel: cancel,
    // The long press opened the picker, so the browser's own menu stays closed.
    onContextMenu: (event: MouseEvent) => {
      if (fired.current) event.preventDefault();
    },
  };
}

/**
 * Where Staf compacted the feed. The summary that the next session started from opens below
 * it. An empty summary means that the session started from the recent messages alone.
 */
function SummaryDivider({ message }: { message: Message }) {
  const [open, setOpen] = useState(false);
  const html = useMemo(() => renderMarkdown(message.text), [message.text]);
  if (!message.text.trim()) {
    return (
      <div className="switch" role="separator">
        <span>Started fresh from the recent messages</span>
      </div>
    );
  }
  return (
    <div className="summary-divider">
      <div className="switch" role="separator">
        <button type="button" className="summary-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
          Earlier messages summarized
          <Icon name="down" size={13} />
        </button>
      </div>
      {open && <div className="prose summary-body" dangerouslySetInnerHTML={{ __html: html }} />}
    </div>
  );
}
