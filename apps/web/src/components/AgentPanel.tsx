import { type AgentModelInput, randomAvatar, type AgentAvatar as Avatar } from "@skishes/protocol";
import { useEffect, useRef, useState } from "react";
import { accentScope } from "../accent.ts";
import {
  type AgentPanelView,
  closeAgentPanel,
  createLockedAgent,
  openAgent,
  saveAgent,
  useAuth,
  useDefaultModel,
  useStore,
} from "../store.ts";
import { LockDialog, type LockOutcome } from "./LockDialog.tsx";
import { Switch } from "./Switch.tsx";
import { LockedProviderNote } from "./LockedProviderNote.tsx";
import { AvatarEditor } from "./AvatarEditor.tsx";
import { Icon } from "./Icon.tsx";
import { PrivateNeedsSignIn } from "./PrivateNeedsSignIn.tsx";
import { NewGroupForm } from "./NewGroupForm.tsx";
import { AgentModelPicker } from "./ModelPicker.tsx";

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
  const defaultModel = useDefaultModel();
  const others = useStore((s) => s.agents).map((item) => item.avatar);
  const [name, setName] = useState("");
  // A new agent starts with a random bot that differs from the person's other agents.
  const [avatar, setAvatar] = useState<Avatar>(() => randomAvatar(others));
  const [choice, setChoice] = useState<AgentModelInput>({ followsDefaultModel: true });
  const [instructions, setInstructions] = useState("");
  const [busy, setBusy] = useState(false);
  const [locked, setLocked] = useState(false);
  const signInOff = useAuth()?.authRequired === false;
  // A private Skish is made by the lock dialog, which asks for its passcode and shows its recovery key.
  const [locking, setLocking] = useState(false);
  const input = {
    name,
    ...choice,
    instructions,
    ...(avatar.kind !== "image" ? { avatar } : {}),
  };

  const create = async () => {
    if (locked) return setLocking(true);
    setBusy(true);
    const result = await saveAgent(null, input);
    setBusy(false);
    if (result) openAgent(result.id);
  };

  const lock = async (passcode: string): Promise<LockOutcome> => {
    const result = await createLockedAgent(input, passcode);
    return typeof result === "string" ? result : { agentId: result.agent.id, recoveryKey: result.recoveryKey };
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
              <AgentModelPicker
                value={choice}
                onChange={setChoice}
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
        <div className="new-agent-lock">
          <Switch label="Make this Skish private" on={locked} disabled={signInOff} onChange={setLocked}>
            <strong>Make this Skish private</strong>
            <span className="field-note">
              Its chats, notes, and instructions are encrypted on this host, and they open only with its own passcode.
              It cannot use files, commands, or other Skishes yet. It starts with no connections, such as Gmail, and you
              choose them in its settings.
            </span>
          </Switch>
          {signInOff && <PrivateNeedsSignIn />}
          {locked && <LockedProviderNote harness={choice.followsDefaultModel ? defaultModel.harness : choice.harness} />}
        </div>
        {locking && (
          <LockDialog
            agent={{ id: "new", name: name.trim(), avatar }}
            lock={lock}
            onClose={(agentId) => {
              setLocking(false);
              if (agentId) openAgent(agentId);
            }}
          />
        )}
      </div>
      <footer className="drawer-foot">
        <span className="spacer" />
        <button type="submit" className="button primary" disabled={busy || locking || !name.trim()}>
          {locked ? "Create private Skish" : "Create Skish"}
        </button>
      </footer>
    </form>
  );
}
