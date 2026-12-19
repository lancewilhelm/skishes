import type { AgentSummary, SkillPermission } from "@skishes/protocol";
import { saveAgentSkillPermission, updatePreferences, useStore } from "../store.ts";

const LABELS: Record<SkillPermission, string> = { ask: "Ask me first", allow: "Without asking" };

/** Settings → Skills: whether the person's Skishes ask before they turn on a skill. */
export function SkillPermissionDefault() {
  const permission = useStore((s) => s.preferences.skillPermission);
  return (
    <section className="skill-permission" aria-labelledby="skill-permission-heading">
      <h4 id="skill-permission-heading">When a Skish turns on a skill</h4>
      <Choices
        label="When a Skish turns on a skill"
        options={[["ask", LABELS.ask], ["allow", LABELS.allow]]}
        value={permission}
        onChange={(value) => void updatePreferences({ skillPermission: value })}
      />
      <p className="field-note">
        You can ask a Skish in a chat to turn on a skill from this library for itself, or for another Skish if it manages
        them. This choice covers all of your Skishes, and each one can have its own under Tools in its settings.
      </p>
    </section>
  );
}

/** A Skish's Tools settings: its own choice, or the one for all of the person's Skishes. */
export function AgentSkillPermission({ agent }: { agent: AgentSummary }) {
  const shared = useStore((s) => s.preferences.skillPermission);
  return (
    <div className="task-preauthorization">
      <p className="tool-card-desc">When {agent.name} turns on a skill in a chat with you:</p>
      <Choices
        label={`When ${agent.name} turns on a skill`}
        options={[["default", `Same as all Skishes (${LABELS[shared].toLowerCase()})`], ["ask", LABELS.ask], ["allow", LABELS.allow]]}
        value={agent.skillPermission ?? "default"}
        onChange={(value) => void saveAgentSkillPermission(agent.id, value === "default" ? null : value)}
      />
    </div>
  );
}

function Choices<T extends string>({ label, options, value, onChange }: {
  label: string;
  options: [id: T, label: string][];
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <div className="segments skill-permission-choices" role="radiogroup" aria-label={label}>
      {options.map(([id, text]) => (
        <button key={id} type="button" role="radio" aria-checked={value === id} className={value === id ? "selected" : ""} onClick={() => onChange(id)}>
          {text}
        </button>
      ))}
    </div>
  );
}
