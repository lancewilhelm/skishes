import { SKILL_COMMAND_PATTERN, seededAvatar, type MemoryEntry, type Message, type PendingRequest } from "@skishes/protocol";
import { type MouseEvent, type ReactNode, memo, useEffect, useMemo, useState } from "react";
import { splitMentions } from "../composer-mentions.ts";
import { useElapsed, useLongPress } from "../hooks.ts";
import { EXTERNAL_IMAGE_ATTR, renderMarkdown, renderReply } from "../markdown.ts";
import { Activities } from "./Activities.tsx";
import { AgentAvatar } from "./AgentAvatar.tsx";
import { AgentDelegations, ReceivedAgentMessage } from "./AgentDelegations.tsx";
import { Attachments } from "./Attachments.tsx";
import { FeedCard } from "./FeedCard.tsx";
import { Icon } from "./Icon.tsx";
import { MarkdownBody } from "./MarkdownBody.tsx";
import { MemoryProposalCard } from "./MemoryProposals.tsx";
import { MessageActions } from "./MessageActions.tsx";
import { PageReplyCard } from "./PageReplyCard.tsx";
import { PendingRequestCard } from "./PendingRequestCard.tsx";
import { useStore } from "../store.ts";

export const MessageView = memo(function MessageView({
  message,
  scheduledTrigger,
  agentChat = false,
  proposals,
  requests,
}: {
  message: Message;
  scheduledTrigger?: boolean;
  /**
   * Whether the thread is a conversation between agents. Each agent's messages then show its
   * avatar and name, because the person is not the only one who writes in it.
   */
  agentChat?: boolean;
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
    if (message.fromAgentId) return <AgentSentMessage message={message} agentId={message.fromAgentId} />;
    return <UserMessage message={message} />;
  }
  if (saysNothing(message) && !proposals?.length && !requests?.length) return null;
  return <AssistantMessage message={message} proposals={proposals} requests={requests} speaker={agentChat} />;
});

/**
 * The avatar, name, and time above a message in a conversation between agents. `agentId` is
 * the writer, or the thread's own agent when it is left out.
 */
function Speaker({ message, agentId }: { message: Message; agentId?: string }) {
  const id = useStore((s) => agentId ?? s.threads.find((thread) => thread.id === message.threadId)?.agentId);
  const live = useStore((s) => s.agents.find((agent) => agent.id === id));
  if (!id) return null;
  const agent = live ?? { id, name: "Another agent", avatar: seededAvatar(id) };
  const time = new Date(message.createdAt).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  return (
    <div className="message-speaker">
      <AgentAvatar agent={agent} size={24} state={message.status === "streaming" ? "thinking" : "idle"} />
      <span className="message-speaker-name">{agent.name}</span>
      <time dateTime={new Date(message.createdAt).toISOString()}>{time}</time>
    </div>
  );
}

/** A message that another agent sent in a thread that it started, on the left with its avatar. */
function AgentSentMessage({ message, agentId }: { message: Message; agentId: string }) {
  const [menuOpen, setMenuOpen] = useState(false);
  const longPress = useLongPress(() => setMenuOpen(true));
  return (
    <div className="message agent-sent" {...longPress}>
      <Speaker message={message} agentId={agentId} />
      <div className="agent-sent-content">
        {message.text && (
          <div className="bubble">
            <MessageText text={message.text} />
          </div>
        )}
        {message.attachments.length > 0 && <Attachments attachments={message.attachments} />}
        {message.reaction && (
          <span className="reaction-badge" role="img" aria-label={`Reacted ${message.reaction}`}>
            {message.reaction}
          </span>
        )}
      </div>
      <MessageActions message={message} menuOpen={menuOpen} onMenuClose={() => setMenuOpen(false)} />
    </div>
  );
}

function UserMessage({ message }: { message: Message }) {
  const [menuOpen, setMenuOpen] = useState(false);
  const longPress = useLongPress(() => setMenuOpen(true));
  return (
    <div className="message user" {...longPress}>
      <div className="user-content">
        {message.attachments.length > 0 && <Attachments attachments={message.attachments} align="right" />}
        {message.text && (
          <div className="bubble">
            <MessageText text={message.text} />
          </div>
        )}
        {message.reaction && (
          <span className="reaction-badge" role="img" aria-label={`Reacted ${message.reaction}`}>
            {message.reaction}
          </span>
        )}
      </div>
      <MessageActions message={message} menuOpen={menuOpen} onMenuClose={() => setMenuOpen(false)} />
    </div>
  );
}

/** A message's text, with each @name of an agent shown as a chip with its avatar, as in the composer. */
function MessageText({ text }: { text: string }) {
  const agents = useStore((state) => state.agents);
  const parts = useMemo(() => splitMentions(text, agents), [text, agents]);
  return (
    <>
      {parts.map((part, index) =>
        typeof part === "string" ? (
          <WithSkills key={index} text={part} />
        ) : (
          <span key={index} className="message-mention">
            <AgentAvatar agent={part.agent} size={16} state="idle" className="message-mention-avatar" />
            {part.agent.name}
          </span>
        ),
      )}
    </>
  );
}

/** A message's text, with each /name of a skill in the person's library in bold. */
function WithSkills({ text }: { text: string }) {
  const skills = useStore((state) => state.skills);
  if (!text.includes("/") || skills.length === 0) return <>{text}</>;
  const names = new Set(skills.map((skill) => skill.name));
  const parts: ReactNode[] = [];
  let last = 0;
  for (const match of text.matchAll(SKILL_COMMAND_PATTERN)) {
    if (!names.has(match[1]!)) continue;
    parts.push(text.slice(last, match.index), <span key={match.index} className="message-skill">{match[0]}</span>);
    last = match.index + match[0].length;
  }
  parts.push(text.slice(last));
  return <>{parts}</>;
}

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

function AssistantMessage({
  message,
  proposals,
  requests,
  speaker = false,
}: {
  message: Message;
  proposals?: MemoryEntry[];
  requests?: PendingRequest[];
  /** Shows the agent's avatar and name above the answer. */
  speaker?: boolean;
}) {
  const streaming = message.status === "streaming";
  // External images stay placeholders until the reader loads each one.
  const [loadedImages, setLoadedImages] = useState<ReadonlySet<string>>(() => new Set());
  const complete = message.status === "complete";
  const blocks = useMemo(() => renderReply(message.text, loadedImages, complete), [message.text, loadedImages, complete]);
  const loadExternalImage = (event: MouseEvent<HTMLDivElement>) => {
    const url = (event.target as Element).closest(`[${EXTERNAL_IMAGE_ATTR}]`)?.getAttribute(EXTERNAL_IMAGE_ATTR);
    if (!url) return;
    // The placeholder may sit inside a link. Loading the image should not follow it.
    event.preventDefault();
    setLoadedImages((prev) => new Set(prev).add(url));
  };
  const elapsedMs = useElapsed(streaming, message.createdAt);
  const [menuOpen, setMenuOpen] = useState(false);
  const longPress = useLongPress(() => setMenuOpen(true));
  const delegations = useMemo(
    () => message.activities.filter((activity) => activity.kind === "agent" && Boolean(activity.delegation)),
    [message.activities],
  );
  const otherActivities = useMemo(
    () => message.activities.filter((activity) => !(activity.kind === "agent" && Boolean(activity.delegation))),
    [message.activities],
  );

  // The person's reaction sits on the first block of text, or on the answer when it has none.
  const reaction = message.reaction ? (
    <span className="reaction-badge" role="img" aria-label={`You reacted ${message.reaction}`}>
      {message.reaction}
    </span>
  ) : null;
  const reactionBlock = blocks.findIndex((block) => block.kind === "markdown");

  return (
    <div className="message assistant" {...longPress}>
      {speaker && <Speaker message={message} />}
      <AgentDelegations activities={delegations} threadId={message.threadId} />
      <Activities
        activities={otherActivities}
        streaming={streaming}
        startedAt={message.createdAt}
        completedAt={message.completedAt}
        elapsedMs={elapsedMs}
      />
      {blocks.map((block, index) => {
        if (block.kind === "page") {
          return (
            <PageReplyCard
              key={`${index}/${block.agentId}/${block.slug}`}
              agentId={block.agentId}
              slug={block.slug}
              fallback={<MarkdownBody html={block.fallback} onClick={loadExternalImage} />}
            />
          );
        }
        const body = <MarkdownBody key={index} html={block.html} onClick={loadExternalImage} />;
        if (!reaction || index !== reactionBlock) return body;
        return (
          <div key={index} className="reaction-anchor">
            {body}
            {reaction}
          </div>
        );
      })}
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
          <span>{message.error ?? "Skishes could not answer."}</span>
        </div>
      )}
      {message.status === "interrupted" && <div className="stopped">{message.error ?? "Stopped"}</div>}
      {reactionBlock === -1 && reaction}
      <MessageActions message={message} menuOpen={menuOpen} onMenuClose={() => setMenuOpen(false)} />
    </div>
  );
}

/**
 * Where Skishes compacted the feed. The summary that the next session started from opens below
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
      {open && <MarkdownBody className="summary-body" html={html} />}
    </div>
  );
}
