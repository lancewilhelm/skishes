import { SYSTEM_PROMPT_SECTION_LENGTH, type SystemPromptSection } from "@skishes/protocol";
import { useEffect, useState } from "react";
import { api, useStore } from "../store.ts";

/**
 * Settings → System prompt (the host owner only). Shows each section of Skishes' built-in
 * guidance with when it applies, lets the owner change or reset it, and previews the whole
 * prompt for one of the owner's Skishes.
 */
export function SystemPromptPane() {
  const [sections, setSections] = useState<SystemPromptSection[] | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [previewVersion, setPreviewVersion] = useState(0);

  const show = (next: SystemPromptSection[]) => {
    setSections(next);
    setDrafts(Object.fromEntries(next.map((section) => [section.id, section.text])));
  };

  useEffect(() => {
    api.getSystemPrompt().then((settings) => show(settings.sections), (err: unknown) => setError(message(err)));
  }, []);

  const changed = (sections ?? []).filter((section) => drafts[section.id] !== section.text);

  async function save() {
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      const patch = Object.fromEntries(
        changed.map((section) => {
          const text = drafts[section.id] ?? "";
          return [section.id, text.trim() === section.defaultText ? null : text];
        }),
      );
      show((await api.updateSystemPrompt({ sections: patch })).sections);
      setSaved(true);
      setPreviewVersion((version) => version + 1);
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="secrets-pane system-prompt-pane">
      <div className="secrets-intro">
        <h3>System prompt</h3>
        <p className="field-note">
          Skishes builds each Skish&apos;s system prompt from these sections, in this order. Then it adds the Skish&apos;s own
          instructions, its skills, and the memory saved for the conversation. Changes apply to every Skish in the household from
          its next message. Empty a section to leave it out.
        </p>
      </div>

      <SystemPromptPreview version={previewVersion} />

      {error && (
        <p className="secret-error" role="alert">
          {error}
        </p>
      )}
      {!sections ? (
        !error && <p className="field-note">Loading…</p>
      ) : (
        <>
          {sections.map((section) => {
            const draft = drafts[section.id] ?? "";
            const isDefault = draft.trim() === section.defaultText;
            return (
              <section key={section.id} className="system-prompt-section" aria-labelledby={`prompt-${section.id}`}>
                <div className="system-prompt-section-head">
                  <h4 id={`prompt-${section.id}`}>
                    {section.label}
                    {section.edited && <span className="tag">Edited</span>}
                    {!draft.trim() && <span className="tag">Left out</span>}
                  </h4>
                  {!isDefault && (
                    <button
                      type="button"
                      className="button"
                      disabled={busy}
                      onClick={() => setDrafts((current) => ({ ...current, [section.id]: section.defaultText }))}
                    >
                      Use default
                    </button>
                  )}
                </div>
                <p className="field-note">
                  {section.when}.
                  {section.placeholders?.length ? (
                    <>
                      {" "}Skishes replaces{" "}
                      {section.placeholders.map((word, index) => (
                        <span key={word}>
                          {index > 0 && ", "}
                          <code>{word}</code>
                        </span>
                      ))}{" "}
                      for each Skish.
                    </>
                  ) : null}
                </p>
                <label className="field">
                  <span className="visually-hidden">{section.label}</span>
                  <textarea
                    value={draft}
                    rows={Math.min(10, Math.max(3, Math.ceil(draft.length / 90)))}
                    maxLength={SYSTEM_PROMPT_SECTION_LENGTH}
                    disabled={busy}
                    onChange={(event) => {
                      const text = event.target.value;
                      setSaved(false);
                      setDrafts((current) => ({ ...current, [section.id]: text }));
                    }}
                  />
                </label>
              </section>
            );
          })}
          <div className="system-prompt-actions">
            <button type="button" className="button primary" disabled={busy || changed.length === 0} onClick={() => void save()}>
              {busy ? "Saving…" : changed.length > 1 ? `Save ${changed.length} changes` : "Save"}
            </button>
            <button
              type="button"
              className="button"
              disabled={busy || changed.length === 0}
              onClick={() => show(sections)}
            >
              Discard
            </button>
            {saved && changed.length === 0 && (
              <span className="field-note" role="status">
                Saved.
              </span>
            )}
          </div>
        </>
      )}
    </div>
  );
}

/** The whole prompt for one of the owner's Skishes, as Skishes would send it now. */
function SystemPromptPreview({ version }: { version: number }) {
  const agents = useStore((s) => s.agents);
  const [agentId, setAgentId] = useState("");
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const selected = agents.find((agent) => agent.id === agentId) ?? agents[0];

  useEffect(() => {
    if (!selected) return;
    let current = true;
    setError(null);
    api.previewSystemPrompt(selected.id).then(
      (preview) => current && setText(preview.text),
      (err: unknown) => current && setError(message(err)),
    );
    return () => {
      current = false;
    };
  }, [selected?.id, version]);

  if (!selected) return null;
  return (
    <details className="system-prompt-preview">
      <summary>Preview the whole prompt</summary>
      <label className="field">
        <span>Skish</span>
        <select value={selected.id} onChange={(event) => setAgentId(event.target.value)}>
          {agents.map((agent) => (
            <option key={agent.id} value={agent.id}>
              {agent.name}
            </option>
          ))}
        </select>
      </label>
      <p className="field-note">
        This is the saved version for this Skish&apos;s tools, without conversation memory. The provider also adds the Skish&apos;s
        folders and network access, and Skishes adds short notes for scheduled reports, reactions, messages between Skishes, and page chats.
      </p>
      {error ? (
        <p className="secret-error" role="alert">
          {error}
        </p>
      ) : (
        <pre className="system-prompt-preview-text">{text ?? "Loading…"}</pre>
      )}
    </details>
  );
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
