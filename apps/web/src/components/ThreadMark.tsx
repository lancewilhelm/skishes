import type { AgentSummary, ThreadSummary } from "@skishes/protocol";
import { pairPeerId } from "../sidebar.ts";
import { useStore } from "../store.ts";
import { AgentAvatar } from "./AgentAvatar.tsx";
import { ThreadOrigin } from "./Icon.tsx";

type MarkedThread = Pick<ThreadSummary, "source" | "fromAgentId" | "agentId" | "peerAgentId">;

/**
 * The other agent of a thread from another agent, while that agent still exists: the other agent
 * in a conversation between two agents, as seen from the open agent's page, or the agent that
 * sent an older thread.
 */
function useOtherAgent(thread: MarkedThread | undefined): AgentSummary | undefined {
  const viewAgentId = useStore((s) => s.view.agentId);
  const otherId = thread
    ? (pairPeerId(thread, viewAgentId) ?? (thread.source === "agent" ? thread.fromAgentId : undefined))
    : undefined;
  return useStore((s) => (otherId ? s.agents.find((agent) => agent.id === otherId) : undefined));
}

/**
 * The mark before a thread's title: the other agent's avatar for a thread with another agent,
 * and otherwise the icon for where the thread started.
 */
export function ThreadMark({ thread, size, avatarSize = size }: { thread: ThreadSummary; size: number; avatarSize?: number }) {
  const other = useOtherAgent(thread);
  if (!other) return <ThreadOrigin source={thread.source} size={size} />;
  const label = thread.peerAgentId ? `With ${other.name}` : `From ${other.name}`;
  return (
    <span className="thread-sender" role="img" title={label} aria-label={label}>
      <AgentAvatar agent={other} size={avatarSize} state="idle" />
    </span>
  );
}

/**
 * A thread's title. A conversation between two agents takes the agents' current names, with
 * the open agent first, or only the other agent's name in a list under the open agent.
 */
export function useThreadTitle(thread: ThreadSummary | null | undefined, short = false): string | undefined {
  const viewAgentId = useStore((s) => s.view.agentId);
  const ownerName = useStore((s) => (thread?.peerAgentId ? s.agents.find((agent) => agent.id === thread.agentId)?.name : undefined));
  const peerName = useStore((s) => (thread?.peerAgentId ? s.agents.find((agent) => agent.id === thread.peerAgentId)?.name : undefined));
  if (!thread?.peerAgentId) return thread?.title;
  const [mine, other] =
    thread.agentId === viewAgentId ? [ownerName, peerName] : thread.peerAgentId === viewAgentId ? [peerName, ownerName] : [ownerName, peerName];
  const otherName = other ?? "Another Skish";
  return short ? otherName : `${mine ?? "Another Skish"} and ${otherName}`;
}
