import type { EditorState } from "prosemirror-state";
import type { EditorView } from "prosemirror-view";
import {
  type DragEvent,
  type FormEvent,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  createComposerState,
  insertMention,
  matchMentionAgents,
  type MentionAgent,
  type MentionQuery,
  queryAt,
} from "../composer-mentions.ts";
import { getState, setComposing, useStore } from "../store.ts";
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
}

type MentionPicker = { query: MentionQuery; activeId: string | null };

export function Composer({ agentId, running, autoFocus, placeholder = "Ask anything", onSend, onStop }: Props) {
  const [text, setText] = useState("");
  const [picker, setPicker] = useState<MentionPicker | null>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [dragging, setDragging] = useState(false);
  const editorRef = useRef<EditorView>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const listboxId = useId();
  const activeOption = useRef<HTMLDivElement>(null);
  const roster = useStore((state) => state.agents);
  const agents = picker ? roster.filter((agent) => agent.id !== agentId) : [];
  const matches = picker ? matchMentionAgents(agents, picker.query.text) : [];
  const openPicker = picker && (matches.length > 0 || !picker.query.text.includes(" ")) ? picker : null;
  const active = matches.find((agent) => agent.id === openPicker?.activeId) ?? matches[0];
  const optionId = (id: string) => `${listboxId}-${id}`;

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
    setFiles((current) => [...current, ...list]);
  };

  const removeFile = (index: number) => {
    setFiles((current) => current.filter((_, i) => i !== index));
  };

  const submit = (event?: FormEvent) => {
    event?.preventDefault();
    const editor = editorRef.current;
    const value = (editor?.state.doc.textContent ?? "").trim();
    if ((!value && files.length === 0) || running) return;
    onSend(value, files);
    editor?.updateState(createComposerState());
    setText("");
    setPicker(null);
    setFiles([]);
  };

  const onEdit = (state: EditorState, edited: boolean, composing: boolean) => {
    if (edited) setText(state.doc.textContent);
    const query = composing ? null : queryAt(state);
    setPicker((current) => {
      if (!query || (!current && !edited)) return null;
      if (current?.query.start === query.start && current.query.end === query.end && current.query.text === query.text) {
        return current;
      }
      return { query, activeId: null };
    });
  };

  const chooseAgent = (agent: MentionAgent) => {
    const editor = editorRef.current;
    if (!editor) return;
    const query = queryAt(editor.state);
    if (!query) return;
    editor.dispatch(insertMention(editor.state, query, agent));
    editor.focus();
    setPicker(null);
  };

  const onEnter = () => {
    if (active) chooseAgent(active);
    else submit();
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (openPicker && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey) {
      if (event.key === "Escape") {
        event.stopPropagation();
        setPicker(null);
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
      className={`composer${dragging ? " dragging" : ""}`}
      onSubmit={submit}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      {openPicker && (
        <div className="composer-mention-picker" onMouseDown={(event) => event.preventDefault()}>
          {matches.length > 0 ? (
            <div id={listboxId} role="listbox" aria-label="Mention an agent">
              {matches.map((agent) => (
                <div
                  key={agent.id}
                  id={optionId(agent.id)}
                  ref={agent === active ? activeOption : undefined}
                  role="option"
                  aria-selected={agent === active}
                  className="composer-mention-option"
                  onMouseMove={() => {
                    if (agent !== active) setPicker({ ...openPicker, activeId: agent.id });
                  }}
                  onClick={() => chooseAgent(agent)}
                >
                  <AgentAvatar agent={agent} size={28} state="idle" />
                  <span>{agent.name}</span>
                </div>
              ))}
            </div>
          ) : (
            <div className="composer-mention-empty" role="status">
              {agents.length === 0 ? "No other agents" : "No matching agents"}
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
          <Icon name="paperclip" size={18} />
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
