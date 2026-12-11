import type { AgentSummary, SkillChoice, SkillPreview, SkillPreviewResult, SkillSearchResponse, SkillSource, SkillSummary } from "@skishes/protocol";
import { type FormEvent, useEffect, useRef, useState } from "react";
import {
  deleteSkill,
  fetchSkill,
  installSkill,
  loadSkills,
  previewSkillSource,
  previewSkillUpload,
  saveSkill,
  searchSkillRegistries,
  setAgentSkill,
  useStore,
} from "../store.ts";
import { AgentAvatar } from "./AgentAvatar.tsx";
import { Icon } from "./Icon.tsx";

const NEW_SKILL = `---
name: my-skill
description: What this skill does, and when an agent should use it.
---

# My skill

## When to use

## Steps

1.

## Pitfalls
`;

type Editing = { name: string | null; content: string; error: string | null };

/** What the install box shows under the search field. */
type Found =
  | { kind: "results"; query: string; response: SkillSearchResponse }
  | { kind: "choices"; choices: SkillChoice[] }
  | { kind: "preview"; preview: SkillPreview };

// An address, owner/repo, or a ClawHub @owner/slug installs; anything else searches the registries.
const looksLikeSource = (text: string) => /^[a-z]+:\/\//i.test(text) || /^@?[\w.-]+\/[\w.-]+/.test(text) || /^clawhub:/i.test(text);

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** The person's skill library: add, edit, and delete skills, and turn each one on for agents. */
export function SkillsPane() {
  const skills = useStore((s) => s.skills);
  const agents = useStore((s) => s.agents);
  const currentAgentId = useStore((s) => s.view.agentId);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<Found | null>(null);
  const [finding, setFinding] = useState(false);
  const [findError, setFindError] = useState<string | null>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const current = agents.find((agent) => agent.id === currentAgentId);

  useEffect(() => {
    void loadSkills();
  }, []);

  // A new skill turns on for the agent that is open, so a person can use it right away.
  const turnOnForCurrent = async (name: string) => {
    if (current && !current.skills.includes(name)) await setAgentSkill(current.id, name, true);
  };

  const edit = async (name: string) => {
    setBusy(true);
    const skill = await fetchSkill(name);
    setBusy(false);
    if (skill) setEditing({ name, content: skill.content, error: null });
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!editing || busy) return;
    setBusy(true);
    try {
      const skill = await saveSkill(editing.name, editing.content);
      if (!editing.name) await turnOnForCurrent(skill.name);
      setEditing(null);
    } catch (error) {
      setEditing({ ...editing, error: error instanceof Error ? error.message : String(error) });
    } finally {
      setBusy(false);
    }
  };

  // Each step replaces what the box shows: results, then choices, then a preview.
  const run = async (step: () => Promise<Found | null>) => {
    setFinding(true);
    setFindError(null);
    try {
      const next = await step();
      if (next) setFound(next);
    } catch (error) {
      setFindError(errorText(error));
    } finally {
      setFinding(false);
    }
  };

  const fromResult = (result: SkillPreviewResult): Found =>
    result.kind === "choices" ? { kind: "choices", choices: result.choices } : { kind: "preview", preview: result.preview };

  const review = (source: string) => run(async () => fromResult(await previewSkillSource(source)));

  const find = (event: FormEvent) => {
    event.preventDefault();
    const text = query.trim();
    if (!text || finding) return;
    if (looksLikeSource(text)) void review(text);
    else void run(async () => ({ kind: "results", query: text, response: await searchSkillRegistries(text) }));
  };

  const upload = (list: FileList | null) => {
    if (!list || list.length === 0) return;
    const files = Array.from(list).map((file) => ({ path: file.webkitRelativePath || file.name, file }));
    void run(async () => fromResult(await previewSkillUpload(files)));
  };

  const install = async (preview: SkillPreview) => {
    setFinding(true);
    setFindError(null);
    try {
      const skill = await installSkill({ id: preview.id, replace: preview.existing, acceptRisk: preview.scan.verdict === "dangerous" });
      if (!preview.existing) await turnOnForCurrent(skill.name);
      setQuery("");
      setFound(null);
    } catch (error) {
      setFindError(errorText(error));
    } finally {
      setFinding(false);
    }
  };

  return (
    <div className="secrets-pane skills-pane">
      <div className="secrets-head">
        <div>
          <h3>Skills</h3>
          <p className="field-note">
            Skills are saved instructions for tasks, in the open Agent Skills format: a folder with a <code>SKILL.md</code> file
            and any scripts or notes that it uses. Turn a skill on for a Skish, then type <kbd>/</kbd> in the message box to
            use it, or let the Skish load it when a task matches. Skishes write and change skills when you ask them to.
          </p>
        </div>
      </div>

      <form className="skill-find" onSubmit={find} role="search">
        <label className="secret-field">
          <span className="secret-field-label">Install a skill</span>
          <div className="skill-find-row">
            <input
              type="text"
              value={query}
              placeholder="Search skills.sh and ClawHub, or paste a link"
              aria-label="Search skills.sh and ClawHub, or paste a link"
              spellCheck={false}
              autoComplete="off"
              disabled={finding}
              onChange={(event) => setQuery(event.target.value)}
            />
            <button type="submit" className="button" disabled={finding || !query.trim()}>
              {finding ? <Icon name="spinner" size={14} /> : <Icon name="search" size={14} />}
              {query.trim() && looksLikeSource(query.trim()) ? "Review" : "Search"}
            </button>
          </div>
        </label>
        <p className="field-note">
          Paste a GitHub repository or folder, a skills.sh or ClawHub page, a site with <code>/.well-known/skills/</code>, or a
          link to a <code>SKILL.md</code> file. Skishes scans each skill and shows it to you before it installs anything.
        </p>
        {findError && <p className="field-note error">{findError}</p>}
      </form>

      {found?.kind === "results" && found.query && (
        <SearchResults found={found} busy={finding} onReview={(ref) => void review(ref)} onClose={() => setFound(null)} />
      )}
      {found?.kind === "choices" && (
        <div className="skill-found" aria-label="Skills at this address">
          <div className="skill-found-head">
            <span>This address holds {found.choices.length} skills. Pick one to review.</span>
            <button type="button" className="icon-button" aria-label="Close" onClick={() => setFound(null)}>
              <Icon name="close" size={14} />
            </button>
          </div>
          {found.choices.map((choice) => (
            <div key={choice.ref} className="skill-found-item">
              <div className="skill-found-text">
                <strong>{choice.name}</strong>
                {choice.description && <span>{choice.description}</span>}
              </div>
              <button type="button" className="button" disabled={finding} onClick={() => void review(choice.ref)}>
                Review
              </button>
            </div>
          ))}
        </div>
      )}
      {found?.kind === "preview" && (
        <PreviewCard preview={found.preview} busy={finding} onInstall={() => void install(found.preview)} onCancel={() => setFound(null)} />
      )}

      {editing ? (
        <form className="secret-add-form skill-editor" onSubmit={(event) => void submit(event)}>
          <label className="secret-field">
            <span className="secret-field-label">{editing.name ? `SKILL.md for ${editing.name}` : "SKILL.md for a new skill"}</span>
            <textarea
              value={editing.content}
              spellCheck={false}
              autoFocus
              rows={18}
              disabled={busy}
              onChange={(event) => setEditing({ ...editing, content: event.target.value, error: null })}
            />
          </label>
          <p className="field-note">
            The frontmatter needs a <code>name</code> (lowercase letters, digits, and hyphens) and a <code>description</code> that
            says when to use the skill. Skishes see only the description until they load the skill.
          </p>
          {editing.error && <p className="field-note error">{editing.error}</p>}
          <div className="proposal-actions">
            <button type="submit" className="button primary" disabled={busy}>
              Save skill
            </button>
            <button type="button" className="button" disabled={busy} onClick={() => setEditing(null)}>
              Cancel
            </button>
          </div>
        </form>
      ) : (
        <div className="skill-actions">
          <button type="button" className="button" disabled={busy} onClick={() => setEditing({ name: null, content: NEW_SKILL, error: null })}>
            <Icon name="plus" size={14} />
            New skill
          </button>
          <button type="button" className="button" disabled={busy} onClick={() => folderInput.current?.click()}>
            <Icon name="upload" size={14} />
            Import a folder
          </button>
          <button type="button" className="button" disabled={busy} onClick={() => fileInput.current?.click()}>
            <Icon name="file" size={14} />
            Import SKILL.md
          </button>
          <input
            ref={folderInput}
            type="file"
            hidden
            multiple
            {...{ webkitdirectory: "" }}
            onChange={(event) => {
              upload(event.target.files);
              event.target.value = "";
            }}
          />
          <input
            ref={fileInput}
            type="file"
            hidden
            accept=".md,text/markdown"
            onChange={(event) => {
              upload(event.target.files);
              event.target.value = "";
            }}
          />
        </div>
      )}

      {skills.length === 0 ? (
        <p className="secrets-empty">
          No skills yet. Install one, make one here, import a skill folder, or ask a Skish to save a task that it worked out as a
          skill.
        </p>
      ) : (
        <div className="secrets-list">
          {skills.map((skill) => (
            <SkillRow
              key={skill.name}
              skill={skill}
              agents={agents}
              busy={busy || finding}
              onEdit={() => void edit(skill.name)}
              onUpdate={skill.source ? () => void review(skill.source!.ref) : undefined}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function SearchResults({
  found,
  busy,
  onReview,
  onClose,
}: {
  found: Extract<Found, { kind: "results" }>;
  busy: boolean;
  onReview: (ref: string) => void;
  onClose: () => void;
}) {
  const { results, errors } = found.response;
  return (
    <div className="skill-found" aria-label={`Skills that match ${found.query}`}>
      <div className="skill-found-head">
        <span>{results.length ? `Skills that match “${found.query}”` : `No skills match “${found.query}”.`}</span>
        <button type="button" className="icon-button" aria-label="Close" onClick={onClose}>
          <Icon name="close" size={14} />
        </button>
      </div>
      {errors.map((item) => (
        <p key={item.registry} className="field-note error">
          {registryName(item.registry)} did not answer: {item.error}
        </p>
      ))}
      {results.map((result) => (
        <div key={`${result.registry}:${result.ref}`} className="skill-found-item">
          <div className="skill-found-text">
            <strong>{result.name}</strong>
            {result.description && <span>{result.description}</span>}
            <span className="skill-found-meta">
              <a href={result.url} target="_blank" rel="noreferrer">
                {registryName(result.registry)}
              </a>
              {result.installs !== undefined && ` · ${result.installs.toLocaleString()} ${result.registry === "clawhub" ? "downloads" : "installs"}`}
            </span>
          </div>
          <button type="button" className="button" disabled={busy} onClick={() => onReview(result.ref)}>
            Review
          </button>
        </div>
      ))}
    </div>
  );
}

const VERDICTS: Record<SkillPreview["scan"]["verdict"], { title: string; body: string }> = {
  clean: {
    title: "The scan found no risky patterns.",
    body: "The scan looks for known risky patterns, so it cannot prove that a skill is safe. Read SKILL.md before you install it.",
  },
  caution: {
    title: "The scan found things to check.",
    body: "These can be normal for a skill that runs commands. Make sure that each one fits what the skill says it does.",
  },
  dangerous: {
    title: "The scan found patterns that can harm this computer or leak your data.",
    body: "Install this skill only if you wrote it or trust its author, and you understand each finding.",
  },
};

function PreviewCard({ preview, busy, onInstall, onCancel }: { preview: SkillPreview; busy: boolean; onInstall: () => void; onCancel: () => void }) {
  const verdict = VERDICTS[preview.scan.verdict];
  const size = preview.files.reduce((sum, file) => sum + file.size, 0);
  const action = preview.scan.verdict === "dangerous" ? "Install anyway" : preview.existing ? `Replace /${preview.name}` : "Install";
  return (
    <div className="skill-preview" aria-label={`Review ${preview.name}`}>
      <div className="secret-row-title">
        <span>/{preview.name}</span>
        {preview.source && (
          <a className="skill-source-link" href={preview.source.url} target="_blank" rel="noreferrer">
            {sourceLabel(preview.source)}
          </a>
        )}
      </div>
      <p className="skill-description">{preview.description}</p>
      <div className="secret-row-meta">
        <span title={preview.files.map((file) => file.path).join("\n")}>
          {preview.files.length === 1 ? "SKILL.md only" : `${preview.files.length} files`}, {formatBytes(size)}
        </span>
        {preview.source?.version && <span>· {shortVersion(preview.source)}</span>}
      </div>
      <div className={`skill-scan ${preview.scan.verdict}`} role="status">
        <strong>{verdict.title}</strong>
        <span>{verdict.body}</span>
        {preview.scan.findings.length > 0 && (
          <ul>
            {preview.scan.findings.map((finding, index) => (
              <li key={index} className={finding.severity}>
                <span className="skill-scan-where">
                  {finding.file}
                  {finding.line ? `:${finding.line}` : ""}
                </span>{" "}
                {finding.message}
                {finding.excerpt && <code>{finding.excerpt}</code>}
              </li>
            ))}
          </ul>
        )}
      </div>
      <details className="skill-preview-text">
        <summary>Read SKILL.md</summary>
        <pre>{preview.content}</pre>
      </details>
      {preview.existing && !preview.unchanged && (
        <p className="field-note">You already have a skill named {preview.name}. Installing replaces it, including any changes to it, and moves the current copy to Skishes' trash folder.</p>
      )}
      {preview.unchanged && <p className="field-note">This is the same as the copy that you have installed.</p>}
      <div className="proposal-actions">
        {!preview.unchanged && (
          <button type="button" className={`button ${preview.scan.verdict === "dangerous" ? "danger" : "primary"}`} disabled={busy} onClick={onInstall}>
            {action}
          </button>
        )}
        <button type="button" className="button" disabled={busy} onClick={onCancel}>
          {preview.unchanged ? "Close" : "Cancel"}
        </button>
      </div>
    </div>
  );
}

function registryName(registry: "skills.sh" | "clawhub"): string {
  return registry === "clawhub" ? "ClawHub" : "skills.sh";
}

function sourceLabel(source: SkillSource): string {
  const url = new URL(source.url);
  const path = url.pathname.replace(/\/tree\/[^/]+/, "").replace(/\/$/, "");
  return `${url.host.replace(/^www\./, "")}${path}`;
}

function shortVersion(source: SkillSource): string {
  return /^[0-9a-f]{40}$/.test(source.version ?? "") ? `commit ${source.version!.slice(0, 7)}` : `version ${source.version}`;
}

function formatBytes(bytes: number): string {
  return bytes < 1024 ? `${bytes} bytes` : bytes < 1024 * 1024 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function SkillRow({
  skill,
  agents,
  busy,
  onEdit,
  onUpdate,
}: {
  skill: SkillSummary;
  agents: AgentSummary[];
  busy: boolean;
  onEdit: () => void;
  onUpdate: (() => void) | undefined;
}) {
  const flags = [
    ...(skill.userInvocable ? [] : ["Hidden from the / menu"]),
    ...(skill.modelInvocable ? [] : ["Only when you invoke it"]),
  ];
  return (
    <div className="secret-row skill-row">
      <div className="secret-row-main">
        <div className="secret-row-title">
          <span>/{skill.name}</span>
        </div>
        {skill.problem ? (
          <p className="field-note error skill-problem">{skill.problem}</p>
        ) : (
          <p className="skill-description">{skill.description}</p>
        )}
        <div className="secret-row-meta">
          <span title={skill.files.join("\n") || undefined}>
            {skill.files.length === 0 ? "SKILL.md only" : `${skill.files.length + 1} files`}
          </span>
          <span>·</span>
          <span>Updated {new Date(skill.updatedAt).toLocaleDateString()}</span>
          {flags.map((flag) => (
            <span key={flag}>· {flag}</span>
          ))}
        </div>
        {skill.source && (
          <div className="secret-row-meta">
            <span>
              From{" "}
              <a className="skill-source-link" href={skill.source.url} target="_blank" rel="noreferrer">
                {sourceLabel(skill.source)}
              </a>
              {skill.source.version && `, ${shortVersion(skill.source)}`}
            </span>
          </div>
        )}
        {agents.length > 0 && (
          <div className="skill-agents" role="group" aria-label={`Skishes that use ${skill.name}`}>
            {agents.map((agent) => {
              const on = agent.skills.includes(skill.name);
              return (
                <button
                  key={agent.id}
                  type="button"
                  className={`skill-agent${on ? " on" : ""}`}
                  aria-pressed={on}
                  aria-label={`${agent.name} uses ${skill.name}`}
                  title={on ? `Turn ${skill.name} off for ${agent.name}` : `Turn ${skill.name} on for ${agent.name}`}
                  onClick={() => void setAgentSkill(agent.id, skill.name, !on)}
                >
                  <AgentAvatar agent={agent} size={18} state="idle" />
                  <span>{agent.name}</span>
                  {on && <Icon name="check" size={12} />}
                </button>
              );
            })}
          </div>
        )}
      </div>
      <div className="skill-row-buttons">
        {onUpdate && (
          <button type="button" className="icon-button" aria-label={`Update ${skill.name}`} title="Check for an update" disabled={busy} onClick={onUpdate}>
            <Icon name="refresh" size={15} />
          </button>
        )}
        <button type="button" className="icon-button" aria-label={`Edit ${skill.name}`} title="Edit SKILL.md" disabled={busy} onClick={onEdit}>
          <Icon name="edit" size={15} />
        </button>
        <button
          type="button"
          className="icon-button"
          aria-label={`Delete ${skill.name}`}
          title="Delete skill"
          disabled={busy}
          onClick={() => void deleteSkill(skill.name)}
        >
          <Icon name="trash" size={15} />
        </button>
      </div>
    </div>
  );
}
