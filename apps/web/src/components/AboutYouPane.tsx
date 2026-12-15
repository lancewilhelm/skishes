import { MAX_MEMORY_LIMIT, MIN_MEMORY_LIMIT } from "@skishes/protocol";
import { useEffect, useState } from "react";
import {
  addProfileMemory,
  closeSettings,
  loadProfileMemory,
  openThread,
  saveProfileLimit,
  useProfileMemory,
} from "../store.ts";
import { ABOUT_YOU_BLOCK, MemoryBlockSection } from "./MemoryPane.tsx";
import { MemoryProposalCard } from "./MemoryProposals.tsx";

/**
 * About you on the You page: the person's About you memory block, which all of their agents share.
 * Each agent's Memory section links here instead of showing a second copy.
 */
export function AboutYouPane() {
  const profile = useProfileMemory();
  const savedLimit = profile?.settings.profileLimit ?? null;
  const [limit, setLimit] = useState(savedLimit === null ? "" : String(savedLimit));
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    void loadProfileMemory();
  }, []);

  useEffect(() => {
    if (savedLimit !== null) setLimit(String(savedLimit));
  }, [savedLimit]);

  const openSourceThread = (threadId: string) => {
    closeSettings();
    openThread(threadId);
  };

  const saveLimit = async (event: React.FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setSaved(false);
    const ok = await saveProfileLimit(Number(limit));
    setSaving(false);
    if (ok) {
      setSaved(true);
      window.setTimeout(() => setSaved(false), 1800);
    }
  };

  return (
    <div className="memory-pane about-you-pane">
      <p className="tasks-intro">
        Every Skish reads this at the start of a conversation and can save to it, so you tell them something once.
        Facts that only one Skish needs, such as how it does its job, go in that Skish's notes instead.
      </p>

      {profile && profile.proposed.length > 0 && (
        <section className="memory-section">
          <div className="memory-section-head">
            <h3>
              Pending proposals <span className="sidebar-count">{profile.proposed.length}</span>
            </h3>
          </div>
          <div className="proposal-list">
            {profile.proposed.map((proposal) => (
              <MemoryProposalCard key={proposal.id} proposal={proposal} onOpenThread={openSourceThread} />
            ))}
          </div>
        </section>
      )}

      <MemoryBlockSection
        block={ABOUT_YOU_BLOCK}
        used={profile?.usage.used ?? 0}
        limit={profile?.usage.limit ?? savedLimit ?? 0}
        entries={profile?.active ?? []}
        onAdd={addProfileMemory}
        showSource
      />

      <form className="memory-limits-form" onSubmit={(e) => void saveLimit(e)}>
        <div className="memory-limits-grid">
          <label className="field">
            <span>About you limit (chars)</span>
            <input
              type="number"
              min={MIN_MEMORY_LIMIT}
              max={MAX_MEMORY_LIMIT}
              value={limit}
              onChange={(e) => setLimit(e.target.value)}
              required
            />
          </label>
        </div>
        <p className="field-note">
          Every Skish reads all of it in each conversation, so a smaller limit keeps them quicker and cheaper.
        </p>
        <div className="memory-limits-actions">
          {saved && <span className="saved">Saved</span>}
          <button type="submit" className="button primary" disabled={saving || savedLimit === null || Number(limit) === savedLimit}>
            Save limit
          </button>
        </div>
      </form>
    </div>
  );
}
