import { WEAR_ITEMS, WEAR_PLACES, type AgentAvatar, type AvatarColor, type AvatarWear, type WearItem, type WearPlace, type WornPiece } from "@skishes/protocol";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { colorBackground } from "../avatar/palette.ts";
import { BotFigure } from "./AgentAvatar.tsx";
import { SolidSwatches } from "./ColorSwatches.tsx";
import { Icon } from "./Icon.tsx";

type Bot = Extract<AgentAvatar, { kind: "bot" }>;

const PLACE_LABELS: Record<WearPlace, string> = { head: "Head", eyes: "Eyes", face: "Face", neck: "Neck" };
const ITEM_LABELS: Record<WearItem, string> = {
  "top-hat": "Top hat",
  "party-hat": "Party hat",
  beanie: "Beanie",
  crown: "Crown",
  sprout: "Sprout",
  antenna: "Antenna",
  headphones: "Headphones",
  monocle: "Monocle",
  glasses: "Glasses",
  mustache: "Mustache",
  "bow-tie": "Bow tie",
  scarf: "Scarf",
};

/** A bot that wears `piece` in one place, or nothing there. An empty `wear` is left out, so equal avatars compare equal. */
function withPiece(bot: Bot, place: WearPlace, piece: WornPiece | null): Bot {
  const { wear: old, ...rest } = bot;
  const wear: Partial<Record<WearPlace, WornPiece>> = {};
  for (const other of WEAR_PLACES) {
    const worn = other === place ? piece : old?.[other];
    if (worn) wear[other] = worn;
  }
  return Object.keys(wear).length ? { ...rest, wear: wear as AvatarWear } : rest;
}

/** The accessories of a bot: a row of pieces for each place, and a color for each worn piece. */
export function AccessoryPicker({ value, onChange }: { value: Bot; onChange: (avatar: Bot) => void }) {
  // One place shows its colors at a time, so the editor stays short.
  const [coloring, setColoring] = useState<WearPlace | null>(null);
  return (
    <section className="avatar-letters-group avatar-wear" aria-label="Accessories">
      <div className="avatar-wear-head">
        <h3>Accessories</h3>
        {value.wear && (
          <button
            type="button"
            onClick={() => {
              const { wear: _, ...bare } = value;
              onChange(bare);
            }}
          >
            Take everything off
          </button>
        )}
      </div>
      {WEAR_PLACES.map((place) => (
        <PlaceRow
          key={place}
          place={place}
          value={value}
          coloring={coloring === place}
          onColoring={(open) => setColoring(open ? place : null)}
          onPick={(piece) => {
            if (piece) setColoring(place);
            else if (coloring === place) setColoring(null);
            onChange(withPiece(value, place, piece));
          }}
        />
      ))}
    </section>
  );
}

function PlaceRow({
  place,
  value,
  coloring,
  onColoring,
  onPick,
}: {
  place: WearPlace;
  value: Bot;
  coloring: boolean;
  onColoring: (open: boolean) => void;
  onPick: (piece: WornPiece | null) => void;
}) {
  const label = PLACE_LABELS[place];
  const worn: WornPiece | undefined = value.wear?.[place];
  // Without a color, eyewear and a mustache are cut out of the body, and the rest matches it.
  const cutout = place === "eyes" || place === "face";
  const setColor = (color?: AvatarColor) => worn && onPick({ item: worn.item, ...(color ? { color } : {}) });
  return (
    <div className="avatar-wear-row">
      <div className="avatar-wear-place">
        <span>{label}</span>
        {worn && (
          <button type="button" aria-expanded={coloring} aria-label={`Color of ${ITEM_LABELS[worn.item]}`} onClick={() => onColoring(!coloring)}>
            <i style={{ background: worn.color ? colorBackground(worn.color) : cutout ? "var(--bg)" : colorBackground(value.color) }} />
            Color
            <Icon name="down" size={12} />
          </button>
        )}
      </div>
      <div className="avatar-wear-choices">
        <Strip label={label} chosen={worn?.item}>
          <button type="button" role="radio" aria-checked={!worn} className={`avatar-wear-tile${worn ? "" : " selected"}`} onClick={() => onPick(null)}>
            <span className="avatar-wear-none"><Icon name="none" size={20} /></span>
            None
          </button>
          {WEAR_ITEMS[place].map((item) => {
            const on = worn?.item === item;
            const piece: WornPiece = { item, ...(worn?.color ? { color: worn.color } : {}) };
            return (
              <button
                key={item}
                type="button"
                role="radio"
                aria-checked={on}
                className={`avatar-wear-tile${on ? " selected" : ""}`}
                // Another press on the worn piece takes it off.
                onClick={() => onPick(on ? null : piece)}
              >
                <span><BotFigure shape={value.shape} color={value.color} botStyle={value.style ?? "flat"} wear={{ [place]: piece }} size={38} still /></span>
                {ITEM_LABELS[item]}
              </button>
            );
          })}
        </Strip>
        {worn && coloring && (
          <div className="avatar-swatch-row avatar-wear-colors" role="radiogroup" aria-label={`Color of ${ITEM_LABELS[worn.item]}`}>
            <button type="button" role="radio" aria-checked={!worn.color} className={`avatar-shape glow-chip${worn.color ? "" : " selected"}`} onClick={() => setColor()}>
              {cutout ? "Cutout" : "Match"}
            </button>
            <SolidSwatches value={worn.color} onPick={setColor} />
          </div>
        )}
      </div>
    </div>
  );
}

/** One line of tiles that scrolls sideways when they don't fit, with a faded edge and an arrow where there is more. */
function Strip({ label, chosen, children }: { label: string; chosen: WearItem | undefined; children: ReactNode }) {
  const strip = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState({ left: false, right: false });
  const measure = () => {
    const { scrollLeft, scrollWidth, clientWidth } = strip.current!;
    const left = scrollLeft > 2, right = scrollLeft < scrollWidth - clientWidth - 2;
    setMore((old) => (old.left === left && old.right === right ? old : { left, right }));
  };

  useEffect(() => {
    const observer = new ResizeObserver(measure);
    observer.observe(strip.current!);
    return () => observer.disconnect();
  }, []);

  // Keep the worn tile clear of the faded edges.
  useEffect(() => {
    const element = strip.current!;
    const tile = chosen && element.querySelector<HTMLElement>(".selected");
    if (!tile) return;
    const from = tile.offsetLeft, to = from + tile.offsetWidth, view = element.clientWidth;
    if (from < element.scrollLeft + EDGE) element.scrollLeft = from - EDGE;
    else if (to > element.scrollLeft + view - EDGE) element.scrollLeft = to - view + EDGE;
  }, [chosen]);

  const arrow = (direction: -1 | 1) => (
    <button
      type="button"
      className={`avatar-wear-arrow ${direction < 0 ? "left" : "right"}`}
      aria-label={`${direction < 0 ? "Earlier" : "More"} ${label.toLowerCase()} accessories`}
      onClick={() => strip.current!.scrollBy({ left: direction * strip.current!.clientWidth * 0.75, behavior: "smooth" })}
    >
      <Icon name={direction < 0 ? "back" : "chevron"} size={16} />
    </button>
  );
  return (
    <div className={`avatar-wear-strip${more.left ? " more-left" : ""}${more.right ? " more-right" : ""}`}>
      <div ref={strip} role="radiogroup" aria-label={label} onScroll={measure}>{children}</div>
      {more.left && arrow(-1)}
      {more.right && arrow(1)}
    </div>
  );
}

/** The width of a strip's faded edge, in pixels, as in styles.css. */
const EDGE = 56;
