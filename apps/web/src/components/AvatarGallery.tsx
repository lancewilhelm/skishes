import {
  AVATAR_GLOWS,
  AVATAR_SHAPES,
  AVATAR_SOLIDS,
  AVATAR_STYLES,
  littleAvatar,
  type AvatarStyle,
  type AvatarColor,
  type AvatarShape,
  type AvatarWear,
  type LittleAvatar,
} from "@skishes/protocol";
import { useEffect, useRef, useState } from "react";
import { ACTIONS, type AvatarState, type BotAvatar, SHAPES, STATE_INFO } from "../avatar/engine.ts";
import { LITTLE_MOOD_LABELS, type LittleMood } from "../avatar/little.ts";
import { colorLabel } from "../avatar/palette.ts";
import { AccessoryPicker } from "./AccessoryPicker.tsx";
import { BotFigure, LittleAvatar as LittleFigure } from "./AgentAvatar.tsx";
import { ColorPicker, LittleControls } from "./AvatarEditor.tsx";

/** Sample agents for the roster. They are not real agents. */
interface Look {
  shape: AvatarShape;
  color: AvatarColor;
  mouth: boolean;
  botStyle: AvatarStyle;
  wear?: AvatarWear | undefined;
}

const SAMPLES: (Look & { name: string })[] = [
  { name: "Skish", shape: "block", color: "ink", mouth: false, botStyle: "flat", wear: { head: { item: "top-hat" }, eyes: { item: "monocle" }, neck: { item: "bow-tie", color: "rose" } } },
  { name: "Mail", shape: "capsule", color: "blue", mouth: false, botStyle: "gummy" },
  { name: "Kitchen", shape: "egg", color: "amber", mouth: true, botStyle: "flat", wear: { head: { item: "sprout", color: "green" } } },
  { name: "Money", shape: "coin", color: "green", mouth: false, botStyle: "gummy", wear: { eyes: { item: "glasses" } } },
  { name: "Kids", shape: "tower", color: "bubblegum", mouth: true, botStyle: "flat" },
  { name: "Voice", shape: "drop", color: "aurora", mouth: false, botStyle: "gummy" },
];

/** A state that shows each look of a Little Skish. */
const LITTLE_MOOD_STATES: Record<LittleMood, AvatarState> = {
  idle: "idle",
  think: "thinking",
  work: "working",
  wait: "question",
  happy: "done",
  sleep: "asleep",
};

/** One made-up turn: the person asks, and the agent thinks, works, answers, and finishes. */
const TURN: [AvatarState, number, string][] = [
  ["listening", 2600, "You: “What’s on my calendar tomorrow?”"],
  ["thinking", 2000, ""],
  ["working", 2600, "Tool: calendar events"],
  ["speaking", 3600, "“Two things: the dentist at 9, and Ana’s recital at 6.”"],
  ["done", 0, ""],
];

/**
 * A page for reviewing the bot avatars' states, actions, shapes, and colors with the real
 * engine. It needs no sign-in and shows no household data. Open it at /avatars.
 */
export function AvatarGallery() {
  const [state, setState] = useState<AvatarState>("idle");
  const [replay, setReplay] = useState(0);
  const [line, setLine] = useState("");
  const [playing, setPlaying] = useState(false);
  const [looks, setLooks] = useState(SAMPLES);
  const [selected, setSelected] = useState(0);
  const [little, setLittle] = useState<LittleAvatar>(() => littleAvatar("coral"));
  const bots = useRef(new Set<BotAvatar>());
  const timer = useRef(0);
  const look = looks[selected]!;

  useEffect(() => {
    document.title = "Avatars · Skishes";
    return () => window.clearTimeout(timer.current);
  }, []);

  const track = (bot: BotAvatar | null, previous: { current: BotAvatar | null }) => {
    if (previous.current) bots.current.delete(previous.current);
    previous.current = bot;
    if (bot) bots.current.add(bot);
  };
  const stop = () => {
    window.clearTimeout(timer.current);
    setPlaying(false);
    setLine("");
  };
  const show = (next: AvatarState) => {
    stop();
    if (state === next) setReplay((count) => count + 1);
    setState(next);
  };
  const playTurn = () => {
    stop();
    setPlaying(true);
    let index = 0;
    const step = () => {
      const [next, ms, text] = TURN[index++]!;
      setState(next);
      setLine(text);
      if (ms) timer.current = window.setTimeout(step, ms);
      else setPlaying(false);
    };
    step();
  };
  const restyle = (change: Partial<Look>) =>
    setLooks((current) => current.map((item, i) => (i === selected ? { ...item, ...change } : item)));
  const sampleState = (index: number) => state === "sending" && index % 2 ? "receiving" : state;
  const info = STATE_INFO.find((item) => item.state === state)!;

  return (
    <main className="avatar-gallery">
      <header>
        <h1>Skish avatars</h1>
        <p>Every state, action, shape, style, and color, drawn by the same engine as the app. Nothing here is real data.</p>
      </header>

      <div className="gallery-row" role="group" aria-label="State">
        <span className="gallery-label">State</span>
        {STATE_INFO.filter((item) => item.state !== "ack").map((item) => (
          <button key={item.state} type="button" className={state === item.state && !playing ? "on" : undefined} onClick={() => show(item.state)}>
            {item.label}
          </button>
        ))}
        <button type="button" className="gallery-play" onClick={playTurn}>
          {playing ? "Playing…" : "▶ Play a turn"}
        </button>
      </div>
      <div className="gallery-row" role="group" aria-label="Action">
        <span className="gallery-label">Action</span>
        {ACTIONS.map((item) => (
          <button key={item.action} type="button" onClick={() => bots.current.forEach((bot) => bot.poke(item.action))}>
            {item.label}
          </button>
        ))}
      </div>
      <p className="gallery-caption">
        <b>{info.label}.</b> {info.trigger} {info.motion}
        {line && <><br />{line}</>}
      </p>

      <section className="gallery-card gallery-editor">
        <TrackedBot shape={look.shape} color={look.color} mouth={look.mouth} botStyle={look.botStyle} wear={look.wear} size={220} state={state} follow track={track} replay={replay} />
        <div className="gallery-pick">
          <h2>Shape</h2>
          <div className="avatar-shapes">
            {AVATAR_SHAPES.map((shape) => (
              <button key={shape} type="button" className={`avatar-shape${look.shape === shape ? " selected" : ""}`} onClick={() => restyle({ shape })}>
                <BotFigure shape={shape} color="ink" size={22} still />
                {SHAPES[shape].label}
              </button>
            ))}
          </div>
          <h2>Style</h2>
          <div className="avatar-shapes">
            {AVATAR_STYLES.map((botStyle) => (
              <button key={botStyle} type="button" className={`avatar-shape${look.botStyle === botStyle ? " selected" : ""}`} onClick={() => restyle({ botStyle })}>
                <BotFigure shape={look.shape} color={look.color} botStyle={botStyle} size={22} still />
                {botStyle[0]!.toUpperCase() + botStyle.slice(1)}
              </button>
            ))}
          </div>
          <h2>Mouth</h2>
          <div className="avatar-shapes">
            {[false, true].map((mouth) => (
              <button key={String(mouth)} type="button" className={`avatar-shape${look.mouth === mouth ? " selected" : ""}`} onClick={() => restyle({ mouth })}>
                <BotFigure shape={look.shape} color="ink" mouth={mouth} size={22} still />
                {mouth ? "Smile" : "No mouth"}
              </button>
            ))}
          </div>
          <h2>Color</h2>
          {/* Keyed by sample, so a custom glow's wheel starts over when another sample is picked. */}
          <ColorPicker key={selected} value={look.color} onPick={(color) => restyle({ color })} />
          <AccessoryPicker
            key={`wear-${selected}`}
            value={{ kind: "bot", shape: look.shape, color: look.color, ...(look.botStyle === "gummy" ? { style: "gummy" as const } : {}), ...(look.wear ? { wear: look.wear } : {}) }}
            onChange={({ wear }) => restyle({ wear })}
          />
        </div>
      </section>

      <section className="gallery-card">
        <h2>A household's Skishes</h2>
        <p className="gallery-note">Each Skish runs the same states on its own timing. Pick one to restyle it above.</p>
        <div className="gallery-roster">
          {looks.map((item, i) => (
            <button key={item.name} type="button" className={`gallery-person${i === selected ? " on" : ""}`} onClick={() => setSelected(i)}>
              <TrackedBot shape={item.shape} color={item.color} mouth={item.mouth} botStyle={item.botStyle} wear={item.wear} size={48} state={sampleState(i)} track={track} replay={replay} />
              <span>{item.name}</span>
            </button>
          ))}
        </div>
        <div className="gallery-sidebar">
          {looks.map((item, i) => (
            <span key={item.name}>
              <TrackedBot shape={item.shape} color={item.color} mouth={item.mouth} botStyle={item.botStyle} wear={item.wear} size={20} state={sampleState(i)} track={track} replay={replay} />
              {item.name}
            </span>
          ))}
        </div>
      </section>

      <section className="gallery-card gallery-editor">
        <LittleFigure avatar={little} size={168} state={state} />
        <div className="gallery-pick">
          <h2>Little Skish</h2>
          <div>
            <LittleControls value={little} onChange={setLittle} />
          </div>
          <h2>Color</h2>
          <ColorPicker value={little.color} onPick={(color) => setLittle({ ...little, color })} />
        </div>
      </section>

      <section className="gallery-card">
        <h2>Little Skishes</h2>
        <p className="gallery-note">Every state above maps to one of these six looks. Reduced motion keeps each pose and drops the movement.</p>
        <div className="gallery-roster">
          {(Object.keys(LITTLE_MOOD_STATES) as LittleMood[]).map((mood) => (
            <span key={mood} className="gallery-person">
              <LittleFigure avatar={little} size={48} state={LITTLE_MOOD_STATES[mood]} />
              <span>{LITTLE_MOOD_LABELS[mood]}</span>
            </span>
          ))}
        </div>
        <div className="gallery-sidebar">
          {[...AVATAR_SOLIDS, ...AVATAR_GLOWS].map((color) => (
            <span key={color}>
              <LittleFigure avatar={{ ...little, color }} size={20} state={state} seed={color} />
              {colorLabel(color)}
            </span>
          ))}
        </div>
      </section>

      <section className="gallery-card">
        <h2>States</h2>
        <table className="gallery-table">
          <thead>
            <tr>
              <th>State</th>
              <th>When</th>
              <th>Motion</th>
            </tr>
          </thead>
          <tbody>
            {STATE_INFO.map((item) => (
              <tr key={item.state} className={item.state === state ? "on" : undefined}>
                <td>{item.label}</td>
                <td>{item.trigger}</td>
                <td>{item.motion}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </main>
  );
}

function TrackedBot({
  track,
  ...props
}: {
  shape: AvatarShape;
  color: AvatarColor;
  mouth: boolean;
  botStyle: AvatarStyle;
  wear: AvatarWear | undefined;
  size: number;
  state: AvatarState;
  follow?: boolean;
  replay: number;
  track: (bot: BotAvatar | null, previous: { current: BotAvatar | null }) => void;
}) {
  const previous = useRef<BotAvatar | null>(null);
  return <BotFigure {...props} onBot={(bot) => track(bot, previous)} />;
}
