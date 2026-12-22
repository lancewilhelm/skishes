import { type ReactNode, useRef, useState } from "react";
import { Icon } from "./Icon.tsx";

/** The top of the area that shows `element`: under the page's header, or the top of the box that scrolls it. */
function visibleTop(element: HTMLElement): number {
  for (let box = element.parentElement; box; box = box.parentElement) {
    if (/auto|scroll/.test(getComputedStyle(box).overflowY)) return Math.max(72, box.getBoundingClientRect().top + 8);
  }
  return 72;
}

/** An icon whose text shows while the person hovers it, focuses it, or after a tap. */
export function InfoTip({ id, label, icon = "info", warn = false, children }: {
  /** The bubble's ID, for another control that the text describes. */
  id: string;
  /** What the icon is, for a screen reader. */
  label: string;
  icon?: "info" | "alert";
  warn?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [shift, setShift] = useState(0);
  const [below, setBelow] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const bubble = useRef<HTMLSpanElement>(null);

  /**
   * Keeps the bubble on the screen: sideways on a narrow one, such as a phone, and below the
   * icon when the space above it is too short.
   */
  const place = () => {
    const box = trigger.current?.getBoundingClientRect();
    if (!box) return;
    const height = bubble.current?.offsetHeight ?? 0;
    setBelow(box.top - height - 6 < visibleTop(trigger.current!));
    const width = Math.min(300, window.innerWidth * 0.8);
    const centered = box.left + box.width / 2 - width / 2;
    const fitted = Math.min(Math.max(centered, 12), window.innerWidth - width - 12);
    setShift(fitted - centered);
  };
  return (
    <span className={`info-tip${warn ? " warn" : ""}${open ? " open" : ""}${below ? " below" : ""}`} onMouseEnter={place} onMouseLeave={() => setOpen(false)}>
      <button
        ref={trigger}
        type="button"
        className="info-tip-trigger"
        aria-label={label}
        aria-describedby={id}
        aria-expanded={open}
        onFocus={place}
        onClick={() => {
          place();
          setOpen((value) => !value);
        }}
        onBlur={() => setOpen(false)}
        onKeyDown={(event) => {
          if (event.key !== "Escape" || !open) return;
          event.stopPropagation();
          setOpen(false);
        }}
      >
        <Icon name={icon} size={warn ? 16 : 14} />
      </button>
      <span ref={bubble} id={id} role="tooltip" className="info-tip-bubble" style={{ transform: `translateX(calc(-50% + ${shift}px))` }}>
        {children}
      </span>
    </span>
  );
}
