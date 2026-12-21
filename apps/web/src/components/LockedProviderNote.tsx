/**
 * Warns that a provider puts a locked Skish's conversation outside its vault on this host. Claude
 * Subscription passes each request to Claude Code through files in the temporary folder.
 */
export function LockedProviderNote({ harness }: { harness: string | null | undefined }) {
  if (harness !== "claude-subscription") return null;
  return (
    <p className="notice warn locked-provider-note">
      Claude Subscription writes each conversation to temporary files on this host while it answers, outside the
      vault. Skishes deletes them afterward, but a crash or a disk snapshot can keep them. ChatGPT and the API
      providers write nothing on this host.
    </p>
  );
}
