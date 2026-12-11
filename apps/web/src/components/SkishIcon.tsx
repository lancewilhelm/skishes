import { useId } from "react";
import { iconSvg, type Palette } from "../brand.ts";
import { useStore } from "../store.ts";

/** The app icon in a palette, or in the person's chosen palette when none is given. */
export function SkishIcon({ palette, size, className }: { palette?: Palette; size: number; className?: string }) {
  const chosen = useStore((s) => s.preferences.palette);
  // The ids inside the SVG must be unique on the page, and useId's colons are not valid in url(#…).
  const id = `skish${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  return (
    <span
      className={`skish-icon${className ? ` ${className}` : ""}`}
      aria-hidden="true"
      style={{ width: size, height: size }}
      // The markup is built from constants in brand.ts, never from text that people typed.
      dangerouslySetInnerHTML={{ __html: iconSvg(palette ?? chosen, id, size) }}
    />
  );
}
