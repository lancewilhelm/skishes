import { SETTINGS_SECTIONS, type SettingsSection } from "@skishes/protocol";
import { type ReactNode, type RefObject, useEffect, useRef, useState } from "react";
import { readMobileHistoryState } from "../mobile.ts";
import { personInitial } from "../person.ts";
import { newAgentChoice } from "../providers.ts";
import { backInSettings, closeSettings, openSettings, openYou, useAuth, useStore } from "../store.ts";
import { Icon } from "./Icon.tsx";
import type { SectionGroup } from "./Settings.tsx";
import { EmptyState } from "./EmptyState.tsx";

/**
 * Settings on a phone: a list of every section, and each section as a page of its own on top of
 * it. The list stays mounted, so that going back keeps its search and its scroll position.
 */
export function PhoneSettings({ dialog, section, groups, query, onQuery, children }: {
  dialog: RefObject<HTMLDivElement | null>;
  /** The open section, or null for the list. */
  section: SettingsSection | null;
  groups: SectionGroup[];
  query: string;
  onQuery: (query: string) => void;
  children: ReactNode;
}) {
  const person = useAuth()?.person ?? null;
  // The store notifies after every change of address, including the browser's back and forward.
  const from = useStore(() => readMobileHistoryState(history.state).skishesSettings?.from ?? null);
  const backLabel = from ? SETTINGS_SECTIONS[from] : "Settings";
  const list = useRef<HTMLDivElement>(null);
  const [visited, setVisited] = useState<SettingsSection | null>(null);
  // A section that a link opened directly appears in place. One that the list opened slides in.
  const [listShown, setListShown] = useState(section === null);

  useEffect(() => {
    if (section) {
      setVisited(section);
      dialog.current?.focus({ preventScroll: true });
      return;
    }
    setListShown(true);
    if (visited) list.current?.querySelector<HTMLElement>(`[data-section="${visited}"]`)?.focus({ preventScroll: true });
  }, [section]);

  const searching = query.trim() !== "";
  const close = (
    <button type="button" className="icon-button mobile-icon-button" onClick={closeSettings} aria-label="Close settings">
      <Icon name="close" size={22} />
    </button>
  );

  return (
    <div className="phone-settings" role="dialog" aria-modal="true" aria-label="Settings" tabIndex={-1} ref={dialog}>
      <div className="phone-settings-page" inert={section !== null} ref={list}>
        <header className="phone-settings-head">
          <span />
          <h2>Settings</h2>
          {close}
        </header>
        <label className="phone-settings-search">
          <Icon name="search" size={18} />
          <input
            type="search"
            placeholder="Search settings"
            aria-label="Search settings"
            value={query}
            onChange={(event) => onQuery(event.target.value)}
            onKeyDown={(event) => {
              const first = groups[0]?.items[0];
              if (event.key === "Enter" && first) openSettings({ section: first.id });
            }}
          />
        </label>
        <nav className="phone-settings-scroll" aria-label="Settings sections">
          {person && !searching && (
            <button type="button" className="phone-settings-card phone-settings-person" onClick={() => openYou()}>
              <span className="person-avatar" aria-hidden="true">{personInitial(person.name)}</span>
              <span className="settings-profile-text">
                <span className="settings-profile-name">{person.name}</span>
                <span className="settings-profile-hint">Your profile</span>
              </span>
              <Icon name="chevron" size={18} />
            </button>
          )}
          {groups.map((group) => (
            <div key={group.label} role="group" aria-label={group.label}>
              <div className="phone-settings-label" aria-hidden="true">{group.label}</div>
              <div className="phone-settings-card">
                {group.items.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    data-section={item.id}
                    className={`phone-settings-row${section === null && visited === item.id ? " visited" : ""}`}
                    onClick={() => openSettings({ section: item.id })}
                  >
                    <Icon name={item.icon} size={20} />
                    <span className="phone-settings-name">{SETTINGS_SECTIONS[item.id]}</span>
                    <SectionStatus section={item.id} />
                    <Icon name="chevron" size={18} />
                  </button>
                ))}
              </div>
            </div>
          ))}
          {groups.length === 0 && <EmptyState size="inline">No settings match.</EmptyState>}
        </nav>
      </div>
      {section && (
        <div className={`phone-settings-page section${listShown ? " slide" : ""}`}>
          <header className="phone-settings-head">
            <button type="button" className="phone-settings-back" onClick={backInSettings} aria-label={`Back to ${backLabel}`}>
              <Icon name="back" size={22} />
              <span>{backLabel}</span>
            </button>
            <h2>{SETTINGS_SECTIONS[section]}</h2>
            {close}
          </header>
          <div key={section} className="settings-pane">{children}</div>
        </div>
      )}
    </div>
  );
}

const THEME_LABELS = { system: "System", light: "Light", dark: "Dark" } as const;

/**
 * A few words on a section's state, from what the app has already loaded. A section without
 * any shows only its name, so that opening the list never starts a request.
 */
function SectionStatus({ section }: { section: SettingsSection }) {
  const text = useStore((s): string | null => {
    switch (section) {
      case "appearance":
        return THEME_LABELS[s.preferences.theme];
      case "defaults": {
        const choice = newAgentChoice(s.harnesses ?? [], s.preferences.newAgentModel);
        return s.harnesses?.find((harness) => harness.id === choice.harness && harness.ready)?.label ?? null;
      }
      case "skills":
        return s.skills.length > 0 ? String(s.skills.length) : null;
      case "emoji":
        return s.emoji.length > 0 ? String(s.emoji.length) : null;
      case "google":
        return s.integrations && (s.integrations.google.connected ? "Connected" : "Not connected");
      case "providers": {
        if (!s.harnesses) return null;
        const ready = s.harnesses.filter((harness) => harness.ready).length;
        return ready > 0 ? `${ready} ready` : "None ready";
      }
      case "people":
        return s.people.length > 0 ? String(s.people.length) : null;
      case "updates":
        return s.updateStatus?.available ? "Update ready" : null;
      default:
        return null;
    }
  });
  const needsAttention = text === "None ready" || text === "Update ready";
  if (!text) return null;
  return (
    <span className="phone-settings-status">
      {text}
      {needsAttention && <span className="status-dot waiting" aria-hidden="true" />}
    </span>
  );
}
