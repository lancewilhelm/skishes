/**
 * How strong a private Skish's passcode is. The page's meter and the host use the same rule, and the
 * host mixes its device key into a weak or fair passcode. See "The passcode" in docs/spec.md.
 */

/** The fewest characters that a passcode can have. */
export const PASSCODE_MIN_LENGTH = 6;

export type PasscodeStrength = "weak" | "fair" | "strong" | "very strong";

/**
 * Rates a passcode of at least six characters, or returns null for a shorter one. Digits only, or
 * fewer than 8 characters, are weak. Fewer than 12 characters and four words are fair. Sixteen
 * characters with two or more of lowercase, uppercase, digits, and symbols, or five words, are very
 * strong. Anything else is strong.
 */
export function passcodeStrength(passcode: string): PasscodeStrength | null {
  const length = [...passcode].length;
  if (length < PASSCODE_MIN_LENGTH) return null;
  const words = passcode.trim().split(/\s+/).filter(Boolean).length;
  const kinds = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9\s]/].filter((pattern) => pattern.test(passcode)).length;
  if (/^\d+$/.test(passcode) || length < 8) return "weak";
  if (length < 12 && words < 4) return "fair";
  if ((length >= 16 && kinds >= 2) || words >= 5) return "very strong";
  return "strong";
}

/** Whether the host mixes its device key into a passcode of this strength. */
export function needsDeviceKey(strength: PasscodeStrength): boolean {
  return strength === "weak" || strength === "fair";
}
