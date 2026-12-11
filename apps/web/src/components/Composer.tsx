import type { EditorState } from "prosemirror-state";
import type { EditorView } from "prosemirror-view";
import {
  type DragEvent,
  type FormEvent,
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  createComposerState,
  insertMention,
  insertSkill,
  matchMentionAgents,
  matchSkills,
  type MentionAgent,
  type MentionQuery,
  type MentionSkill,
  queryAt,
} from "../composer-mentions.ts";
import { celebrateThanks } from "../celebrate.ts";
import { usePhoneLayout } from "../hooks.ts";
import { getState, openSettings, setComposing, useStore } from "../store.ts";
import { AgentAvatar } from "./AgentAvatar.tsx";
import { formatFileSize } from "./Attachments.tsx";
import { ComposerEditor } from "./ComposerEditor.tsx";
import { Icon } from "./Icon.tsx";

interface Props {
  agentId: string | null;
  running: boolean;
  autoFocus?: boolean;
  placeholder?: string;
  onSend: (text: string, files: File[]) => void;
  onStop: () => void;
  /** Shown beside the send button, such as the model picker on a phone. */
  accessory?: ReactNode;
}

interface Draft {
  state: EditorState;
  files: File[];
}

/**
 * Unsent text and queued files for each page in this tab. They survive a remount, such as
 * when the window crosses the phone breakpoint, and a round trip to another page.
 */
const drafts = new Map<string, Draft>();

type MentionPicker = { query: MentionQuery; activeId: string | null };

type PickerOption = { id: string; agent: MentionAgent; skill?: undefined } | { id: string; skill: MentionSkill; agent?: undefined };

export function Composer({ agentId, running, autoFocus, placeholder = "Ask anything", onSend, onStop, accessory }: Props) {
  const isPhone = usePhoneLayout();
  const draftKey = useStore((s) => {
    const { agentId: viewAgentId, page } = s.view;
    if (page.kind === "thread") return `thread:${page.threadId}`;
    if (page.kind === "app") return `app:${viewAgentId}/${page.slug}`;
    return `${page.kind}:${viewAgentId}`;
  });
  const [text, setText] = useState(() => drafts.get(draftKey)?.state.doc.textContent ?? "");
  const [picker, setPicker] = useState<MentionPicker | null>(null);
  const [files, setFiles] = useState<File[]>(() => drafts.get(draftKey)?.files ?? []);
  const currentFiles = useRef(files);
  currentFiles.current = files;
  const [dragging, setDragging] = useState(false);
  const editorRef = useRef<EditorView>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const listboxId = useId();
  const activeOption = useRef<HTMLDivElement>(null);
  const roster = useStore((state) => state.agents);
  const library = useStore((state) => state.skills);
  const self = roster.find((agent) => agent.id === agentId);
  const choosingSkill = picker?.query.trigger === "/";
  const agents = picker && !choosingSkill ? roster.filter((agent) => agent.id !== agentId) : [];
  // The / menu offers the skills that are on for this agent and that a person may invoke.
  const skills = choosingSkill && self?.tools.skills
    ? library.filter((skill) => !skill.problem && skill.userInvocable && self.skills.includes(skill.name))
    : [];
  const matches: PickerOption[] = !picker
    ? []
    : choosingSkill
      ? matchSkills(skills, picker.query.text).map((skill) => ({ id: `skill-${skill.name}`, skill }))
      : matchMentionAgents(agents, picker.query.text).map((agent) => ({ id: agent.id, agent }));
  const openPicker = !picker
    ? null
    : choosingSkill
      ? matches.length > 0 || picker.query.text === "" ? picker : null
      : matches.length > 0 || !picker.query.text.includes(" ") ? picker : null;
  const active = matches.find((option) => option.id === openPicker?.activeId) ?? matches[0];
  const optionId = (id: string) => `${listboxId}-${id}`;

  const saveDraft = (state: EditorState | undefined, nextFiles: File[]) => {
    if (state && (state.doc.textContent !== "" || nextFiles.length > 0)) drafts.set(draftKey, { state, files: nextFiles });
    else drafts.delete(draftKey);
  };

  // The editor starts empty, so it takes this page's draft once it mounts and whenever the page changes.
  useLayoutEffect(() => {
    const saved = drafts.get(draftKey);
    editorRef.current?.updateState(saved?.state ?? createComposerState());
    setText(saved?.state.doc.textContent ?? "");
    setFiles(saved?.files ?? []);
    setPicker(null);
  }, [draftKey]);

  useLayoutEffect(() => {
    activeOption.current?.scrollIntoView({ block: "nearest" });
  }, [active?.id, picker?.query]);

  // While the person types, the agent's avatar listens.
  const typing = text.trim() !== "";
  useEffect(() => {
    setComposing(typing ? getState().view.agentId : null);
  }, [typing]);
  useEffect(() => () => setComposing(null), []);

  useEffect(() => {
    if (autoFocus && typeof window !== "undefined" && window.matchMedia("(pointer: fine)").matches) {
      editorRef.current?.focus();
    }
  }, [autoFocus]);

  const addFiles = (incoming: FileList | File[]) => {
    const list = Array.from(incoming).filter((file) => file.size > 0);
    if (list.length === 0) return;
    updateFiles([...currentFiles.current, ...list]);
  };

  const removeFile = (index: number) => {
    updateFiles(currentFiles.current.filter((_, i) => i !== index));
  };

  const updateFiles = (next: File[]) => {
    currentFiles.current = next;
    setFiles(next);
    saveDraft(editorRef.current?.state, next);
  };

  const submit = (event?: FormEvent) => {
    event?.preventDefault();
    const editor = editorRef.current;
    const value = (editor?.state.doc.textContent ?? "").trim();
    if ((!value && files.length === 0) || running) return;
    celebrateThanks(value, getState().preferences, form.current);
    onSend(value, files);
    drafts.delete(draftKey);
    editor?.updateState(createComposerState());
    setText("");
    setPicker(null);
    setFiles([]);
  };

  const onEdit = (state: EditorState, edited: boolean, composing: boolean) => {
    if (edited) {
      setText(state.doc.textContent);
      saveDraft(state, currentFiles.current);
    }
    const query = composing ? null : queryAt(state);
    setPicker((current) => {
      if (!query || (!current && !edited)) return null;
      if (current?.query.start === query.start && current.query.end === query.end && current.query.text === query.text) {
        return current;
      }
      return { query, activeId: null };
    });
  };

  const choose = (option: PickerOption) => {
    const editor = editorRef.current;
    if (!editor) return;
    const query = queryAt(editor.state);
    if (!query) return;
    editor.dispatch(option.skill ? insertSkill(editor.state, query, option.skill) : insertMention(editor.state, query, option.agent));
    editor.focus();
    setPicker(null);
  };

  const onEnter = () => {
    if (openPicker && active) choose(active);
    else submit();
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (openPicker && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey) {
      if (event.key === "Escape") {
        event.stopPropagation();
        setPicker(null);
        return true;
      }
      if (active && event.key === "Tab") {
        choose(active);
        return true;
      }
      if (active && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
        const step = event.key === "ArrowDown" ? 1 : -1;
        const index = (matches.indexOf(active) + step + matches.length) % matches.length;
        setPicker({ ...openPicker, activeId: matches[index]?.id ?? null });
        return true;
      }
    }
    if (event.key !== "Enter" || event.shiftKey) return false;
    if (event.altKey || event.ctrlKey || event.metaKey) submit();
    else onEnter();
    return true;
  };

  const onDragOver = (event: DragEvent<HTMLFormElement>) => {
    if (event.dataTransfer.types.includes("Files")) {
      event.preventDefault();
      setDragging(true);
    }
  };

  const onDragLeave = (event: DragEvent<HTMLFormElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
  };

  const onDrop = (event: DragEvent<HTMLFormElement>) => {
    event.preventDefault();
    setDragging(false);
    if (event.dataTransfer.files.length > 0) addFiles(event.dataTransfer.files);
  };

  const canSend = text.trim().length > 0 || files.length > 0;

  return (
    <form
      ref={form}
      className={`composer${dragging ? " dragging" : ""}`}
      onSubmit={submit}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      {openPicker && (
        <div className="composer-mention-picker" onMouseDown={(event) => event.preventDefault()}>
          {matches.length > 0 ? (
            <div id={listboxId} role="listbox" aria-label={choosingSkill ? "Use a skill" : "Mention a Skish"}>
              {matches.map((option) => (
                <div
                  key={option.id}
                  id={optionId(option.id)}
                  ref={option === active ? activeOption : undefined}
                  role="option"
                  aria-selected={option === active}
                  className={`composer-mention-option${option.skill ? " skill" : ""}`}
                  onMouseMove={() => {
                    if (option !== active) setPicker({ ...openPicker, activeId: option.id });
                  }}
                  onClick={() => choose(option)}
                >
                  {option.skill ? (
                    <>
                      <span className="composer-skill-icon" aria-hidden="true">
                        <Icon name="spark" size={16} />
                      </span>
                      <span className="composer-skill-text">
                        <span className="composer-skill-name">/{option.skill.name}</span>
                        <span className="composer-skill-description">{option.skill.description}</span>
                      </span>
                    </>
                  ) : (
                    <>
                      <AgentAvatar agent={option.agent} size={28} state="idle" />
                      <span>{option.agent.name}</span>
                    </>
                  )}
                </div>
              ))}
            </div>
          ) : choosingSkill ? (
            <div className="composer-mention-empty" role="status">
              {self && !self.tools.skills ? `Skills are off for ${self.name}. ` : `No skills are on for ${self?.name ?? "this Skish"}. `}
              <button type="button" className="link-button" onClick={() => openSettings({ section: "skills" })}>
                Open skills
              </button>
            </div>
          ) : (
            <div className="composer-mention-empty" role="status">
              {agents.length === 0 ? "No other Skishes" : "No matching Skishes"}
            </div>
          )}
        </div>
      )}
      {files.length > 0 && (
        <div className="composer-files" aria-label="Attached files">
          {files.map((file, index) => (
            <span key={`${file.name}-${file.size}-${index}`} className="composer-file">
              <Icon name="file" size={14} />
              <span className="composer-file-name" title={file.name}>
                {file.name}
              </span>
              <span className="composer-file-size">{formatFileSize(file.size)}</span>
              <button
                type="button"
                className="composer-file-remove"
                onClick={() => removeFile(index)}
                aria-label={`Remove ${file.name}`}
              >
                <Icon name="close" size={12} />
              </button>
            </span>
          ))}
        </div>
      )}
      <div className="composer-input-row">
        <input
          ref={fileInput}
          type="file"
          multiple
          hidden
          onChange={(event) => {
            if (event.target.files) addFiles(event.target.files);
            event.target.value = "";
          }}
        />
        <button
          type="button"
          className="composer-attach"
          onClick={() => fileInput.current?.click()}
          disabled={running}
          aria-label="Attach files"
          title="Attach files"
        >
          <Icon name={isPhone ? "plus" : "paperclip"} size={isPhone ? 20 : 18} />
        </button>
        <ComposerEditor
          editorRef={editorRef}
          placeholder={placeholder}
          empty={text.length === 0}
          onEdit={onEdit}
          onKeyDown={onKeyDown}
          onEnter={onEnter}
          onDismissPicker={() => setPicker(null)}
          onPasteFiles={addFiles}
          listboxId={active ? listboxId : undefined}
          activeOptionId={active ? optionId(active.id) : undefined}
        />
        {accessory && <div className="composer-accessory">{accessory}</div>}
        {running ? (
          <button type="button" className="composer-button stop" onClick={onStop} aria-label="Stop the answer">
            <Icon name="stop" size={16} />
          </button>
        ) : (
          <button type="submit" className="composer-button" disabled={!canSend} aria-label="Send">
            <Icon name="send" size={18} />
          </button>
        )}
      </div>
    </form>
  );
}
