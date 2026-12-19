import { removeFollowUp, setFollowUpMode, useThreadFollowUps } from "../store.ts";
import { Icon } from "./Icon.tsx";

/**
 * The messages that the person sent during the answer and that the agent has not received yet.
 * Each one can switch between steering the answer and waiting for it, or be taken back. Without
 * `canSteer`, every message waits.
 */
export function FollowUps({ threadId, canSteer = true }: { threadId: string | null; canSteer?: boolean }) {
  const followUps = useThreadFollowUps(threadId);
  if (!threadId || followUps.length === 0) return null;
  return (
    <ul className="follow-ups" aria-label="Messages waiting for the Skish">
      {followUps.map((item) => {
        const steering = item.mode === "steer";
        const files = item.attachmentNames.length;
        return (
          <li key={item.id} className="follow-up">
            <span className={`follow-up-mode ${item.mode}`}>{steering ? "Steering" : "Queued"}</span>
            <span className="follow-up-text">{item.text || item.attachmentNames.join(", ")}</span>
            {item.text && files > 0 && (
              <span className="follow-up-files" title={item.attachmentNames.join(", ")}>
                <Icon name="paperclip" size={12} />
                {files}
              </span>
            )}
            {canSteer && (
              <button
                type="button"
                className="follow-up-switch"
                onClick={() => void setFollowUpMode(threadId, item.id, steering ? "queue" : "steer")}
              >
                {steering ? "Queue instead" : "Steer now"}
              </button>
            )}
            <button
              type="button"
              className="follow-up-remove"
              aria-label="Take back this message"
              title="Take back"
              onClick={() => void removeFollowUp(threadId, item.id)}
            >
              <Icon name="close" size={14} />
            </button>
          </li>
        );
      })}
    </ul>
  );
}
