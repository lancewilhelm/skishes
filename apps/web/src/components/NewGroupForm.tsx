import { MAX_GROUP_MEMBERS, MAX_THREAD_TITLE_LENGTH } from "@skishes/protocol";
import { useId, useState } from "react";
import { createGroup, useStore } from "../store.ts";
import { AgentAvatar } from "./AgentAvatar.tsx";

/**
 * Chooses a group's Skishes, its lead, and its name. Two Skishes already share one conversation,
 * which has no lead and takes their names, so choosing two opens that one.
 */
export function NewGroupForm() {
  // A private Skish cannot take part in a conversation with other Skishes.
  const agents = useStore((s) => s.agents).filter((agent) => !agent.locked);
  /** The chosen agents, in the order that the person chose them. */
  const [chosen, setChosen] = useState<string[]>([]);
  const [leadId, setLeadId] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const noteId = useId();

  const members = chosen.flatMap((id) => agents.find((agent) => agent.id === id) ?? []);
  const lead = members.find((agent) => agent.id === leadId) ?? members[0];
  const full = chosen.length >= MAX_GROUP_MEMBERS;
  const pair = members.length === 2;

  const toggle = (id: string) =>
    setChosen((current) => (current.includes(id) ? current.filter((item) => item !== id) : [...current, id]));

  const create = async () => {
    if (!lead) return;
    setBusy(true);
    await createGroup({
      memberIds: [lead.id, ...members.filter((agent) => agent !== lead).map((agent) => agent.id)],
      ...(!pair && title.trim() ? { title: title.trim() } : {}),
    });
    setBusy(false);
  };

  return (
    <form
      className="drawer-form"
      onSubmit={(event) => {
        event.preventDefault();
        void create();
      }}
    >
      <div className="drawer-scroll">
        <fieldset className="group-members" aria-describedby={noteId}>
          <legend>Skishes</legend>
          {agents.map((agent) => {
            const checked = chosen.includes(agent.id);
            return (
              <label key={agent.id} className="group-member">
                <AgentAvatar agent={agent} size={32} state="idle" />
                <span className="group-member-name">{agent.name}</span>
                <input type="checkbox" checked={checked} disabled={!checked && full} onChange={() => toggle(agent.id)} />
              </label>
            );
          })}
        </fieldset>
        <p className="field-note" id={noteId} role="status">
          {members.length < 2
            ? "Choose at least two Skishes."
            : pair
              ? "Two Skishes share one conversation, so this opens it with everything that they already said to each other. The one that wrote last answers, unless you @ the other."
              : full
                ? `A group holds at most ${MAX_GROUP_MEMBERS} Skishes.`
                : "In the group, @ the Skishes that should answer, or use @everyone to ask them all."}
        </p>
        {members.length > 2 && (
          <>
            <label className="field">
              <span>Lead</span>
              <select value={lead?.id} onChange={(event) => setLeadId(event.target.value)}>
                {members.map((agent) => <option key={agent.id} value={agent.id}>{agent.name}</option>)}
              </select>
              <span className="field-note">Answers a message that does not @ anyone.</span>
            </label>
            <label className="field">
              <span>Name</span>
              <input
                value={title}
                onChange={(event) => setTitle(event.target.value)}
                placeholder={members.map((agent) => agent.name).join(", ")}
                maxLength={MAX_THREAD_TITLE_LENGTH}
              />
            </label>
          </>
        )}
      </div>
      <footer className="drawer-foot">
        <span className="spacer" />
        <button type="submit" className="button primary" disabled={busy || members.length < 2}>
          {pair ? "Open conversation" : "Start group"}
        </button>
      </footer>
    </form>
  );
}
