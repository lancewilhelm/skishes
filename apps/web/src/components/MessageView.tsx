import {
  SKILL_COMMAND_PATTERN,
  isLoneEmoji,
  seededAvatar,
  mentionTargets,
  siteDomain,
  siteIconPath,
  splitCustomEmoji,
  splitMentions,
  type AgentSummary,
  type MemoryEntry,
  type Message,
  type PendingRequest,
  type QuestionPendingRequest,
} from "@skishes/protocol";
import { type CSSProperties, type MouseEvent, type ReactNode, memo, useMemo, useState } from "react";
import type { MentionAgent } from "../composer-mentions.ts";
import { useElapsed, useLongPress } from "../hooks.ts";
import { EXTERNAL_IMAGE_ATTR, renderMarkdown, renderReply } from "../markdown.ts";
import { placeFromHref, splitLinks } from "../links.ts";
import { splitAroundQuestions, splitAroundText } from "../question-dock.ts";
import { Activities } from "./Activities.tsx";
import { AgentAvatar } from "./AgentAvatar.tsx";
import { AgentDelegations, ReceivedAgentMessage, StartedGroupNotice } from "./AgentDelegations.tsx";
import { AgentLink, followPlace } from "./AgentLink.tsx";
import { Attachments } from "./Attachments.tsx";
import { EmojiGlyph } from "./EmojiGlyph.tsx";
import { CheckInLine } from "./CheckInLine.tsx";
import { ErrorNotice } from "./AuthScreen.tsx";
import { FeedCard } from "./FeedCard.tsx";
import { GroupSuggestionCard } from "./GroupSuggestionCard.tsx";
import { Icon } from "./Icon.tsx";
import { MarkdownBody } from "./MarkdownBody.tsx";
import { MemoryProposalCard } from "./MemoryProposals.tsx";
import { MentionMark } from "./MentionMark.tsx";
import { MessageActions } from "./MessageActions.tsx";
import { PageReplyCard } from "./PageReplyCard.tsx";
import { PendingRequestCard } from "./PendingRequestCard.tsx";
import { openThread, retryAnswer, useSiteIcons, useStore } from "../store.ts";
import { formatTime } from "../dates.ts";

const NO_AGENTS: AgentSummary[] = [];

export const MessageView = memo(function MessageView({
  message,
  statusRow = false,
  scheduledTrigger,
  agentChat = false,
  reacted = false,
  canRetry = false,
  proposals,
  requests,
}: {
  message: Message;
  /** Whether the row above the message box shows what this answer is doing. */
  statusRow?: boolean;
  scheduledTrigger?: boolean;
  /**
   * Whether the thread is a conversation between agents. Each agent's messages then show its
   * avatar and name, because the person is not the only one who writes in it.
   */
  agentChat?: boolean;
  /** Whether the message that this one answers got a reaction, which is then the whole answer. */
  reacted?: boolean;
  /** Whether this is the conversation's newest answer and the person can retry it. */
  canRetry?: boolean;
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
    // Only a thread that the agent started for the person opens with its own message.
    if (message.fromAgentId && !agentChat) return <ThreadBrief message={message} agentId={message.fromAgentId} />;
    return <UserMessage message={message} agentId={message.fromAgentId} agentChat={agentChat} />;
  }
  if (saysNothing(message) && !proposals?.length && !requests?.length) {
    // In a shared conversation, an answer with nothing to say is an agent that chose to stay quiet.
    return agentChat && message.fromAgentId && !message.activities.length && !reacted ? <QuietAnswer agentId={message.fromAgentId} /> : null;
  }
  return <AssistantMessage message={message} statusRow={statusRow} proposals={proposals} requests={requests} speaker={agentChat} canRetry={canRetry} />;
});

/**
 * The avatar, name, and time above a message in a conversation between agents. `agentId` is
 * the writer, or the thread's own agent when it is left out.
 */
function Speaker({ message, agentId }: { message: Message; agentId?: string }) {
  const id = useStore((s) => agentId ?? s.threads.find((thread) => thread.id === message.threadId)?.agentId);
  const live = useStore((s) => s.agents.find((agent) => agent.id === id));
  if (!id) return null;
  const agent = live ?? { id, name: "Another Skish", avatar: seededAvatar(id) };
  const time = formatTime(message.createdAt);
  return (
    <div className="message-speaker">
      <AgentAvatar agent={agent} size={24} state={message.status === "streaming" ? "thinking" : "idle"} />
      {live ? (
        <AgentLink agent={live} className="message-speaker-name">{live.name}</AgentLink>
      ) : (
        <span className="message-speaker-name">{agent.name}</span>
      )}
      <time dateTime={new Date(message.createdAt).toISOString()}>{time}</time>
      {message.work && <span className="work-mark">{message.work.kind === "goal" ? "Work it out" : "Result"}</span>}
    </div>
  );
}

/** Names the group that a result came from, in the chat that asked for it, and opens that group. */
function ResultSource({ threadId }: { threadId: string }) {
  const title = useStore((s) => s.threads.find((thread) => thread.id === threadId)?.title);
  return (
    <p className="result-source">
      {title === undefined ? (
        "Result from a deleted group"
      ) : (
        <>
          Result from{" "}
          <button type="button" className="link-button" onClick={() => openThread(threadId)}>
            {title}
          </button>
        </>
      )}
    </p>
  );
}

/** A centered line for an agent that saw no need to answer another agent's message. */
function QuietAnswer({ agentId }: { agentId: string }) {
  const name = useStore((s) => s.agents.find((agent) => agent.id === agentId)?.name ?? "Another Skish");
  return (
    <div className="message-quiet" role="note">
      {name} stayed quiet · no reply needed
    </div>
  );
}

/**
 * A message from the person, on the right, or one that another agent (`agentId`) sent in a
 * thread that it started, on the left with its avatar.
 */
function UserMessage({ message, agentId, agentChat }: { message: Message; agentId?: string; agentChat: boolean }) {
  const [menuOpen, setMenuOpen] = useState(false);
  const longPress = useLongPress(() => setMenuOpen(true));
  const loneEmoji = useStore((s) => isLoneEmoji(message.text, s.emoji));
  const attachments = message.attachments.length > 0 && (
    <Attachments attachments={message.attachments} align={agentId ? "left" : "right"} />
  );
  return (
    <div className={agentId ? "message agent-sent" : "message user"} data-message-id={message.id} {...longPress}>
      {agentId && <Speaker message={message} agentId={agentId} />}
      {!agentId && message.work && <span className="work-mark goal">Work it out</span>}
      <div className={agentId ? "agent-sent-content" : "user-content"}>
        {!agentId && attachments}
        {message.text && (
          <div className={loneEmoji ? "bubble lone-emoji" : "bubble"}>
            <MessageText text={message.text} everyone={agentChat} />
          </div>
        )}
        {agentId && attachments}
      </div>
      <MessageActions message={message} menuOpen={menuOpen} onMenuClose={() => setMenuOpen(false)} />
    </div>
  );
}

/** A message's text, with each @name of an agent shown as a chip with its avatar, as in the composer. */
function MessageText({ text, everyone }: { text: string; everyone: boolean }) {
  const agents = useStore((state) => state.agents);
  const parts = useMemo(() => splitMentions(text, everyone ? mentionTargets(agents) : agents), [text, agents, everyone]);
  return (
    <>
      {parts.map((part, index) =>
        typeof part === "string" ? (
          <WithLinks key={index} text={part} />
        ) : (
          <Mention key={index} agent={part.agent} />
        ),
      )}
    </>
  );
}

function Mention({ agent }: { agent: MentionAgent }) {
  const content = (
    <>
      <span className="message-mention-avatar"><MentionMark agent={agent} size={16} /></span>
      {agent.name}
    </>
  );
  if (!agent.avatar) return <span className="message-mention">{content}</span>;
  return <AgentLink agent={{ id: agent.id, avatar: agent.avatar }} className="message-mention">{content}</AgentLink>;
}

/** A message's text, with each web address as a link. An address on this host opens in this tab. */
function WithLinks({ text }: { text: string }) {
  const siteIcons = useSiteIcons();
  return splitLinks(text).map((part, index) => {
    if (typeof part === "string") return <WithEmoji key={index} text={part} />;
    const newTab = placeFromHref(part.href) ? {} : { target: "_blank", rel: "noopener noreferrer" };
    const domain = siteIcons ? siteDomain(part.href) : null;
    return (
      <a
        key={index}
        className={domain ? "message-link site-link" : "message-link"}
        style={domain ? ({ "--site-icon": `url("${siteIconPath(domain)}")` } as CSSProperties) : undefined}
        href={part.href}
        onClick={followPlace}
        {...newTab}
      >
        {part.href}
      </a>
    );
  });
}

/** A message's text, with each custom emoji as its picture. */
function WithEmoji({ text }: { text: string }) {
  const emoji = useStore((state) => state.emoji);
  return splitCustomEmoji(text, emoji).map((part, index) =>
    typeof part === "string" ? <WithSkills key={index} text={part} /> : <EmojiGlyph key={index} emoji={`:${part.name}:`} inline />,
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
    !message.groupSuggestion &&
    message.checkIn?.status !== "waiting" &&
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
  const timeLabel = formatTime(message.createdAt);

  return (
    <div className="message scheduled-trigger" data-message-id={message.id}>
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

/** What the agent told itself when it started this thread for the person, folded above its first answer. */
function ThreadBrief({ message, agentId }: { message: Message; agentId: string }) {
  const [open, setOpen] = useState(false);
  const name = useStore((s) => s.agents.find((agent) => agent.id === agentId)?.name ?? "Your Skish");
  return (
    <div className="message scheduled-trigger" data-message-id={message.id}>
      <div className={`activities${open ? " open" : ""}`}>
        <button type="button" className="activities-toggle" onClick={() => setOpen(!open)} aria-expanded={open}>
          <Icon name="note" size={15} />
          <span>Started by {name} · Brief</span>
          <span className="chevron">
            <Icon name="chevron" size={14} />
          </span>
        </button>
        {open && (
          <div className="scheduled-trigger-body">
            <p className="scheduled-trigger-prompt">{message.text}</p>
          </div>
        )}
      </div>
    </div>
  );
}

function AssistantMessage({
  message,
  statusRow,
  proposals,
  requests,
  speaker = false,
  canRetry = false,
}: {
  message: Message;
  statusRow: boolean;
  proposals?: MemoryEntry[];
  requests?: PendingRequest[];
  /** Shows the agent's avatar and name above the answer. */
  speaker?: boolean;
  canRetry?: boolean;
}) {
  const [retrying, setRetrying] = useState(false);
  const streaming = message.status === "streaming";
  // External images stay placeholders until the reader loads each one.
  const [loadedImages, setLoadedImages] = useState<ReadonlySet<string>>(() => new Set());
  const complete = message.status === "complete";
  // Only an answer that can name an agent renders again when the agents change.
  const agents = useStore((s) => (message.text.includes("@") ? s.agents : NO_AGENTS));
  const emoji = useStore((s) => s.emoji);
  const siteIcons = useSiteIcons();
  const blocks = useMemo(
    () => renderReply(message.text, loadedImages, complete, agents, siteIcons, emoji),
    [message.text, loadedImages, complete, agents, siteIcons, emoji],
  );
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
  const startedGroups = message.activities.flatMap((activity) => activity.group ?? []);
  const otherActivities = useMemo(
    () => message.activities.filter((activity) => !activity.group && !(activity.kind === "agent" && Boolean(activity.delegation))),
    [message.activities],
  );
  // Answered questions sit among the steps where the agent asked them, before the reply that
  // used the answers. A pending question docks on the message box instead.
  const answered = (requests ?? []).filter(
    (request): request is QuestionPendingRequest => request.kind === "question" && request.status !== "pending",
  );
  const otherRequests = (requests ?? []).filter((request) => !answered.some((item) => item.id === request.id));
  const { before: requestsBefore, after: requestsAfter } = splitAroundText(otherRequests, message.completedAt);
  const segments = splitAroundQuestions(otherActivities, answered);
  const lastSteps = segments.findLastIndex((segment) => segment.kind === "steps");

  return (
    <div className="message assistant" data-message-id={message.id} {...longPress}>
      {speaker && <Speaker message={message} agentId={message.fromAgentId} />}
      {!speaker && message.work?.threadId && <ResultSource threadId={message.work.threadId} />}
      <AgentDelegations activities={delegations} />
      {startedGroups.map((group) => <StartedGroupNotice key={group.threadId} group={group} />)}
      {segments.map((segment, index) => {
        if (segment.kind === "answers") {
          return (
            <div key={segment.request.id} className="message-answers">
              <PendingRequestCard request={segment.request} />
            </div>
          );
        }
        // Each run of steps times itself from the answers before it, or from the start.
        const before = segments[index - 1];
        const after = segments[index + 1];
        const from = before?.kind === "answers" ? (before.request.resolvedAt ?? before.request.createdAt) : message.createdAt;
        const last = index === lastSteps;
        return (
          <Activities
            key={segment.activities[0]!.id}
            activities={segment.activities}
            streaming={streaming && last}
            statusRow={statusRow}
            startedAt={from}
            completedAt={after?.kind === "answers" ? after.request.createdAt : message.completedAt}
            elapsedMs={last && elapsedMs !== undefined ? Math.max(0, elapsedMs - (from - message.createdAt)) : undefined}
          />
        );
      })}
      {requestsBefore.length > 0 && (
        <div className="message-proposals before-text">
          {requestsBefore.map((request) => (
            <PendingRequestCard key={request.id} request={request} />
          ))}
        </div>
      )}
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
        return <MarkdownBody key={index} html={block.html} onClick={loadExternalImage} />;
      })}
      {message.attachments.length > 0 && <Attachments attachments={message.attachments} />}
      {requestsAfter.length > 0 && (
        <div className="message-proposals">
          {requestsAfter.map((request) => (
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
      {message.groupSuggestion && complete && (
        <div className="message-proposals">
          <GroupSuggestionCard threadId={message.threadId} messageId={message.id} suggestion={message.groupSuggestion} />
        </div>
      )}
      {message.checkIn && complete && <CheckInLine threadId={message.threadId} messageId={message.id} checkIn={message.checkIn} />}
      {message.status === "failed" && (
        <ErrorNotice error={message.error ?? "Skishes could not answer."}>
          {canRetry && (
            <button
              type="button"
              className="button notice-action"
              disabled={retrying}
              onClick={() => {
                setRetrying(true);
                void retryAnswer(message.threadId, message.id).finally(() => setRetrying(false));
              }}
            >
              Retry
            </button>
          )}
        </ErrorNotice>
      )}
      {message.status === "interrupted" && <div className="stopped">{message.error ?? "Stopped"}</div>}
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
