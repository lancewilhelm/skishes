import type { PasskeySummary } from "@skishes/protocol";

/**
 * Passkeys that open the private space, such as Face ID or Touch ID. The browser's PRF extension
 * gives a secret for each credential and salt, which the host uses in place of the passcode to
 * unwrap the person's private key. The host never stores the secret.
 */

/** Whether this browser can use a passkey here. WebAuthn needs HTTPS or localhost, and a host name, not an IP address. */
export function passkeysAvailable(): boolean {
  return pageAllowsPasskeys() && typeof window.PublicKeyCredential === "function";
}

function pageAllowsPasskeys(): boolean {
  return typeof window !== "undefined" && window.isSecureContext && !/^\d+\.\d+\.\d+\.\d+$|^\[/.test(location.hostname);
}

/**
 * Whether a passkey can open the private space from this page: `ready`; `address` when the page is at
 * an IP address or over HTTP; `browser` when the browser has no WebAuthn or says that it lacks the
 * PRF extension; or `device` when the device has no built-in unlock, so only a phone or a security
 * key can be used. A browser that does not say whether it has PRF finds out when the passkey is made.
 */
export async function passkeySupport(): Promise<"ready" | "address" | "browser" | "device"> {
  if (!pageAllowsPasskeys()) return "address";
  const credential = window.PublicKeyCredential as (typeof PublicKeyCredential & {
    getClientCapabilities?: () => Promise<Record<string, boolean | undefined>>;
  }) | undefined;
  if (typeof credential !== "function") return "browser";
  const capabilities = await credential.getClientCapabilities?.().catch(() => undefined);
  if (capabilities?.["extension:prf"] === false) return "browser";
  const builtIn = await credential.isUserVerifyingPlatformAuthenticatorAvailable().catch(() => false);
  return builtIn ? "ready" : "device";
}

/** The built-in unlock on this device, as a person knows it, for the words around adding a passkey. */
export interface DeviceUnlock {
  /** The unlock's name, such as "Touch ID". */
  name: string;
  /** The step's short label. */
  step: string;
  /** The device, such as "this Mac". */
  device: string;
  /** The passkey's label in the space's lock settings. */
  label: string;
  /** The button that adds it. */
  button: string;
  /** The lock screen's button that opens the space with it. */
  unlock: string;
}

/**
 * Names this device's unlock from the browser's description of it. An iPhone or iPad gets "Face ID
 * or Touch ID", because a page cannot tell which one it has.
 */
export function deviceUnlock(agent = typeof navigator === "undefined" ? "" : navigator.userAgent, touch = typeof navigator === "undefined" ? 0 : navigator.maxTouchPoints): DeviceUnlock {
  if (/iPhone/.test(agent)) return { name: "Face ID or Touch ID", step: "Face ID", device: "this iPhone", label: "iPhone", button: "Turn it on", unlock: "Unlock with Face ID or Touch ID" };
  // iPadOS describes itself as a Mac, but a Mac has no touch screen.
  if (/iPad/.test(agent) || (/Macintosh/.test(agent) && touch > 1)) {
    return { name: "Face ID or Touch ID", step: "Face ID", device: "this iPad", label: "iPad", button: "Turn it on", unlock: "Unlock with Face ID or Touch ID" };
  }
  if (/Android/.test(agent)) return { name: "your fingerprint or screen lock", step: "Fingerprint", device: "this phone", label: "Android phone", button: "Turn it on", unlock: "Unlock with your fingerprint" };
  if (/Mac/.test(agent)) return { name: "Touch ID", step: "Touch ID", device: "this Mac", label: "Mac", button: "Use Touch ID", unlock: "Unlock with Touch ID" };
  if (/Windows/.test(agent)) return { name: "Windows Hello", step: "Windows Hello", device: "this PC", label: "Windows Hello", button: "Use Windows Hello", unlock: "Unlock with Windows Hello" };
  return { name: "a passkey", step: "Passkey", device: "this device", label: "Passkey", button: "Add a passkey", unlock: "Unlock with a passkey" };
}

/** Makes a passkey for Skishes and reads its secret. Throws an error with a message for the person. */
export async function createPasskey(userName: string): Promise<{ credentialId: string; salt: string; secret: string }> {
  const salt = random(32);
  const credential = (await navigator.credentials.create({
    publicKey: {
      rp: { name: "Skishes" },
      user: { id: random(16), name: userName, displayName: userName },
      challenge: random(32),
      pubKeyCredParams: [
        { type: "public-key", alg: -7 },
        { type: "public-key", alg: -257 },
      ],
      authenticatorSelection: { residentKey: "preferred", userVerification: "required" },
      extensions: { prf: { eval: { first: salt } } } as AuthenticationExtensionsClientInputs,
    },
  })) as PublicKeyCredential | null;
  if (!credential) throw new Error("No passkey was made.");
  const prf = (credential.getClientExtensionResults() as { prf?: { enabled?: boolean; results?: { first?: BufferSource } } }).prf;
  if (prf?.enabled === false) throw new Error("This passkey cannot open your private space, because it does not support the PRF extension.");
  const credentialId = toBase64Url(credential.rawId);
  // Some authenticators give the secret only when the passkey is used, not when it is made.
  const secret = prf?.results?.first
    ? toBase64Url(prf.results.first)
    : (await readPasskey([{ credentialId, salt: toBase64Url(salt), label: "", createdAt: 0 }])).secret;
  return { credentialId, salt: toBase64Url(salt), secret };
}

/** Asks for one of the person's passkeys, such as with Face ID or Touch ID, and returns its secret. */
export async function readPasskey(passkeys: PasskeySummary[]): Promise<{ credentialId: string; secret: string }> {
  const assertion = (await navigator.credentials.get({
    publicKey: {
      challenge: random(32),
      allowCredentials: passkeys.map((passkey) => ({ type: "public-key", id: fromBase64Url(passkey.credentialId) })),
      userVerification: "required",
      extensions: {
        prf: { evalByCredential: Object.fromEntries(passkeys.map((passkey) => [passkey.credentialId, { first: fromBase64Url(passkey.salt) }])) },
      } as AuthenticationExtensionsClientInputs,
    },
  })) as PublicKeyCredential | null;
  if (!assertion) throw new Error("No passkey was used.");
  const first = (assertion.getClientExtensionResults() as { prf?: { results?: { first?: BufferSource } } }).prf?.results?.first;
  if (!first) throw new Error("This passkey did not give Skishes its secret. It needs to support the PRF extension.");
  return { credentialId: toBase64Url(assertion.rawId), secret: toBase64Url(first) };
}

/** A message for a passkey that failed, with the browser's cancel written plainly. */
export function passkeyError(error: unknown): string {
  if (error instanceof DOMException && error.name === "NotAllowedError") return "The passkey was canceled or timed out.";
  return error instanceof Error ? error.message : String(error);
}

function random(length: number): Uint8Array<ArrayBuffer> {
  return crypto.getRandomValues(new Uint8Array(new ArrayBuffer(length)));
}

function toBase64Url(data: BufferSource): string {
  const bytes = data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  let text = "";
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(text: string): Uint8Array<ArrayBuffer> {
  const plain = atob(text.replace(/-/g, "+").replace(/_/g, "/"));
  const bytes = new Uint8Array(new ArrayBuffer(plain.length));
  for (let i = 0; i < plain.length; i++) bytes[i] = plain.charCodeAt(i);
  return bytes;
}
