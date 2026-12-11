import { CONFETTI_INTENSITY } from "@skishes/protocol";
import { type CSSProperties, type KeyboardEvent, type PointerEvent, useEffect, useRef, useState } from "react";
import { celebrate, popTick, SNAP_CURVE, SNAP_MS } from "../celebrate.ts";
import { COLORS } from "../confetti.ts";
import { updatePreferences, useStore } from "../store.ts";
import { Switch } from "./ConnectionsPane.tsx";

const TICKS = CONFETTI_INTENSITY.max;
/** Four ticks to a name. */
const LEVELS = ["Subtle", "Cheerful", "Party", "Parade", "Chaos"];
/** How long the bar rests before its value is saved. */
const SAVE_AFTER_MS = 400;

/** How each tick looks once it is lit: a piece of confetti with its own colour, lean, and shape. */
const PIECES = Array.from({ length: TICKS }, (_, i) => ({
  color: COLORS[(i * 3) % COLORS.length]!,
  lean: ((i * 47) % 61) - 30,
  round: i % 4 === 2,
  tall: 9 + i * 0.3,
}));

function levelName(value: number): string {
  return LEVELS[Math.min(LEVELS.length - 1, Math.floor((value - 1) / 4))]!;
}

export function ConfettiLab() {
  const on = useStore((s) => s.preferences.confetti);
  return (
    <div className="lab-settings">
      <Switch label="Thank-you confetti" on={on} disabled={false} onChange={(next) => void updatePreferences({ confetti: next })}>
        <strong>Thank-you confetti</strong>
        <span className="field-note">Throw confetti when you thank an agent.</span>
      </Switch>
      {on && <Celebrate />}
    </div>
  );
}

/**
 * The name of the level, changing letter by letter: the old letters blur and shrink away where they stood while the
 * new ones grow in over them. Every name stands against the right edge, so a longer or shorter name moves nothing.
 */
function Level({ text }: { text: string }) {
  const [words, setWords] = useState([{ id: 0, text }]);
  const last = words[words.length - 1]!;
  if (last.text !== text) setWords([...words, { id: last.id + 1, text }]);
  useEffect(() => {
    if (words.length < 2) return;
    // The names that have left are taken away once their letters have faded.
    const timer = setTimeout(() => setWords((all) => all.filter((word) => word.id >= last.id)), 320);
    return () => clearTimeout(timer);
  }, [words.length, last.id]);

  return (
    <span className="confetti-level" style={{ "--cf-snap": SNAP_CURVE, "--cf-snap-ms": `${SNAP_MS}ms` } as CSSProperties} aria-hidden>
      {words.map((word) => (
        <span key={word.id} className="confetti-word" data-out={word !== last || undefined} data-new={word.id > 0 || undefined}>
          {[...word.text].map((letter, i) => (
            <span key={i} className="confetti-letter" style={{ "--i": i } as CSSProperties}>{letter}</span>
          ))}
        </span>
      ))}
    </span>
  );
}

/**
 * The intensity bar and a button to try it. The bar is a row of ticks; the ones it reaches turn into confetti pieces
 * and pop a few into the air as they do. The value is saved once the bar rests.
 */
function Celebrate() {
  const saved = useStore((s) => s.preferences.confettiIntensity);
  const [value, setValue] = useState(saved);
  const tray = useRef<HTMLDivElement>(null), bar = useRef<HTMLDivElement>(null), button = useRef<HTMLButtonElement>(null);
  const current = useRef(value), dragging = useRef(false), saveTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [held, setHeld] = useState(false);

  // A change from another device moves the bar, unless the person is moving it here.
  useEffect(() => {
    if (dragging.current || saveTimer.current || saved === current.current) return;
    current.current = saved;
    setValue(saved);
  }, [saved]);
  useEffect(() => () => {
    if (!saveTimer.current) return;
    clearTimeout(saveTimer.current);
    void updatePreferences({ confettiIntensity: current.current });
  }, []);

  const save = () => {
    clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => {
      saveTimer.current = undefined;
      void updatePreferences({ confettiIntensity: current.current });
    }, SAVE_AFTER_MS);
  };

  const move = (next: number) => {
    const to = Math.min(TICKS, Math.max(1, Math.round(next))), from = current.current;
    if (to === from) return;
    current.current = to;
    setValue(to);
    save();
    // Every tick the bar gains throws a little of its own, and the further up the bar the more.
    const slots = bar.current!.children;
    for (let i = from; i < to; i++) popTick(slots[i]!, i);
  };

  const valueAt = (clientX: number) => {
    const slots = bar.current!.children;
    const first = slots[0]!.getBoundingClientRect(), last = slots[TICKS - 1]!.getBoundingClientRect();
    const from = first.left + first.width / 2, to = last.left + last.width / 2;
    return 1 + ((clientX - from) / (to - from || 1)) * (TICKS - 1);
  };
  const onDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    dragging.current = true;
    setHeld(true);
    move(valueAt(event.clientX));
  };
  const onMove = (event: PointerEvent<HTMLDivElement>) => { if (dragging.current) move(valueAt(event.clientX)); };
  const onUp = () => { dragging.current = false; setHeld(false); };
  const onKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const steps: Record<string, number> = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1, PageUp: 4, PageDown: -4, Home: -TICKS, End: TICKS };
    const by = steps[event.key];
    if (!by) return;
    event.preventDefault();
    move(current.current + by);
  };

  const level = levelName(value);

  return (
    <div ref={tray} className="confetti-tray">
      <div className="confetti-panel">
        <div className="confetti-head">
          <span className="confetti-label">Intensity</span>
          <Level text={level} />
        </div>
        <div
          ref={bar}
          className="confetti-bar"
          role="slider"
          tabIndex={0}
          aria-label="Confetti intensity"
          aria-valuemin={1}
          aria-valuemax={TICKS}
          aria-valuenow={value}
          aria-valuetext={level}
          aria-orientation="horizontal"
          data-held={held || undefined}
          onPointerDown={onDown}
          onPointerMove={onMove}
          onPointerUp={onUp}
          onPointerCancel={onUp}
          onKeyDown={onKey}
        >
          {PIECES.map((piece, i) => (
            <span key={i} className="confetti-slot">
              <span
                className="confetti-tick"
                data-lit={i < value || undefined}
                data-head={i === value - 1 || undefined}
                data-round={piece.round || undefined}
                style={{ "--color": piece.color, "--lean": `${piece.lean}deg`, "--tall": `${piece.tall}px` } as CSSProperties}
              />
            </span>
          ))}
        </div>
      </div>
      <button ref={button} type="button" className="confetti-button" onClick={() => celebrate(button.current!, current.current, tray.current)}>
        Celebrate
      </button>
    </div>
  );
}
