import type { Message, MessageCard, MessagingPlatform } from "@skishes/protocol";
import { useMemo, useState } from "react";
import { useLongPress } from "../hooks.ts";
import { renderMarkdown } from "../markdown.ts";
import { openThread, useStore } from "../store.ts";
import { Icon } from "./Icon.tsx";
import { MarkdownBody } from "./MarkdownBody.tsx";
import { MessageActions, ReactionBadge } from "./MessageActions.tsx";

const PLATFORM_NAMES: Record<MessagingPlatform, string> = { discord: "Discord", slack: "Slack" };

/** An update that Skishes posted into an agent's feed. */
export function FeedCard({
  message,
  card,
}: {
  message: Message;
  card: Exclude<MessageCard, { kind: "summary" | "agent-message" }>;
}) {
  // The card shows the thread's current title and state, which can change after it was posted.
  const thread = useStore((s) => s.threads.find((t) => "threadId" in card && t.id === card.threadId) ?? null);
  const time = cardTime(message.createdAt);
  const [menuOpen, setMenuOpen] = useState(false);
  const longPress = useLongPress(() => setMenuOpen(true));

  if (card.kind === "task-notice") {
    return (
      <div className="message feed-notice">
        <Icon name={card.outcome === "recovered" ? "clock" : "alert"} size={14} />
        <span>{message.text} <span className="feed-card-time">· {time}</span></span>
      </div>
    );
  }

  if (card.kind === "thread-started") {
    return (
      <div className="message feed-notice">
        <Icon name="chat" size={14} />
        <span>
          You started{" "}
          {thread ? (
            <button type="button" className="link" onClick={() => openThread(thread.id)}>
              {thread.title}
            </button>
          ) : (
            "a thread"
          )}{" "}
          on {PLATFORM_NAMES[card.platform]}
          <span className="feed-card-time"> · {time}</span>
        </span>
      </div>
    );
  }

  // A report has no Settle button. The person can react to it or reply in the feed, and the
  // agent hears about either on its next turn.
  const failed = card.outcome === "failed";
  return (
    <div className="message feed-card-message" {...longPress}>
      <div className="reaction-anchor">
        <article className={`feed-card${failed ? " failed" : ""}`}>
          <div className="feed-card-head">
            <Icon name={failed ? "alert" : "clock"} size={14} />
            <span className="feed-card-title">{thread?.title ?? "Scheduled run"}</span>
            <span className="feed-card-time">· {time}</span>
            {thread && (
              <button
                type="button"
                className="icon-button feed-card-open"
                onClick={() => openThread(thread.id)}
                title="Open run"
                aria-label="Open run"
              >
                <Icon name="open" size={16} />
              </button>
            )}
          </div>
          {failed && <p className="feed-card-failed">This run failed.</p>}
          <CardText text={message.text} />
        </article>
        <ReactionBadge reaction={message.reaction} mine />
      </div>
      <MessageActions message={message} menuOpen={menuOpen} onMenuClose={() => setMenuOpen(false)} />
    </div>
  );
}

function CardText({ text }: { text: string }) {
  const siteIcons = useStore((s) => s.preferences.siteIcons);
  const html = useMemo(() => renderMarkdown(text, undefined, siteIcons), [text, siteIcons]);
  if (!text.trim()) return null;
  return <MarkdownBody className="feed-card-body" html={html} />;
}

/** The time of day for a card from today, and the date as well for an older one. */
function cardTime(timestamp: number): string {
  const date = new Date(timestamp);
  const today = new Date().toDateString() === date.toDateString();
  return today
    ? date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })
    : date.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}
