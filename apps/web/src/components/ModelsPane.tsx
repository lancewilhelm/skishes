import type { AgentModelInput, AgentSummary } from "@skishes/protocol";
import { useRef, useState } from "react";
import { saveAgentModels, setDefaultModel, useDefaultModel, useHarnesses, useStore } from "../store.ts";
import { AgentAvatar } from "./AgentAvatar.tsx";
import { LockedProviderTip } from "./LockedProviderNote.tsx";
import { AgentModelPicker, ModelPickerField } from "./ModelPicker.tsx";

/** What an agent has now, in the form that saves it again. */
function modelOf(agent: AgentSummary): AgentModelInput {
  if (agent.followsDefaultModel) return { followsDefaultModel: true };
  return { harness: agent.harness, model: agent.model, effort: agent.effort, fast: agent.fast };
}

/** Settings → Models: the default model, and which Skishes follow it or have their own. */
export function ModelsPane() {
  const agents = useStore((s) => s.agents);
  const harnesses = useHarnesses();
  const value = useDefaultModel();
  // The Skishes that the last "Move all" changed, with the models that they had.
  const [moved, setMoved] = useState<{ id: string; model: AgentModelInput }[]>([]);
  const [busy, setBusy] = useState(false);

  const followers = agents.filter((agent) => agent.followsDefaultModel);
  const own = agents.filter((agent) => !agent.followsDefaultModel);
  // The Skishes with their own model come first. The order stays while the page is open, so that a
  // row does not move away under its open menu.
  const [first, setFirst] = useState<ReadonlySet<string> | null>(null);
  if (!first && agents.length > 0) setFirst(new Set(own.map((agent) => agent.id)));
  const rows = [...agents.filter((agent) => first?.has(agent.id)), ...agents.filter((agent) => !first?.has(agent.id))];
  const provider = harnesses.find((harness) => harness.id === value.harness);

  const moveAll = async () => {
    const before = own.map((agent) => ({ id: agent.id, model: modelOf(agent) }));
    setBusy(true);
    if (await saveAgentModels(before.map(({ id }) => ({ id, model: { followsDefaultModel: true } })))) setMoved(before);
    setBusy(false);
  };
  const undo = async () => {
    setBusy(true);
    const existing = moved.filter(({ id }) => agents.some((agent) => agent.id === id));
    if (await saveAgentModels(existing)) setMoved([]);
    setBusy(false);
  };

  return (
    <div className="appearance-pane models-pane">
      <section aria-labelledby="default-model-heading">
        <h4 id="default-model-heading" className="settings-group-heading">Default model</h4>
        <ModelPickerField value={value} onChange={(change) => void setDefaultModel({ ...value, ...change })} />
        {provider && !provider.ready && (
          <p className="notice warn">{provider.label} is not ready, so the Skishes that use it cannot answer yet.</p>
        )}
        <div className="models-followers">
          {followers.length > 0 && (
            <span className="models-faces" aria-hidden="true">
              {followers.slice(0, 8).map((agent) => <AgentAvatar key={agent.id} agent={agent} size={24} state="idle" />)}
            </span>
          )}
          <p className="field-note">{followersText(followers.length, agents.length)}</p>
        </div>
      </section>

      {agents.length > 0 && (
        <section aria-labelledby="skish-models-heading">
          <div className="models-list-head">
            <h4 id="skish-models-heading" className="settings-group-heading">Your Skishes</h4>
            {own.length > 0 && (
              <button type="button" className="link" disabled={busy} onClick={() => void moveAll()}>
                Move all to the default model
              </button>
            )}
          </div>
          {moved.length > 0 && (
            <p className="models-moved" role="status">
              <span>{moved.length === 1 ? "1 Skish now uses" : `${moved.length} Skishes now use`} the default model.</span>
              <button type="button" className="link" disabled={busy} onClick={() => void undo()}>Undo</button>
            </p>
          )}
          <ul className="models-list">
            {rows.map((agent) => <SkishModel key={agent.id} agent={agent} defaultHarness={value.harness} onChanged={() => setMoved([])} />)}
          </ul>
          <p className="field-note">
            Feeds and new threads switch from the next message. Open threads keep their model.
          </p>
        </section>
      )}
    </div>
  );
}

function followersText(followers: number, all: number): string {
  if (followers === 0) return all === 0 ? "New Skishes will use it." : "No Skish uses it yet. New ones will.";
  if (followers === all) return all === 1 ? "Your Skish uses it, and new ones will too." : `All ${all} Skishes use it, and new ones will too.`;
  return `${followers} of ${all} Skishes ${followers === 1 ? "uses" : "use"} it, and new ones will too.`;
}

function SkishModel({ agent, defaultHarness, onChanged }: { agent: AgentSummary; defaultHarness: string; onChanged: () => void }) {
  // The choice that is still saving, so that a second change starts from it.
  const [pending, setPending] = useState<AgentModelInput | null>(null);
  const latest = useRef<AgentModelInput | null>(null);
  const value = pending ?? modelOf(agent);

  const change = async (model: AgentModelInput) => {
    onChanged();
    latest.current = model;
    setPending(model);
    await saveAgentModels([{ id: agent.id, model }]);
    if (latest.current === model) setPending(null);
  };

  return (
    <li className="models-row">
      <AgentAvatar agent={agent} size={30} className="agent-avatar" state="idle" />
      <span className="models-name">{agent.name}{agent.locked && <span className="settled-tag">Private</span>}</span>
      <LockedProviderTip agent={agent} harness={value.followsDefaultModel ? defaultHarness : value.harness} />
      <AgentModelPicker
        value={value}
        onChange={(model) => void change(model)}
        short
        ariaLabel={`Model of ${agent.name}`}
      />
    </li>
  );
}
