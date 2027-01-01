import {
  GOOGLE_SERVICES,
  builtInToolsForAgent,
  SKISHES_TOOL_CATALOG,
  TASK_PREAUTHORIZATIONS,
  type AgentSummary,
  type BuiltInToolId,
  type SkishesToolDefinition,
  type SkishesToolId,
} from "@skishes/protocol";
import { useEffect, useState } from "react";
import {
  loadIntegrations,
  loadMcpGrants,
  loadMcpSettings,
  openSettings,
  openYou,
  saveAgentBuiltInTools,
  saveAgentGoogleWrites,
  saveAgentTaskPreauthorization,
  saveAgentTools,
  saveMcpGrants,
  useAuth,
  useHarnesses,
  useIntegrations,
  useMcpGrants,
  useMcpSettings,
} from "../store.ts";

import { ComputerPermission } from "./AgentComputer.tsx";
import { AgentSkillPermission } from "./SkillPermissionChoice.tsx";
import { NewWorkPermission } from "./NewWorkPermission.tsx";
import { Segments } from "./Segments.tsx";
import { SettingsGroup } from "./SettingsGroup.tsx";
import { AgentWebPermission } from "./WebPermissionChoice.tsx";

/** Says how many of a group's tools are on. `on` is null while the choices load. */
function toolCount(on: number | null, total: number): string | null {
  if (total === 0) return "No tools";
  if (on === null) return null;
  return on === 0 ? "None on" : `${on} of ${total} on`;
}

export function ToolsPane({ agent }: { agent: AgentSummary }) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const integrations = useIntegrations();
  const harnesses = useHarnesses();
  const auth = useAuth();
  // Like command networking, only a signed-in person changes these, so that a command cannot.
  const canChangeBuiltIn = auth?.authRequired === true && auth.authenticated;

  useEffect(() => {
    if (!integrations) void loadIntegrations();
  }, [integrations]);

  const coreTools = SKISHES_TOOL_CATALOG.filter((tool) => !tool.integration);
  const integrationTools = SKISHES_TOOL_CATALOG.filter((tool) => Boolean(tool.integration));
  const hasCustom = SKISHES_TOOL_CATALOG.some((tool) => agent.tools[tool.id] !== tool.defaultEnabled);
  const builtIn = builtInToolsForAgent({ ...agent, hostCommands: agent.access.commands === "host" });
  const google = integrations?.google ?? null;
  const chatGptUnavailable =
    harnesses.length > 0 && !harnesses.some((harness) => harness.id === "chatgpt" && harness.ready);

  const toggle = async (toolId: SkishesToolId, enabled: boolean) => {
    setBusyId(toolId);
    await saveAgentTools(agent.id, { [toolId]: enabled });
    setBusyId(null);
  };

  const toggleBuiltIn = async (id: BuiltInToolId, enabled: boolean) => {
    setBusyId(id);
    await saveAgentBuiltInTools(agent.id, { [id]: enabled });
    setBusyId(null);
  };

  const resetDefaults = async () => {
    setBusyId("reset");
    const defaults = {} as Record<SkishesToolId, boolean>;
    for (const tool of SKISHES_TOOL_CATALOG) defaults[tool.id] = tool.defaultEnabled;
    await saveAgentTools(agent.id, defaults);
    setBusyId(null);
  };

  const countOn = (tools: SkishesToolDefinition[]) =>
    tools.filter((tool) => agent.tools[tool.id] ?? tool.defaultEnabled).length;

  const renderTool = (tool: SkishesToolDefinition) => {
    const enabled = agent.tools[tool.id] ?? tool.defaultEnabled;
    const isDefault = enabled === tool.defaultEnabled;
    const missingService =
      tool.integration && google?.connected && !google.services.includes(tool.integration)
        ? GOOGLE_SERVICES.find((service) => service.id === tool.integration)?.name
        : null;
    return (
      <article key={tool.id} className="tool-row">
        <div className="tool-row-top">
          <div className="tool-row-title">
            <h4>
              {tool.name}
              {!isDefault && <span className="proposal-pill subtle">{enabled ? "Custom" : "Restricted"}</span>}
            </h4>
            <p className="tool-card-desc">{tool.description}</p>
            {missingService && (
              <p className="field-note">Needs {missingService} on your Google connection in Settings → Google.</p>
            )}
            {tool.id === "image_generation" && chatGptUnavailable && (
              <p className="field-note">
                Needs a ChatGPT sign-in in{" "}
                <button
                  type="button"
                  className="link artifact-thread-link"
                  onClick={() => openSettings({ section: "providers" })}
                >
                  Settings → Providers
                </button>
                .
              </p>
            )}
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={enabled}
            aria-label={enabled ? `Disable ${tool.name}` : `Enable ${tool.name}`}
            className="task-switch"
            disabled={busyId !== null}
            onClick={() => void toggle(tool.id, !enabled)}
          >
            <span className={`toggle${enabled ? " on" : ""}`} aria-hidden="true" />
          </button>
        </div>

        <div className="tool-chips">
          {tool.mcpTools.map((mcpName) => (
            <code key={mcpName} className="tool-chip">
              {mcpName}
            </code>
          ))}
        </div>

        {tool.id === "skills" && enabled && <AgentSkillPermission agent={agent} />}
        {tool.id === "manage_agents" && enabled && <NewWorkPermission agent={agent} />}
        {tool.id === "scheduled_tasks" && enabled && <TaskPreauthorizationChoices agent={agent} />}
        {tool.id === "gmail_write" && enabled && <GoogleWritePermission agent={agent} choice={GOOGLE_WRITE_CHOICES.labels} />}
        {tool.id === "calendar_write" && enabled && <GoogleWritePermission agent={agent} choice={GOOGLE_WRITE_CHOICES.calendar} />}
      </article>
    );
  };

  return (
    <div className="settings-groups">
      {/* Computer has its own switch, which is not in the catalog. */}
      <SettingsGroup
        name="Skishes tools"
        value={toolCount(countOn(coreTools) + (agent.computerEnabled ? 1 : 0), coreTools.length + 1)}
      >
        {hasCustom && (
          <button
            type="button"
            className="button proposal-btn tools-reset"
            disabled={busyId !== null}
            onClick={() => void resetDefaults()}
          >
            Reset defaults
          </button>
        )}
        {coreTools.map(renderTool)}
        <ComputerPermission key={agent.id} agent={agent} />
      </SettingsGroup>

      <SettingsGroup
        name="Integrations"
        note={google && (google.connected ? `Google: ${google.email ?? "Connected"}` : "Google is not connected")}
        value={toolCount(countOn(integrationTools), integrationTools.length)}
      >
        {google && !google.connected && (
          <p className="field-note"><button type="button" className="link" onClick={() => openSettings({ section: "google" })}>Connect Google</button></p>
        )}
        {integrationTools.map(renderTool)}
      </SettingsGroup>

      <SettingsGroup name="Built-in tools" value={toolCount(builtIn.filter((cap) => cap.status !== "off").length, builtIn.length)}>
        {builtIn.map((cap) => {
          const enabled = cap.status !== "off";
          return (
            <article key={cap.id} className="tool-row">
              <div className="tool-row-top">
                <div className="tool-row-title">
                  <h4>
                    {cap.name}
                    {!enabled && <span className="proposal-pill subtle">Restricted</span>}
                  </h4>
                  <p className="tool-card-desc">{cap.description}</p>
                </div>
                <div className="tool-row-controls">
                  {enabled && <span className={`tool-status ${cap.status}`}>{cap.statusLabel}</span>}
                  <button
                    type="button"
                    role="switch"
                    aria-checked={enabled}
                    aria-label={enabled ? `Disable ${cap.name}` : `Enable ${cap.name}`}
                    className="task-switch"
                    disabled={!canChangeBuiltIn || busyId !== null}
                    onClick={() => void toggleBuiltIn(cap.id, !enabled)}
                  >
                    <span className={`toggle${enabled ? " on" : ""}`} aria-hidden="true" />
                  </button>
                </div>
              </div>

              {cap.names && cap.names.length > 0 && (
                <div className="tool-chips">
                  {cap.names.map((name) => (
                    <code key={name} className="tool-chip">
                      {name}
                    </code>
                  ))}
                </div>
              )}
              {cap.id === "web" && enabled && <AgentWebPermission agent={agent} />}
            </article>
          );
        })}

        {auth && !auth.authRequired && (
          <p className="field-note">
            Set a password on{" "}
            <button type="button" className="link" onClick={() => openYou()}>
              your profile
            </button>{" "}
            to turn these on or off here.
          </p>
        )}
      </SettingsGroup>

      <McpToolAccess agentId={agent.id} />
    </div>
  );
}

interface GoogleWriteChoice {
  field: "autoGmailLabels" | "autoCalendarWrites";
  /** What the agent does, after "When <name>". */
  action: string;
  /** What to know once it runs without asking. */
  note: string;
}

const GOOGLE_WRITE_CHOICES: Record<"labels" | "calendar", GoogleWriteChoice> = {
  labels: {
    field: "autoGmailLabels",
    action: "changes Gmail labels, such as to archive a message or mark it read",
    note: "This also covers scheduled tasks. An email could trick it into hiding or moving messages. Sending an email still asks.",
  },
  calendar: {
    field: "autoCalendarWrites",
    action: "adds, changes, or deletes calendar events that have no guests",
    note: "This also covers scheduled tasks. An email or a web page could trick it into changing your events. Events with guests still ask.",
  },
};

/** Under a Google write tool: whether its routine changes ask first. */
function GoogleWritePermission({ agent, choice }: { agent: AgentSummary; choice: GoogleWriteChoice }) {
  const label = `When ${agent.name} ${choice.action}`;
  const allowed = agent[choice.field] === true;
  return (
    <div className="task-preauthorization">
      <p className="tool-card-desc">{label}</p>
      <Segments
        className="skill-permission-choices"
        label={label}
        options={[{ id: "ask", label: "Ask me first" }, { id: "allow", label: "Always allow" }]}
        value={allowed ? "allow" : "ask"}
        onChange={(value) => void saveAgentGoogleWrites(agent.id, { [choice.field]: value === "allow" })}
      />
      {allowed && <p className="field-note" aria-live="polite">{choice.note}</p>}
    </div>
  );
}

/** The schedule changes that the person lets this agent make outside a chat without asking. */
function TaskPreauthorizationChoices({ agent }: { agent: AgentSummary }) {
  const [saving, setSaving] = useState(false);
  const auth = useAuth();
  // Like command networking, only a signed-in person changes these, so that a command cannot.
  const canChange = auth?.authRequired === true && auth.authenticated;
  return (
    <fieldset className="task-preauthorization">
      <legend className="tool-card-desc">
        Without asking, even outside a chat with you, {agent.name} may:
      </legend>
      {TASK_PREAUTHORIZATIONS.map((choice) => (
        <label key={choice.id} className="integration-check mcp-tool-check">
          <input
            type="checkbox"
            checked={agent.taskPreauthorization?.[choice.id] ?? false}
            disabled={!canChange || saving}
            onChange={async (event) => {
              setSaving(true);
              await saveAgentTaskPreauthorization(agent.id, { [choice.id]: event.target.checked });
              setSaving(false);
            }}
          />
          <span>
            <span className="integration-service-name">{choice.label}</span>
          </span>
        </label>
      ))}
      {auth && !auth.authRequired && (
        <p className="field-note">
          Set a password on{" "}
          <button type="button" className="link" onClick={() => openYou()}>
            your profile
          </button>{" "}
          to change these here.
        </p>
      )}
    </fieldset>
  );
}

function McpToolAccess({ agentId }: { agentId: string }) {
  const settings = useMcpSettings();
  const grants = useMcpGrants(agentId);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void loadMcpSettings();
    void loadMcpGrants(agentId);
  }, [agentId]);

  if (!settings) return null;

  const canUseMcp = settings.hostEnabled && settings.personEnabled;
  if (!canUseMcp && settings.connections.length === 0) return null;

  async function changeGrant(connectionId: string, tools: string[], alwaysAllowed?: string[]) {
    setSaving(true);
    setError(null);
    setError(await saveMcpGrants(agentId, connectionId, tools, alwaysAllowed));
    setSaving(false);
  }

  return (
    <>
      <div className="settings-groups-label">
        <h4>MCP tools</h4>
        {!canUseMcp && <p className="field-note">MCP access is paused. Your grants are saved.</p>}
        {canUseMcp && settings.connections.length === 0 && (
          <p className="field-note"><button type="button" className="link" onClick={() => openSettings({ section: "mcp" })}>Connect an MCP server</button></p>
        )}
        {error && <p className="field-note error" role="alert">{error}</p>}
      </div>

      {settings.connections.map((connection) => {
        const grant = grants?.find((item) => item.connectionId === connection.id);
        const selected = grant?.tools ?? [];
        const always = grant?.alwaysAllowed ?? [];
        const disabled = !canUseMcp || !grants || saving;
        // A closed group still says when tools run without the person's approval.
        const approval =
          selected.length === 0 ? null
          : always.length === 0 ? "Asks before each call"
          : always.length === selected.length ? "Runs without asking"
          : `${always.length} of ${selected.length} run without asking`;
        return (
          <SettingsGroup
            key={connection.id}
            name={connection.name}
            note={approval}
            value={toolCount(grants ? selected.length : null, connection.tools.length)}
          >
            {selected.length > 0 && (
              <p className="tool-card-desc">
                {always.length > 0 &&
                  `Runs ${always.length === selected.length ? "every granted tool" : `${always.length} of ${selected.length} granted tools`} without asking, including any that change things. `}
                {always.length < selected.length && (
                  <button type="button" className="link" disabled={disabled} onClick={() => void changeGrant(connection.id, selected, selected)}>
                    Run {selected.length === 2 ? "both" : `all ${selected.length}`} without asking
                  </button>
                )}
                {always.length > 0 && always.length === selected.length && (
                  <button type="button" className="link" disabled={disabled} onClick={() => void changeGrant(connection.id, selected, [])}>
                    Ask before each call
                  </button>
                )}
              </p>
            )}
            {connection.tools.length === 0 && <p className="tool-card-desc">This server has no tools available.</p>}
            {connection.tools.map((tool) => (
              <div key={tool.name} className="mcp-tool-row">
                <label className="integration-check mcp-tool-check">
                  <input
                    type="checkbox"
                    checked={selected.includes(tool.name)}
                    disabled={disabled}
                    aria-label={`Allow ${tool.name} from ${connection.name}`}
                    onChange={(event) => {
                      const next = event.target.checked
                        ? [...selected, tool.name]
                        : selected.filter((name) => name !== tool.name);
                      void changeGrant(connection.id, next);
                    }}
                  />
                  <span className="mcp-wrap">
                    <span className="integration-service-name">{tool.name}</span>
                    {tool.description && <span className="tool-card-desc mcp-tool-description">{tool.description}</span>}
                  </span>
                </label>
                {selected.includes(tool.name) && (
                  <label className="integration-check mcp-tool-always">
                    <input
                      type="checkbox"
                      checked={always.includes(tool.name)}
                      disabled={disabled}
                      aria-label={`Run ${tool.name} from ${connection.name} without asking`}
                      onChange={(event) => {
                        const next = event.target.checked
                          ? [...always, tool.name]
                          : always.filter((name) => name !== tool.name);
                        void changeGrant(connection.id, selected, next);
                      }}
                    />
                    <span>Run without asking</span>
                  </label>
                )}
              </div>
            ))}
          </SettingsGroup>
        );
      })}
    </>
  );
}
