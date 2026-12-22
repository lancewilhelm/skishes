import { AVATAR_SOLIDS, type AvatarColor } from "@skishes/protocol";
import { colorBackground, colorLabel } from "../avatar/palette.ts";
import { Icon } from "./Icon.tsx";

/** One color to pick for an avatar. */
export function Swatch({ color, selected, onPick }: { color: AvatarColor; selected: boolean; onPick: (color: AvatarColor) => void }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      aria-label={colorLabel(color)}
      title={colorLabel(color)}
      className={`avatar-swatch${selected ? " selected" : ""}`}
      style={{ background: colorBackground(color) }}
      onClick={() => onPick(color)}
    />
  );
}

/** The solid colors, then a swatch that picks any other color. */
export function SolidSwatches({ value, onPick }: { value: AvatarColor | undefined; onPick: (color: AvatarColor) => void }) {
  const custom = value?.startsWith("#") ? value : null;
  return (
    <>
      {AVATAR_SOLIDS.map((color) => <Swatch key={color} color={color} selected={value === color} onPick={onPick} />)}
      <label
        className={`avatar-swatch avatar-swatch-custom${custom ? " selected" : ""}`}
        title="Pick any color"
        style={custom ? { background: custom } : undefined}
      >
        <input
          type="color"
          value={custom ?? "#3f7cf0"}
          onChange={(event) => onPick(event.target.value.toLowerCase() as AvatarColor)}
          aria-label="Pick any color"
        />
        {!custom && <Icon name="plus" size={14} />}
      </label>
    </>
  );
}
