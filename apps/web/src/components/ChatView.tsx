import { agentsAskedByAgent, canRetryAnswer, GROUP_TURN_LIMIT, seededAvatar, type AgentSummary, type MemoryEntry, type Message, type PendingRequest, type QuestionPendingRequest } from "@skishes/protocol";
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { type ComposerPeer, type ComposerStatus, describeComposerStatus } from "../avatar/mood.ts";
import { usePageVisible, usePhoneLayout } from "../hooks.ts";
import { cardsWithProposals, formatElapsedVerbose, membersOf } from "../sidebar.ts";
import {
  clearMessageTarget,
  continueGroup,
  loadEarlier,
  markThreadRead,
  modelName,
  openConversation,
  openThread,
  preloadProposals,
  sendMessage,
  setTemporaryDraft,
  stopAnswer,
  useHarnesses,
  useStore,
  useThreadPendingRequests,
  useThreadProposals,
} from "../store.ts";
import { sameMessageIds, type SwitchPoint, switchPoints } from "../switches.ts";
import { formatDayTime } from "../dates.ts";
import { timeDividers } from "../time-dividers.ts";
import { grownStretch, newestStretch, stretchAround, stretchBounds, type Stretch } from "../transcript.ts";
import { firstNewMessage, type NewLine, newLineLabel } from "../unread.ts";
import { AgentAvatar } from "./AgentAvatar.tsx";
import { WatchComputer } from "./AgentComputer.tsx";
import { ComposerMeta } from "./ComposerMeta.tsx";
import { Composer } from "./Composer.tsx";
import { FollowUps } from "./FollowUps.tsx";
import { Icon } from "./Icon.tsx";
import { MemoryProposalCard } from "./MemoryProposals.tsx";
import { MessageView } from "./MessageView.tsx";
import { PendingRequestCard } from "./PendingRequestCard.tsx";
import { useThreadTitle } from "./ThreadMark.tsx";
import { Deferred, lazyView } from "./Deferred.tsx";
import { VoiceTranscriptCard } from "./VoiceTranscript.tsx";
import { Loading } from "./EmptyState.tsx";

// The call code loads only for people who turned on local voice calls in Labs.
const VoiceCall = lazyView(() => import("./VoiceCall.tsx").then((module) => module.VoiceCall));

const EMPTY: Message[] = [];
/** How close to the top or bottom of what is drawn, in pixels, the reader comes before more messages show. */
const LOAD_EARLIER_WITHIN = 600;
/** How far below the top of the view, in pixels, the line above the new messages lands, so that some of what came before shows. */
const NEW_LINE_TOP = 110;
/** How long that line is held in place while the messages around it get their real heights. */
const HOLD_NEW_LINE_MS = 500;

/** The agent's feed, an open thread, or the composer for a new thread. */
export function ChatView() {
  const page = useStore((s) => s.view.page.kind);
  const agentId = useStore((s) => s.view.agentId);
  const threadId = useStore(openConversation);
  const empty = useStore((s) => !threadId || !s.messages[threadId]?.length);
  const agents = useStore((s) => s.agents);
  const name = agents.find((agent) => agent.id === agentId)?.name ?? "Skishes";
  const isFeed = page === "feed";
  const emptyFeed = isFeed && empty;
  const isPhone = usePhoneLayout();

  if (page === "new-thread") return <NewThread key={agentId} agentId={agentId} name={name} isPhone={isPhone} />;

  return (
    <main className={emptyFeed ? "chat empty" : "chat"}>
      <Conversation
        agentId={agentId}
        threadId={threadId}
        placeholder={isFeed ? `Message ${name}` : agents.length > 1 ? `Ask ${name} a follow-up` : "Ask a follow-up"}
        onSend={(text, files, workItOut) => void sendMessage(text, files, workItOut)}
        onStop={() => void stopAnswer()}
        modelPicker={!isFeed}
        allowVoice={isFeed || page === "thread"}
        emptyFeedName={emptyFeed ? name : undefined}
      />
    </main>
  );
}

/** The composer for a new thread, with the switch that makes it a temporary chat. */
function NewThread({ agentId, name, isPhone }: { agentId: string; name: string; isPhone: boolean }) {
  const temporary = useStore((s) => s.temporaryDraft);
  return (
    <main className="chat empty">
      <div className="column hero">
        <h1>{name}</h1>
        <Composer
          agentId={agentId}
          running={false}
          autoFocus
          placeholder={temporary ? (isPhone ? "Start a temporary chat" : `Start a temporary chat with ${name}`) : `Start a new thread with ${name}`}
          onSend={(text, files) => void sendMessage(text, files, false, { temporary })}
          onStop={() => {}}
        />
        <ComposerMeta direction="down" threadId={null} modelPicker>
          <button
            type="button"
            className="chat-pill temporary-toggle"
            aria-pressed={temporary}
            title="A temporary chat is deleted when you leave it, and nothing from it is saved to memory"
            onClick={() => setTemporaryDraft(!temporary)}
          >
            <Icon name={temporary ? "check" : "clock"} size={14} />
            <span>Temporary</span>
          </button>
        </ComposerMeta>
      </div>
    </main>
  );
}

/** Highlights a message for a moment, so that the reader sees which one a search result opened. */
function flashMessage(element: HTMLElement): void {
  element.removeAttribute("data-flash");
  void element.offsetWidth;
  element.setAttribute("data-flash", "");
  element.addEventListener("animationend", () => element.removeAttribute("data-flash"), { once: true });
}

/**
 * A conversation's messages, with its approvals and memory proposals, above a message box.
 * Without a thread, it shows only the message box.
 */
export function Conversation({
  agentId,
  threadId,
  placeholder,
  onSend,
  onStop,
  modelPicker = false,
  allowVoice = false,
  emptyFeedName,
}: {
  agentId: string | null;
  threadId: string | null;
  placeholder: string;
  /** `workItOut` makes the message a goal that a group works out without the person. */
  onSend: (text: string, files: File[], workItOut: boolean) => void;
  onStop: () => void;
  modelPicker?: boolean;
  allowVoice?: boolean;
  emptyFeedName?: string;
}) {
  const emptyFeed = emptyFeedName !== undefined;
  const thread = useStore((s) => s.threads.find((t) => t.id === threadId) ?? null);
  const agents = useStore((s) => s.agents);
  const messages = useStore((s) => (threadId ? (s.messages[threadId] ?? EMPTY) : EMPTY));
  const proposals = useThreadProposals(threadId);
  const linkedProposals = useLinkedProposals(messages, thread?.source === "feed");
  const pendingRequests = useThreadPendingRequests(threadId);
  const latestAnswer = messages.findLast((message) => message.role === "assistant");
  const newest = messages.findLast((message) => message.role !== "card");
  const retryable = thread && thread.status !== "running" && newest && canRetryAnswer(thread, newest) ? newest : undefined;
  const shared = thread?.memberIds !== undefined;
  const group = thread?.source === "group";
  const sharedTitle = useThreadTitle(shared ? thread : null);
  const members = useMemo(() => (shared ? membersOf(thread, agents) : undefined), [agents, shared, thread?.memberIds]);
  const streaming = latestAnswer?.status === "streaming";
  const running = thread?.status === "running" || streaming;
  // Between two agents, the one that wrote last answers next. In a group, that is the lead.
  const answererId = (shared && (running || !group) && latestAnswer?.fromAgentId) || thread?.agentId;
  const agent = agents.find((item) => item.id === answererId);
  const askerId = shared && agent ? askerOf(messages, agent) : undefined;
  const workingOut = thread?.workingOut === true;
  const asker = workingOut && answererId === thread.agentId
    ? undefined
    : askerId ? (agents.find((item) => item.id === askerId)?.name ?? "another Skish") : "you";
  // The choice belongs to one message in one group, so another conversation starts without it.
  const [goalFor, setGoalFor] = useState<string | null>(null);
  const canWorkItOut = group && !running && !workingOut && (members?.length ?? 0) > 1;
  const givesGoal = canWorkItOut && goalFor === threadId;
  const localVoice = useStore((s) => s.preferences.localVoice);
  const [activeCallId, setActiveCallId] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const currentNow = Math.max(now, Date.now());
  const composerStatus = agent
    ? describeComposerStatus({
        latestAnswer,
        pendingRequests,
        pendingCount: thread?.pendingRequests ?? 0,
        now: currentNow,
        ...(shared ? { shared: { answerer: agent.name, asker, work: workingOut } } : {}),
      })
    : null;
  const isPhone = usePhoneLayout();
  const workToggle = (
    <WorkToggle
      on={givesGoal}
      onChange={(on) => {
        setGoalFor(on ? threadId : null);
        dock.current?.querySelector<HTMLElement>('[contenteditable="true"]')?.focus();
      }}
    />
  );
  // On a phone, the button beside the message box leaves room for only a few words.
  const groupPlaceholder = givesGoal
    ? isPhone ? "What's the goal?" : "What should they work out?"
    : isPhone && canWorkItOut ? "Message the group" : "Message the group, or @ someone";
  const showStatus = composerStatus !== null && agent !== undefined && activeCallId === null;
  const switches = useSwitchPoints(messages);
  const dividers = useTimeDividers(messages);
  const earlier = useStore((s) => (threadId ? (s.earlier[threadId] ?? false) : false));
  const loadingEarlier = useStore((s) => (threadId ? (s.loadingEarlier[threadId] ?? false) : false));

  useEffect(() => {
    if (!streaming) return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [streaming]);

  // Only a stretch of a long conversation is drawn, because thousands of messages at once freeze the
  // tab. It is chosen while rendering, so that the whole conversation is never drawn in between.
  const target = useStore((s) => (threadId && s.messageTarget?.threadId === threadId ? s.messageTarget.messageId : null));
  const [drawn, setDrawn] = useState<{ threadId: string | null; target: string | null; stretch: Stretch }>(() => ({ threadId, target: null, stretch: newestStretch(messages) }));
  const targetIndex = target && target !== drawn.target ? messages.findIndex((message) => message.id === target) : -1;
  if (drawn.threadId !== threadId) setDrawn({ threadId, target: null, stretch: newestStretch(messages) });
  else if (targetIndex >= 0) setDrawn({ threadId, target, stretch: stretchAround(messages, drawn.stretch, targetIndex) });
  else if (!target && drawn.target) setDrawn({ ...drawn, target: null });
  const [start, end] = stretchBounds(messages, drawn.stretch);
  const atEnd = end === messages.length;

  const scroller = useRef<HTMLDivElement>(null);
  const dock = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const listHeight = useRef(0);
  const shown = useRef<{ threadId: string | null; firstId: string | undefined; scrollHeight: number } | null>(null);

  // The list fades out at its bottom edge by up to 56px, by how much of it is still below the view.
  const edgeFade = useRef(-1);
  const updateEdge = (el: HTMLElement) => {
    const fade = Math.round(Math.min(56, Math.max(0, el.scrollHeight - el.scrollTop - el.clientHeight)));
    if (fade === edgeFade.current) return;
    edgeFade.current = fade;
    el.style.setProperty("--edge-fade", `${fade}px`);
  };

  useLayoutEffect(() => {
    pinned.current = true;
  }, [threadId]);

  // Follow the answer while the reader is at the bottom, even when the dock changes height.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    // The end of an old stretch is not the end of the conversation, so there is nothing to follow.
    if (!atEnd) pinned.current = false;
    if (pinned.current) el.scrollTop = el.scrollHeight;
    updateEdge(el);
  }, [threadId, messages, drawn, pendingRequests, showStatus, activeCallId]);

  // The dock and the list change height without a new message, such as when questions dock on
  // the composer, move to the next one, or a phone's keyboard opens, so a reader at the bottom
  // stays there.
  useEffect(() => {
    const el = scroller.current;
    const docked = dock.current;
    if (!el || !docked || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (pinned.current) el.scrollTop = el.scrollHeight;
      listHeight.current = el.clientHeight;
      updateEdge(el);
    });
    observer.observe(docked);
    observer.observe(el);
    return () => observer.disconnect();
  }, [threadId]);

  // Opening a conversation, or coming back to its tab, reads what is new in it, and a line marks
  // where the person left off until they open another one. What arrives after that is read while
  // they are at the bottom, or else once they scroll there.
  const pageVisible = usePageVisible();
  const unread = thread?.unread ?? 0;
  const unseen = unread > 0 || (thread?.unseenProposals ?? 0) > 0;
  const loaded = messages.length > 0;
  const [newLine, setNewLine] = useState<NewLine | null>(null);
  const reading = useRef<string | null>(null);
  const goToLine = useRef(false);
  const firstNewId = useMemo(() => firstNewMessage(messages, newLine?.threadId === threadId ? newLine : null), [messages, newLine, threadId]);
  useLayoutEffect(() => {
    if (!pageVisible || !threadId) {
      reading.current = null;
      return;
    }
    if (!loaded || !thread) return;
    if (reading.current !== threadId) {
      reading.current = threadId;
      if (unread > 0) {
        setNewLine({ threadId, readAt: thread.readAt, count: unread });
        goToLine.current = !target;
      } else if (newLine?.threadId !== threadId) setNewLine(null);
      if (unseen) markThreadRead(threadId);
    } else if (unseen && pinned.current) markThreadRead(threadId);
  }, [pageVisible, threadId, loaded, unread, unseen]);

  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || !goToLine.current || !firstNewId) return;
    const line = el.querySelector<HTMLElement>(".new-line");
    if (!line) {
      // The line is above the stretch that is drawn, so draw the messages around it first.
      const index = messages.findIndex((message) => message.id === firstNewId);
      setDrawn((current) => ({ ...current, stretch: stretchAround(messages, current.stretch, index) }));
      return;
    }
    goToLine.current = false;
    // Messages out of view have only an estimated height until the browser draws them, which moves
    // the line after the first scroll. So this holds the line in place for a moment, or until the
    // reader takes over. Only then is it clear whether the reader is at the bottom.
    let frame = 0;
    const until = performance.now() + HOLD_NEW_LINE_MS;
    const stop = () => cancelAnimationFrame(frame);
    const place = () => {
      if (!line.isConnected) return;
      el.scrollTop += line.getBoundingClientRect().top - el.getBoundingClientRect().top - NEW_LINE_TOP;
      const settled = performance.now() >= until;
      pinned.current = settled && atEnd && el.scrollHeight - el.scrollTop - el.clientHeight < 80;
      updateEdge(el);
      if (!settled) frame = requestAnimationFrame(place);
    };
    place();
    for (const type of ["wheel", "touchstart", "pointerdown", "keydown"] as const) {
      el.addEventListener(type, stop, { once: true, passive: true });
    }
  }, [firstNewId, drawn]);

  // When older messages arrive above the reader, move down by their height so the view stays put.
  const firstId = messages[start]?.id;
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const before = shown.current;
    if (before && before.threadId === threadId && before.firstId !== firstId && !pinned.current) {
      el.scrollTop += el.scrollHeight - before.scrollHeight;
    }
    shown.current = { threadId, firstId, scrollHeight: el.scrollHeight };
  });

  // Scroll to the message that a search result opened, loading older messages back to it
  // first. A message that is gone, or that shows only inside a call's transcript, is dropped.
  useLayoutEffect(() => {
    if (!target || !threadId || messages.length === 0) return;
    const element = scroller.current?.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(target)}"]`);
    if (element) {
      pinned.current = false;
      element.scrollIntoView({ block: "center" });
      flashMessage(element);
      clearMessageTarget();
    } else if (messages.some((message) => message.id === target) || !earlier) {
      clearMessageTarget();
    } else if (!loadingEarlier) {
      void loadEarlier(threadId, { through: target });
    }
  }, [target, threadId, messages, earlier, loadingEarlier]);

  // Show more messages while the reader is near an edge of what is drawn, or while it does not fill
  // the view: first the ones that are loaded, then older ones from the host. A failed page does not
  // change the messages, so it waits for the reader to scroll before it retries.
  const showMore = (el: HTMLElement) => {
    const grow = (side: "before" | "after") => setDrawn((current) => ({ ...current, stretch: grownStretch(messages, current.stretch, side) }));
    if (!atEnd && el.scrollHeight - el.scrollTop - el.clientHeight < LOAD_EARLIER_WITHIN) grow("after");
    else if (el.scrollTop < LOAD_EARLIER_WITHIN) {
      if (start > 0) grow("before");
      else if (threadId && earlier) void loadEarlier(threadId);
    }
  };
  useEffect(() => {
    if (scroller.current) showMore(scroller.current);
  }, [threadId, messages, drawn, earlier]);

  const showNewest = () => {
    pinned.current = true;
    setDrawn({ threadId, target: null, stretch: newestStretch(messages) });
    if (unseen && threadId) markThreadRead(threadId);
  };

  const onScroll = () => {
    const el = scroller.current;
    if (!el) return;
    // A scroll that comes with a new list height is the browser moving the view, not the
    // reader, so it keeps a reader at the bottom there instead of letting go.
    if (el.clientHeight !== listHeight.current) {
      listHeight.current = el.clientHeight;
      if (pinned.current) el.scrollTop = el.scrollHeight;
    } else {
      pinned.current = atEnd && el.scrollHeight - el.scrollTop - el.clientHeight < 80;
      if (pinned.current && unseen && threadId && pageVisible) markThreadRead(threadId);
    }
    updateEdge(el);
    showMore(el);
  };

  // The messages that arrived while the reader was further up.
  const newBelow = reading.current === threadId && !pinned.current ? unread : 0;

  // Approvals and proposals sit under the answer that raised them. A card holds neither.
  const messageIds = new Set(messages.filter((m) => m.role !== "card").map((m) => m.id));
  const proposalsByMessage = new Map<string, MemoryEntry[]>();
  const trailingProposals: MemoryEntry[] = [];
  for (const proposal of proposals) {
    const mid =
      proposal.source.kind === "schedule" || proposal.source.kind === "thread"
        ? (proposal.source.messageId ?? null)
        : null;
    if (mid && messageIds.has(mid)) {
      const list = proposalsByMessage.get(mid) ?? [];
      list.push(proposal);
      proposalsByMessage.set(mid, list);
    } else {
      trailingProposals.push(proposal);
    }
  }

  // A pending question docks on the message box instead of sitting in the conversation.
  const question = pendingRequests.find(
    (request): request is QuestionPendingRequest => request.kind === "question" && request.status === "pending",
  ) ?? null;
  const requestsByMessage = new Map<string, PendingRequest[]>();
  const trailingRequests: PendingRequest[] = [];
  for (const request of pendingRequests) {
    if (request === question) continue;
    if (request.messageId && messageIds.has(request.messageId)) {
      const list = requestsByMessage.get(request.messageId) ?? [];
      list.push(request);
      requestsByMessage.set(request.messageId, list);
    } else {
      trailingRequests.push(request);
    }
  }

  const calls = new Map<string, Message[]>();
  for (const message of messages) {
    if (!message.voiceCallId) continue;
    const call = calls.get(message.voiceCallId) ?? [];
    call.push(message);
    calls.set(message.voiceCallId, call);
  }

  return (
    <>
      <div className="messages" ref={scroller} onScroll={onScroll} hidden={emptyFeed}>
        <div className="column">
          {/* The row keeps its height while more pages wait, so the loading text does not move the messages. */}
          {earlier && start === 0 && (
            <div className="loading-earlier">
              {loadingEarlier && <Loading>Loading earlier messages…</Loading>}
            </div>
          )}
          {messages.slice(start, end).flatMap((message, offset) => {
            const index = start + offset;
            const callId = message.voiceCallId;
            const call = callId ? calls.get(callId) : undefined;
            if (callId && call) {
              const requests = requestsByMessage.get(message.id) ?? [];
              const proposals = proposalsByMessage.get(message.id) ?? [];
              return [
                dividers.has(message.id) && <TimeDivider key={`time:${message.id}`} at={message.createdAt} />,
                newLine && message.id === firstNewId && <NewMessagesLine key={`new:${message.id}`} line={newLine} />,
                message === call.at(-1) && callId !== activeCallId && (
                  <VoiceTranscriptCard key={`call:${callId}`} threadId={message.threadId} callId={callId} messages={call}
                    agentName={agent?.name ?? "Skishes"}
                    onContinue={() => dock.current?.querySelector<HTMLElement>('[contenteditable="true"]')?.focus()} />
                ),
                requests.length + proposals.length > 0 && (
                  <div className="thread-proposals" key={message.id}>
                    {requests.map((request) => <PendingRequestCard key={request.id} request={request} />)}
                    {proposals.map((proposal) => <MemoryProposalCard key={proposal.id} proposal={proposal} />)}
                  </div>
                ),
              ];
            }
            return [
              <Fragment key={message.id}>
                {dividers.has(message.id) && <TimeDivider at={message.createdAt} />}
                {newLine && message.id === firstNewId && <NewMessagesLine line={newLine} />}
                {switches.has(message.id) && <Switch point={switches.get(message.id)!} />}
                <MessageView
                  message={message}
                  statusRow={showStatus && message === latestAnswer}
                  scheduledTrigger={thread?.source === "schedule" && index === 0 && !earlier}
                  agentChat={thread?.memberIds !== undefined || thread?.source === "agent"}
                  reacted={shared && !message.text && messages.findLast((sent, at) => at < index && sent.role === "user")?.reactions?.some((reaction) => reaction.agentId === (message.fromAgentId ?? thread?.agentId))}
                  canRetry={message === retryable}
                  proposals={proposalsByMessage.get(message.id)}
                  requests={requestsByMessage.get(message.id)}
                />
                {linkedProposals.has(message.id) && (
                  <div className="thread-proposals">
                    {linkedProposals.get(message.id)!.map((proposal) => (
                      <MemoryProposalCard key={proposal.id} proposal={proposal} onOpenThread={openThread} />
                    ))}
                  </div>
                )}
              </Fragment>,
            ];
          })}
          {atEnd && (trailingRequests.length > 0 || trailingProposals.length > 0) && (
            <div className="thread-proposals">
              {trailingRequests.map((request) => (
                <PendingRequestCard key={request.id} request={request} />
              ))}
              {trailingProposals.map((proposal) => (
                <MemoryProposalCard key={proposal.id} proposal={proposal} />
              ))}
            </div>
          )}
        </div>
      </div>
      {threadId && agent && allowVoice && localVoice && !shared && (
        <Deferred><VoiceCall key={threadId} threadId={threadId} agent={agent} messages={messages}
          running={running} onReviewRequest={pendingRequests.some((r) => r.status === "pending") ? () => {
            if (!atEnd) showNewest();
            requestAnimationFrame(() => {
              if (question) {
                dock.current?.querySelector<HTMLElement>('[contenteditable="true"]')?.focus();
                return;
              }
              const request = scroller.current?.querySelector(".request-approval, .request-secret");
              request?.scrollIntoView({ block: "center" });
              request?.querySelector<HTMLElement>("input, button")?.focus({ preventScroll: true });
            });
          } : undefined}
          isPhone={isPhone} onActiveCall={setActiveCallId} /></Deferred>
      )}
      <div className={emptyFeed ? "column hero" : "dock"} ref={dock}>
        <div className={emptyFeed ? undefined : "column"}>
          {emptyFeed && <h1>{emptyFeedName}</h1>}
          <div className="reply-status" role="status">
            {showStatus && <ReplyStatusContent agent={agent} status={composerStatus} now={currentNow} />}
            {(!atEnd || newBelow > 0) && (
              <button type="button" className={`chat-pill newest-messages${newBelow > 0 ? " unread" : ""}`} onClick={showNewest}>
                <Icon name="arrow-down" size={14} />
                <span>{newBelow === 0 ? "Newest messages" : newBelow === 1 ? "1 new message" : `${newBelow} new messages`}</span>
              </button>
            )}
            {thread?.pausedAgentIds && !running && <PausedLine threadId={thread.id} workingOut={workingOut} />}
          </div>
          {!emptyFeed && agent?.computerEnabled && <WatchComputer key={`${threadId}:${agent.id}`} agent={agent} />}
          <FollowUps threadId={emptyFeed ? null : threadId} canSteer={!shared} />
          <Composer
            agentId={(shared ? agent?.id : thread?.agentId) ?? agentId}
            members={members}
            running={running}
            autoFocus
            placeholder={group ? groupPlaceholder : shared ? `Message ${sharedTitle}` : placeholder}
            onSend={(text, files) => {
              // The new message goes at the end, which an old search result leaves out of view.
              if (!atEnd) showNewest();
              onSend(text, files, givesGoal);
              setGoalFor(null);
            }}
            onStop={onStop}
            accessory={isPhone && canWorkItOut ? workToggle : undefined}
            question={question}
          />
          {/* Each agent answers on its own model, so a shared conversation has no model or context to show. */}
          {!shared && (
            <ComposerMeta direction={emptyFeed ? "down" : "up"} threadId={emptyFeed ? null : threadId} modelPicker={modelPicker} />
          )}
          {group && !isPhone && <div className="composer-meta">{canWorkItOut && workToggle}</div>}
        </div>
      </div>
    </>
  );
}

/** Makes the next message to a group a goal that its agents work out without the person. */
function WorkToggle({ on, onChange }: { on: boolean; onChange: (on: boolean) => void }) {
  return (
    <button
      type="button"
      className="chat-pill work-toggle"
      aria-pressed={on}
      title="They work on it without you and come back with one result"
      onClick={() => onChange(!on)}
    >
      <Icon name={on ? "check" : "users"} size={14} />
      <span>Work it out</span>
    </button>
  );
}

/**
 * The agent that `answerer`'s latest turn in a shared conversation answers: the one that sent or
 * mentioned it since the person last wrote. Undefined means that it answers the person.
 */
function askerOf(messages: Message[], answerer: AgentSummary): string | undefined {
  const turn = messages.findLastIndex((message) => message.role === "assistant" && message.fromAgentId === answerer.id);
  for (let index = turn - 1; index >= 0; index--) {
    const message = messages[index]!;
    if (message.role === "user") return message.fromAgentId;
    if (message.fromAgentId !== answerer.id && agentsAskedByAgent(message.text, [answerer]).length) return message.fromAgentId;
  }
  return undefined;
}

/** Says why the agents of a shared conversation stopped, and lets them go on. */
function PausedLine({ threadId, workingOut }: { threadId: string; workingOut: boolean }) {
  const [busy, setBusy] = useState(false);
  return (
    <div className="paused-line">
      <span>{workingOut ? "Stopped before they had a result" : `Paused after ${GROUP_TURN_LIMIT} replies without you`}</span>
      <button
        type="button"
        className="button"
        disabled={busy}
        onClick={() => {
          setBusy(true);
          void continueGroup(threadId).finally(() => setBusy(false));
        }}
      >
        Keep going
      </button>
    </div>
  );
}

function ReplyStatusContent({
  agent,
  status,
  now,
}: {
  agent: AgentSummary;
  status: ComposerStatus;
  now: number;
}) {
  const elapsed = Math.max(0, now - status.startedAt);
  return (
    <>
      {status.peer ? (
        <ReplyStatusPair key={status.peer.id} agent={agent} state={status.state} peer={status.peer} />
      ) : (
        <AgentAvatar agent={agent} size={32} state={status.state} className="reply-status-avatar" />
      )}
      <span className="reply-status-label" title={status.label}>{status.label}</span>
      {elapsed >= 1000 && (
        <span className="reply-status-time" aria-hidden="true">· {formatElapsedVerbose(elapsed)}</span>
      )}
    </>
  );
}

/**
 * The agent's avatar with the avatar of the agent that it is messaging, overlapped like the
 * header of a conversation between two agents. The other agent's avatar follows what that
 * agent is doing, so the person can see it read and answer.
 */
function ReplyStatusPair({ agent, state, peer }: { agent: AgentSummary; state: ComposerStatus["state"]; peer: ComposerPeer }) {
  const live = useStore((s) => s.agents.find((item) => item.id === peer.id));
  return (
    <span className="reply-status-pair">
      <span className="reply-status-pair-self">
        <AgentAvatar agent={agent} size={32} state={state} />
      </span>
      <span className="reply-status-pair-other">
        {live ? (
          <AgentAvatar agent={live} size={32} />
        ) : (
          <AgentAvatar agent={{ id: peer.id, name: peer.name, avatar: peer.avatar ?? seededAvatar(peer.id) }} size={32} state="thinking" />
        )}
      </span>
    </span>
  );
}

/**
 * The memory proposals of the threads that the feed's cards link to, by the card's message ID.
 * A scheduled run or a message from another agent runs in its own thread, which the person
 * may never open, so its proposals show under its card in the feed.
 */
function useLinkedProposals(messages: Message[], isFeed: boolean): Map<string, MemoryEntry[]> {
  const threads = useStore((s) => s.threads);
  const loaded = useStore((s) => s.proposals);
  const links = useMemo(() => (isFeed ? cardsWithProposals(messages, threads) : []), [isFeed, threads, messages]);

  useEffect(() => {
    for (const link of links) void preloadProposals(link.threadId);
  }, [links]);

  return useMemo(() => {
    const byMessage = new Map<string, MemoryEntry[]>();
    for (const link of links) {
      const list = loaded[link.threadId];
      if (list?.length) byMessage.set(link.messageId, list);
    }
    return byMessage;
  }, [links, loaded]);
}

/** Divider points for a transcript, kept while its message IDs stay the same, as they do while a reply streams. */
function useSwitchPoints(messages: Message[]): Map<string, SwitchPoint> {
  const cache = useRef<{ messages: Message[]; points: Map<string, SwitchPoint> } | null>(null);
  if (!cache.current || !sameMessageIds(cache.current.messages, messages)) {
    cache.current = { messages, points: switchPoints(messages) };
  }
  return cache.current.points;
}

/** The messages that get a time line, kept while the message IDs stay the same, as they do while a reply streams. */
function useTimeDividers(messages: Message[]): Set<string> {
  const cache = useRef<{ messages: Message[]; ids: Set<string> } | null>(null);
  if (!cache.current || !sameMessageIds(cache.current.messages, messages)) {
    cache.current = { messages, ids: timeDividers(messages) };
  }
  return cache.current.ids;
}

/** A centered time above a message that starts a new day, or that comes after a quiet hour or more. */
function TimeDivider({ at }: { at: number }) {
  return (
    <div className="time-divider" role="separator">
      <time dateTime={new Date(at).toISOString()}>{formatDayTime(at)}</time>
    </div>
  );
}

/** The line above the messages that arrived since the person last read the conversation. */
function NewMessagesLine({ line }: { line: NewLine }) {
  return (
    <div className="new-line" role="separator">
      <span>{newLineLabel(line)}</span>
    </div>
  );
}

/**
 * A divider before a user message whose answer came from another harness or model than
 * the answer before it.
 */
function Switch({ point }: { point: SwitchPoint }) {
  const harnesses = useHarnesses();
  const models = useStore((s) => s.models);
  const label = harnesses.find((h) => h.id === point.harness)?.label ?? point.harness;
  const model = modelName(models, point.harness, point.model);
  return (
    <div className="switch" role="separator">
      <span>Switched to {model && point.sameHarness ? model : model ? `${label} · ${model}` : label}</span>
    </div>
  );
}
