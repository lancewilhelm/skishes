import { accessRows, type HostAccessEntry } from "@skishes/protocol";
import { useEffect, useState } from "react";
import { confirmAction } from "../confirm.ts";
import { fetchHostAccess, openSettings, saveHostAccess, useAuth, useStore } from "../store.ts";
import { AgentAvatar } from "./AgentAvatar.tsx";
import { Switch } from "./ConnectionsPane.tsx";

/** The host owner's list of which Skishes may run commands directly on the host. */
export function HostAccessPane() {
  const [entries, setEntries] = useState<HostAccessEntry[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  // Reload when any agent changes, such as a network change or a new Skish.
  const agents = useStore((s) => s.agents);
  // Like command networking, host access needs a signed-in owner, not just a local request.
  const auth = useAuth();
  const needsPassword = auth !== null && !auth.authRequired;

  useEffect(() => {
    let current = true;
    void fetchHostAccess().then((list) => {
      if (!current) return;
      setFailed(list === null);
      if (list) setEntries(list);
    });
    return () => {
      current = false;
    };
  }, [agents]);

  async function change(entry: HostAccessEntry, enabled: boolean) {
    if (enabled) {
      const network = entry.access.network !== "off";
      const ok = await confirmAction({
        title: `Let ${entry.agentName} run commands on the host?`,
        body:
          `Its commands will run as the host user, outside Skishes' sandbox. They can read and change every file that the host user can` +
          (network
            ? ", and reach the host's own network, including the local network."
            : ". Internet for commands is off, so they stay offline until it is turned on.") +
          " Only you can change this. Turn it on only for a Skish that you trust with this computer.",
        confirmLabel: "Allow host access",
        danger: true,
      });
      if (!ok) return;
    }
    const key = `${entry.personId}/${entry.agentId}`;
    setBusy(key);
    const updated = await saveHostAccess(entry.personId, entry.agentId, enabled);
    setBusy(null);
    if (updated) {
      setEntries((list) =>
        list?.map((item) => (item.personId === updated.personId && item.agentId === updated.agentId ? updated : item)) ?? null,
      );
    }
  }

  const people = groupByPerson(entries ?? []);
  return (
    <div className="secrets-pane host-access-pane">
      <div className="secrets-intro">
        <h3>Host access</h3>
        <p className="field-note">
          Each Skish runs its commands in Skishes&apos; sandbox, which can change only its own folders. Host access lets
          a Skish run commands directly on this computer as the host user instead. Only you can turn it on, in this
          list. A Skish cannot turn it on in chat, give it to a Skish that it creates, or pass it to a coworker.
        </p>
        <p className="field-note">
          Internet for commands is a separate setting on each Skish. With it off, host commands still run offline.
        </p>
      </div>
      {needsPassword && (
        <p className="field-note">
          Set a password in{" "}
          <button type="button" className="link" onClick={() => openSettings({ section: "account" })}>
            Account settings
          </button>{" "}
          to change host access.
        </p>
      )}
      {failed && entries === null && <p className="field-note error" role="alert">The list did not load.</p>}
      {entries === null && !failed && <p className="field-note">Loading…</p>}
      {people.map(({ personId, personName, list }) => (
        <section key={personId} className="host-access-person">
          <h4>{personName}</h4>
          <div className="secret-list">
            {list.map((entry) => {
              const key = `${entry.personId}/${entry.agentId}`;
              const granted = entry.access.hostAccess !== null;
              return (
                <div key={key} className="secret-row host-access-row">
                  <div className="secret-row-main">
                    <div className="secret-row-top">
                      <AgentAvatar agent={{ id: entry.agentId, name: entry.agentName, avatar: entry.avatar }} size={24} />
                      <span className="secret-label">{entry.agentName}</span>
                      {entry.access.hostAccess?.source === "fullAccess" && (
                        <span className="tag" title="Converted from the person's old full access setting">From full access</span>
                      )}
                    </div>
                    <dl className="access-rows">
                      {accessRows(entry.access).map((row) => (
                        <div key={row.label}>
                          <dt>{row.label}</dt>
                          <dd>{row.value}</dd>
                        </div>
                      ))}
                    </dl>
                  </div>
                  <Switch
                    label={`Host access for ${entry.agentName}`}
                    on={granted}
                    disabled={busy !== null || needsPassword}
                    onChange={(enabled) => void change(entry, enabled)}
                  >
                    <span>Host access</span>
                  </Switch>
                </div>
              );
            })}
          </div>
        </section>
      ))}
    </div>
  );
}

function groupByPerson(entries: HostAccessEntry[]): Array<{ personId: string; personName: string; list: HostAccessEntry[] }> {
  const groups = new Map<string, { personId: string; personName: string; list: HostAccessEntry[] }>();
  for (const entry of entries) {
    const group = groups.get(entry.personId) ?? { personId: entry.personId, personName: entry.personName, list: [] };
    group.list.push(entry);
    groups.set(entry.personId, group);
  }
  return [...groups.values()];
}
