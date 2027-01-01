import type { CheckIn } from "@skishes/protocol";
import { useRef, useState } from "react";
import { formatCheckIn } from "../dates.ts";
import { useDismiss, useNow } from "../hooks.ts";
import { setCheckIn } from "../store.ts";
import { Icon } from "./Icon.tsx";

/**
 * A faint line under an answer that says when the agent may write again on its own. Pressing it
 * shows what the agent plans to ask, and cancels it. Nothing stays once the check-in is over.
 */
export function CheckInLine({ threadId, messageId, checkIn }: { threadId: string; messageId: string; checkIn: CheckIn }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  // Undo shows only where the person just cancelled it, not each time they open the conversation.
  const [cancelledHere, setCancelledHere] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const now = useNow(60_000);
  useDismiss(open, root, () => setOpen(false));

  const change = async (active: boolean) => {
    setBusy(true);
    setCancelledHere(!active);
    await setCheckIn(threadId, messageId, active);
    setBusy(false);
    setOpen(false);
  };

  if (checkIn.status === "cancelled" && cancelledHere) {
    return (
      <div className="check-in" role="status">
        <span className="check-in-cancelled">
          Won’t check in
          {checkIn.at > now && (
            <button type="button" className="link-button" disabled={busy} onClick={() => void change(true)}>Undo</button>
          )}
        </span>
      </div>
    );
  }
  if (checkIn.status !== "waiting") return null;
  return (
    <div className="check-in" ref={root}>
      <button type="button" className="check-in-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name="clock" size={13} />
        {formatCheckIn(checkIn.at, { now })}
      </button>
      {open && (
        <div className="menu up check-in-menu">
          <p>{checkIn.note}</p>
          <p className="check-in-condition">Only if you haven’t said by then.</p>
          <button type="button" className="menu-item" disabled={busy} onClick={() => void change(false)}>
            <Icon name="close" size={15} />
            <span className="menu-label">Don’t check in</span>
          </button>
        </div>
      )}
    </div>
  );
}
