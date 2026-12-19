import type { AgentSummary, ThreadSummary } from "@skishes/protocol";
import { membersOf, otherAgentIds, threadTitle } from "../sidebar.ts";
import { useStore } from "../store.ts";
import { AgentAvatar } from "./AgentAvatar.tsx";
import { ThreadOrigin } from "./Icon.tsx";

/**
 * The mark before a thread's title: the agents' avatars for a group, the other agent's avatar for
 * a thread with one other agent, as seen from the open agent's page, and otherwise the icon for
 * where the thread started.
 */
export function ThreadMark({ thread, size, avatarSize = size }: { thread: ThreadSummary; size: number; avatarSize?: number }) {
  const viewAgentId = useStore((s) => s.view.agentId);
  const agents = useStore((s) => s.agents);
  if (thread.source === "group") {
    return (
      <span className="thread-sender" role="img" title="Group chat" aria-label="Group chat">
        <GroupMark members={membersOf(thread, agents)} size={avatarSize + 4} />
      </span>
    );
  }
  const [otherId] = otherAgentIds(thread, viewAgentId);
  const other = agents.find((agent) => agent.id === otherId);
  if (!other) return <ThreadOrigin source={thread.source} size={size} />;
  const label = thread.memberIds ? `With ${other.name}` : `From ${other.name}`;
  return (
    <span className="thread-sender" role="img" title={label} aria-label={label}>
      <AgentAvatar agent={other} size={avatarSize} state="idle" />
    </span>
  );
}

/** The mark of a conversation that agents share: up to three of their avatars, overlapped on a diagonal. */
export function GroupMark({ members, size }: { members: readonly AgentSummary[]; size: number }) {
  const shown = members.slice(0, 3);
  const avatar = Math.round(size * (shown.length > 2 ? 0.52 : shown.length > 1 ? 0.68 : 1));
  return (
    <span className="group-mark" style={{ width: size, height: size }}>
      {shown.map((agent, index) => {
        const offset = shown.length > 1 ? Math.round(((size - avatar) * index) / (shown.length - 1)) : 0;
        return (
          <span key={agent.id} style={{ top: offset, left: offset }}>
            <AgentAvatar agent={agent} size={avatar} />
          </span>
        );
      })}
    </span>
  );
}

/** A group's agents in a row, each overlapping the one before it. */
export function MemberStack({ members, size }: { members: readonly AgentSummary[]; size: number }) {
  const names = members.map((agent) => agent.name).join(", ");
  return (
    <span className="member-stack" role="img" title={names} aria-label={names}>
      {members.map((agent) => <AgentAvatar key={agent.id} agent={agent} size={size} />)}
    </span>
  );
}

/**
 * A thread's title (see `threadTitle`). With `short`, as in a list under the open agent, a
 * conversation between two agents is only the other agent's name.
 */
export function useThreadTitle(thread: ThreadSummary | null | undefined, short = false): string | undefined {
  const viewAgentId = useStore((s) => s.view.agentId);
  const agents = useStore((s) => s.agents);
  if (!thread) return undefined;
  if (short && thread.memberIds && thread.source !== "group") {
    const [otherId] = otherAgentIds(thread, viewAgentId);
    return agents.find((agent) => agent.id === otherId)?.name ?? "Another Skish";
  }
  return threadTitle(thread, agents);
}
