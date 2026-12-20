import { EMOJI_DESCRIPTION_MAX, EMOJI_IMAGE_MAX_BYTES, emojiNameFromFile, isEmojiName } from "@skishes/protocol";
import { type FormEvent, useEffect, useMemo, useState } from "react";
import { addEmoji, useStore } from "../store.ts";
import { Icon } from "./Icon.tsx";
import { errorMessage } from "../errors.ts";

/**
 * Adds a custom emoji: a picture, a name, and what it means. With `several`, the person can
 * choose many pictures at once, and the form goes through them one at a time.
 */
export function EmojiForm({
  submitLabel = "Add emoji",
  several = false,
  onAdded,
  onCancel,
}: {
  submitLabel?: string;
  several?: boolean;
  /** Runs after the last picture is saved. */
  onAdded: (name: string) => void;
  onCancel: () => void;
}) {
  const taken = useStore((s) => s.emoji);
  const [files, setFiles] = useState<File[]>([]);
  const [at, setAt] = useState(0);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false);
  const file = files[at];
  const preview = useMemo(() => (file ? URL.createObjectURL(file) : null), [file]);
  useEffect(() => () => void (preview && URL.revokeObjectURL(preview)), [preview]);

  const cleanName = name.trim().replace(/^:|:$/g, "").toLowerCase().replace(/\s+/g, "-");
  const problem = !cleanName
    ? null
    : !isEmojiName(cleanName)
      ? "Use up to 40 letters, digits, hyphens, underscores, or plus signs."
      : taken.some((emoji) => emoji.name === cleanName)
        ? `There is already an emoji called :${cleanName}:.`
        : null;
  const tooLarge = file && file.size > EMOJI_IMAGE_MAX_BYTES ? `This picture is larger than ${EMOJI_IMAGE_MAX_BYTES / 1024} KB.` : null;

  function show(next: File | undefined) {
    setName(next ? emojiNameFromFile(next.name) : "");
    setDescription("");
    setError(null);
  }

  function choose(list: FileList | null) {
    const chosen = [...(list ?? [])].slice(0, several ? undefined : 1);
    if (!chosen.length) return;
    setFiles(chosen);
    setAt(0);
    show(chosen[0]);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    event.stopPropagation();
    if (!file || !cleanName || problem || tooLarge || busy) return;
    setBusy(true);
    setError(null);
    try {
      await addEmoji({ name: cleanName, description: description.trim(), image: file });
      if (at + 1 < files.length) {
        setAt(at + 1);
        show(files[at + 1]);
      } else {
        onAdded(cleanName);
      }
    } catch (failure) {
      setError(errorMessage(failure, "Skishes could not add this emoji."));
    } finally {
      setBusy(false);
    }
  }

  const message = tooLarge ?? problem ?? error;
  return (
    <form className="emoji-form" onSubmit={(event) => void submit(event)}>
      <h3>{files.length > 1 ? `Add emoji ${at + 1} of ${files.length}` : "Add emoji"}</h3>
      <label
        className={`emoji-drop${over ? " over" : ""}`}
        onDragOver={(event) => {
          event.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(event) => {
          event.preventDefault();
          event.stopPropagation();
          setOver(false);
          choose(event.dataTransfer.files);
        }}
      >
        {preview ? <img src={preview} alt="" /> : <Icon name="image" size={24} />}
        <span>
          <strong>{file ? "Choose another picture" : several ? "Choose pictures" : "Choose a picture"}</strong>
          PNG, GIF, JPEG, or WebP, up to {EMOJI_IMAGE_MAX_BYTES / 1024} KB
        </span>
        <input
          type="file"
          accept="image/png,image/gif,image/jpeg,image/webp"
          multiple={several}
          aria-label="Picture"
          onChange={(event) => {
            choose(event.target.files);
            event.target.value = "";
          }}
        />
      </label>
      {file && (
        <>
          <label className="field">
            <span>Name</span>
            <input value={name} autoComplete="off" spellCheck={false} placeholder="thumbs-up-kid" onChange={(event) => setName(event.target.value)} />
          </label>
          <label className="field">
            <span>What it means</span>
            <textarea
              value={description}
              maxLength={EMOJI_DESCRIPTION_MAX}
              rows={3}
              placeholder="Sarcastic approval, for when something went badly"
              onChange={(event) => setDescription(event.target.value)}
            />
          </label>
          <p className="field-note">Your Skishes cannot see the picture. They read the name and this.</p>
        </>
      )}
      {message && <p className="field-note error" role="alert">{message}</p>}
      <div className="emoji-form-actions">
        <button type="button" className="button" disabled={busy} onClick={onCancel}>Cancel</button>
        <button type="submit" className="button primary" disabled={!file || !cleanName || !!problem || !!tooLarge || busy}>
          {at + 1 < files.length ? "Add and continue" : submitLabel}
        </button>
      </div>
    </form>
  );
}
