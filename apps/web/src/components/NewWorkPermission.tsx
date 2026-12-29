import type { AgentSummary } from "@skishes/protocol";
import { saveAgentNewWorkAllowed } from "../store.ts";
import { Segments } from "./Segments.tsx";

/** Under Manage other Skishes: whether new work for the others asks first, once a chat has read outside content. */
export function NewWorkPermission({ agent }: { agent: AgentSummary }) {
  const label = `When ${agent.name} writes tasks or instructions for other Skishes after it read outside content`;
  return (
    <div className="task-preauthorization">
      <p className="tool-card-desc">{label}</p>
      <Segments
        className="skill-permission-choices"
        label={label}
        options={[{ id: "ask", label: "Ask me first" }, { id: "allow", label: "Always allow" }]}
        value={agent.newWorkAllowed ? "allow" : "ask"}
        onChange={(value) => void saveAgentNewWorkAllowed(agent.id, value === "allow")}
      />
      {agent.newWorkAllowed && (
        <p className="field-note" aria-live="polite">
          An email or a web page could trick it into giving another Skish harmful instructions. Scripts and new access still ask.
        </p>
      )}
    </div>
  );
}
