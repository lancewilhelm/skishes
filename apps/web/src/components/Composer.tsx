import { mentionTargets, type AgentSummary, type QuestionPendingRequest } from "@skishes/protocol";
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
import { advance, buildAnswers, canAdvance, type DockState, goTo, initialDock, toggleOption } from "../question-dock.ts";
import { answerQuestions, getState, openSettings, setComposing, useStore } from "../store.ts";
import { MentionMark } from "./MentionMark.tsx";
import { formatFileSize } from "./Attachments.tsx";
import { ComposerEditor } from "./ComposerEditor.tsx";
import { Icon } from "./Icon.tsx";
import { QuestionDock } from "./QuestionDock.tsx";
import { EmptyState } from "./EmptyState.tsx";

interface Props {
  agentId: string | null;
  /** The agents of a conversation that they share. Only they, or everyone, can be mentioned, and a message during an answer waits. */
  members?: readonly AgentSummary[];
  running: boolean;
  autoFocus?: boolean;
  placeholder?: string;
  onSend: (text: string, files: File[]) => void;
  onStop: () => void;
  /** Shown beside the send button, such as the switch that gives a group a goal on a phone. */
  accessory?: ReactNode;
  /** A pending question from the agent. It docks on top, and what the person types answers it. */
  question?: QuestionPendingRequest | null;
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

/** Answers in progress for each docked question request, so that a remount keeps them. */
const dockStates = new Map<string, DockState>();

type MentionPicker = { query: MentionQuery; activeId: string | null };

type PickerOption = { id: string; agent: MentionAgent; skill?: undefined } | { id: string; skill: MentionSkill; agent?: undefined };

/** Whether the device has no precise pointer, such as a phone, so that typing uses a touch keyboard. */
function touchKeyboard(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" && !window.matchMedia("(pointer: fine)").matches;
}

function insertNewline(editor: EditorView | null): void {
  editor?.dispatch(editor.state.tr.insertText("\n").scrollIntoView());
}

export function Composer({ agentId, members, running, autoFocus, placeholder = "Ask anything", onSend, onStop, accessory, question = null }: Props) {
  const isPhone = usePhoneLayout();
  const preferredFollowUp = useStore((s) => s.preferences.followUp);
  const followUp = members ? "queue" : preferredFollowUp;
  // Each piece of dock state names its request, so a new question starts fresh in the same render.
  const [dockEntry, setDockEntry] = useState<{ id: string; state: DockState } | null>(null);
  const [minimizedId, setMinimizedId] = useState<string | null>(null);
  const [sendingId, setSendingId] = useState<string | null>(null);
  const dock = !question
    ? null
    : dockEntry?.id === question.id
      ? dockEntry.state
      : (dockStates.get(question.id) ?? initialDock(question.questions));
  const asking = question !== null && dock !== null;
  const dockMinimized = asking && minimizedId === question.id;
  const sendingAnswers = asking && sendingId === question.id;
  const setDockMinimized = (minimized: boolean) => setMinimizedId(minimized && question ? question.id : null);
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
  const agents: MentionAgent[] = !picker || choosingSkill ? [] : members ? mentionTargets(members) : roster.filter((agent) => agent.id !== agentId);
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

  const updateDock = (next: DockState) => {
    if (!question) return;
    dockStates.set(question.id, next);
    setDockEntry({ id: question.id, state: next });
  };

  const clearEditor = () => {
    drafts.delete(draftKey);
    editorRef.current?.updateState(createComposerState());
    setText("");
    setPicker(null);
  };

  /** Finishes the current question with the typed words or the chosen options, or skips it. */
  const answerStep = (skip = false) => {
    if (!question || !dock || !asking || sendingAnswers) return;
    const typed = skip ? "" : (editorRef.current?.state.doc.textContent ?? "").trim();
    if (!skip && !typed && !canAdvance(dock, question.questions)) return;
    const { state, done } = advance(dock, question.questions.length, { typed, skip });
    if (typed) clearEditor();
    updateDock(state);
    if (!done) return;
    const request = question;
    setSendingId(request.id);
    void answerQuestions(request, buildAnswers(request.questions, state)).then((ok) => {
      if (ok) dockStates.delete(request.id);
      else setSendingId(null);
    });
  };

  useLayoutEffect(() => {
    activeOption.current?.scrollIntoView({ block: "nearest" });
  }, [active?.id, picker?.query]);

  // While the person types, the agent's avatar listens.
  const typing = text.trim() !== "";
  useEffect(() => {
    setComposing(typing ? agentId : null);
  }, [typing, agentId]);
  useEffect(() => () => setComposing(null), []);

  // The same box stays mounted from one conversation to the next. Each navigation makes a new
  // view, so this also runs when the person opens the conversation that already shows.
  const view = useStore((s) => s.view);
  useEffect(() => {
    if (autoFocus && !touchKeyboard()) editorRef.current?.focus();
  }, [autoFocus, view]);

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
    if (asking) {
      answerStep();
      return;
    }
    const editor = editorRef.current;
    const value = (editor?.state.doc.textContent ?? "").trim();
    if (!value && files.length === 0) return;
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
      if (state.doc.textContent !== "") setDockMinimized(false);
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
    // A touch keyboard's return key starts a new line, and only the send button sends.
    else if (touchKeyboard()) insertNewline(editorRef.current);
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
    if (asking && !openPicker && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey && dock && question) {
      const empty = (editorRef.current?.state.doc.textContent ?? "") === "";
      if (empty && /^[1-9]$/.test(event.key)) {
        setDockMinimized(false);
        updateDock(toggleOption(dock, question.questions, Number(event.key) - 1));
        return true;
      }
      if (empty && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
        updateDock(goTo(dock, dock.step + (event.key === "ArrowLeft" ? -1 : 1), question.questions.length));
        return true;
      }
      if (event.key === "Escape") {
        answerStep(true);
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
  // During an answer, a sent message steers it or waits, as the person chose in Settings.
  const sendLabel = !running ? "Send" : followUp === "steer" ? "Steer the answer" : "Queue the message";
  const editorPlaceholder = asking
    ? "Type your own answer…"
    : running
      ? followUp === "steer" ? "Steer the answer…" : "Queue a message…"
      : placeholder;
  const canAnswer = asking && !sendingAnswers && (text.trim().length > 0 || canAdvance(dock, question.questions));

  return (
    <form
      ref={form}
      className={`composer${dragging ? " dragging" : ""}${asking ? " asking" : ""}`}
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
                      <MentionMark agent={option.agent} size={28} />
                      <span>{option.agent.name}</span>
                    </>
                  )}
                </div>
              ))}
            </div>
          ) : choosingSkill ? (
            <div role="status">
              <EmptyState size="inline">
                {self && !self.tools.skills ? `Skills are off for ${self.name}. ` : `No skills are on for ${self?.name ?? "this Skish"}. `}
                <button type="button" className="link-button" onClick={() => openSettings({ section: "skills" })}>
                  Open skills
                </button>
              </EmptyState>
            </div>
          ) : (
            <div role="status">
              <EmptyState size="inline">{agents.length === 0 ? "No other Skishes" : "No matching Skishes"}</EmptyState>
            </div>
          )}
        </div>
      )}
      {asking && (
        <QuestionDock
          request={question}
          state={dock}
          typing={text.trim() !== ""}
          minimized={dockMinimized}
          sending={sendingAnswers}
          phone={isPhone}
          onPick={(option) => updateDock(toggleOption(dock, question.questions, option))}
          onGo={(step) => updateDock(goTo(dock, step, question.questions.length))}
          onSkip={() => answerStep(true)}
          onNext={() => answerStep()}
          onMinimize={setDockMinimized}
        />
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
        {/* A private Skish cannot keep files yet, because they would sit on disk unencrypted. */}
        {!self?.locked && <button
          type="button"
          className="composer-attach"
          onClick={() => fileInput.current?.click()}
          disabled={running || asking}
          aria-label="Attach files"
          title="Attach files"
        >
          <Icon name={isPhone ? "plus" : "paperclip"} size={isPhone ? 20 : 18} />
        </button>}
        <ComposerEditor
          editorRef={editorRef}
          placeholder={editorPlaceholder}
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
        {asking ? (
          <button type="submit" className="composer-button" disabled={!canAnswer} aria-label="Answer the question">
            <Icon name="send" size={18} />
          </button>
        ) : (
          <>
            {running && (
              <button
                type="button"
                className={`composer-button stop${canSend ? " beside" : ""}`}
                onClick={onStop}
                aria-label="Stop the answer"
              >
                <Icon name="stop" size={16} />
              </button>
            )}
            {(!running || canSend) && (
              <button type="submit" className="composer-button" disabled={!canSend} aria-label={sendLabel} title={running ? sendLabel : undefined}>
                <Icon name="send" size={18} />
              </button>
            )}
          </>
        )}
      </div>
    </form>
  );
}
