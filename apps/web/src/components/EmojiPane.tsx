import { EMOJI_DESCRIPTION_MAX, type CustomEmoji } from "@skishes/protocol";
import { type FormEvent, useState } from "react";
import { confirmAction } from "../confirm.ts";
import { deleteEmoji, describeEmoji, useStore } from "../store.ts";
import { EmojiForm } from "./EmojiForm.tsx";
import { EmojiGlyph } from "./EmojiGlyph.tsx";
import { Icon } from "./Icon.tsx";

/** Settings → Emoji: the custom emoji that everyone on this host shares. */
export function EmojiPane() {
  const emoji = useStore((s) => s.emoji);
  const [adding, setAdding] = useState(false);
  return (
    <div className="secrets-pane emoji-pane">
      <div className="secrets-head">
        <div>
          <h3>Custom emoji</h3>
          <p className="field-note">
            Everyone on this host can react with these, and so can your Skishes. A Skish reads the name and the meaning,
            because it cannot see the picture.
          </p>
        </div>
        {!adding && (
          <button type="button" className="button" onClick={() => setAdding(true)}>
            <Icon name="plus" size={14} />
            Add emoji
          </button>
        )}
      </div>
      {adding && (
        <div className="secret-add-form">
          <EmojiForm several onAdded={() => setAdding(false)} onCancel={() => setAdding(false)} />
        </div>
      )}
      {emoji.length === 0 ? (
        !adding && <p className="secrets-empty">No custom emoji yet. Download some from a site such as Slackmojis, then add them here.</p>
      ) : (
        <div className="secrets-list">
          {emoji.map((item) => <EmojiRow key={item.name} emoji={item} />)}
        </div>
      )}
    </div>
  );
}

function EmojiRow({ emoji }: { emoji: CustomEmoji }) {
  const [draft, setDraft] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (draft === null) return;
    setBusy(true);
    const ok = await describeEmoji(emoji.name, draft.trim());
    setBusy(false);
    if (ok) setDraft(null);
  }

  async function remove() {
    const ok = await confirmAction({
      title: `Delete :${emoji.name}:?`,
      body: "Messages that have this reaction will show its name instead of the picture.",
      confirmLabel: "Delete",
      danger: true,
    });
    if (!ok) return;
    setBusy(true);
    await deleteEmoji(emoji.name);
    setBusy(false);
  }

  return (
    <div className="secret-row emoji-row">
      <span className="emoji-row-picture"><EmojiGlyph emoji={`:${emoji.name}:`} /></span>
      <div className="secret-row-main">
        <div className="secret-row-title">:{emoji.name}:</div>
        {draft === null ? (
          <p className="emoji-row-meaning">{emoji.description || "No meaning yet, so your Skishes have only the name."}</p>
        ) : (
          <form className="field emoji-row-form" onSubmit={(event) => void save(event)}>
            <textarea
              aria-label={`What :${emoji.name}: means`}
              value={draft}
              rows={3}
              maxLength={EMOJI_DESCRIPTION_MAX}
              autoFocus
              onChange={(event) => setDraft(event.target.value)}
            />
            <div className="emoji-form-actions">
              <button type="button" className="button" disabled={busy} onClick={() => setDraft(null)}>Cancel</button>
              <button type="submit" className="button primary" disabled={busy}>Save</button>
            </div>
          </form>
        )}
      </div>
      {emoji.canEdit && draft === null && (
        <div className="emoji-row-actions">
          <button type="button" className="icon-button" aria-label={`Change what :${emoji.name}: means`} title="Change the meaning" disabled={busy} onClick={() => setDraft(emoji.description)}>
            <Icon name="edit" size={15} />
          </button>
          <button type="button" className="icon-button" aria-label={`Delete :${emoji.name}:`} title="Delete" disabled={busy} onClick={() => void remove()}>
            <Icon name="trash" size={15} />
          </button>
        </div>
      )}
    </div>
  );
}
