import { AVATAR_GLOWS, AVATAR_SHAPES, AVATAR_SOLIDS, type AvatarColor, type AvatarShape } from "@skishes/protocol";
import { useEffect, useRef, useState } from "react";
import { ACTIONS, type AvatarState, type BotAvatar, SHAPES, STATE_INFO } from "../avatar/engine.ts";
import { colorBackground, colorLabel } from "../avatar/palette.ts";
import { BotFigure } from "./AgentAvatar.tsx";

/** Sample agents for the roster. They are not real agents. */
interface Look {
  shape: AvatarShape;
  color: AvatarColor;
  mouth: boolean;
  bubble: boolean;
}

const SAMPLES: (Look & { name: string })[] = [
  { name: "Skish", shape: "block", color: "ink", mouth: false, bubble: false },
  { name: "Mail", shape: "capsule", color: "blue", mouth: false, bubble: true },
  { name: "Kitchen", shape: "egg", color: "amber", mouth: true, bubble: false },
  { name: "Money", shape: "coin", color: "green", mouth: false, bubble: true },
  { name: "Kids", shape: "tower", color: "bubblegum", mouth: true, bubble: false },
  { name: "Voice", shape: "drop", color: "aurora", mouth: false, bubble: true },
];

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
  const [line, setLine] = useState("");
  const [playing, setPlaying] = useState(false);
  const [looks, setLooks] = useState(SAMPLES);
  const [selected, setSelected] = useState(0);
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
        <TrackedBot shape={look.shape} color={look.color} mouth={look.mouth} bubble={look.bubble} size={220} state={state} follow track={track} />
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
            {[false, true].map((bubble) => (
              <button key={String(bubble)} type="button" className={`avatar-shape${look.bubble === bubble ? " selected" : ""}`} onClick={() => restyle({ bubble })}>
                <BotFigure shape={look.shape} color={look.color} bubble={bubble} size={22} still />
                {bubble ? "Bubble" : "Flat"}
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
          <div className="avatar-colors">
            {[AVATAR_SOLIDS, AVATAR_GLOWS].map((row, i) => (
              <div key={i} className="avatar-swatch-row">
                {row.map((color) => (
                  <button
                    key={color}
                    type="button"
                    title={colorLabel(color)}
                    aria-label={colorLabel(color)}
                    className={`avatar-swatch${look.color === color ? " selected" : ""}`}
                    style={{ background: colorBackground(color) }}
                    onClick={() => restyle({ color })}
                  />
                ))}
                {i === 1 && (
                  <label className={`avatar-swatch avatar-swatch-custom${look.color.startsWith("#") ? " selected" : ""}`} title="Pick any color">
                    <input type="color" aria-label="Pick any color" onChange={(event) => restyle({ color: event.target.value.toLowerCase() as AvatarColor })} />
                  </label>
                )}
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="gallery-card">
        <h2>A household's Skishes</h2>
        <p className="gallery-note">Each Skish runs the same states on its own timing. Pick one to restyle it above.</p>
        <div className="gallery-roster">
          {looks.map((item, i) => (
            <button key={item.name} type="button" className={`gallery-person${i === selected ? " on" : ""}`} onClick={() => setSelected(i)}>
              <TrackedBot shape={item.shape} color={item.color} mouth={item.mouth} bubble={item.bubble} size={48} state={state} track={track} />
              <span>{item.name}</span>
            </button>
          ))}
        </div>
        <div className="gallery-sidebar">
          {looks.map((item) => (
            <span key={item.name}>
              <TrackedBot shape={item.shape} color={item.color} mouth={item.mouth} bubble={item.bubble} size={20} state={state} track={track} />
              {item.name}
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
  bubble: boolean;
  size: number;
  state: AvatarState;
  follow?: boolean;
  track: (bot: BotAvatar | null, previous: { current: BotAvatar | null }) => void;
}) {
  const previous = useRef<BotAvatar | null>(null);
  return <BotFigure {...props} onBot={(bot) => track(bot, previous)} />;
}
