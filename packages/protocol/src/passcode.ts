/**
 * How strong a private Skish's passcode is. The page's meter and the host use the same rule, and the
 * host mixes its device key into a weak or fair passcode. See "The passcode" in docs/spec.md.
 */

/** The fewest characters that a passcode can have. */
export const PASSCODE_MIN_LENGTH = 6;

export type PasscodeStrength = "weak" | "fair" | "strong" | "very strong";

/**
 * Rates a passcode of at least six characters, or returns null for a shorter one. Digits only, fewer
 * than 8 characters, or fewer than 4 different ones are weak. Fewer than 12 characters are fair. Sixteen
 * characters with two or more of lowercase, uppercase, digits, and symbols, or with five different words, are very
 * strong. Anything else is strong. Spaces and dashes do not count, and a word has two or more letters.
 */
export function passcodeStrength(passcode: string): PasscodeStrength | null {
  if ([...passcode].length < PASSCODE_MIN_LENGTH) return null;
  // The host reads a passcode in this form, so full-width digits are digits.
  const text = passcode.normalize("NFKC");
  const words = new Set(text.toLowerCase().match(/\p{L}{2,}/gu)).size;
  const plain = text.replace(/[\s\p{Pd}]/gu, "");
  const { length } = [...plain];
  const kinds = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9\s]/].filter((pattern) => pattern.test(plain)).length;
  if (/^\p{Nd}+$/u.test(plain) || new Set(plain).size < 4 || length < 8) return "weak";
  if (length < 12) return "fair";
  if (length >= 16 && (kinds >= 2 || words >= 5)) return "very strong";
  return "strong";
}

/** Whether the host mixes its device key into a passcode of this strength. */
export function needsDeviceKey(strength: PasscodeStrength): boolean {
  return strength === "weak" || strength === "fair";
}
