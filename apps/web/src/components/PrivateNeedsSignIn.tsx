import { openYou } from "../store.ts";

/** Says why a private Skish cannot be made or opened while sign-in is off, and links to the fix. */
export function PrivateNeedsSignIn() {
  return (
    <p className="field-note">
      Private Skishes need sign-in. Without it, any program on this computer could read one while it is open. Set a
      password on{" "}
      <button type="button" className="link" onClick={() => openYou()}>your profile</button>{" "}
      first.
    </p>
  );
}
