import {
  GOOGLE_SERVICES,
  harnessToolsForAgent,
  STAF_TOOL_CATALOG,
  type AgentSummary,
  type StafToolDefinition,
  type StafToolId,
} from "@staf/protocol";
import { useEffect, useState } from "react";
import { loadIntegrations, openSettings, saveAgentTools, useIntegrations } from "../store.ts";

export function ToolsPane({ agent }: { agent: AgentSummary }) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const integrations = useIntegrations();

  useEffect(() => {
    if (!integrations) void loadIntegrations();
  }, [integrations]);

  const coreTools = STAF_TOOL_CATALOG.filter((tool) => !tool.integration);
  const integrationTools = STAF_TOOL_CATALOG.filter((tool) => Boolean(tool.integration));
  const hasCustom = STAF_TOOL_CATALOG.some((tool) => agent.tools[tool.id] !== tool.defaultEnabled);
  const harnessTools = harnessToolsForAgent(agent);
  const google = integrations?.google ?? null;

  const toggle = async (toolId: StafToolId, enabled: boolean) => {
    setBusyId(toolId);
    await saveAgentTools(agent.id, { [toolId]: enabled });
    setBusyId(null);
  };

  const resetDefaults = async () => {
    setBusyId("reset");
    const defaults = {} as Record<StafToolId, boolean>;
    for (const tool of STAF_TOOL_CATALOG) defaults[tool.id] = tool.defaultEnabled;
    await saveAgentTools(agent.id, defaults);
    setBusyId(null);
  };

  const renderToolCard = (tool: StafToolDefinition) => {
    const enabled = agent.tools[tool.id] ?? tool.defaultEnabled;
    const isDefault = enabled === tool.defaultEnabled;
    const missingService =
      tool.integration && google && !google.services.includes(tool.integration)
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
              <p className="field-note">Needs {missingService} on your Google connection in Settings → Integrations.</p>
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
      </article>
    );
  };

  return (
    <div className="drawer-scroll tools-pane">
      <section className="tools-section">
        <div className="tools-head">
          <div>
            <h3 className="tools-section-title">Staf tools</h3>
            <p className="tasks-intro">
              Built-in Staf tools available to {agent.name} across every provider. All default tools start enabled;
              turn off any tool that this agent should not use.
            </p>
          </div>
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

        <div className="tool-list">{coreTools.map(renderToolCard)}</div>
      </section>

      <section className="tools-section">
        <div className="tools-head">
          <div>
            <h3 className="tools-section-title">Integrations</h3>
            <p className="tasks-intro">
              Opt-in access to your connected personal integrations. Integrations are connected once in{" "}
              <button
                type="button"
                className="link artifact-thread-link"
                onClick={() => openSettings({ section: "integrations" })}
              >
                Settings → Integrations
              </button>{" "}
              and granted here per agent.
            </p>
          </div>
          {google && (
            <span className={`status ${google.connected ? "ok" : "warn"}`}>
              {google.connected ? `Google: ${google.email ?? "Connected"}` : "Google not connected"}
            </span>
          )}
        </div>

        <div className="tool-list">{integrationTools.map(renderToolCard)}</div>
      </section>

      <section className="tools-section">
        <div className="tools-head">
          <div>
            <h3 className="tools-section-title">Built-in {harnessTools.harnessLabel} tools</h3>
            <p className="tasks-intro">
              Provided by {agent.name}&apos;s default harness ({harnessTools.harnessLabel}). If you switch providers
              inside a thread, that provider&apos;s built-in tools apply instead.
            </p>
          </div>
        </div>

        {harnessTools.capabilities.length > 0 && (
          <div className="tool-list">
            {harnessTools.capabilities.map((cap) => (
              <article key={cap.id} className={`tool-card readonly${cap.status === "off" ? " disabled" : ""}`}>
                <div className="tool-card-top">
                  <div className="tool-card-title">
                    <h4>{cap.name}</h4>
                    <p className="tool-card-desc">{cap.description}</p>
                  </div>
                  <span className={`tool-status ${cap.status}`}>{cap.statusLabel}</span>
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
              </article>
            ))}
          </div>
        )}

        {harnessTools.disabledNote && <p className="field-note">{harnessTools.disabledNote}</p>}
        <p className="field-note">
          Harness access settings (<code>network</code>, <code>writableFolders</code>, and <code>harnessApps</code>)
          are edited in <code>~/.staf/agents/{agent.id}/agent.json</code>.
        </p>
      </section>
    </div>
  );
}
