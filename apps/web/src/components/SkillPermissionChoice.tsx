import { SKILL_PERMISSIONS, type AgentSummary, type SkillPermission } from "@skishes/protocol";
import { saveAgentSkillPermission, updatePreferences, useStore } from "../store.ts";
import { Segments } from "./Segments.tsx";

const LABELS: Record<SkillPermission, string> = {
  use: "Use only",
  ask: "Ask me first",
  own: "Manage its own",
  library: "Manage the library",
};

const OPTIONS = SKILL_PERMISSIONS.map((id) => ({ id, label: LABELS[id] }));

const MEANINGS: Record<SkillPermission, string> = {
  use: "It uses the skills that you turn on for it, and it cannot change any.",
  ask: "It shows you a card before it turns on, creates, or changes a skill.",
  own: "It turns on, creates, and changes skills without asking. It asks first when a change reaches another Skish.",
  library: "It turns on, creates, and changes skills without asking, including ones that your other Skishes use.",
};

const ALWAYS_ASKS = "It always asks when the scan finds a dangerous pattern.";

function meaning(permission: SkillPermission): string {
  return permission === "own" || permission === "library" ? `${MEANINGS[permission]} ${ALWAYS_ASKS}` : MEANINGS[permission];
}

/** Settings → Skills: how much the person's Skishes may do with skills without asking. */
export function SkillPermissionDefault() {
  const permission = useStore((s) => s.preferences.skillPermission);
  return (
    <section className="skill-permission" aria-labelledby="skill-permission-heading">
      <h4 id="skill-permission-heading" className="settings-group-heading">What a Skish can do with skills</h4>
      <Segments
        className="skill-permission-choices"
        label="What a Skish can do with skills"
        options={OPTIONS}
        value={permission}
        onChange={(value) => void updatePreferences({ skillPermission: value })}
      />
      <p className="field-note" aria-live="polite">{meaning(permission)}</p>
      <p className="field-note">
        This covers changes that you ask for in a chat, for all of your Skishes. Each one can have its own choice under
        Tools in its settings. To turn a skill on for another Skish, it also needs Manage other Skishes.
      </p>
    </section>
  );
}

/** A Skish's Tools settings: its own choice, or the one for all of the person's Skishes. */
export function AgentSkillPermission({ agent }: { agent: AgentSummary }) {
  const shared = useStore((s) => s.preferences.skillPermission);
  return (
    <div className="task-preauthorization">
      <p className="tool-card-desc">What {agent.name} can do with skills when you ask in a chat:</p>
      <Segments
        className="skill-permission-choices"
        label={`What ${agent.name} can do with skills`}
        options={[{ id: "default", label: `Same as all Skishes (${LABELS[shared].toLowerCase()})` }, ...OPTIONS]}
        value={agent.skillPermission ?? "default"}
        onChange={(value) => void saveAgentSkillPermission(agent.id, value === "default" ? null : value)}
      />
      <p className="field-note" aria-live="polite">{meaning(agent.skillPermission ?? shared)}</p>
    </div>
  );
}
