import type { AgentArtifact, AgentSummary, WorkspaceFile } from "@skishes/protocol";
import { useEffect, useState } from "react";
import {
  closeAgentPanel,
  deleteAgentWorkspaceFile,
  loadAgentArtifacts,
  openThread,
  useAgentArtifacts,
} from "../store.ts";
import { FileCard } from "./Attachments.tsx";
import { Icon } from "./Icon.tsx";
import { confirmAction } from "../confirm.ts";

function formatDate(ms: number): string {
  return new Date(ms).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

export function ArtifactsPane({ agent }: { agent: AgentSummary }) {
  const data = useAgentArtifacts(agent.id);
  const [tab, setTab] = useState<"delivered" | "workspace">("delivered");
  const [query, setQuery] = useState("");
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    void loadAgentArtifacts(agent.id);
  }, [agent.id]);

  const refresh = async () => {
    setRefreshing(true);
    await loadAgentArtifacts(agent.id);
    setRefreshing(false);
  };

  const openSourceThread = (threadId: string) => {
    closeAgentPanel();
    openThread(threadId);
  };

  const delivered = data?.delivered ?? [];
  const workspace = data?.workspace ?? [];
  const needle = query.trim().toLowerCase();
  const filteredDelivered = needle
    ? delivered.filter(
        (item) => item.name.toLowerCase().includes(needle) || item.threadTitle.toLowerCase().includes(needle),
      )
    : delivered;
  const filteredWorkspace = needle
    ? workspace.filter((item) => item.path.toLowerCase().includes(needle))
    : workspace;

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
            <span className="sidebar-count">{workspace.length}</span>
          </button>
        </div>

        <div className="artifacts-controls">
          <input
            type="search"
            className="artifact-filter"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter files…"
            aria-label="Filter files"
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
            <p className="memory-empty">
              {delivered.length === 0 ? `No delivered artifacts from ${agent.name} yet.` : "No matching artifacts."}
            </p>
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
            Files kept in <code>~/.skishes/agents/{agent.id}/workspace/</code> across runs (outputs, state, notes, and
            scripts).
          </p>
          {data?.workspaceTruncated && (
            <p className="field-note">Showing the first {workspace.length} files in this workspace.</p>
          )}
          {filteredWorkspace.length === 0 ? (
            <p className="memory-empty">
              {workspace.length === 0 ? `No files in ${agent.name}'s workspace yet.` : "No matching workspace files."}
            </p>
          ) : (
            <div className="artifact-list">
              {filteredWorkspace.map((file) => (
                <WorkspaceFileCard key={file.path} agentId={agent.id} file={file} />
              ))}
            </div>
          )}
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
          {` · ${formatDate(item.createdAt)} · `}
          <button type="button" className="link artifact-thread-link" onClick={() => onOpenThread(item.threadId)}>
            {item.threadTitle}
          </button>
        </>
      }
    />
  );
}

function WorkspaceFileCard({ agentId, file }: { agentId: string; file: WorkspaceFile }) {
  const [busy, setBusy] = useState(false);

  const slash = file.path.lastIndexOf("/");
  const folder = slash >= 0 ? file.path.slice(0, slash + 1) : "";

  const remove = async () => {
    const ok = await confirmAction({
      title: `Delete "${file.path}"?`,
      body: "Skishes deletes the file from this Skish's workspace.",
      confirmLabel: "Delete",
      danger: true,
    });
    if (!ok) return;
    setBusy(true);
    await deleteAgentWorkspaceFile(agentId, file.path);
    setBusy(false);
  };

  return (
    <FileCard article file={file} label={file.path} folder={folder} meta={` · ${formatDate(file.modifiedAt)}`}>
      <button
        type="button"
        className="attachment-icon-link"
        disabled={busy}
        aria-label={`Delete ${file.path}`}
        title="Delete from workspace"
        onClick={() => void remove()}
      >
        <Icon name="trash" size={15} />
      </button>
    </FileCard>
  );
}
