import type { Node as EditorNode } from "prosemirror-model";
import { closeHistory, redo, undo } from "prosemirror-history";
import { type EditorState, NodeSelection } from "prosemirror-state";
import { EditorView } from "prosemirror-view";
import { type RefObject, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { mentionColors } from "../accent.ts";
import { createComposerState, type MentionAgent } from "../composer-mentions.ts";
import { MentionMark } from "./MentionMark.tsx";

interface Props {
  editorRef: RefObject<EditorView | null>;
  placeholder: string;
  empty: boolean;
  listboxId?: string;
  activeOptionId?: string;
  onEdit: (state: EditorState, edited: boolean, composing: boolean) => void;
  onKeyDown: (event: KeyboardEvent) => boolean;
  onEnter: () => void;
  onDismissPicker: () => void;
  onPasteFiles: (files: FileList) => void;
}

/** ProseMirror replays an iOS return key after 200 ms, and accepts the keyboard's input until 225 ms. */
const REPLAYED_ENTER_MS = 300;

interface MentionAvatar {
  key: string;
  agent: MentionAgent;
  slot: HTMLSpanElement;
}

function deleteMention(view: EditorView, backward: boolean): boolean {
  const { selection } = view.state;
  if (selection instanceof NodeSelection) {
    view.dispatch(closeHistory(view.state.tr).deleteSelection().scrollIntoView());
    return true;
  }
  if (!selection.empty) return false;
  const { $from } = selection;
  const node = backward ? $from.nodeBefore : $from.nodeAfter;
  const { mention, skill } = view.state.schema.nodes;
  if (!node || (node.type !== mention && node.type !== skill)) return false;
  const start = backward ? selection.from - node.nodeSize : selection.from;
  view.dispatch(closeHistory(view.state.tr).delete(start, start + node.nodeSize).scrollIntoView());
  return true;
}

export function ComposerEditor(props: Props) {
  const { editorRef, placeholder, empty, listboxId, activeOptionId } = props;
  const mount = useRef<HTMLDivElement>(null);
  const callbacks = useRef(props);
  const nextAvatar = useRef(0);
  /** When the keyboard's own input last handled the return key. */
  const lastInputEnter = useRef(0);
  const [avatars, setAvatars] = useState<MentionAvatar[]>([]);

  useLayoutEffect(() => {
    callbacks.current = props;
  });

  useLayoutEffect(() => {
    if (!mount.current) return;
    const editor = new EditorView(mount.current, {
      state: createComposerState(),
      dispatchTransaction(transaction) {
        const next = editor.state.apply(transaction);
        editor.updateState(next);
        callbacks.current.onEdit(next, transaction.docChanged, editor.composing);
      },
      handleKeyDown(view, event) {
        if (event.isComposing || view.composing) return false;
        // On iOS, ProseMirror replays the return key about 200 ms after the keyboard's own
        // input. That input already handled the key, so the replay would act twice.
        if (event.key === "Enter" && Date.now() - lastInputEnter.current < REPLAYED_ENTER_MS) return true;
        if (callbacks.current.onKeyDown(event)) return true;
        if (event.key === "Enter" && event.shiftKey) {
          view.dispatch(view.state.tr.insertText("\n").scrollIntoView());
          return true;
        }
        if ((event.key === "Backspace" || event.key === "Delete") && deleteMention(view, event.key === "Backspace")) return true;
        if ((!event.metaKey && !event.ctrlKey) || event.altKey) return false;
        const key = event.key.toLowerCase();
        if (key === "z" || key === "y") {
          const action = key === "y" || event.shiftKey ? redo : undo;
          action(view.state, view.dispatch);
          return true;
        }
        return false;
      },
      handleDOMEvents: {
        beforeinput(view, event) {
          if (!(event instanceof InputEvent) || !event.cancelable || event.isComposing || view.composing) return false;
          if (event.inputType === "insertParagraph") {
            event.preventDefault();
            lastInputEnter.current = Date.now();
            callbacks.current.onEnter();
            return true;
          }
          if (event.inputType === "insertLineBreak") {
            event.preventDefault();
            lastInputEnter.current = Date.now();
            view.dispatch(view.state.tr.insertText("\n").scrollIntoView());
            return true;
          }
          if (
            (event.inputType === "deleteContentBackward" || event.inputType === "deleteContentForward") &&
            deleteMention(view, event.inputType === "deleteContentBackward")
          ) {
            event.preventDefault();
            return true;
          }
          return false;
        },
        blur() {
          callbacks.current.onDismissPicker();
          return false;
        },
        compositionstart() {
          callbacks.current.onDismissPicker();
          return false;
        },
        compositionend(view) {
          requestAnimationFrame(() => {
            if (!view.isDestroyed && view.hasFocus() && !view.composing) callbacks.current.onEdit(view.state, true, false);
          });
          return false;
        },
        paste(view, event) {
          const clipboard = event.clipboardData;
          if (!clipboard) return false;
          event.preventDefault();
          if (clipboard.files.length) callbacks.current.onPasteFiles(clipboard.files);
          const text = clipboard.getData("text/plain");
          if (text) view.dispatch(view.state.tr.insertText(text.replace(/\r\n?/g, "\n")).scrollIntoView());
          return true;
        },
      },
      nodeViews: {
        skill(node: EditorNode) {
          const dom = document.createElement("span");
          dom.className = "composer-skill";
          dom.dataset.skill = node.attrs.name;
          dom.textContent = `/${node.attrs.name}`;
          return { dom, ignoreMutation: () => true };
        },
        mention(node: EditorNode) {
          const agent: MentionAgent = node.attrs.agent;
          const dom = document.createElement("span");
          dom.className = "agent-mention composer-mention";
          const colors = mentionColors(agent.avatar);
          if (colors) dom.setAttribute("style", `--mention-light:${colors.light};--mention-dark:${colors.dark}`);
          dom.dataset.agentId = agent.id;
          const slot = document.createElement("span");
          slot.className = "composer-mention-avatar";
          dom.append(slot, agent.name);
          const avatar = { key: String(nextAvatar.current++), agent, slot };
          setAvatars((current) => [...current, avatar]);
          return {
            dom,
            ignoreMutation: () => true,
            destroy() {
              setAvatars((current) => current.filter((item) => item !== avatar));
            },
          };
        },
      },
    });
    editorRef.current = editor;
    return () => {
      editorRef.current = null;
      editor.destroy();
    };
  }, [editorRef]);

  useLayoutEffect(() => {
    editorRef.current?.setProps({
      attributes: {
        class: "composer-editor",
        role: "textbox",
        "aria-label": "Message",
        "aria-multiline": "true",
        "aria-autocomplete": "list",
        "aria-placeholder": placeholder,
        "data-placeholder": placeholder,
        "data-empty": String(empty),
        ...(listboxId ? { "aria-controls": listboxId } : {}),
        ...(activeOptionId ? { "aria-activedescendant": activeOptionId } : {}),
      },
    });
  }, [editorRef, placeholder, empty, listboxId, activeOptionId]);

  return (
    <div className="composer-editor-mount" ref={mount}>
      {avatars.map(({ key, agent, slot }) => createPortal(<MentionMark agent={agent} size={16} />, slot, key))}
    </div>
  );
}
