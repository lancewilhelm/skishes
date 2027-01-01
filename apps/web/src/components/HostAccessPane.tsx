import { accessRows, describePlace, readOnlyPlace, type HostAccessChange, type HostAccessEntry, type MissingFolder } from "@skishes/protocol";
import { useEffect, useState } from "react";
import { confirmAction } from "../confirm.ts";
import { fetchHostAccess, fetchHostPlaces, keepHostPlaces, openYou, removeMissingFolder, saveHostAccess, useAuth, useStore } from "../store.ts";
import { AgentAvatar } from "./AgentAvatar.tsx";
import { Switch } from "./Switch.tsx";
import { Loading } from "./EmptyState.tsx";

type Level = HostAccessChange["level"];

const LEVELS: ReadonlyArray<{ id: Level; label: string }> = [
  { id: "none", label: "Its own folders" },
  { id: "ask", label: "This computer, ask about private things" },
  { id: "full", label: "Everything on this computer" },
];

/** What the host owner confirms before a Skish can reach more of the computer. */
function confirmation(entry: HostAccessEntry, level: Exclude<Level, "none">) {
  const network = entry.access.network !== "off"
    ? " It can also reach this computer's own network, including the local network."
    : " Internet for commands is off, so the commands stay offline. What they read still goes to the model provider.";
  return level === "ask"
    ? {
        title: `Let ${entry.agentName} use this computer?`,
        body:
          "Its commands can read and change your files, such as documents and projects. They ask you before they open private places: hidden files and folders in your home folder, which hold credentials and apps' settings, and on a Mac also your Library folder, the Keychain, and other apps. " +
          "Skishes' own data stays blocked. sudo does not work." + network,
        confirmLabel: "Allow",
        danger: true,
      }
    : {
        title: `Let ${entry.agentName} use everything on this computer?`,
        body:
          "Its commands can read and change everything that your user account can, without asking. That includes saved passwords and keys, other apps' data, and other people's files that your account can open. " +
          "Skishes' own data stays blocked unless you allow that too, but a program that sets out to get around this block can." + network,
        confirmLabel: "Allow everything",
        danger: true,
      };
}

/** The host owner's list of how much of the computer each Skish's commands can reach. */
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

  const [shared, setShared] = useState<string[]>([]);
  useEffect(() => {
    let current = true;
    void fetchHostPlaces().then((places) => {
      if (current && places) setShared(places);
    });
    return () => {
      current = false;
    };
  }, [agents]);

  async function changeLevel(entry: HostAccessEntry, level: Level) {
    if (level !== "none" && !(await confirmAction(confirmation(entry, level)))) return;
    await save(entry, { level });
  }

  async function changeProtection(entry: HostAccessEntry, protectSkishes: boolean) {
    if (!protectSkishes) {
      const ok = await confirmAction({
        title: `Let ${entry.agentName} reach Skishes' own data?`,
        body: "Its commands can then read and change saved secrets, sign-ins, every person's conversations, and the access settings on this page. sudo and tools that start their own sandbox, such as Homebrew builds, work again.",
        confirmLabel: "Allow",
        danger: true,
      });
      if (!ok) return;
    }
    await save(entry, { level: "full", protectSkishes });
  }

  async function save(entry: HostAccessEntry, change: HostAccessChange) {
    const key = `${entry.personId}/${entry.agentId}`;
    setBusy(key);
    const updated = await saveHostAccess(entry.personId, entry.agentId, change);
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
      {needsPassword && (
        <p className="field-note">
          Set a password on{" "}
          <button type="button" className="link" onClick={() => openYou()}>
            your profile
          </button>{" "}
          to change host access.
        </p>
      )}
      {failed && entries === null && <p className="field-note error" role="alert">The list did not load.</p>}
      {entries === null && !failed && <Loading />}
      {shared.length > 0 && (
        <section className="host-access-person">
          <h4 className="settings-group-heading">Private places open to all of your Skishes</h4>
          <PlaceList
            places={shared}
            disabled={busy !== null || needsPassword}
            onRemove={(place) => void keepHostPlaces(shared.filter((item) => item !== place)).then((places) => places && setShared(places))}
          />
        </section>
      )}
      {people.map(({ personId, personName, list }) => (
        <section key={personId} className="host-access-person">
          <h4 className="settings-group-heading">{personName}</h4>
          <div className="secret-list">
            {list.map((entry) => {
              const key = `${entry.personId}/${entry.agentId}`;
              const grant = entry.access.hostAccess;
              const locked = busy !== null || needsPassword;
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
                    <MissingFolders
                      personId={entry.personId}
                      agentId={entry.agentId}
                      agentName={entry.agentName}
                      folders={entry.missingFolders}
                    />
                    <label className="field">
                      <span>Can use</span>
                      <select
                        aria-label={`What ${entry.agentName} can use`}
                        value={grant?.level ?? "none"}
                        disabled={locked}
                        onChange={(event) => void changeLevel(entry, event.target.value as Level)}
                      >
                        {LEVELS.map((level) => <option key={level.id} value={level.id}>{level.label}</option>)}
                      </select>
                    </label>
                    {grant?.level === "ask" && grant.allowed.length > 0 && (
                      <PlaceList
                        places={grant.allowed}
                        disabled={locked}
                        onRemove={(place) => void save(entry, { level: "ask", allowed: grant.allowed.filter((item) => item !== place) })}
                      />
                    )}
                    {grant?.level === "full" && (
                      <Switch
                        label={`Block Skishes' own data for ${entry.agentName}`}
                        on={grant.protectSkishes}
                        disabled={locked}
                        onChange={(on) => void changeProtection(entry, on)}
                      >
                        <span>Block Skishes&apos; own data</span>
                        <span className="field-note">Stops sudo and tools that start their own sandbox.</span>
                      </Switch>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      ))}
    </div>
  );
}

/** Warns about granted folders that are not on the host now. The signed-in host owner can remove them. */
export function MissingFolders({
  personId,
  agentId,
  agentName,
  folders = [],
}: {
  personId?: string;
  agentId: string;
  agentName: string;
  folders?: MissingFolder[];
}) {
  const auth = useAuth();
  const [busy, setBusy] = useState(false);
  if (folders.length === 0) return null;
  const canRemove = auth?.authRequired && auth.person?.role === "owner";
  const targetPersonId = personId ?? auth?.person?.id;
  return (
    <div className="notice warn" role="status">
      {folders.length === 1
        ? `Skishes cannot find this folder, so ${agentName} cannot use it. If it is on a drive that is not connected, connect the drive to restore access.`
        : `Skishes cannot find these folders, so ${agentName} cannot use them. If they are on a drive that is not connected, connect the drive to restore access.`}
      <ul className="host-places">
        {folders.map((folder) => (
          <li key={`${folder.access} ${folder.path}`}>
            <span>{folder.path} ({folder.access})</span>
            {canRemove && targetPersonId && (
              <button
                type="button"
                className="link"
                disabled={busy}
                aria-label={`Remove the missing folder ${folder.path} (${folder.access})`}
                onClick={() => {
                  setBusy(true);
                  void removeMissingFolder(targetPersonId, agentId, folder).finally(() => setBusy(false));
                }}
              >
                Remove
              </button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Private places that stay open, each with a way to close it again. */
function PlaceList(props: { places: string[]; disabled: boolean; onRemove: (place: string) => void }) {
  return (
    <ul className="host-places">
      {props.places.map((place) => (
        <li key={place}>
          <span>
            {place === "keychain" ? "Keychain" : place === "apps" ? "Other apps" : place === "services" ? "Background services" : readOnlyPlace(place) ?? place}
            {readOnlyPlace(place) !== null ? " (read-only)" : place.startsWith("/") ? " (read and write)" : ""}
          </span>
          <button type="button" className="link" disabled={props.disabled} aria-label={`Stop allowing ${describePlace(place)}`} onClick={() => props.onRemove(place)}>
            Remove
          </button>
        </li>
      ))}
    </ul>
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
