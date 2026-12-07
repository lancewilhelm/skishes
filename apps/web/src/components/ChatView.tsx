import type { MemoryEntry, Message, PendingRequest } from "@staf/protocol";
import { Fragment, type ReactNode, useEffect, useLayoutEffect, useRef } from "react";
import {
  modelName,
  openConversation,
  sendMessage,
  stopAnswer,
  useHarnesses,
  useStore,
  useThreadPendingRequests,
  useThreadProposals,
} from "../store.ts";
import { sameMessageIds, type SwitchPoint, switchPoints } from "../switches.ts";
import { ChatPill } from "./ChatPill.tsx";
import { Composer } from "./Composer.tsx";
import { MemoryProposalCard } from "./MemoryProposals.tsx";
import { MessageView } from "./MessageView.tsx";
import { PendingRequestCard } from "./PendingRequestCard.tsx";

const EMPTY: Message[] = [];

/**
 * The open conversation: the agent's feed or one of its threads. The new thread page, and a
 * feed with no messages yet, show only the agent's name and the message box.
 */
export function ChatView() {
  const page = useStore((s) => s.view.page.kind);
  const threadId = useStore(openConversation);
  const empty = useStore((s) => !threadId || !s.messages[threadId]?.length);
  const agents = useStore((s) => s.agents);
  const name = useStore((s) => s.agents.find((agent) => agent.id === s.view.agentId)?.name ?? "Staf");
  const isFeed = page === "feed";

  if (page === "new-thread" || (isFeed && empty)) {
    return (
      <main className="chat empty">
        <div className="column hero">
          <h1>{name}</h1>
          <Composer
            running={false}
            autoFocus
            placeholder={isFeed ? `Message ${name}` : `Start a new thread with ${name}`}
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

  return (
    <main className="chat">
      <Conversation
        threadId={threadId}
        placeholder={isFeed ? `Message ${name}` : agents.length > 1 ? `Ask ${name} a follow-up` : "Ask a follow-up"}
        onSend={(text, files) => void sendMessage(text, files)}
        onStop={() => void stopAnswer()}
        meta={<ChatPill direction="up" />}
      />
    </main>
  );
}

/**
 * A conversation's messages, with its approvals and memory proposals, above a message box.
 * Without a thread, it shows only the message box.
 */
export function Conversation({
  threadId,
  placeholder,
  onSend,
  onStop,
  meta,
}: {
  threadId: string | null;
  placeholder: string;
  onSend: (text: string, files: File[]) => void;
  onStop: () => void;
  /** Shown under the message box, such as the model picker. */
  meta?: ReactNode;
}) {
  const thread = useStore((s) => s.threads.find((t) => t.id === threadId) ?? null);
  const messages = useStore((s) => (threadId ? (s.messages[threadId] ?? EMPTY) : EMPTY));
  const proposals = useThreadProposals(threadId);
  const pendingRequests = useThreadPendingRequests(threadId);
  const running = thread?.status === "running" || messages.some((m) => m.status === "streaming");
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
    <>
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
          <Composer running={running} autoFocus placeholder={placeholder} onSend={onSend} onStop={onStop} />
          {meta && <div className="composer-meta">{meta}</div>}
        </div>
      </div>
    </>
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
