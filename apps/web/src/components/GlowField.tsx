import { customGlow, customGlowColors, isGlowColor, type AvatarColor, type CustomGlow, type Palette } from "@skishes/protocol";
import { useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { PALETTE_COLORS } from "../brand.ts";
import { fromHsl, toHsl } from "../avatar/palette.ts";

/** A color on the wheel: hue in degrees, and saturation and lightness from 0 to 1. */
interface Dot {
  h: number;
  s: number;
  l: number;
}

type Harmony = "close" | "opposite" | "triad" | "free";

/**
 * How far each dot turns from the main one, as [bottom right] with two colors and
 * [middle, bottom right] with three. The middle sits between the others in the glow.
 */
const HARMONIES: Record<Exclude<Harmony, "free">, { label: string; two: [number]; three: [number, number] }> = {
  close: { label: "Close", two: [45], three: [35, 70] },
  opposite: { label: "Opposite", two: [180], three: [150, 210] },
  triad: { label: "Triad", two: [120], three: [120, 240] },
};

const FIELD = 160;
const RADIUS = FIELD / 2;
/** How far a pointer moves before a press on a dot counts as a drag instead of a tap. */
const DRAG_SLOP = 3;

const dotOf = (hex: string): Dot => {
  const [h, s, l] = toHsl(hex);
  return { h, s, l };
};
const hexOf = (dot: Dot) => fromHsl(((dot.h % 360) + 360) % 360, dot.s, dot.l);
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/** The glow to start from when a person picks the custom glow swatch: the color that they had, as a glow. */
export function seedGlow(color: AvatarColor): CustomGlow {
  if (customGlowColors(color)) return color as CustomGlow;
  if (isGlowColor(color)) {
    const { a, b } = PALETTE_COLORS[color as Palette];
    return customGlow(a, b);
  }
  const top = /^#[0-9a-f]{6}$/.test(color) ? color : "#ff5a8a";
  return customGlow(top, hexOf(withHarmony([dotOf(top), dotOf(top)], "close")[1]!));
}

/** Turns the other dots to keep their harmony with the main one. The dots are [top, bottom, middle?]. */
function withHarmony(dots: Dot[], harmony: Harmony): Dot[] {
  if (harmony === "free") return dots;
  const [main] = dots as [Dot];
  const { two, three } = HARMONIES[harmony];
  const turn = (offset: number, dot: Dot): Dot => ({ h: (main.h + offset) % 360, s: Math.max(0.35, main.s), l: dot.l });
  if (dots.length === 3) return [main, turn(three[1], dots[1]!), turn(three[0], dots[2]!)];
  return [main, turn(two[0], dots[1]!)];
}

/** Where a dot sits on the wheel: hue goes around from the top, and saturation goes out from the middle. */
function place(dot: Dot): { left: number; top: number } {
  const angle = ((dot.h - 90) * Math.PI) / 180;
  return { left: RADIUS + Math.cos(angle) * dot.s * RADIUS, top: RADIUS + Math.sin(angle) * dot.s * RADIUS };
}

/**
 * A wheel for making a custom glow. Each dot is a color: drag it to change the hue and
 * saturation, or tap it to pick an exact color. The big dot is the main color, at the top
 * left of the glow. A harmony turns the other dots along with it, and moving any other dot
 * leaves the harmony.
 */
export function GlowField({ value, onChange }: { value: CustomGlow; onChange: (color: CustomGlow) => void }) {
  // The dots live here while the field is open, so that turning colors into hex and back does
  // not move them while a person drags.
  const [dots, setDots] = useState<Dot[]>(() => {
    const colors = customGlowColors(value)!;
    return [dotOf(colors.top), dotOf(colors.bottom), ...(colors.middle ? [dotOf(colors.middle)] : [])];
  });
  const [harmony, setHarmony] = useState<Harmony>("free");
  const field = useRef<HTMLDivElement>(null);
  const pickers = useRef<(HTMLInputElement | null)[]>([]);
  const drag = useRef<{ index: number; x: number; y: number; moved: boolean } | null>(null);

  const commit = (next: Dot[], nextHarmony = harmony) => {
    const tuned = withHarmony(next, nextHarmony);
    setDots(tuned);
    setHarmony(nextHarmony);
    const [top, bottom, middle] = tuned.map(hexOf) as [string, string, string | undefined];
    onChange(customGlow(top, bottom, middle));
  };
  /** Changes one dot. Moving any dot but the main one leaves the harmony. */
  const move = (index: number, dot: Dot) => commit(dots.map((d, i) => (i === index ? dot : d)), index === 0 ? harmony : "free");

  const lightness = dots.reduce((sum, dot) => sum + dot.l, 0) / dots.length;
  const percent = `${Math.round(lightness * 100)}%`;
  // In HSL, a color at a fixed hue and lightness mixes linearly from gray to full saturation,
  // so a gray center that fades out over a ring of hues draws the wheel exactly.
  const wheel =
    `radial-gradient(closest-side, hsl(0 0% ${percent}), hsl(0 0% ${percent} / 0)), ` +
    `conic-gradient(${[0, 60, 120, 180, 240, 300, 360].map((h) => `hsl(${h} 100% ${percent})`).join(", ")})`;

  const pointAt = (event: PointerEvent): Pick<Dot, "h" | "s"> => {
    const box = field.current!.getBoundingClientRect();
    const dx = event.clientX - box.left - RADIUS, dy = event.clientY - box.top - RADIUS;
    return { h: ((Math.atan2(dy, dx) * 180) / Math.PI + 450) % 360, s: clamp(Math.hypot(dx, dy) / RADIUS, 0, 1) };
  };
  const onKey = (index: number, event: KeyboardEvent) => {
    const dot = dots[index]!;
    const step = event.shiftKey ? 15 : 5;
    const turns: Record<string, Partial<Dot>> = {
      ArrowLeft: { h: (dot.h - step + 360) % 360 },
      ArrowRight: { h: (dot.h + step) % 360 },
      ArrowUp: { s: clamp(dot.s + step / 100, 0, 1) },
      ArrowDown: { s: clamp(dot.s - step / 100, 0, 1) },
    };
    if (!turns[event.key]) return;
    event.preventDefault();
    move(index, { ...dot, ...turns[event.key] });
  };
  const names = ["Top left color", "Bottom right color", "Middle color"];

  return (
    <div className="glow-field">
      <div ref={field} className="glow-wheel" style={{ background: wheel }}>
        {dots.map((dot, index) => (
          <button
            key={index}
            type="button"
            className={`glow-dot${index === 0 ? " main" : ""}`}
            style={{ ...place(dot), background: hexOf(dot) }}
            aria-label={`${names[index]}, ${hexOf(dot)}. Drag or use the arrow keys to change it, or press Enter to pick an exact color.`}
            title={`${names[index]}: drag it, or tap to pick an exact color`}
            onPointerDown={(event) => {
              event.currentTarget.setPointerCapture(event.pointerId);
              drag.current = { index, x: event.clientX, y: event.clientY, moved: false };
            }}
            onPointerMove={(event) => {
              const pressed = drag.current;
              if (!pressed || pressed.index !== index) return;
              if (!pressed.moved && Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) < DRAG_SLOP) return;
              pressed.moved = true;
              move(index, { ...dot, ...pointAt(event) });
            }}
            onPointerUp={() => {
              // A drag ends on its own; the click that follows a tap opens the picker.
              if (drag.current?.moved) setTimeout(() => (drag.current = null));
              else drag.current = null;
            }}
            onClick={() => {
              if (drag.current?.moved) return;
              const picker = pickers.current[index];
              if (!picker) return;
              try {
                picker.showPicker();
              } catch {
                picker.click();
              }
            }}
            onKeyDown={(event) => onKey(index, event)}
          >
            <input
              ref={(input) => {
                pickers.current[index] = input;
              }}
              type="color"
              tabIndex={-1}
              aria-hidden="true"
              value={hexOf(dot)}
              onChange={(event) => move(index, dotOf(event.target.value))}
            />
          </button>
        ))}
      </div>

      <div className="glow-side">
        <div className="avatar-shapes" role="radiogroup" aria-label="Harmony">
          {(["close", "opposite", "triad"] as const).map((key) => (
            <button
              key={key}
              type="button"
              role="radio"
              aria-checked={harmony === key}
              className={`avatar-shape glow-chip${harmony === key ? " selected" : ""}`}
              title={harmony === key ? "Move each color on its own" : "Turn the other colors with the main one"}
              // Pressing the chosen harmony again lets each color move on its own.
              onClick={() => commit(dots, harmony === key ? "free" : key)}
            >
              {HARMONIES[key].label}
            </button>
          ))}
        </div>
        <label className="glow-slider">
          <span>Brightness</span>
          <input
            type="range"
            min={15}
            max={85}
            value={Math.round(lightness * 100)}
            onChange={(event) => {
              const change = Number(event.target.value) / 100 - lightness;
              commit(dots.map((dot) => ({ ...dot, l: clamp(dot.l + change, 0.08, 0.92) })));
            }}
          />
        </label>
        <div className="avatar-shapes">
          {dots.length === 2 ? (
            <button
              type="button"
              className="avatar-shuffle"
              onClick={() => {
                const [top, bottom] = dots as [Dot, Dot];
                const gap = ((bottom.h - top.h + 540) % 360) - 180;
                commit([top, bottom, { h: (top.h + gap / 2 + 360) % 360, s: (top.s + bottom.s) / 2, l: (top.l + bottom.l) / 2 }]);
              }}
            >
              Add a middle color
            </button>
          ) : (
            <button type="button" className="avatar-shuffle" onClick={() => commit(dots.slice(0, 2))}>
              Remove the middle color
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
