import type { GroupSuggestion } from "@skishes/protocol";
import { useState } from "react";
import { answerGroupSuggestion } from "../store.ts";
import { AgentNames, StartedGroupNotice, useGroupMembers } from "./AgentDelegations.tsx";
import { Icon } from "./Icon.tsx";

/**
 * The group that an agent suggests, under its answer. Nothing waits for it, so the person can
 * ignore it. Once they start the group, the notice that opens it takes the card's place, and a
 * suggestion that they turned down leaves nothing.
 */
export function GroupSuggestionCard({ threadId, messageId, suggestion }: { threadId: string; messageId: string; suggestion: GroupSuggestion }) {
  const [busy, setBusy] = useState(false);
  const members = useGroupMembers(suggestion.members);
  if (suggestion.status === "dismissed") return null;
  if (suggestion.status === "started" && suggestion.threadId) {
    return <StartedGroupNotice group={{ threadId: suggestion.threadId, title: suggestion.name, members: suggestion.members }} />;
  }

  const answer = async (start: boolean) => {
    setBusy(true);
    await answerGroupSuggestion(threadId, messageId, start);
    setBusy(false);
  };

  return (
    <article className="proposal-card group-suggestion" aria-label={`Suggested group: ${suggestion.name}`}>
      <p className="group-suggestion-title">
        <span className="delegation-verb">Work this out with</span>
        <AgentNames agents={members} />
      </p>
      <p className="proposal-text">{suggestion.reason}</p>
      <details className="group-suggestion-goal">
        <summary>What they would work on</summary>
        <p className="proposal-text">{suggestion.goal}</p>
      </details>
      <div className="proposal-actions">
        <button type="button" className="button primary proposal-btn" disabled={busy} onClick={() => void answer(true)}>
          <Icon name="users" size={13} />
          Start group
        </button>
        <button type="button" className="button proposal-btn" disabled={busy} onClick={() => void answer(false)}>
          Not now
        </button>
      </div>
    </article>
  );
}
