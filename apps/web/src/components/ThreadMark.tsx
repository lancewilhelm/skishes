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

/** The mark of a conversation between two agents: both avatars, overlapped on a diagonal. */
export function PairMark({ members, size }: { members: readonly AgentSummary[]; size: number }) {
  return (
    <span className="pair-mark" style={{ width: size, height: size }}>
      {members.map((agent) => <AgentAvatar key={agent.id} agent={agent} size={Math.round(size * 0.68)} />)}
    </span>
  );
}

/**
 * A thread's title. A conversation between two agents takes the agents' current names, with the
 * one that started it first, as on its own row in the sidebar. With `short`, as in a list under
 * the open agent, it is only the other agent's name.
 */
export function useThreadTitle(thread: ThreadSummary | null | undefined, short = false): string | undefined {
  const viewAgentId = useStore((s) => s.view.agentId);
  const agents = useStore((s) => s.agents);
  if (!thread?.peerAgentId) return thread?.title;
  const name = (id: string) => agents.find((agent) => agent.id === id)?.name ?? "Another Skish";
  if (short) return name(pairPeerId(thread, viewAgentId) ?? thread.agentId);
  return `${name(thread.peerAgentId)} and ${name(thread.agentId)}`;
}
