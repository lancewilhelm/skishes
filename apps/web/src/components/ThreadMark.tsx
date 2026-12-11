import type { AgentSummary, ThreadSummary } from "@skishes/protocol";
import { useStore } from "../store.ts";
import { AgentAvatar } from "./AgentAvatar.tsx";
import { ThreadOrigin } from "./Icon.tsx";

/** The agent that sent a thread from another agent, while that agent still exists. */
export function useThreadSender(thread: Pick<ThreadSummary, "source" | "fromAgentId"> | undefined): AgentSummary | undefined {
  const senderId = thread?.source === "agent" ? thread.fromAgentId : undefined;
  return useStore((s) => (senderId ? s.agents.find((agent) => agent.id === senderId) : undefined));
}

/**
 * The mark before a thread's title: the sending agent's avatar for a thread from another agent,
 * and otherwise the icon for where the thread started.
 */
export function ThreadMark({ thread, size, avatarSize = size }: { thread: ThreadSummary; size: number; avatarSize?: number }) {
  const sender = useThreadSender(thread);
  if (!sender) return <ThreadOrigin source={thread.source} size={size} />;
  return (
    <span className="thread-sender" role="img" title={`From ${sender.name}`} aria-label={`From ${sender.name}`}>
      <AgentAvatar agent={sender} size={avatarSize} state="idle" />
    </span>
  );
}

