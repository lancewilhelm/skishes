import { seededAvatar, type Activity, type AgentAvatar as Avatar, type AgentDelegation, type Message, type MessageCard, type StartedGroup } from "@skishes/protocol";
import { Fragment, useMemo } from "react";
import { mentionStyle } from "../accent.ts";
import { openThread, useStore } from "../store.ts";
import { AgentAvatar } from "./AgentAvatar.tsx";
import { AgentLink } from "./AgentLink.tsx";

interface Participant {
  id: string;
  name: string;
  avatar: Avatar;
}

/** Keeps only the activities that record a message to another agent. */
function delegationActivities(activities: Activity[]): Array<Activity & { delegation: AgentDelegation }> {
  return activities.filter((activity): activity is Activity & { delegation: AgentDelegation } =>
    activity.kind === "agent" && Boolean(activity.delegation),
  );
}

/**
 * A centered line under the person's message that names the agents that this reply messaged,
 * each with its avatar (for example, "Messaged [avatar] Dr. Maya Reyes and [avatar] Nora Quinn").
 * Each name opens the conversation between this agent and that one.
 */
export function AgentDelegations({ activities }: { activities: Activity[] }) {
  const agents = useStore((s) => s.agents);
  const items = useMemo(() => delegationActivities(activities), [activities]);
  if (items.length === 0) return null;

  // The contacted agents, in order of first contact, each with its conversation once it exists.
  const targets: Array<Participant & { running: boolean; threadId?: string }> = [];
  for (const { status, delegation } of items) {
    const running = status === "running";
    const existing = targets.find((entry) => entry.id === delegation.targetAgentId);
    if (existing) {
      existing.running ||= running;
      existing.threadId ??= delegation.threadId;
      continue;
    }
    const live = agents.find((agent) => agent.id === delegation.targetAgentId);
    targets.push({
      id: delegation.targetAgentId,
      name: live?.name ?? delegation.targetAgentName,
      avatar: live?.avatar ?? delegation.targetAvatar ?? seededAvatar(delegation.targetAgentId),
      running,
      ...(delegation.threadId ? { threadId: delegation.threadId } : {}),
    });
  }

  const anyRunning = targets.some((target) => target.running);
  const allQuiet = !anyRunning && items.every((activity) => activity.delegation.quiet === true);
  return (
    <div className="delegation-bar">
      <p className={`delegation-notice${anyRunning ? " live" : ""}`}>
        <span className="delegation-verb">{anyRunning ? "Messaging" : "Messaged"}</span>
        <AgentNames agents={targets} />
        {anyRunning && <span className="delegation-sep">…</span>}
        {allQuiet && <span className="delegation-sep"> · no reply needed</span>}
      </p>
    </div>
  );
}

/**
 * A centered line that names the agents of a group that this reply started, as in "Started a
 * group with [avatar] Maya and [avatar] Nora". Each name opens the group.
 */
export function StartedGroupNotice({ group }: { group: StartedGroup }) {
  const members = useGroupMembers(group.members).map((member) => ({ ...member, threadId: group.threadId }));
  return (
    <div className="delegation-bar">
      <p className="delegation-notice">
        <span className="delegation-verb">Started a group with</span>
        <AgentNames agents={members} opens="the group" />
      </p>
    </div>
  );
}

/** A group's agents as they are now, or as they were recorded when they no longer exist. */
export function useGroupMembers(members: StartedGroup["members"]): Participant[] {
  const roster = useStore((s) => s.agents);
  return members.map(({ id, name, avatar }) => {
    const live = roster.find((agent) => agent.id === id);
    return { id, name: live?.name ?? name, avatar: live?.avatar ?? avatar ?? seededAvatar(id) };
  });
}

/** Up to three agents by name, joined as in a sentence, and how many more there are. */
export function AgentNames({ agents, opens }: { agents: Array<Participant & { running?: boolean; threadId?: string }>; opens?: string }) {
  const shown = agents.slice(0, 3);
  const overflow = agents.length - shown.length;
  return (
    <>
      {shown.map((agent, index) => {
        const isLast = index === shown.length - 1 && overflow === 0;
        const sep = index === 0 ? null : isLast ? (shown.length === 2 ? " and " : ", and ") : ", ";
        return (
          <Fragment key={agent.id}>
            {sep && <span className="delegation-sep">{sep}</span>}
            <AgentChip agent={agent} running={agent.running ?? false} threadId={agent.threadId} opens={opens} />
          </Fragment>
        );
      })}
      {overflow > 0 && (
        <span className="delegation-sep">{`, and ${overflow} ${overflow === 1 ? "other" : "others"}`}</span>
      )}
    </>
  );
}

/**
 * A centered line on a recipient agent's feed showing that another agent messaged it
 * (for example, "Message from [avatar] Walter · 11:29 PM"). The name opens their conversation.
 */
export function ReceivedAgentMessage({
  message,
  card,
}: {
  message: Message;
  card: Extract<MessageCard, { kind: "agent-message" }>;
}) {
  const live = useStore((s) => s.agents.find((agent) => agent.id === card.callerAgentId));
  const caller: Participant = {
    id: card.callerAgentId,
    name: live?.name ?? card.callerAgentName,
    avatar: live?.avatar ?? card.callerAvatar ?? seededAvatar(card.callerAgentId),
  };
  const running = card.status === "running";
  return (
    <div className="message delegation-bar delegation-feed-bar">
      <p className={`delegation-notice${running ? " live" : ""}`}>
        <span className="delegation-verb">Message from</span>
        <AgentChip agent={caller} running={running} threadId={card.threadId} />
        {running && <span className="delegation-sep">…</span>}
        {!running && card.quiet && <span className="delegation-sep"> · no reply needed</span>}
        {!running && <span className="delegation-sep"> · {formatNoticeTime(card.startedAt || message.createdAt)}</span>}
      </p>
    </div>
  );
}

/** An agent's avatar and name. It opens the conversation with the agent, or its feed while there is none. */
function AgentChip({ agent, running, threadId, opens }: { agent: Participant; running: boolean; threadId?: string; opens?: string }) {
  const exists = useStore((s) => threadId !== undefined && s.threads.some((thread) => thread.id === threadId));
  const inRoster = useStore((s) => s.agents.some((item) => item.id === agent.id));
  const content = (
    <>
      <AgentAvatar agent={agent} size={18} state={running ? undefined : "idle"} />
      <span className="delegation-agent-name">{agent.name}</span>
    </>
  );
  if (!threadId || !exists) {
    // A deleted agent leaves its name, with nothing to open.
    if (!inRoster) return <span className="delegation-agent-chip">{content}</span>;
    return <AgentLink agent={agent} className="delegation-agent-chip">{content}</AgentLink>;
  }
  return (
    <button
      type="button"
      className="agent-mention delegation-agent-chip"
      style={mentionStyle(agent.avatar)}
      onClick={() => openThread(threadId)}
      aria-label={opens ? `Open ${opens} with ${agent.name}` : `Open the conversation with ${agent.name}`}
    >
      {content}
    </button>
  );
}

function formatNoticeTime(timestamp: number): string {
  const date = new Date(timestamp);
  const today = new Date().toDateString() === date.toDateString();
  return today
    ? date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })
    : date.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}
