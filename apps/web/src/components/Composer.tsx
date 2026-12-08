import {
  type ClipboardEvent,
  type DragEvent,
  type FormEvent,
  type KeyboardEvent,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  insertMention,
  matchMentionAgents,
  type MentionAgent,
  type MentionDraft,
  type MentionQuery,
  queryAt,
  removeMention,
  updateMentionDraft,
} from "../composer-mentions.ts";
import { getState, setComposing, useStore } from "../store.ts";
import { AgentAvatar } from "./AgentAvatar.tsx";
import { formatFileSize } from "./Attachments.tsx";
import { Icon } from "./Icon.tsx";

interface Props {
  agentId: string | null;
  running: boolean;
  autoFocus?: boolean;
  placeholder?: string;
  onSend: (text: string, files: File[]) => void;
  onStop: () => void;
}

const EMPTY_DRAFT: MentionDraft = { text: "", mentions: [] };

type MentionPicker = { query: MentionQuery; activeId: string | null };

export function Composer({ agentId, running, autoFocus, placeholder = "Ask anything", onSend, onStop }: Props) {
  const [draft, setDraft] = useState(EMPTY_DRAFT);
  const { text, mentions } = draft;
  const [picker, setPicker] = useState<MentionPicker | null>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [dragging, setDragging] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const pendingCaret = useRef<number | null>(null);
  const composing = useRef(false);
  const listboxId = useId();
  const activeOption = useRef<HTMLDivElement>(null);
  const roster = useStore((state) => state.agents);
  const agents = picker ? roster.filter((agent) => agent.id !== agentId) : [];
  const matches = picker ? matchMentionAgents(agents, picker.query.text) : [];
  const openPicker = picker && (matches.length > 0 || !picker.query.text.includes(" ")) ? picker : null;
  const active = matches.find((agent) => agent.id === openPicker?.activeId) ?? matches[0];
  const optionId = (id: string) => `${listboxId}-${id}`;

  useLayoutEffect(() => {
    if (pendingCaret.current === null || !ref.current) return;
    ref.current.focus();
    ref.current.setSelectionRange(pendingCaret.current, pendingCaret.current);
    pendingCaret.current = null;
  }, [draft]);

  useLayoutEffect(() => {
    activeOption.current?.scrollIntoView({ block: "nearest" });
  }, [active?.id, picker?.query]);

  // While the person types, the agent's avatar listens.
  const typing = text.trim() !== "";
  useEffect(() => {
    setComposing(typing ? getState().view.agentId : null);
  }, [typing]);
  useEffect(() => () => setComposing(null), []);

  // Grow with the text, up to a limit set in CSS.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [text]);

  useEffect(() => {
    if (autoFocus && typeof window !== "undefined" && window.matchMedia("(pointer: fine)").matches) {
      ref.current?.focus();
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
    const value = text.trim();
    if ((!value && files.length === 0) || running) return;
    onSend(value, files);
    setDraft(EMPTY_DRAFT);
    setPicker(null);
    setFiles([]);
  };

  const updatePicker = (next: MentionDraft, input: HTMLTextAreaElement, allowOpen: boolean) => {
    const query = !composing.current && input.selectionStart === input.selectionEnd
      ? queryAt(next, input.selectionStart)
      : null;
    setPicker((current) => {
      if (!query || (!current && !allowOpen)) return null;
      if (current?.query.start === query.start && current.query.end === query.end && current.query.text === query.text) {
        return current;
      }
      return { query, activeId: null };
    });
  };

  const applyMentionEdit = (edit: { draft: MentionDraft; caret: number }) => {
    pendingCaret.current = edit.caret;
    setDraft(edit.draft);
    setPicker(null);
  };

  const chooseAgent = (agent: MentionAgent) => {
    if (picker) applyMentionEdit(insertMention(draft, picker.query, agent));
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (composing.current || event.nativeEvent.isComposing) return;
    if (openPicker && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey) {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setPicker(null);
        return;
      }
      if (active && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
        event.preventDefault();
        const step = event.key === "ArrowDown" ? 1 : -1;
        const index = (matches.indexOf(active) + step + matches.length) % matches.length;
        setPicker({ ...openPicker, activeId: matches[index]?.id ?? null });
        return;
      }
      if (active && event.key === "Enter") {
        event.preventDefault();
        chooseAgent(active);
        return;
      }
    }
    if (event.key === "Enter" && !event.shiftKey) submit(event);
  };

  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const pasted = event.clipboardData?.files;
    if (pasted && pasted.length > 0) addFiles(pasted);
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
      {mentions.length > 0 && (
        <div className="composer-mentions" role="group" aria-label="Mentioned agents">
          {mentions.map((mention) => (
            <span className="composer-mention" key={mention.start}>
              <AgentAvatar agent={mention.agent} size={20} state="idle" />
              <span className="composer-file-name" title={mention.agent.name}>@{mention.agent.name}</span>
              <button
                type="button"
                className="composer-file-remove"
                onClick={() => applyMentionEdit(removeMention(draft, mention))}
                aria-label={`Remove mention of ${mention.agent.name}`}
              >
                <Icon name="close" size={12} />
              </button>
            </span>
          ))}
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
        <textarea
          ref={ref}
          rows={1}
          value={text}
          placeholder={placeholder}
          onChange={(event) => {
            const input = event.currentTarget;
            const next = updateMentionDraft(draft, input.value, input.selectionEnd);
            setDraft(next);
            updatePicker(next, input, true);
          }}
          onSelect={(event) => updatePicker(draft, event.currentTarget, false)}
          onBlur={() => setPicker(null)}
          onCompositionStart={() => {
            composing.current = true;
            setPicker(null);
          }}
          onCompositionEnd={(event) => {
            composing.current = false;
            updatePicker(draft, event.currentTarget, true);
          }}
          onKeyDown={onKeyDown}
          onPaste={onPaste}
          aria-label="Message"
          aria-autocomplete="list"
          aria-controls={active ? listboxId : undefined}
          aria-activedescendant={active ? optionId(active.id) : undefined}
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
