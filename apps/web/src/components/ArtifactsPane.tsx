import type { AgentArtifact, AgentSummary } from "@skishes/protocol";
import { useEffect, useState } from "react";
import { closeAgentPanel, loadAgentArtifacts, openThread, useAgentArtifacts } from "../store.ts";
import { FileCard } from "./Attachments.tsx";
import { SearchField } from "./SearchField.tsx";
import { WorkspaceBrowser } from "./WorkspaceBrowser.tsx";
import { formatDayTime } from "../dates.ts";
import { EmptyState } from "./EmptyState.tsx";

export function ArtifactsPane({ agent }: { agent: AgentSummary }) {
  const data = useAgentArtifacts(agent.id);
  const [tab, setTab] = useState<"delivered" | "workspace">("delivered");
  const [query, setQuery] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const [workspaceReload, setWorkspaceReload] = useState(0);

  useEffect(() => {
    void loadAgentArtifacts(agent.id);
  }, [agent.id]);

  const refresh = async () => {
    setRefreshing(true);
    setWorkspaceReload((n) => n + 1);
    await loadAgentArtifacts(agent.id);
    setRefreshing(false);
  };

  const openSourceThread = (threadId: string) => {
    closeAgentPanel();
    openThread(threadId);
  };

  const delivered = data?.delivered ?? [];
  const needle = query.trim().toLowerCase();
  const filteredDelivered = needle
    ? delivered.filter(
        (item) => item.name.toLowerCase().includes(needle) || item.threadTitle.toLowerCase().includes(needle),
      )
    : delivered;

  return (
    <div className="drawer-scroll artifacts-pane">
      <div className="artifacts-toolbar">
        <div className="artifact-subtabs" role="tablist" aria-label="Artifact source">
          <button
            type="button"
            role="tab"
            aria-selected={tab === "delivered"}
            className={tab === "delivered" ? "active" : ""}
            onClick={() => setTab("delivered")}
          >
            Delivered
            <span className="sidebar-count">{delivered.length}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "workspace"}
            className={tab === "workspace" ? "active" : ""}
            onClick={() => setTab("workspace")}
          >
            Workspace
          </button>
        </div>

        <div className="artifacts-controls">
          <SearchField
            size="compact"
            className="artifact-filter"
            value={query}
            onChange={setQuery}
            placeholder={tab === "workspace" ? "Search workspace…" : "Filter files…"}
            aria-label={tab === "workspace" ? "Search the whole workspace" : "Filter files"}
          />
          <button type="button" className="button proposal-btn" disabled={refreshing} onClick={() => void refresh()}>
            Refresh
          </button>
        </div>
      </div>

      {tab === "delivered" ? (
        <>
          <p className="tasks-intro">
            Files that {agent.name} attached to its replies. Deleting a thread removes its delivered copy here while
            keeping files inside the Skish&apos;s workspace.
          </p>
          {filteredDelivered.length === 0 ? (
            <EmptyState size="inline">
              {delivered.length === 0 ? `No delivered artifacts from ${agent.name} yet.` : "No matching artifacts."}
            </EmptyState>
          ) : (
            <div className="artifact-list">
              {filteredDelivered.map((item) => (
                <DeliveredArtifactCard key={item.id} item={item} onOpenThread={openSourceThread} />
              ))}
            </div>
          )}
        </>
      ) : (
        <>
          <p className="tasks-intro">
            Files that {agent.name} keeps in its workspace across runs (outputs, state, notes, and scripts).
          </p>
          <WorkspaceBrowser agent={agent} query={query} reload={workspaceReload} onClearQuery={() => setQuery("")} />
        </>
      )}
    </div>
  );
}

function DeliveredArtifactCard({
  item,
  onOpenThread,
}: {
  item: AgentArtifact;
  onOpenThread: (threadId: string) => void;
}) {
  return (
    <FileCard
      article
      file={item}
      meta={
        <>
          {formatDayTime(item.createdAt)} ·{" "}
          <button type="button" className="link artifact-thread-link" onClick={() => onOpenThread(item.threadId)}>
            {item.threadTitle}
          </button>
        </>
      }
    />
  );
}
