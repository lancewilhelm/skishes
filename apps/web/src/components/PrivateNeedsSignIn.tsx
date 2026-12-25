import { openYou } from "../store.ts";

/** Says why the private space cannot be made or opened while sign-in is off, and links to the fix. */
export function PrivateNeedsSignIn({ onLeave }: { onLeave?: () => void }) {
  return (
    <p className="field-note">
      The private space needs sign-in. Without it, any program on this computer could read it while it is open. Set a
      password on{" "}
      <button type="button" className="link" onClick={() => { onLeave?.(); openYou(); }}>your profile</button>{" "}
      first.
    </p>
  );
}
