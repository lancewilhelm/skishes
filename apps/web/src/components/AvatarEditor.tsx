import {
  AVATAR_GLOWS,
  AVATAR_SHAPES,
  AVATAR_STYLES,
  AVATAR_SOLIDS,
  cleanLetters,
  customGlowColors,
  defaultLetters,
  randomAvatar,
  type AgentAvatar,
  type AgentSummary,
  type AvatarColor,
  type AvatarShape,
  type AvatarStyle,
  type CustomGlow,
} from "@skishes/protocol";
import { useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { SHAPES } from "../avatar/engine.ts";
import { colorBackground, colorLabel } from "../avatar/palette.ts";
import { uploadAgentAvatar } from "../store.ts";
import { AgentAvatar as AvatarPreview, BotFigure } from "./AgentAvatar.tsx";
import { GlowField, seedGlow } from "./GlowField.tsx";
import { Icon } from "./Icon.tsx";

type Tab = "bot" | "letters" | "image";
type Bot = Extract<AgentAvatar, { kind: "bot" }>;

/** A bot with or without a mouth. The mouth is left out when false, so saved avatars compare equal. */
function withMouth(bot: Bot, mouth: boolean): Bot {
  const { mouth: _, ...rest } = bot;
  return mouth ? { ...rest, mouth: true } : rest;
}

/** The style is left out when flat, so saved avatars compare equal. */
function withStyle(bot: Bot, botStyle: AvatarStyle): Bot {
  const { style: _, ...rest } = bot;
  return botStyle === "flat" ? rest : { ...rest, style: botStyle };
}

/**
 * Picks how an agent looks: a bot (shape and color), letters, or a picture. Bots come first.
 * A picture needs a saved agent, because it uploads straight away.
 */
export function AvatarEditor({
  agent,
  name,
  value,
  others,
  onChange,
}: {
  /** The saved agent, or null while it is being made. */
  agent: AgentSummary | null;
  name: string;
  value: AgentAvatar;
  /** The other agents' avatars, so Shuffle can pick a look that differs from theirs. */
  others: AgentAvatar[];
  onChange: (avatar: AgentAvatar) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [editing, setEditing] = useState(false);
  const [tab, setTab] = useState<Tab>(value.kind);
  // Remember the last bot and letters, so switching tabs back and forth keeps them.
  const [lastBot, setLastBot] = useState(() => (value.kind === "bot" ? value : randomAvatar(others)) as Extract<AgentAvatar, { kind: "bot" }>);
  const [lastLetters, setLastLetters] = useState(() =>
    (value.kind === "letters" ? value : { kind: "letters", text: defaultLetters(name), color: lastBot.color }) as Extract<AgentAvatar, { kind: "letters" }>,
  );
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const choose = (avatar: AgentAvatar) => {
    if (avatar.kind === "bot") setLastBot(avatar);
    if (avatar.kind === "letters") setLastLetters(avatar);
    onChange(avatar);
  };
  const pickTab = (next: Tab) => {
    setTab(next);
    // The color carries over between a bot and letters.
    const carried = value.kind === "bot" || value.kind === "letters" ? value.color : undefined;
    if (next === "bot") choose(carried ? { ...lastBot, color: carried } : lastBot);
    if (next === "letters") choose(carried ? { ...lastLetters, color: carried } : lastLetters);
    if (next === "image" && agent?.avatar.kind === "image") onChange(agent.avatar);
  };
  const color: AvatarColor = value.kind === "bot" || value.kind === "letters" ? value.color : lastBot.color;
  const setColor = (next: AvatarColor) => {
    if (value.kind === "bot") choose({ ...value, color: next });
    if (value.kind === "letters") choose({ ...value, color: next });
  };

  const upload = async (file: File) => {
    if (!agent) return;
    setUploading(true);
    setUploadError(null);
    try {
      const image = await squareImage(file, 256);
      const error = await uploadAgentAvatar(agent.id, image);
      if (error) setUploadError(error);
    } catch {
      setUploadError("Skishes could not read that picture. Try a PNG or JPEG.");
    } finally {
      setUploading(false);
    }
  };

  const preview = { id: agent?.id ?? "", name, avatar: value };
  const controls = editing && (
    <div className="avatar-editor">
      <div className="avatar-editor-preview">
        {tab === "image" && value.kind !== "image" ? (
          <span className="avatar-picture-empty"><Icon name="image" size={22} /></span>
        ) : (
          <AvatarPreview agent={preview} size={value.kind === "bot" ? 88 : 72} state="idle" follow />
        )}
      </div>

      <div className="avatar-editor-controls">
        <div className="artifact-subtabs avatar-tabs" role="tablist" aria-label="Avatar type">
          {(["bot", "letters", "image"] as const).map((kind) => (
            <button key={kind} type="button" role="tab" aria-selected={tab === kind} className={tab === kind ? "active" : undefined} onClick={() => pickTab(kind)}>
              {kind === "bot" ? "Bot" : kind === "letters" ? "Letters" : "Picture"}
            </button>
          ))}
        </div>

        {tab === "bot" && value.kind === "bot" && (
          <>
            <div className="avatar-shapes" role="radiogroup" aria-label="Shape">
              {AVATAR_SHAPES.map((shape) => (
                <ShapeChip key={shape} shape={shape} selected={value.shape === shape} onPick={() => choose({ ...value, shape })} />
              ))}
              <button
                type="button"
                className="avatar-shuffle"
                onClick={() => {
                  let next = randomAvatar([...others, value]);
                  if (next.kind === "bot" && next.shape === value.shape && next.color === value.color) next = randomAvatar([...others, value, next]);
                  // Shuffle changes the shape and color, and keeps the mouth and style choices.
                  if (next.kind === "bot") choose(withStyle(withMouth(next, value.mouth === true), value.style ?? "flat"));
                }}
                title="Pick another look at random"
              >
                <Icon name="shuffle" size={14} />
                Shuffle
              </button>
            </div>
            <div className="avatar-shapes" role="radiogroup" aria-label="Style">
              {AVATAR_STYLES.map((botStyle) => (
                <button
                  key={botStyle}
                  type="button"
                  role="radio"
                  aria-checked={(value.style ?? "flat") === botStyle}
                  className={`avatar-shape${(value.style ?? "flat") === botStyle ? " selected" : ""}`}
                  onClick={() => choose(withStyle(value, botStyle))}
                >
                  <BotFigure shape={value.shape} color={value.color} botStyle={botStyle} size={22} still />
                  {botStyle[0]!.toUpperCase() + botStyle.slice(1)}
                </button>
              ))}
            </div>
            <div className="avatar-shapes" role="radiogroup" aria-label="Mouth">
              {[false, true].map((mouth) => (
                <button
                  key={String(mouth)}
                  type="button"
                  role="radio"
                  aria-checked={(value.mouth === true) === mouth}
                  className={`avatar-shape${(value.mouth === true) === mouth ? " selected" : ""}`}
                  onClick={() => choose(withMouth(value, mouth))}
                >
                  <BotFigure shape={value.shape} color="ink" mouth={mouth} size={22} still />
                  {mouth ? "Smile" : "No mouth"}
                </button>
              ))}
            </div>
            <ColorPicker value={color} onPick={setColor} />
          </>
        )}

        {tab === "letters" && value.kind === "letters" && (
          <>
            <label className="field avatar-letters-field">
              <span>Letters</span>
              <input
                value={value.text}
                maxLength={8}
                onChange={(event) => {
                  const text = cleanLetters(event.target.value);
                  if (text) choose({ ...value, text });
                }}
                aria-label="Letters, up to two"
              />
            </label>
            <ColorPicker value={color} onPick={setColor} />
          </>
        )}

        {tab === "image" && (
          <div className="avatar-picture-pick">
            <input
              ref={fileInput}
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif"
              hidden
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file) void upload(file);
              }}
            />
            <button type="button" className="button" disabled={!agent || uploading} onClick={() => fileInput.current?.click()}>
              <Icon name="upload" size={15} />
              {uploading ? "Uploading…" : value.kind === "image" ? "Choose another picture" : "Choose a picture"}
            </button>
            <p className="field-note">
              {agent
                ? "Skishes crops it to a square and keeps it on this host. A picture stays still; bots move with what the Skish is doing."
                : "Make the Skish first, then add a picture."}
            </p>
            {uploadError && <p className="field-note error">{uploadError}</p>}
          </div>
        )}
      </div>
    </div>
  );

  return (
    <>
      <button
        type="button"
        className="profile-avatar-button"
        aria-label="Edit avatar"
        aria-haspopup="dialog"
        onClick={() => {
          dialog.current?.showModal();
          setEditing(true);
        }}
      >
        <AvatarPreview agent={preview} size={120} state="idle" follow />
        <span className="profile-avatar-pencil"><Icon name="edit" size={15} /></span>
      </button>
      {createPortal(
        <dialog
          ref={dialog}
          className="avatar-editor-dialog"
          aria-labelledby={titleId}
          onClose={() => setEditing(false)}
          // Let the native dialog close on Escape without closing agent settings too.
          onKeyDown={(event) => {
            if (event.key === "Escape") event.stopPropagation();
          }}
        >
          <header className="modal-head">
            <h2 id={titleId}>Edit avatar</h2>
            <button
              type="button"
              className="icon-button"
              aria-label="Close avatar editor"
              onClick={() => dialog.current?.close()}
            >
              <Icon name="close" />
            </button>
          </header>
          {controls}
        </dialog>,
        document.body,
      )}
    </>
  );
}

function ShapeChip({ shape, selected, onPick }: { shape: AvatarShape; selected: boolean; onPick: () => void }) {
  return (
    <button type="button" role="radio" aria-checked={selected} className={`avatar-shape${selected ? " selected" : ""}`} onClick={onPick}>
      <BotFigure shape={shape} color="ink" size={22} still />
      {SHAPES[shape].label}
    </button>
  );
}

/** The color swatches, with a custom solid color and a custom glow. The avatar gallery uses it too. */
export function ColorPicker({ value, onPick }: { value: AvatarColor; onPick: (color: AvatarColor) => void }) {
  const custom = value.startsWith("#");
  const glow = customGlowColors(value) ? (value as CustomGlow) : null;
  const swatch = (color: AvatarColor) => (
    <button
      key={color}
      type="button"
      role="radio"
      aria-checked={value === color}
      aria-label={colorLabel(color)}
      title={colorLabel(color)}
      className={`avatar-swatch${value === color ? " selected" : ""}`}
      style={{ background: colorBackground(color) }}
      onClick={() => onPick(color)}
    />
  );
  return (
    <div className="avatar-colors" role="radiogroup" aria-label="Color">
      <div className="avatar-swatch-row">
        {AVATAR_SOLIDS.map(swatch)}
        <label
          className={`avatar-swatch avatar-swatch-custom${custom ? " selected" : ""}`}
          title="Pick any color"
          style={custom ? { background: value } : undefined}
        >
          <input
            type="color"
            value={custom ? value : "#3f7cf0"}
            onChange={(event) => onPick(event.target.value.toLowerCase() as AvatarColor)}
            aria-label="Pick any color"
          />
          {!custom && <Icon name="plus" size={14} />}
        </label>
      </div>
      <div className="avatar-swatch-row">
        {AVATAR_GLOWS.map(swatch)}
        <button
          type="button"
          role="radio"
          aria-checked={glow !== null}
          aria-label="Custom glow"
          title="Make a custom glow"
          className={`avatar-swatch avatar-swatch-glow${glow ? " selected" : ""}`}
          style={glow ? { background: colorBackground(glow) } : undefined}
          onClick={() => !glow && onPick(seedGlow(value))}
        >
          {!glow && <Icon name="spark" size={14} />}
        </button>
      </div>
      {glow && <GlowField value={glow} onChange={onPick} />}
    </div>
  );
}

/** Crops a picture to its center square and shrinks it, so uploads stay small. */
async function squareImage(file: File, size: number): Promise<Blob> {
  const bitmap = await createImageBitmap(file);
  const side = Math.min(bitmap.width, bitmap.height);
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext("2d")!;
  context.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, size, size);
  bitmap.close();
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/webp", 0.9));
  if (blob && blob.type === "image/webp") return blob;
  return new Promise<Blob>((resolve, reject) => canvas.toBlob((png) => (png ? resolve(png) : reject(new Error("encode"))), "image/png"));
}
