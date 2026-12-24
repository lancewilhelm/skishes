import { WEB_PERMISSIONS, type AgentSummary, type WebPermission } from "@skishes/protocol";
import { saveAgentWebPermission, updatePreferences, useStore } from "../store.ts";
import { Segments } from "./Segments.tsx";

const LABELS: Record<WebPermission, string> = { ask: "Ask me first", allow: "Always allow" };

const OPTIONS = WEB_PERMISSIONS.map((id) => ({ id, label: LABELS[id] }));

const MEANINGS: Record<WebPermission, string> = {
  ask: "After it reads outside content, it asks before it opens an address that you did not write and that it did not read. A scheduled run skips such an address.",
  allow: "It opens any address without asking, also in scheduled runs. A web page or an email could trick it into sending something private in an address.",
};

/** Settings → Defaults: whether the person's Skishes ask before they open addresses of their own making. */
export function WebPermissionDefault() {
  const permission = useStore((s) => s.preferences.webPermission);
  return (
    <section className="skill-permission" aria-labelledby="web-permission-heading">
      <h4 id="web-permission-heading" className="settings-group-heading">Opening web addresses</h4>
      <Segments
        className="skill-permission-choices"
        label="Opening web addresses"
        options={OPTIONS}
        value={permission}
        onChange={(value) => void updatePreferences({ webPermission: value })}
      />
      <p className="field-note" aria-live="polite">{MEANINGS[permission]}</p>
      <p className="field-note">This covers all of your Skishes. Each one can have its own choice under Tools in its settings.</p>
    </section>
  );
}

/** A Skish's Tools settings: its own choice, or the one for all of the person's Skishes. */
export function AgentWebPermission({ agent }: { agent: AgentSummary }) {
  const shared = useStore((s) => s.preferences.webPermission);
  return (
    <div className="task-preauthorization">
      <p className="tool-card-desc">When {agent.name} writes a web address itself:</p>
      <Segments
        className="skill-permission-choices"
        label={`When ${agent.name} writes a web address itself`}
        options={[{ id: "default", label: `Same as all Skishes (${LABELS[shared].toLowerCase()})` }, ...OPTIONS]}
        value={agent.webPermission ?? "default"}
        onChange={(value) => void saveAgentWebPermission(agent.id, value === "default" ? null : value)}
      />
      <p className="field-note" aria-live="polite">{MEANINGS[agent.webPermission ?? shared]}</p>
    </div>
  );
}
