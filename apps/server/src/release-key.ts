// The Ed25519 public key that signs Skishes' release manifests. `scripts/release-key.sh` writes it.
// Until a key is set, a host cannot check for updates.
export const RELEASE_PUBLIC_KEY: string | null = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAbAWrU0o0r0ILPu3bKaS1NN8FW0ePNF0oYY1SEnV2i3c=
-----END PUBLIC KEY-----
`;
