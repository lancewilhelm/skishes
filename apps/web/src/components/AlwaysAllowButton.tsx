import type { ApprovalAlwaysOption } from "@skishes/protocol";
import { useId, useRef, useState } from "react";
import { Icon } from "./Icon.tsx";

/**
 * A button that approves and stops asking, with an info icon beside it. What the choice allows
 * stays out of the card until the person hovers, focuses, or taps the icon.
 */
export function AlwaysAllowButton({
  option,
  busy,
  onChoose,
}: {
  option: ApprovalAlwaysOption;
  busy: boolean;
  onChoose: (id: string) => void;
}) {
  const tipId = useId();
  const [open, setOpen] = useState(false);
  const [shift, setShift] = useState(0);
  const [below, setBelow] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const bubble = useRef<HTMLSpanElement>(null);

  /**
   * Keeps the bubble on the screen: sideways on a narrow one, such as a phone, and below the
   * icon when the space above it, under the page's header, is too short.
   */
  const place = () => {
    const box = trigger.current?.getBoundingClientRect();
    if (!box) return;
    const height = bubble.current?.offsetHeight ?? 0;
    setBelow(box.top - height - 6 < 72);
    const width = Math.min(300, window.innerWidth * 0.8);
    const centered = box.left + box.width / 2 - width / 2;
    const fitted = Math.min(Math.max(centered, 12), window.innerWidth - width - 12);
    setShift(fitted - centered);
  };
  return (
    <span className="always-allow-action">
      <button type="button" className="button proposal-btn" disabled={busy} aria-describedby={tipId} onClick={() => onChoose(option.id)}>
        {option.label}
      </button>
      <span className={`info-tip${open ? " open" : ""}${below ? " below" : ""}`} onMouseEnter={place} onMouseLeave={() => setOpen(false)}>
        <button
          ref={trigger}
          type="button"
          className="info-tip-trigger"
          aria-label={`What "${option.label}" allows`}
          aria-expanded={open}
          onFocus={place}
          onClick={() => {
            place();
            setOpen((value) => !value);
          }}
          onBlur={() => setOpen(false)}
          onKeyDown={(event) => {
            if (event.key === "Escape") setOpen(false);
          }}
        >
          <Icon name="info" size={14} />
        </button>
        <span ref={bubble} id={tipId} role="tooltip" className="info-tip-bubble" style={{ transform: `translateX(calc(-50% + ${shift}px))` }}>
          {option.description}
        </span>
      </span>
    </span>
  );
}
