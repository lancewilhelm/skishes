import {
  WORKSPACE_SEARCH_DEPTH,
  WORKSPACE_SEARCH_LIMIT,
  WORKSPACE_TEXT_PREVIEW_BYTES,
  type AgentSummary,
  type WorkspaceEntry,
  type WorkspaceFile,
  type WorkspaceListing,
  type WorkspaceSearchResult,
} from "@skishes/protocol";
import { useEffect, useMemo, useState } from "react";
import { confirmAction } from "../confirm.ts";
import { renderMarkdown } from "../markdown.ts";
import {
  deleteAgentWorkspaceFile,
  listAgentWorkspace,
  readAgentWorkspaceText,
  searchAgentWorkspace,
} from "../store.ts";
import { DownloadLink, fileTypeLabel, formatFileSize } from "./Attachments.tsx";
import { Icon } from "./Icon.tsx";
import { MarkdownBody } from "./MarkdownBody.tsx";
import { errorMessage } from "../errors.ts";

const SEARCH_DELAY_MS = 200;

export function formatDate(ms: number): string {
  return new Date(ms).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

type PreviewKind = "markdown" | "text" | "image" | "html" | "pdf" | "none";

const MARKDOWN_EXTENSIONS = new Set(["md", "markdown", "mdown", "mkd"]);
const IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "gif", "webp", "svg", "avif", "bmp", "ico"]);
const TEXT_EXTENSIONS = new Set([
  "txt", "text", "log", "csv", "tsv", "json", "jsonl", "ndjson", "yaml", "yml", "toml", "ini", "cfg", "conf",
  "env", "xml", "rss", "atom", "js", "mjs", "cjs", "jsx", "ts", "mts", "cts", "tsx", "css", "scss", "less",
  "py", "rb", "go", "rs", "java", "kt", "swift", "c", "h", "cc", "cpp", "hpp", "cs", "php", "pl", "lua",
  "r", "sql", "sh", "bash", "zsh", "fish", "ps1", "bat", "vue", "svelte", "graphql", "proto", "tex",
  "diff", "patch", "srt", "vtt", "ics", "vcf", "gitignore", "dockerignore", "editorconfig", "lock",
]);
const TEXT_FILENAMES = new Set(["dockerfile", "makefile", "license", "readme", "procfile", "gemfile", "justfile"]);

function extension(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot >= 0 ? name.slice(dot + 1).toLowerCase() : "";
}

/** How the browser shows a file, chosen by its name so that code and YAML count as text. */
function previewKind(file: WorkspaceFile): PreviewKind {
  const ext = extension(file.name);
  if (MARKDOWN_EXTENSIONS.has(ext)) return "markdown";
  if (IMAGE_EXTENSIONS.has(ext)) return "image";
  if (ext === "html" || ext === "htm") return "html";
  if (ext === "pdf") return "pdf";
  if (TEXT_EXTENSIONS.has(ext) || TEXT_FILENAMES.has(file.name.toLowerCase())) return "text";
  if (file.mimeType.startsWith("text/") || file.mimeType === "application/json") return "text";
  return "none";
}

function parentFolder(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash >= 0 ? path.slice(0, slash) : "";
}

/**
 * The agent's workspace as folders and files. Without a search, it shows one folder at a
 * time. With one, it shows matching names from the whole workspace, so that a person can
 * find a file without knowing which folder the agent put it in.
 */
export function WorkspaceBrowser({
  agent,
  query,
  reload,
  onClearQuery,
}: {
  agent: AgentSummary;
  query: string;
  /** Changes when the person presses Refresh. */
  reload: number;
  onClearQuery: () => void;
}) {
  const [folder, setFolder] = useState("");
  const [hidden, setHidden] = useState(false);
  const [selected, setSelected] = useState<WorkspaceFile | null>(null);
  const [listing, setListing] = useState<WorkspaceListing | null>(null);
  const [failed, setFailed] = useState(false);
  const [results, setResults] = useState<WorkspaceSearchResult | null>(null);
  const [localReload, setLocalReload] = useState(0);
  const needle = query.trim();

  useEffect(() => {
    let current = true;
    void listAgentWorkspace(agent.id, folder, hidden).then((next) => {
      if (!current) return;
      setListing(next);
      setFailed(next === null);
    });
    return () => {
      current = false;
    };
  }, [agent.id, folder, hidden, reload, localReload]);

  useEffect(() => {
    if (!needle) {
      setResults(null);
      return;
    }
    let current = true;
    const timer = setTimeout(() => {
      void searchAgentWorkspace(agent.id, needle, hidden).then((next) => {
        if (current) setResults(next);
      });
    }, SEARCH_DELAY_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [agent.id, needle, hidden, reload, localReload]);

  const openFolder = (path: string) => {
    setSelected(null);
    setFolder(path);
    if (needle) onClearQuery();
  };

  const open = (entry: WorkspaceEntry) => {
    if (entry.kind === "folder") openFolder(entry.path);
    else setSelected(entry);
  };

  const removed = () => {
    setSelected(null);
    setLocalReload((n) => n + 1);
  };

  const crumbsFor = selected ? parentFolder(selected.path) : folder;

  return (
    <div className="workspace-browser">
      <div className="workspace-bar">
        {needle && !selected ? (
          <p className="workspace-crumbs" aria-live="polite">
            Results for “{needle}” in all folders
          </p>
        ) : (
          <Breadcrumbs path={crumbsFor} file={selected?.name ?? null} onOpen={openFolder} />
        )}
        <label className="workspace-hidden-toggle">
          <input type="checkbox" checked={hidden} onChange={(e) => setHidden(e.target.checked)} />
          Show hidden
        </label>
      </div>

      {selected ? (
        <FilePreview key={selected.path} agentId={agent.id} file={selected} onBack={() => setSelected(null)} onDeleted={removed} />
      ) : needle ? (
        <SearchResults results={results} onOpen={open} />
      ) : failed ? (
        <p className="memory-empty">
          This folder could not be opened.{" "}
          {folder && (
            <button type="button" className="link" onClick={() => openFolder("")}>
              Go to the top of the workspace
            </button>
          )}
        </p>
      ) : listing === null || listing.path !== folder ? (
        <p className="memory-empty">Loading…</p>
      ) : (
        <FolderView listing={listing} agentName={agent.name} onOpen={open} onUp={() => openFolder(parentFolder(folder))} />
      )}
    </div>
  );
}

function Breadcrumbs({ path, file, onOpen }: { path: string; file: string | null; onOpen: (path: string) => void }) {
  const parts = path ? path.split("/") : [];
  return (
    <nav className="workspace-crumbs" aria-label="Folder">
      <ol>
        <li>
          {parts.length === 0 && !file ? (
            <span aria-current="page">Workspace</span>
          ) : (
            <button type="button" className="link" onClick={() => onOpen("")}>
              Workspace
            </button>
          )}
        </li>
        {parts.map((part, index) => {
          const target = parts.slice(0, index + 1).join("/");
          const last = index === parts.length - 1 && !file;
          return (
            <li key={target}>
              {last ? (
                <span aria-current="page">{part}</span>
              ) : (
                <button type="button" className="link" onClick={() => onOpen(target)}>
                  {part}
                </button>
              )}
            </li>
          );
        })}
        {file && (
          <li>
            <span aria-current="page">{file}</span>
          </li>
        )}
      </ol>
    </nav>
  );
}

function FolderView({
  listing,
  agentName,
  onOpen,
  onUp,
}: {
  listing: WorkspaceListing;
  agentName: string;
  onOpen: (entry: WorkspaceEntry) => void;
  onUp: () => void;
}) {
  return (
    <>
      {listing.truncated && (
        <p className="field-note">
          Showing the first {listing.entries.length} of {listing.total} items in this folder.
        </p>
      )}
      <ul className="workspace-list">
        {listing.path && (
          <li>
            <button type="button" className="workspace-row" onClick={onUp}>
              <span className="workspace-row-icon" aria-hidden="true">
                <Icon name="back" size={17} />
              </span>
              <span className="workspace-row-text">
                <span className="workspace-row-name">Up one folder</span>
              </span>
            </button>
          </li>
        )}
        {listing.entries.map((entry) => (
          <li key={entry.path}>
            <EntryRow entry={entry} onOpen={onOpen} />
          </li>
        ))}
      </ul>
      {listing.entries.length === 0 && (
        <p className="memory-empty">
          {listing.path ? "This folder is empty." : `No files in ${agentName}'s workspace yet.`}
        </p>
      )}
    </>
  );
}

function SearchResults({ results, onOpen }: { results: WorkspaceSearchResult | null; onOpen: (entry: WorkspaceEntry) => void }) {
  if (!results) return <p className="memory-empty">Searching…</p>;
  return (
    <>
      {results.entries.length === 0 ? (
        <p className="memory-empty">No matching files or folders.</p>
      ) : (
        <ul className="workspace-list">
          {results.entries.map((entry) => (
            <li key={entry.path}>
              <EntryRow entry={entry} onOpen={onOpen} showFolder />
            </li>
          ))}
        </ul>
      )}
      {results.truncated && (
        <p className="field-note">
          The search stops after {WORKSPACE_SEARCH_LIMIT} matches, skips tool folders such as{" "}
          <code>node_modules</code>, and looks at most {WORKSPACE_SEARCH_DEPTH} folders deep, so it may have missed
          some. Open a folder to see everything in it.
        </p>
      )}
    </>
  );
}

function EntryRow({
  entry,
  onOpen,
  showFolder = false,
}: {
  entry: WorkspaceEntry;
  onOpen: (entry: WorkspaceEntry) => void;
  showFolder?: boolean;
}) {
  const folder = showFolder ? parentFolder(entry.path) : "";
  const meta =
    entry.kind === "folder"
      ? `Folder · ${formatDate(entry.modifiedAt)}`
      : `${fileTypeLabel(entry.mimeType, entry.name)} · ${formatFileSize(entry.sizeBytes)} · ${formatDate(entry.modifiedAt)}`;
  return (
    <button type="button" className="workspace-row" onClick={() => onOpen(entry)} title={entry.path}>
      <span className={`workspace-row-icon${entry.kind === "folder" ? " folder" : ""}`} aria-hidden="true">
        <Icon name={entry.kind === "folder" ? "folder" : "file"} size={17} />
      </span>
      <span className="workspace-row-text">
        <span className="workspace-row-name">{entry.name}</span>
        <span className="workspace-row-meta">
          {showFolder && <span className="workspace-row-folder">{folder ? `${folder}/` : "Workspace"} · </span>}
          {meta}
        </span>
      </span>
      {entry.kind === "folder" && (
        <span className="workspace-row-chevron" aria-hidden="true">
          <Icon name="chevron" size={15} />
        </span>
      )}
    </button>
  );
}

function FilePreview({
  agentId,
  file,
  onBack,
  onDeleted,
}: {
  agentId: string;
  file: WorkspaceFile;
  onBack: () => void;
  onDeleted: () => void;
}) {
  const kind = previewKind(file);
  const [busy, setBusy] = useState(false);

  const remove = async () => {
    const ok = await confirmAction({
      title: `Delete "${file.path}"?`,
      body: "Skishes deletes the file from this Skish's workspace.",
      confirmLabel: "Delete",
      danger: true,
    });
    if (!ok) return;
    setBusy(true);
    const deleted = await deleteAgentWorkspaceFile(agentId, file.path);
    setBusy(false);
    if (deleted) onDeleted();
  };

  return (
    <section className="workspace-preview" aria-label={`Preview of ${file.name}`}>
      <header className="workspace-preview-head">
        <button type="button" className="attachment-icon-link" onClick={onBack} aria-label="Back to folder" title="Back">
          <Icon name="back" size={17} />
        </button>
        <div className="workspace-preview-title">
          <span className="workspace-row-name">{file.name}</span>
          <span className="workspace-row-meta">
            {fileTypeLabel(file.mimeType, file.name)} · {formatFileSize(file.sizeBytes)} · {formatDate(file.modifiedAt)}
          </span>
        </div>
        <div className="attachment-actions">
          {(kind === "html" || kind === "image" || kind === "pdf") && (
            <a
              className="attachment-icon-link"
              href={file.url}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={`Open ${file.name} in a new tab`}
              title="Open in new tab"
            >
              <Icon name="external" size={15} />
            </a>
          )}
          <DownloadLink url={file.url} name={file.name} size={15} />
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
      </header>
      <PreviewBody agentId={agentId} file={file} kind={kind} />
    </section>
  );
}

function PreviewBody({ agentId, file, kind }: { agentId: string; file: WorkspaceFile; kind: PreviewKind }) {
  if (kind === "image") {
    return (
      <div className="workspace-preview-image">
        <img src={file.url} alt={file.name} />
      </div>
    );
  }
  if (kind === "html") {
    // The host serves workspace HTML as a sandboxed page with no network, as it does for widgets.
    return <iframe className="workspace-preview-frame" src={file.url} sandbox="allow-scripts allow-forms" title={file.name} />;
  }
  if (kind === "pdf") {
    return <iframe className="workspace-preview-frame" src={file.url} title={file.name} />;
  }
  if (kind === "none") {
    return <NoPreview file={file} reason="Skishes cannot show this kind of file here." />;
  }
  if (file.sizeBytes > WORKSPACE_TEXT_PREVIEW_BYTES) {
    return (
      <NoPreview
        file={file}
        reason={`This file is ${formatFileSize(file.sizeBytes)}. Skishes shows text files up to ${formatFileSize(WORKSPACE_TEXT_PREVIEW_BYTES)} here.`}
      />
    );
  }
  return <TextPreview agentId={agentId} file={file} markdown={kind === "markdown"} />;
}

function NoPreview({ file, reason }: { file: WorkspaceFile; reason: string }) {
  return (
    <div className="workspace-no-preview">
      <p>{reason}</p>
      <a className="button" href={`${file.url}&download=1`} download={file.name}>
        <Icon name="download" size={15} /> Download {file.name}
      </a>
    </div>
  );
}

function TextPreview({ agentId, file, markdown }: { agentId: string; file: WorkspaceFile; markdown: boolean }) {
  const [state, setState] = useState<{ text: string } | { error: string } | null>(null);

  useEffect(() => {
    let current = true;
    readAgentWorkspaceText(agentId, file.path).then(
      (text) => current && setState({ text }),
      (error: unknown) => current && setState({ error: errorMessage(error) }),
    );
    return () => {
      current = false;
    };
  }, [agentId, file.path, file.modifiedAt]);

  const html = useMemo(
    () => (markdown && state && "text" in state ? markdownWithWorkspaceImages(state.text, file.path, file.url) : null),
    [markdown, state, file.path, file.url],
  );

  if (!state) return <p className="memory-empty">Loading…</p>;
  if ("error" in state) return <p className="memory-empty">This file could not be read. {state.error}</p>;
  if (state.text.includes("\u0000")) {
    return <NoPreview file={file} reason="This file is not plain text." />;
  }
  if (html !== null) return <MarkdownBody html={html} className="workspace-preview-markdown" />;
  return (
    <pre className="workspace-preview-text">
      <code>{state.text}</code>
    </pre>
  );
}

/**
 * Renders a Markdown file, and points its relative images at the files beside it in the
 * workspace, so that a report that shows `chart.png` shows the chart.
 */
function markdownWithWorkspaceImages(text: string, path: string, fileUrl: string): string {
  const body = new DOMParser().parseFromString(renderMarkdown(text), "text/html").body;
  const base = parentFolder(path).split("/").filter(Boolean);
  for (const img of body.querySelectorAll("img[src]")) {
    const src = img.getAttribute("src") ?? "";
    if (/^([a-z][a-z0-9+.-]*:|\/|#|\?)/i.test(src)) continue;
    const parts = [...base];
    let inside = true;
    for (const part of decodeURIComponentSafe(src.split(/[?#]/)[0] ?? "").split("/")) {
      if (part === "" || part === ".") continue;
      if (part === "..") inside = parts.pop() !== undefined && inside;
      else parts.push(part);
    }
    if (!inside || parts.length === 0) {
      img.removeAttribute("src");
      continue;
    }
    const url = new URL(fileUrl, window.location.origin);
    url.searchParams.set("path", parts.join("/"));
    img.setAttribute("src", url.pathname + url.search);
  }
  return body.innerHTML;
}

function decodeURIComponentSafe(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}
