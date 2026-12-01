import type { MemoryEntry, Message, PendingRequest } from "@staf/protocol";
import { Fragment, useEffect, useLayoutEffect, useRef } from "react";
import {
  modelName,
  sendMessage,
  settleThread,
  stopAnswer,
  useHarnesses,
  useStore,
  useThreadPendingRequests,
  useThreadProposals,
} from "../store.ts";
import { sameMessageIds, type SwitchPoint, switchPoints } from "../switches.ts";
import { ChatPill } from "./ChatPill.tsx";
import { Composer } from "./Composer.tsx";
import { Icon } from "./Icon.tsx";
import { MemoryProposalCard } from "./MemoryProposals.tsx";
import { MessageView } from "./MessageView.tsx";
import { PendingRequestCard } from "./PendingRequestCard.tsx";

const EMPTY: Message[] = [];

export function ChatView() {
  const threadId = useStore((s) => s.threadId);
  const thread = useStore((s) => s.threads.find((t) => t.id === s.threadId) ?? null);
  const messages = useStore((s) => (s.threadId ? (s.messages[s.threadId] ?? EMPTY) : EMPTY));
  const proposals = useThreadProposals(threadId);
  const pendingRequests = useThreadPendingRequests(threadId);
  const running = thread?.status === "running" || messages.some((m) => m.status === "streaming");
  const agents = useStore((s) => s.agents);
  const agentId = useStore((s) => s.agentId);
  const sidebarMode = useStore((s) => s.preferences.sidebarMode);
  const currentAgent = agents.find((agent) => agent.id === (thread?.agentId ?? agentId)) ?? null;
  const switches = useSwitchPoints(messages);

  const scroller = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);

  // Follow the answer while the reader is at the bottom.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && pinned.current) el.scrollTop = el.scrollHeight;
  }, [messages, pendingRequests]);

  useEffect(() => {
    pinned.current = true;
  }, [threadId]);

  const onScroll = () => {
    const el = scroller.current;
    if (el) pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  };

  if (!threadId) {
    const heading = currentAgent?.name ?? "Staf";
    return (
      <main className="chat empty">
        <div className="hero">
          <h1>{heading}</h1>
          <Composer
            running={false}
            autoFocus
            placeholder={currentAgent ? `Message ${currentAgent.name}` : "Message Staf"}
            onSend={(text, files) => void sendMessage(text, files)}
            onStop={() => {}}
          />
          <div className="composer-meta">
            <ChatPill direction="down" />
          </div>
        </div>
      </main>
    );
  }

  const showThreadBar = thread !== null && sidebarMode === "inbox";
  const messageIds = new Set(messages.map((m) => m.id));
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

  const requestsByMessage = new Map<string, PendingRequest[]>();
  const trailingRequests: PendingRequest[] = [];
  for (const request of pendingRequests) {
    if (request.messageId && messageIds.has(request.messageId)) {
      const list = requestsByMessage.get(request.messageId) ?? [];
      list.push(request);
      requestsByMessage.set(request.messageId, list);
    } else {
      trailingRequests.push(request);
    }
  }

  return (
    <main className="chat">
      {showThreadBar && (
        <div className="thread-bar">
          <div className="thread-bar-inner column">
            <div className="thread-bar-title">
              {thread.source === "schedule" && (
                <span className="schedule-mark" title="Scheduled task" aria-label="Scheduled task">
                  <Icon name="clock" size={14} />
                </span>
              )}
              <span className="thread-bar-name">{thread.title}</span>
              {thread.settledAt !== null && <span className="settled-tag">Settled</span>}
            </div>
            <button
              type="button"
              className="thread-bar-action"
              onClick={() => void settleThread(thread.id, thread.settledAt === null)}
            >
              <Icon name={thread.settledAt === null ? "check" : "inbox"} size={14} />
              <span>{thread.settledAt === null ? "Settle" : "Move to Inbox"}</span>
            </button>
          </div>
        </div>
      )}
      <div className="messages" ref={scroller} onScroll={onScroll}>
        <div className="column">
          {messages.map((message, index) => (
            <Fragment key={message.id}>
              {switches.has(message.id) && <Switch point={switches.get(message.id)!} />}
              <MessageView
                message={message}
                scheduledTrigger={thread?.source === "schedule" && index === 0}
                proposals={proposalsByMessage.get(message.id)}
                requests={requestsByMessage.get(message.id)}
              />
            </Fragment>
          ))}
          {(trailingRequests.length > 0 || trailingProposals.length > 0) && (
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
      <div className="dock">
        <div className="column">
          <Composer
            running={running}
            autoFocus
            placeholder={currentAgent && agents.length > 1 ? `Ask ${currentAgent.name} a follow-up` : "Ask a follow-up"}
            onSend={(text, files) => void sendMessage(text, files)}
            onStop={() => void stopAnswer()}
          />
          <div className="composer-meta">
            <ChatPill direction="up" />
          </div>
        </div>
      </div>
    </main>
  );
}

/** Divider points for a transcript, kept while its message IDs stay the same, as they do while a reply streams. */
function useSwitchPoints(messages: Message[]): Map<string, SwitchPoint> {
  const cache = useRef<{ messages: Message[]; points: Map<string, SwitchPoint> } | null>(null);
  if (!cache.current || !sameMessageIds(cache.current.messages, messages)) {
    cache.current = { messages, points: switchPoints(messages) };
  }
  return cache.current.points;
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
