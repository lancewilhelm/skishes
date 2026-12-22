import type { ApprovalAlwaysOption } from "@skishes/protocol";
import { useId } from "react";
import { InfoTip } from "./InfoTip.tsx";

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
  return (
    <span className="always-allow-action">
      <button type="button" className="button proposal-btn" disabled={busy} aria-describedby={tipId} onClick={() => onChoose(option.id)}>
        {option.label}
      </button>
      <InfoTip id={tipId} label={`What "${option.label}" allows`}>{option.description}</InfoTip>
    </span>
  );
}
