import { seededAvatar, type Activity, type AgentAvatar as Avatar, type Message, type MessageCard } from "@skishes/protocol";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import {
  type DelegatedAnswer,
  type DelegationChatEntry,
  delegationActivities,
  delegationChat,
  findDelegatedAnswer,
} from "../delegation-chat.ts";
import { renderMarkdown } from "../markdown.ts";
import { formatElapsedVerbose } from "../sidebar.ts";
import { useElapsed } from "../hooks.ts";
import { openThread, preloadThread, useStore } from "../store.ts";
import { Activities } from "./Activities.tsx";
import { AgentAvatar } from "./AgentAvatar.tsx";
import { Icon } from "./Icon.tsx";
import { MarkdownBody } from "./MarkdownBody.tsx";

interface Participant {
  id: string;
  name: string;
  avatar: Avatar;
}

/**
 * A centered line under the person's message that names the agents that this reply messaged,
 * each with its avatar (for example, "Messaged [avatar] Dr. Maya Reyes and [avatar] Nora Quinn").
 * Clicking it opens the exchange as a group chat between the calling agent and those agents.
 */
export function AgentDelegations({ activities, threadId }: { activities: Activity[]; threadId: string }) {
  const [open, setOpen] = useState(false);
  const notice = useRef<HTMLButtonElement>(null);
  const agents = useStore((s) => s.agents);
  const callerId = useStore((s) => s.threads.find((t) => t.id === threadId)?.agentId ?? s.view.agentId);

  const items = useMemo(() => delegationActivities(activities), [activities]);

  const participants = useMemo(() => {
    const byId = new Map<string, Participant>();
    const live = (id: string) => agents.find((a) => a.id === id);
    const caller = live(callerId);
    byId.set(callerId, {
      id: callerId,
      name: caller?.name ?? "Skish",
      avatar: caller?.avatar ?? seededAvatar(callerId),
    });
    for (const { delegation } of items) {
      if (byId.has(delegation.targetAgentId)) continue;
      const agent = live(delegation.targetAgentId);
      byId.set(delegation.targetAgentId, {
        id: delegation.targetAgentId,
        name: agent?.name ?? delegation.targetAgentName,
        avatar: agent?.avatar ?? delegation.targetAvatar ?? seededAvatar(delegation.targetAgentId),
      });
    }
    return byId;
  }, [agents, callerId, items]);

  if (items.length === 0) return null;

  // The contacted agents, in order of first contact.
  const targets: Array<Participant & { running: boolean }> = [];
  for (const { status, delegation } of items) {
    const running = status === "running";
    const existing = targets.find((entry) => entry.id === delegation.targetAgentId);
    if (existing) existing.running ||= running;
    else targets.push({ ...participants.get(delegation.targetAgentId)!, running });
  }

  const anyRunning = targets.some((target) => target.running);
  const allQuiet = !anyRunning && items.every((activity) => activity.delegation.quiet === true);
  const shown = targets.slice(0, 3);
  const overflow = targets.length - shown.length;
  const verb = anyRunning ? "Messaging" : "Messaged";
  const names = targets.map((target) => target.name).join(", ");

  const close = () => {
    setOpen(false);
    notice.current?.focus();
  };

  return (
    <>
      <div className="delegation-bar">
        <button
          ref={notice}
          type="button"
          className={`delegation-notice${anyRunning ? " live" : ""}`}
          onClick={() => setOpen(true)}
          aria-haspopup="dialog"
          aria-label={`${verb} ${names}${allQuiet ? ", no reply needed" : ""}. Open the Skish chat.`}
        >
          <span className="delegation-verb">{verb}</span>
          {shown.map((target, index) => {
            const isLast = index === shown.length - 1 && overflow === 0;
            const sep = index === 0 ? null : isLast ? (shown.length === 2 ? " and " : ", and ") : ", ";
            return (
              <Fragment key={target.id}>
                {sep && <span className="delegation-sep">{sep}</span>}
                <span className="delegation-agent-chip">
                  <AgentAvatar agent={target} size={18} state={target.running ? undefined : "idle"} />
                  <span className="delegation-agent-name">{target.name}</span>
                </span>
              </Fragment>
            );
          })}
          {overflow > 0 && (
            <span className="delegation-sep">{`, and ${overflow} ${overflow === 1 ? "other" : "others"}`}</span>
          )}
          {anyRunning && <span className="delegation-sep">…</span>}
          {allQuiet && <span className="delegation-sep"> · no reply needed</span>}
        </button>
      </div>

      {open && (
        <DelegationChat
          activities={activities}
          callerId={callerId}
          participants={participants}
          onClose={close}
          onOpenThread={(id) => {
            setOpen(false);
            openThread(id);
          }}
        />
      )}
    </>
  );
}

/**
 * A centered line on a recipient agent's feed showing that another agent messaged it
 * (for example, "Message from [avatar] Skishes · 11:29 PM"). Clicking it opens the same
 * agent chat modal between the calling agent and this agent.
 */
export function ReceivedAgentMessage({
  message,
  card,
}: {
  message: Message;
  card: Extract<MessageCard, { kind: "agent-message" }>;
}) {
  const [open, setOpen] = useState(false);
  const notice = useRef<HTMLButtonElement>(null);
  const agents = useStore((s) => s.agents);
  const recipientId = useStore((s) => s.threads.find((t) => t.id === message.threadId)?.agentId ?? s.view.agentId);

  const caller = useMemo<Participant>(() => {
    const live = agents.find((a) => a.id === card.callerAgentId);
    return {
      id: card.callerAgentId,
      name: live?.name ?? card.callerAgentName,
      avatar: live?.avatar ?? card.callerAvatar ?? seededAvatar(card.callerAgentId),
    };
  }, [agents, card.callerAgentId, card.callerAgentName, card.callerAvatar]);

  const recipient = useMemo<Participant>(() => {
    const live = agents.find((a) => a.id === recipientId);
    return {
      id: recipientId,
      name: live?.name ?? "Skish",
      avatar: live?.avatar ?? seededAvatar(recipientId),
    };
  }, [agents, recipientId]);

  const participants = useMemo(() => {
    const byId = new Map<string, Participant>();
    byId.set(caller.id, caller);
    byId.set(recipient.id, recipient);
    return byId;
  }, [caller, recipient]);

  const activities = useMemo<Activity[]>(
    () => [
      {
        id: message.id,
        kind: "agent",
        title: `Message from ${caller.name}`,
        status: card.status,
        startedAt: card.startedAt || message.createdAt,
        ...(card.completedAt !== undefined ? { completedAt: card.completedAt } : {}),
        delegation: {
          targetAgentId: recipient.id,
          targetAgentName: recipient.name,
          targetAvatar: recipient.avatar,
          prompt: card.prompt,
          threadId: card.threadId,
          ...(card.messageId ? { messageId: card.messageId } : {}),
          ...(card.deliver ? { deliver: card.deliver } : {}),
          ...(card.reply !== undefined ? { reply: card.reply } : {}),
          ...(card.quiet ? { quiet: true } : {}),
          ...(card.error !== undefined ? { error: card.error } : {}),
        },
      },
    ],
    [message.id, message.createdAt, card, caller.name, recipient],
  );

  const running = card.status === "running";
  const time = formatNoticeTime(card.startedAt || message.createdAt);

  const close = () => {
    setOpen(false);
    notice.current?.focus();
  };

  return (
    <>
      <div className="message delegation-bar delegation-feed-bar">
        <button
          ref={notice}
          type="button"
          className={`delegation-notice${running ? " live" : ""}`}
          onClick={() => setOpen(true)}
          aria-haspopup="dialog"
          aria-label={`Message from ${caller.name}${card.quiet ? ", no reply needed" : ""}. Open the Skish chat.`}
        >
          <span className="delegation-verb">Message from</span>
          <span className="delegation-agent-chip">
            <AgentAvatar agent={caller} size={18} state={running ? undefined : "idle"} />
            <span className="delegation-agent-name">{caller.name}</span>
          </span>
          {running && <span className="delegation-sep">…</span>}
          {!running && card.quiet && <span className="delegation-sep"> · no reply needed</span>}
          {!running && <span className="delegation-sep"> · {time}</span>}
        </button>
      </div>

      {open && (
        <DelegationChat
          activities={activities}
          callerId={caller.id}
          participants={participants}
          onClose={close}
          onOpenThread={(id) => {
            setOpen(false);
            openThread(id);
          }}
        />
      )}
    </>
  );
}

function DelegationChat({
  activities,
  callerId,
  participants,
  onClose,
  onOpenThread,
}: {
  activities: Activity[];
  callerId: string;
  participants: Map<string, Participant>;
  onClose: () => void;
  onOpenThread: (threadId: string) => void;
}) {
  const dialog = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const entries = useMemo(() => delegationChat(activities, callerId), [activities, callerId]);
  const people = [...participants.values()];
  const who = (id: string) => participants.get(id)!;
  const waiting = entries.filter((entry) => entry.kind === "waiting").length;
  const replies = entries.filter((entry) => entry.kind === "reply").length;
  // Each contacted agent's thread holds the steps behind its answer.
  const threadIds = [...new Set(entries.flatMap((entry) => ("threadId" in entry && entry.threadId ? [entry.threadId] : [])))];
  const threadKey = threadIds.join(" ");
  useEffect(() => {
    for (const id of threadKey.split(" ")) if (id) void preloadThread(id);
  }, [threadKey]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) closeRef.current();
    };
    document.addEventListener("keydown", onKey);
    dialog.current?.focus();
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  const title = joinNames(people.map((person) => person.name));
  const status =
    waiting > 0
      ? `Waiting for ${waiting} ${waiting === 1 ? "reply" : "replies"}`
      : `${replies} ${replies === 1 ? "reply" : "replies"}`;

  return (
    <div className="modal-scrim" onPointerDown={(event) => event.target === event.currentTarget && onClose()}>
      <div
        ref={dialog}
        className="modal delegation-modal"
        role="dialog"
        aria-modal="true"
        aria-label={`Skish chat: ${title}`}
        tabIndex={-1}
      >
        <header className="modal-head delegation-head">
          <div className="delegation-head-main">
            <div className="delegation-stack" aria-hidden="true">
              {people.slice(0, 4).map((person) => (
                <span key={person.id} className="delegation-stack-item">
                  <AgentAvatar agent={person} size={26} state="idle" />
                </span>
              ))}
              {people.length > 4 && <span className="delegation-stack-more">+{people.length - 4}</span>}
            </div>
            <div className="delegation-head-text">
              <h2 title={title}>{title}</h2>
              <p className="drawer-sub">
                Skish chat · {people.length} agents · {status}
              </p>
            </div>
          </div>
          <button type="button" className="icon-button" onClick={onClose} aria-label="Close Skish chat">
            <Icon name="close" />
          </button>
        </header>

        <div className="delegation-log" role="log" aria-label="Messages between Skishes">
          {entries.map((entry) => (
            <ChatEntry
              key={entry.key}
              entry={entry}
              sender={who(entry.senderId)}
              target={entry.kind === "sent" ? who(entry.targetId) : undefined}
              onOpenThread={onOpenThread}
            />
          ))}
        </div>
      </div>
    </div>
  );
}

function ChatEntry({
  entry,
  sender,
  target,
  onOpenThread,
}: {
  entry: DelegationChatEntry;
  sender: Participant;
  target?: Participant;
  onOpenThread: (threadId: string) => void;
}) {
  const threadId = "threadId" in entry ? entry.threadId : undefined;
  const openLink = threadId && entry.kind !== "sent" ? (
    <button type="button" className="delegation-open" onClick={() => onOpenThread(threadId)}>
      Open thread
      <Icon name="external" size={13} />
    </button>
  ) : null;

  if (entry.kind === "quiet") {
    return (
      <div className="delegation-event">
        <AgentAvatar agent={sender} size={16} state="idle" />
        <span>
          <strong>{sender.name}</strong> stayed quiet · no reply needed
        </span>
        {openLink}
      </div>
    );
  }

  const running = entry.kind === "waiting";
  const time = entry.kind === "waiting" ? null : formatClock(entry.at);
  const duration =
    entry.kind === "reply" && entry.durationMs !== undefined && entry.durationMs >= 1000
      ? formatElapsedVerbose(entry.durationMs)
      : null;

  return (
    <div className={`delegation-msg${entry.startsGroup ? " starts" : ""}`}>
      <div className="delegation-gutter">
        {entry.startsGroup && (
          <AgentAvatar
            agent={sender}
            size={28}
            state={running ? "thinking" : entry.kind === "failed" ? "error" : "idle"}
          />
        )}
      </div>
      <div className="delegation-msg-main">
        {entry.startsGroup && (
          <div className="delegation-meta">
            <span className="delegation-name">{sender.name}</span>
            {time && <time dateTime={new Date(entry.at).toISOString()}>{time}</time>}
            {duration && <span title={`Replied after ${duration}`}>· {duration}</span>}
            {running && <span>is working…</span>}
            {openLink}
          </div>
        )}
        {entry.kind === "reply" && entry.deliver === "user" && (
          <div className="delegation-posted">Posted in your chat with {sender.name}</div>
        )}
        {entry.kind !== "sent" && <AnswerSteps answer={entry} />}
        <MessageBody entry={entry} sender={sender} target={target} />
      </div>
    </div>
  );
}

/** The steps behind a contacted agent's answer, read from its thread and updated live. */
function AnswerSteps({ answer }: { answer: DelegatedAnswer }) {
  const messages = useStore((s) => (answer.threadId ? s.messages[answer.threadId] : undefined));
  const message = findDelegatedAnswer(messages, answer);
  const streaming = message?.status === "streaming";
  const elapsedMs = useElapsed(streaming, message?.createdAt ?? 0);
  if (!message) return null;
  // The name line above shows how long a finished answer took, so the steps leave it out.
  return <Activities activities={message.activities} streaming={streaming} elapsedMs={elapsedMs} />;
}

function MessageBody({ entry, sender, target }: { entry: DelegationChatEntry; sender: Participant; target?: Participant }) {
  const replyHtml = useMemo(
    () => (entry.kind === "reply" && entry.text ? renderMarkdown(entry.text) : ""),
    [entry],
  );

  switch (entry.kind) {
    case "sent":
      return (
        <div className="delegation-bubble sent">
          {target && <span className="delegation-mention">@{target.name}</span>} {entry.text}
        </div>
      );
    case "reply":
      // An agent that sent its message to the person may leave the caller no note.
      if (!replyHtml) return entry.deliver === "user" ? null : <div className="delegation-bubble muted">No reply text.</div>;
      return <MarkdownBody className="delegation-bubble" html={replyHtml} />;
    case "failed":
      return (
        <div className="delegation-bubble failed">
          Couldn’t answer. {entry.error}
        </div>
      );
    case "waiting":
      return (
        <div className="delegation-bubble typing" aria-label={`Waiting for ${sender.name}`}>
          <span className="thinking" aria-hidden="true">
            <span />
            <span />
            <span />
          </span>
        </div>
      );
    default:
      return null;
  }
}

function formatClock(at: number): string {
  return new Date(at).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}

function formatNoticeTime(timestamp: number): string {
  const date = new Date(timestamp);
  const today = new Date().toDateString() === date.toDateString();
  return today
    ? date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })
    : date.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

function joinNames(names: string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names.slice(0, -1).join(", ")}, and ${names.at(-1)}`;
}
