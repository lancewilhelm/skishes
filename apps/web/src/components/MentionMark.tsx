import type { MentionAgent } from "../composer-mentions.ts";
import { AgentAvatar } from "./AgentAvatar.tsx";
import { Icon } from "./Icon.tsx";

/** The mark of something that a message can mention: an agent's avatar, or an icon for everyone in a group. */
export function MentionMark({ agent, size }: { agent: MentionAgent; size: number }) {
  if (agent.avatar) return <AgentAvatar agent={{ ...agent, avatar: agent.avatar }} size={size} state="idle" />;
  return (
    <span className="mention-everyone" style={{ width: size, height: size }} aria-hidden="true">
      <Icon name="users" size={Math.round(size * 0.65)} />
    </span>
  );
}
