import type { AgentArtifact, AgentSummary, WorkspaceFile } from "@skishes/protocol";
import { useEffect, useState } from "react";
import {
  closeAgentPanel,
  deleteAgentWorkspaceFile,
  loadAgentArtifacts,
  openThread,
  useAgentArtifacts,
} from "../store.ts";
import { downloadUrl, formatFileSize } from "./Attachments.tsx";
import { Icon } from "./Icon.tsx";
import { confirmAction } from "../confirm.ts";

const IMAGE_MIMES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
const INLINE_MIMES = new Set([
  "application/pdf",
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "text/plain",
  "text/markdown",
  "text/csv",
  "application/json",
]);

function typeLabel(mimeType: string, name: string): string {
  if (mimeType === "application/pdf") return "PDF";
  if (IMAGE_MIMES.has(mimeType)) return "Image";
  if (mimeType === "text/markdown") return "Markdown";
  if (mimeType === "text/html") return "HTML";
  if (mimeType === "text/csv") return "CSV";
  if (mimeType === "application/json") return "JSON";
  if (mimeType === "text/plain") return "Text";
  const dot = name.lastIndexOf(".");
  if (dot > 0 && dot < name.length - 1) return name.slice(dot + 1).toUpperCase();
  return "File";
}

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
  const isPdf = item.mimeType === "application/pdf";
  const isImage = IMAGE_MIMES.has(item.mimeType);
  const canPreview = isPdf || isImage;
  const canOpenInline = INLINE_MIMES.has(item.mimeType);
  const [previewOpen, setPreviewOpen] = useState(false);

  return (
    <article className="artifact-card">
      <div className="attachment-row">
        <span className="attachment-icon" aria-hidden="true">
          <Icon name="file" size={18} />
        </span>
        <div className="attachment-info">
          <span className="attachment-name" title={item.name}>
            {item.name}
          </span>
          <span className="attachment-meta">
            {typeLabel(item.mimeType, item.name)} · {formatFileSize(item.sizeBytes)} · {formatDate(item.createdAt)} ·{" "}
            <button type="button" className="link artifact-thread-link" onClick={() => onOpenThread(item.threadId)}>
              {item.threadTitle}
            </button>
          </span>
        </div>
        <div className="attachment-actions">
          {canPreview && (
            <button
              type="button"
              className="attachment-btn"
              aria-expanded={previewOpen}
              onClick={() => setPreviewOpen((v) => !v)}
            >
              {previewOpen ? "Hide" : "Preview"}
            </button>
          )}
          {canOpenInline && (
            <a
              className="attachment-icon-link"
              href={item.url}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={`Open ${item.name}`}
              title="Open in new tab"
            >
              <Icon name="external" size={15} />
            </a>
          )}
          <a
            className="attachment-icon-link"
            href={downloadUrl(item.url)}
            download={item.name}
            aria-label={`Download ${item.name}`}
            title="Download"
          >
            <Icon name="download" size={15} />
          </a>
        </div>
      </div>

      {previewOpen && isPdf && (
        <div className="attachment-preview">
          <iframe className="attachment-pdf" src={item.url} title={item.name} />
        </div>
      )}
      {previewOpen && isImage && (
        <div className="attachment-preview artifact-image-preview">
          <img src={item.url} alt={item.name} />
        </div>
      )}
    </article>
  );
}

function WorkspaceFileCard({ agentId, file }: { agentId: string; file: WorkspaceFile }) {
  const isPdf = file.mimeType === "application/pdf";
  const isImage = IMAGE_MIMES.has(file.mimeType);
  const canPreview = isPdf || isImage;
  const canOpenInline = INLINE_MIMES.has(file.mimeType);
  const [previewOpen, setPreviewOpen] = useState(false);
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
    <article className="artifact-card">
      <div className="attachment-row">
        <span className="attachment-icon" aria-hidden="true">
          <Icon name="file" size={18} />
        </span>
        <div className="attachment-info">
          <span className="attachment-name" title={file.path}>
            {folder && <span className="artifact-folder">{folder}</span>}
            {file.name}
          </span>
          <span className="attachment-meta">
            {typeLabel(file.mimeType, file.name)} · {formatFileSize(file.sizeBytes)} · {formatDate(file.modifiedAt)}
          </span>
        </div>
        <div className="attachment-actions">
          {canPreview && (
            <button
              type="button"
              className="attachment-btn"
              aria-expanded={previewOpen}
              onClick={() => setPreviewOpen((v) => !v)}
            >
              {previewOpen ? "Hide" : "Preview"}
            </button>
          )}
          {canOpenInline && (
            <a
              className="attachment-icon-link"
              href={file.url}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={`Open ${file.path}`}
              title="Open in new tab"
            >
              <Icon name="external" size={15} />
            </a>
          )}
          <a
            className="attachment-icon-link"
            href={downloadUrl(file.url)}
            download={file.name}
            aria-label={`Download ${file.path}`}
            title="Download"
          >
            <Icon name="download" size={15} />
          </a>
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
        </div>
      </div>

      {previewOpen && isPdf && (
        <div className="attachment-preview">
          <iframe className="attachment-pdf" src={file.url} title={file.path} />
        </div>
      )}
      {previewOpen && isImage && (
        <div className="attachment-preview artifact-image-preview">
          <img src={file.url} alt={file.path} />
        </div>
      )}
    </article>
  );
}
