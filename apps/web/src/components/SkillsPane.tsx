import type { AgentSummary, SkillSummary } from "@staf/protocol";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { deleteSkill, fetchSkill, importSkill, loadSkills, saveSkill, setAgentSkill, useStore } from "../store.ts";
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

/** The person's skill library: add, edit, and delete skills, and turn each one on for agents. */
export function SkillsPane() {
  const skills = useStore((s) => s.skills);
  const agents = useStore((s) => s.agents);
  const currentAgentId = useStore((s) => s.view.agentId);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [busy, setBusy] = useState(false);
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

  const upload = async (list: FileList | null) => {
    if (!list || list.length === 0) return;
    const files = Array.from(list).map((file) => ({ path: file.webkitRelativePath || file.name, file }));
    setBusy(true);
    const skill = await importSkill(files);
    if (skill) await turnOnForCurrent(skill.name);
    setBusy(false);
  };

  return (
    <div className="secrets-pane skills-pane">
      <div className="secrets-head">
        <div>
          <h3>Skills</h3>
          <p className="field-note">
            Skills are saved instructions for tasks, in the open Agent Skills format: a folder with a <code>SKILL.md</code> file
            and any scripts or notes that it uses. Turn a skill on for an agent, then type <kbd>/</kbd> in the message box to
            use it, or let the agent load it when a task matches. Agents can also write and improve skills.
          </p>
        </div>
      </div>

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
            says when to use the skill. Agents see only the description until they load the skill.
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
              void upload(event.target.files);
              event.target.value = "";
            }}
          />
          <input
            ref={fileInput}
            type="file"
            hidden
            accept=".md,text/markdown"
            onChange={(event) => {
              void upload(event.target.files);
              event.target.value = "";
            }}
          />
        </div>
      )}

      {skills.length === 0 ? (
        <p className="secrets-empty">
          No skills yet. Make one here, import a skill folder, or ask an agent to save a task that it worked out as a skill.
        </p>
      ) : (
        <div className="secrets-list">
          {skills.map((skill) => (
            <SkillRow key={skill.name} skill={skill} agents={agents} busy={busy} onEdit={() => void edit(skill.name)} />
          ))}
        </div>
      )}
    </div>
  );
}

function SkillRow({ skill, agents, busy, onEdit }: { skill: SkillSummary; agents: AgentSummary[]; busy: boolean; onEdit: () => void }) {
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
        {agents.length > 0 && (
          <div className="skill-agents" role="group" aria-label={`Agents that use ${skill.name}`}>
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
