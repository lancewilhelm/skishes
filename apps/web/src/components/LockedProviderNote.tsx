import type { AgentSummary } from "@skishes/protocol";
import { useId } from "react";
import { InfoTip } from "./InfoTip.tsx";

/**
 * Whether a provider puts a private Skish's conversation outside its vault on this host. Claude
 * Subscription passes each request to Claude Code through files in the temporary folder.
 */
function leavesVault(harness: string | null | undefined): boolean {
  return harness === "claude-subscription";
}

const AFTERWARD = "Skishes deletes them afterward, but a crash or a disk snapshot can keep them. ChatGPT and the API providers write nothing on this host.";

/** Warns about such a provider where the person picks a model for one private Skish. */
export function LockedProviderNote({ harness }: { harness: string | null | undefined }) {
  if (!leavesVault(harness)) return null;
  return (
    <p className="notice warn locked-provider-note">
      Claude Subscription writes each conversation to temporary files on this host while it answers, outside the vault. {AFTERWARD}
    </p>
  );
}

/** The same warning as a triangle, for a private Skish's row in a list of Skishes. */
export function LockedProviderTip({ agent, harness }: { agent: AgentSummary; harness: string | null | undefined }) {
  const id = useId();
  if (!agent.locked || !leavesVault(harness)) return null;
  return (
    <InfoTip id={id} label={`Warning about ${agent.name}'s model`} icon="alert" warn>
      Claude Subscription writes {agent.name}'s conversations to temporary files on this host while it answers, outside its vault. {AFTERWARD}
    </InfoTip>
  );
}
