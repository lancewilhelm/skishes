import type { AgentSummary } from "@skishes/protocol";
import { useState } from "react";
import { shownAgents } from "../sidebar.ts";
import { enterPrivateSpace, inPrivateSpace, leavePrivateSpace, openAgentPanel, useStore } from "../store.ts";
import { EmptyState } from "./EmptyState.tsx";
import { Icon } from "./Icon.tsx";
import { SpaceSetup } from "./SpaceSetup.tsx";

/** All of the person's agents, and those that the sidebar and the roster show: in the private space, only the ones there. */
export function useShownAgents(): { agents: AgentSummary[]; shown: AgentSummary[]; inside: boolean } {
  const agents = useStore((s) => s.agents);
  const inside = useStore(inPrivateSpace);
  return { agents, shown: shownAgents(agents, inside), inside };
}

/** Whether the page shows the private space and this session has it open. */
export function usePrivateSpaceOpen(): boolean {
  return useStore((s) => inPrivateSpace(s) && s.privateSpace?.open === true);
}

/**
 * The lock that goes into the private space and out of it. It shows for everyone, also before they have a
 * space, so that it does not give away that somebody has one. The first press sets the space up. In the
 * space it turns to the accent color, and it is the only sign of the space and the only way out.
 */
export function PrivateSpaceButton({ phone = false }: { phone?: boolean }) {
  const inside = useStore(inPrivateSpace);
  const exists = useStore((s) => s.privateSpace !== null);
  const [settingUp, setSettingUp] = useState(false);
  if (inside) return <LeaveButton phone={phone} named />;
  return (
    <>
      <button
        type="button"
        className={`icon-button private-space-button${phone ? " mobile-icon-button" : ""}`}
        aria-label="Private space"
        title="Private space"
        onClick={exists ? enterPrivateSpace : () => setSettingUp(true)}
      >
        <Icon name="lock" size={phone ? 20 : 17} />
      </button>
      {settingUp && (
        <SpaceSetup
          onClose={(made) => {
            setSettingUp(false);
            if (made) enterPrivateSpace();
          }}
        />
      )}
    </>
  );
}

/** The lock inside the space. `named` adds the word Lock while the space is open, where there is room for it. */
export function LeaveButton({ phone = false, named = false }: { phone?: boolean; named?: boolean }) {
  const open = usePrivateSpaceOpen();
  const label = open ? "Lock and leave the private space" : "Leave the private space";
  return (
    <button
      type="button"
      className={`private-space-button private-space-leave${phone ? " phone" : ""}${named && open ? " named" : ""}`}
      aria-label={label}
      title={label}
      onClick={leavePrivateSpace}
    >
      <Icon name={open ? "lock-open" : "lock"} size={phone ? 20 : 17} />
      {named && open && <span>Lock</span>}
    </button>
  );
}

/** The open private space before it has a Skish. */
export function EmptyPrivateSpace() {
  return (
    <EmptyState
      size="page"
      icon="lock-open"
      title="Your private space is empty"
      action={{ label: "New private Skish", onClick: () => openAgentPanel({ mode: "create" }) }}
    >
      Make a Skish here, or move one in from its settings. Nobody sees what is here until they unlock it.
    </EmptyState>
  );
}
