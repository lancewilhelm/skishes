import { PASSCODE_MIN_LENGTH, passcodeStrength, type PasscodeStrength } from "@skishes/protocol";
import { useId, useState } from "react";

const LEVEL: Record<PasscodeStrength, number> = { weak: 1, fair: 2, strong: 3, "very strong": 4 };
const LABEL: Record<PasscodeStrength, string> = { weak: "Weak", fair: "Fair", strong: "Strong", "very strong": "Very strong" };

/** The warning for a weak passcode, as the spec words it. */
export function weakWarning(passcode: string): string {
  const start = /^\d+$/.test(passcode) ? "A 6-digit code" : "A short passcode";
  return `${start} is easy to type, but someone who copies this computer could guess it in about a day. ` +
    "A passphrase of 12 characters or four words is much stronger.";
}

/** Says what is wrong with a new passcode and its second copy, or null when both are fine. */
export function newPasscodeProblem(passcode: string, again: string): string | null {
  if (!passcodeStrength(passcode)) return `Use ${PASSCODE_MIN_LENGTH} characters or more.`;
  if (passcode !== again) return "The two passcodes do not match.";
  return null;
}

/**
 * One box for a new passcode with a strength meter, and a second box to type it again. The meter
 * uses the host's rule, so a weak or fair passcode is the one that takes the device key.
 */
export function PasscodeInput(props: {
  label: string;
  value: string;
  again: string;
  disabled?: boolean;
  autoFocus?: boolean;
  onValue: (value: string) => void;
  onAgain: (value: string) => void;
}) {
  const [shown, setShown] = useState(false);
  const id = useId();
  const strength = passcodeStrength(props.value);
  const short = PASSCODE_MIN_LENGTH - [...props.value].length;
  const level = strength ? LEVEL[strength] : 0;
  const hint = strength === "weak"
    ? `${PASSCODE_MIN_LENGTH} characters is the least`
    : strength === "fair"
      ? "12 characters or four words is strong"
      : "";
  return (
    <div className="passcode-input">
      <div className="secret-field">
        <label className="secret-field-label" htmlFor={`${id}-passcode`}>{props.label}</label>
        <span className="passcode-box">
          <input
            id={`${id}-passcode`}
            type={shown ? "text" : "password"}
            autoComplete="new-password"
            spellCheck={false}
            value={props.value}
            disabled={props.disabled}
            autoFocus={props.autoFocus}
            aria-describedby={`${id}-meter`}
            onChange={(event) => props.onValue(event.target.value)}
          />
          <button type="button" className="passcode-show" disabled={props.disabled} onClick={() => setShown(!shown)}>
            {shown ? "Hide" : "Show"}
          </button>
        </span>
      </div>
      <div className="passcode-meter" data-level={level} aria-hidden="true"><i /><i /><i /><i /></div>
      <div className="passcode-meter-label" id={`${id}-meter`} aria-live="polite">
        <b data-level={level}>
          {strength ? LABEL[strength] : props.value ? `${short} more character${short === 1 ? "" : "s"}` : `At least ${PASSCODE_MIN_LENGTH} characters`}
        </b>
        {hint && <span>{hint}</span>}
      </div>
      {strength === "weak" && <p className="notice warn passcode-strength">{weakWarning(props.value)}</p>}
      <label className="secret-field">
        <span className="secret-field-label">Type it again</span>
        <input
          type={shown ? "text" : "password"}
          autoComplete="new-password"
          spellCheck={false}
          value={props.again}
          disabled={props.disabled}
          onChange={(event) => props.onAgain(event.target.value)}
        />
      </label>
    </div>
  );
}
