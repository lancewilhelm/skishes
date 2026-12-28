import { openYou } from "../store.ts";

/** The note that stands in for provider settings until the host owner has a password. */
export function ProviderPasswordNote() {
  return (
    <p className="field-note">
      Set a password on{" "}
      <button type="button" className="link" onClick={() => openYou()}>your profile</button>
      {" "}to configure providers.
    </p>
  );
}
