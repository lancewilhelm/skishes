import {
  AVATAR_GLOWS,
  AVATAR_SHAPES,
  AVATAR_STYLES,
  AVATAR_SOLIDS,
  capitalLetters,
  cleanLetters,
  customGlowColors,
  defaultLetters,
  LETTERS_LIMITS,
  LITTLE_FACES,
  LITTLE_SHAPES,
  littleAvatar,
  parseAvatar,
  randomAvatar,
  type AgentAvatar,
  type AgentSummary,
  type AvatarColor,
  type AvatarShape,
  type AvatarStyle,
  type CustomGlow,
  type LettersAvatar,
  type LettersFinish,
  type LettersLayout,
  type LettersLimit,
  type LetterTweak,
  type LittleAvatar,
} from "@skishes/protocol";
import { useId, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { accentScope } from "../accent.ts";
import { SHAPES } from "../avatar/engine.ts";
import { lettersLook } from "../avatar/letters.ts";
import { LITTLE_FACE_LABELS, LITTLE_SHAPE_INFO } from "../avatar/little.ts";
import { colorBackground, colorLabel } from "../avatar/palette.ts";
import { uploadAgentAvatar } from "../store.ts";
import { AgentAvatar as AvatarPreview, BotFigure, LittleAvatar as LittleFigure } from "./AgentAvatar.tsx";
import { GlowField, seedGlow } from "./GlowField.tsx";
import { Icon } from "./Icon.tsx";

type Tab = "bot" | "little" | "letters" | "image";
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

/** The avatar kinds with one color, which carries over when the person switches between them. */
function colorOf(avatar: AgentAvatar): AvatarColor | undefined {
  return avatar.kind === "image" ? undefined : avatar.color;
}

/**
 * Picks how an agent looks: a bot (shape and color), a Little Skish, letters, or a picture. Bots come first.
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
  // Remember the last bot, Little Skish, and letters, so switching tabs back and forth keeps them.
  const [lastBot, setLastBot] = useState(() => (value.kind === "bot" ? value : randomAvatar(others)) as Extract<AgentAvatar, { kind: "bot" }>);
  const [lastLetters, setLastLetters] = useState(() =>
    // New letters start as bubble letters, which are capitals.
    value.kind === "letters" ? value : ({ kind: "letters", text: capitalLetters(defaultLetters(name)), color: lastBot.color, style: "bubble" } as LettersAvatar),
  );
  const [lastLittle, setLastLittle] = useState<LittleAvatar>(() => (value.kind === "little" ? value : littleAvatar(lastBot.color)));
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const choose = (avatar: AgentAvatar) => {
    if (avatar.kind === "bot") setLastBot(avatar);
    if (avatar.kind === "little") setLastLittle(avatar);
    if (avatar.kind === "letters") setLastLetters(avatar);
    onChange(avatar);
  };
  const pickTab = (next: Tab) => {
    setTab(next);
    // The color carries over between a bot, a Little Skish, and letters.
    const carried = colorOf(value);
    if (next === "bot") choose(carried ? { ...lastBot, color: carried } : lastBot);
    if (next === "little") choose(carried ? { ...lastLittle, color: carried } : lastLittle);
    if (next === "letters") choose(carried ? { ...lastLetters, color: carried } : lastLetters);
    if (next === "image" && agent?.avatar.kind === "image") onChange(agent.avatar);
  };
  const color: AvatarColor = colorOf(value) ?? lastBot.color;
  const setColor = (next: AvatarColor) => {
    if (value.kind !== "image") choose({ ...value, color: next });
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
          <AvatarPreview agent={preview} size={value.kind === "image" ? 72 : 88} state="idle" follow />
        )}
      </div>

      <div className="avatar-editor-controls">
        <div className="artifact-subtabs avatar-tabs" role="tablist" aria-label="Avatar type">
          {(["bot", "little", "letters", "image"] as const).map((kind) => (
            <button key={kind} type="button" role="tab" aria-selected={tab === kind} className={tab === kind ? "active" : undefined} onClick={() => pickTab(kind)}>
              {TAB_LABELS[kind]}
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

        {tab === "little" && value.kind === "little" && (
          <>
            <LittleControls value={value} onChange={choose} />
            <ColorPicker value={color} onPick={setColor} />
          </>
        )}

        {tab === "letters" && value.kind === "letters" && <LettersControls value={value} onChange={choose} />}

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
                ? "Skishes crops it to a square and keeps it on this host. A picture stays still; bots and Little Skishes move with what the Skish is doing."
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
          // A Skish that is being made has no page yet, so its editor shows its color, like the New Skish window.
          {...(agent ? {} : accentScope(value))}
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

const TAB_LABELS: Record<Tab, string> = { bot: "Bot", little: "Little", letters: "Letters", image: "Picture" };

/** The shape and face of a Little Skish. The avatar gallery uses it too. */
export function LittleControls({ value, onChange }: { value: LittleAvatar; onChange: (avatar: LittleAvatar) => void }) {
  const shape = value.shape ?? "squircle";
  const face = value.face ?? "pills";
  return (
    <>
      <div className="avatar-shapes" role="radiogroup" aria-label="Body shape">
        {LITTLE_SHAPES.map((option) => (
          <button
            key={option}
            type="button"
            role="radio"
            aria-checked={shape === option}
            className={`avatar-shape${shape === option ? " selected" : ""}`}
            onClick={() => onChange(littleAvatar(value.color, option, face))}
          >
            <LittleFigure avatar={littleAvatar(value.color, option)} size={22} still />
            {LITTLE_SHAPE_INFO[option].label}
          </button>
        ))}
      </div>
      <div className="avatar-shapes" role="radiogroup" aria-label="Face">
        {LITTLE_FACES.map((option) => (
          <button
            key={option}
            type="button"
            role="radio"
            aria-checked={face === option}
            className={`avatar-shape${face === option ? " selected" : ""}`}
            onClick={() => onChange(littleAvatar(value.color, shape, option))}
          >
            <LittleFigure avatar={littleAvatar(value.color, shape, option)} size={22} still />
            {LITTLE_FACE_LABELS[option]}
          </button>
        ))}
      </div>
    </>
  );
}

/** Starting points for two letters. Each one replaces the arrangement and keeps the look. */
const LETTER_PRESETS: { label: string; layout: LettersLayout }[] = [
  { label: "Side by side", layout: {} },
  { label: "Overlap", layout: { spacing: -14 } },
  { label: "One sticker", layout: { spacing: -10, oneSticker: true } },
  { label: "Bounce", layout: { spacing: -2, letters: [{ tilt: -10, raise: 6 }, { size: 92, tilt: 9, raise: -8 }] } },
  { label: "Tilted", layout: { rotate: -12 } },
  { label: "Big and small", layout: { spacing: -14, letters: [{ size: 118, tilt: -4, raise: 6 }, { size: 72, tilt: 8, raise: -24 }] } },
];

/** A second color that differs from the first, for when a person gives the second letter its own. */
function secondColor(color: AvatarColor): AvatarColor {
  return AVATAR_GLOWS.find((glow) => glow !== color && glow !== "bubblegum") ?? "lagoon";
}

/**
 * The Letters tab: the letters, Bubble or Plain, the colors, the finish of bubble letters,
 * and how the letters sit together. Every change goes through parseAvatar, which clamps the
 * numbers and leaves out defaults, so the saved value stays tidy.
 */
function LettersControls({ value, onChange }: { value: LettersAvatar; onChange: (avatar: LettersAvatar) => void }) {
  const [which, setWhich] = useState(0);
  const lastBubble = useRef<LettersAvatar | null>(null);
  const look = lettersLook(value);
  const count = Array.from(value.text).length;
  const two = count === 2;
  const index = two ? which : 0;
  const tweak = look.letters[index]!;
  const set = (next: Record<string, unknown>) => {
    const parsed = parseAvatar(next);
    if (parsed?.kind === "letters") onChange(parsed);
  };
  const setFinish = (patch: { [K in keyof LettersFinish]?: number | boolean }) => set({ ...value, finish: { ...value.finish, ...patch } });
  const setLayout = (patch: { [K in keyof LettersLayout]?: unknown }) => set({ ...value, layout: { ...value.layout, ...patch } });
  const setTweak = (patch: LetterTweak) => {
    const letters = Array.from({ length: count }, (_, i) => ({ ...value.layout?.letters?.[i] }));
    letters[index] = { ...letters[index], ...patch };
    setLayout({ letters });
  };

  return (
    <>
      <div className="avatar-letters-top">
        <label className="field avatar-letters-field">
          <span>Letters</span>
          <input
            value={value.text}
            maxLength={8}
            onChange={(event) => {
              const text = cleanLetters(event.target.value);
              if (text) set({ ...value, text });
            }}
            aria-label="Letters, up to two"
          />
        </label>
        <Chips
          label="Letter style"
          value={look.bubble ? "bubble" : "plain"}
          options={[["bubble", "Bubble"], ["plain", "Plain"]]}
          onPick={(style) => {
            if (style === "plain") {
              if (look.bubble) lastBubble.current = value;
              set({ ...value, style });
              return;
            }
            // Plain letters have no second color or finish, so bring back the ones from before.
            const last = lastBubble.current;
            set({ color2: last?.color2, finish: last?.finish, ...value, style, layout: { ...value.layout, oneSticker: last?.layout?.oneSticker } });
          }}
        />
      </div>

      <ColorPicker value={value.color} onPick={(color) => set({ ...value, color })} label={look.bubble && two ? "First letter's color" : "Color"} />
      {look.bubble && two && (
        <>
          <Chips
            label="Second letter's color"
            value={value.color2 !== undefined}
            options={[[false, "Same color"], [true, "Second letter's own color"]]}
            onPick={(own) => set({ ...value, color2: own ? secondColor(value.color) : undefined })}
          />
          {value.color2 !== undefined && <ColorPicker value={value.color2} onPick={(color2) => set({ ...value, color2 })} label="Second letter's color" />}
        </>
      )}

      {look.bubble && (
        <section className="avatar-letters-group" aria-label="Finish">
          <h3>Finish</h3>
          <Row label="Shine">
            <Chips label="Shine" value={look.shine} options={[[true, "On"], [false, "Off"]]} onPick={(shine) => setFinish({ shine })} />
          </Row>
          <Row label="Shadow">
            <Chips label="Shadow" value={look.shadow} options={[[true, "On"], [false, "Off"]]} onPick={(shadow) => setFinish({ shadow })} />
          </Row>
          <Slider label="Border" limit="border" value={look.border} onChange={(border) => setFinish({ border })} />
          <Slider label="Rim" limit="rim" step={5} value={look.rim} format={(rim) => `${rim}%`} onChange={(rim) => setFinish({ rim })} />
          <Slider label="Color direction" limit="angle" step={15} max={345} value={look.angle} format={(angle) => `${angle}°`} onChange={(angle) => setFinish({ angle })} />
        </section>
      )}

      <section className="avatar-letters-group" aria-label="Arrange">
        <h3>Arrange</h3>
        {two && (
          <div className="avatar-shapes">
            {LETTER_PRESETS.filter((preset) => look.bubble || !preset.layout.oneSticker).map((preset) => (
              <button key={preset.label} type="button" className="avatar-shuffle" onClick={() => set({ ...value, layout: preset.layout })}>
                {preset.label}
              </button>
            ))}
          </div>
        )}
        {two && <Slider label="Spacing" limit="spacing" value={look.spacing} onChange={(spacing) => setLayout({ spacing })} />}
        <Slider label="Rotate" limit="rotate" value={look.rotate} format={(rotate) => `${rotate}°`} onChange={(rotate) => setLayout({ rotate })} />
        {two && (
          <Row label="On top">
            <Chips label="On top" value={look.firstOnTop} options={[[true, "First letter"], [false, "Second letter"]]} onPick={(firstOnTop) => setLayout({ firstOnTop })} />
          </Row>
        )}
        {two && look.bubble && (
          <Row label="Overlap">
            <Chips label="Overlap" value={look.oneSticker} options={[[false, "Two stickers"], [true, "One sticker"]]} onPick={(oneSticker) => setLayout({ oneSticker })} />
          </Row>
        )}
      </section>

      <section className="avatar-letters-group" aria-label={two ? "Each letter" : "Letter"}>
        <h3>{two ? "Each letter" : "Letter"}</h3>
        {two && (
          <Chips label="Letter to adjust" value={index} options={[[0, `First (${Array.from(value.text)[0]})`], [1, `Second (${Array.from(value.text)[1]})`]]} onPick={setWhich} />
        )}
        <Slider label="Size" limit="size" value={tweak.size} format={(size) => `${size}%`} onChange={(size) => setTweak({ size })} />
        <Slider label="Tilt" limit="tilt" value={tweak.tilt} format={(tilt) => `${tilt}°`} onChange={(tilt) => setTweak({ tilt })} />
        <Slider label="Raise" limit="raise" value={tweak.raise} onChange={(raise) => setTweak({ raise })} />
        <div className="avatar-shapes">
          <button type="button" className="avatar-shuffle" onClick={() => set({ ...value, layout: undefined })} disabled={!value.layout}>
            Reset arrangement
          </button>
        </div>
      </section>
    </>
  );
}

/** A row of chips that picks one value. */
function Chips<T extends string | number | boolean>({
  label,
  value,
  options,
  onPick,
}: {
  label: string;
  value: T;
  options: [T, string][];
  onPick: (value: T) => void;
}) {
  return (
    <div className="avatar-shapes" role="radiogroup" aria-label={label}>
      {options.map(([option, text]) => (
        <button
          key={String(option)}
          type="button"
          role="radio"
          aria-checked={value === option}
          className={`avatar-shape glow-chip${value === option ? " selected" : ""}`}
          onClick={() => onPick(option)}
        >
          {text}
        </button>
      ))}
    </div>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="avatar-row">
      <span>{label}</span>
      {children}
    </div>
  );
}

/** A slider for one of the numbers in LETTERS_LIMITS, with its value beside it. */
function Slider({
  label,
  limit,
  value,
  onChange,
  step,
  max,
  format = String,
}: {
  label: string;
  limit: LettersLimit;
  value: number;
  onChange: (value: number) => void;
  step?: number;
  max?: number;
  format?: (value: number) => string;
}) {
  const range = LETTERS_LIMITS[limit];
  return (
    <label className="avatar-row avatar-slider">
      <span>{label}</span>
      <input type="range" min={range.min} max={max ?? range.max} step={step ?? range.step} value={value} onChange={(event) => onChange(Number(event.target.value))} />
      <output>{format(value)}</output>
    </label>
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
export function ColorPicker({ value, onPick, label = "Color" }: { value: AvatarColor; onPick: (color: AvatarColor) => void; label?: string }) {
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
    <div className="avatar-colors" role="radiogroup" aria-label={label}>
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
