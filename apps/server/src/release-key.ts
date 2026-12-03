// The Ed25519 public key that signs Staf's release manifests. `scripts/release-key.sh` writes it.
// Until a key is set, a host cannot check for updates.
export const RELEASE_PUBLIC_KEY: string | null = null;
