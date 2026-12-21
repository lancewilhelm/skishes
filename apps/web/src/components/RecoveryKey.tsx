import { useState } from "react";
import { Icon } from "./Icon.tsx";

/** Shows a locked Skish's recovery key once, right after its passcode is set or a new key is made. */
export function RecoveryKey({ agentName, value, onDone }: { agentName: string; value: string; onDone: () => void }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="profile-card-body profile-form">
      <p className="field-note">
        Save {agentName}'s recovery key somewhere safe, such as a password manager. It sets a new passcode if you forget
        it. Skishes shows it only now. If you lose both, {agentName}'s chats cannot be recovered.
      </p>
      <code className="recovery-key" aria-label="Recovery key">{value}</code>
      <div className="proposal-actions">
        <button
          type="button"
          className="button proposal-btn"
          onClick={() => void navigator.clipboard.writeText(value).then(() => setCopied(true), () => {})}
        >
          <Icon name={copied ? "check" : "copy"} size={15} />
          {copied ? "Copied" : "Copy"}
        </button>
        <button type="button" className="button primary" onClick={onDone}>I saved it</button>
      </div>
    </div>
  );
}
