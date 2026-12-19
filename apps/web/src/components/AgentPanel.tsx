import { randomAvatar, type AgentAvatar as Avatar } from "@skishes/protocol";
import { useEffect, useRef, useState } from "react";
import { accentScope } from "../accent.ts";
import { type AgentPanelView, closeAgentPanel, openAgent, saveAgent, useHarnesses, useStore } from "../store.ts";
import { AvatarEditor } from "./AvatarEditor.tsx";
import { Icon } from "./Icon.tsx";
import { NewGroupForm } from "./NewGroupForm.tsx";
import { ModelPickerField, type ModelPickerValue } from "./ModelPicker.tsx";
import { newAgentChoice } from "../providers.ts";

/** The New Skish window or the New group window. */
export function AgentPanel({ view }: { view: AgentPanelView }) {
  const title = view.mode === "group" ? "New group" : "New Skish";
  const dialog = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) closeAgentPanel();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  return (
    <div className="modal-scrim" onPointerDown={(event) => event.target === event.currentTarget && closeAgentPanel()}>
      <div className="modal agent-modal compact" role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} ref={dialog}>
        <header className="modal-head">
          <div className="drawer-title">
            <div className="drawer-title-text">
              <h2>{title}</h2>
            </div>
          </div>
          <button type="button" className="icon-button" onClick={closeAgentPanel} aria-label={`Close ${title}`}>
            <Icon name="close" />
          </button>
        </header>
        <div className="modal-body">
          <div className="settings-pane agent-modal-pane">
            {view.mode === "group" ? <NewGroupForm /> : <NewAgentForm />}
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * Avatar, name, model, and instructions. Everything else about a Skish is on its settings page,
 * which opens from its name.
 */
function NewAgentForm() {
  const harnesses = useHarnesses();
  const preferred = useStore((s) => s.preferences.newAgentModel);
  // A new agent starts with the default model from Settings → Defaults.
  const [start] = useState(() => newAgentChoice(harnesses, preferred));
  const others = useStore((s) => s.agents).map((item) => item.avatar);
  const [name, setName] = useState("");
  // A new agent starts with a random bot that differs from the person's other agents.
  const [avatar, setAvatar] = useState<Avatar>(() => randomAvatar(others));
  const [choice, setChoice] = useState<ModelPickerValue>(start);
  const [instructions, setInstructions] = useState("");
  const [busy, setBusy] = useState(false);

  const create = async () => {
    setBusy(true);
    const result = await saveAgent(null, {
      name,
      ...choice,
      instructions,
      ...(avatar.kind !== "image" ? { avatar } : {}),
    });
    setBusy(false);
    if (result) openAgent(result.id);
  };

  return (
    <form
      className="drawer-form"
      {...accentScope(avatar)}
      onSubmit={(event) => {
        event.preventDefault();
        void create();
      }}
    >
      <div className="drawer-scroll">
        <div className="agent-profile-header">
          <AvatarEditor agent={null} name={name} value={avatar} others={others} onChange={setAvatar} />
          <div className="agent-profile-fields">
            <label className="field">
              <span>Name</span>
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="For example, Paper"
                maxLength={60}
                autoFocus
                required
              />
            </label>
            <div className="field">
              <span>Model</span>
              <ModelPickerField
                value={choice}
                onChange={(change) => setChoice((current) => ({ ...current, ...change }))}
                note="The feed answers with this model. New threads start with it, and each thread can change its own."
              />
            </div>
          </div>
        </div>
        <label className="field">
          <span>Instructions</span>
          <textarea
            value={instructions}
            onChange={(e) => setInstructions(e.target.value)}
            rows={10}
            placeholder="Who is this Skish, and how should it answer?"
          />
        </label>
      </div>
      <footer className="drawer-foot">
        <span className="spacer" />
        <button type="submit" className="button primary" disabled={busy || !name.trim()}>
          Create Skish
        </button>
      </footer>
    </form>
  );
}
