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
import { AgentWebPermission } from "./WebPermissionChoice.tsx";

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

  const renderToolCard = (tool: SkishesToolDefinition) => {
    const enabled = agent.tools[tool.id] ?? tool.defaultEnabled;
    const isDefault = enabled === tool.defaultEnabled;
    const missingService =
      tool.integration && google?.connected && !google.services.includes(tool.integration)
        ? GOOGLE_SERVICES.find((service) => service.id === tool.integration)?.name
        : null;
    return (
      <article key={tool.id} className={`tool-card${enabled ? "" : " disabled"}`}>
        <div className="tool-card-top">
          <div className="tool-card-title">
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
      </article>
    );
  };

  return (
    <div className="drawer-scroll tools-pane">
      <section className="tools-section">
        <div className="tools-head">
          <h3 className="tools-section-title">Skishes tools</h3>
          {hasCustom && (
            <button
              type="button"
              className="button proposal-btn"
              disabled={busyId !== null}
              onClick={() => void resetDefaults()}
            >
              Reset defaults
            </button>
          )}
        </div>

        <div className="tool-list">
          {coreTools.map(renderToolCard)}
          <ComputerPermission key={agent.id} agent={agent} />
        </div>
      </section>

      <section className="tools-section">
        <div className="tools-head">
          <h3 className="tools-section-title">Integrations</h3>
          {google?.connected && <span className="status ok">Google: {google.email ?? "Connected"}</span>}
          {google && !google.connected && (
            <p className="field-note"><button type="button" className="link" onClick={() => openSettings({ section: "google" })}>Connect Google</button></p>
          )}
        </div>

        <div className="tool-list">{integrationTools.map(renderToolCard)}</div>
      </section>

      <McpToolAccess agentId={agent.id} />

      <section className="tools-section">
        <h3 className="tools-section-title">Built-in tools</h3>

        <div className="tool-list">
          {builtIn.map((cap) => {
            const enabled = cap.status !== "off";
            return (
              <article key={cap.id} className={`tool-card${enabled ? "" : " disabled"}`}>
                <div className="tool-card-top">
                  <div className="tool-card-title">
                    <h4>
                      {cap.name}
                      {!enabled && <span className="proposal-pill subtle">Restricted</span>}
                    </h4>
                    <p className="tool-card-desc">{cap.description}</p>
                  </div>
                  <div className="tool-card-controls">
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
        </div>

        {auth && !auth.authRequired && (
          <p className="field-note">
            Set a password on{" "}
            <button type="button" className="link" onClick={() => openYou()}>
              your profile
            </button>{" "}
            to turn these on or off here.
          </p>
        )}
      </section>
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
    <section className="tools-section">
      <div>
        <h3 className="tools-section-title">MCP tools</h3>
        {!canUseMcp && <p className="tasks-intro">MCP access is paused. Your grants are saved.</p>}
        {canUseMcp && settings.connections.length === 0 && (
          <p className="field-note"><button type="button" className="link" onClick={() => openSettings({ section: "mcp" })}>Connect an MCP server</button></p>
        )}
      </div>

      {error && <p className="field-note error" role="alert">{error}</p>}

      {settings.connections.length > 0 && (
        <div className="tool-list">
          {settings.connections.map((connection) => {
            const grant = grants?.find((item) => item.connectionId === connection.id);
            const selected = grant?.tools ?? [];
            const always = grant?.alwaysAllowed ?? [];
            const disabled = !canUseMcp || !grants || saving;
            return (
              <article key={connection.id} className="tool-card">
                <div className="tool-card-title">
                  <h4 className="mcp-wrap">{connection.name}</h4>
                </div>
                {selected.length > 0 && (
                  <p className="tool-card-desc">
                    {always.length > 0
                      ? `Runs ${always.length === selected.length ? "every granted tool" : `${always.length} of ${selected.length} granted tools`} without asking, including any that change things.`
                      : "Asks before each call."}{" "}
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
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
