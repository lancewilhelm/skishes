import { SETTINGS_SECTIONS, type SettingsSection } from "@skishes/protocol";
import { createContext, useContext, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

/** One sentence about each Settings section, under its name. */
const SECTION_SENTENCES: Record<SettingsSection, string> = {
  appearance: "Choose how Skishes looks for you, from the theme and colors to the font.",
  voice: "Choose what happens during a voice call with a Skish.",
  models: "Pick a default model for all your Skishes, and give one its own when it needs it.",
  defaults: "Choose how your conversations behave.",
  skills: "Skills are saved instructions for tasks, which you can turn on for each Skish.",
  emoji: "Everyone on this host and their Skishes can react with these emoji.",
  labs: "Try early features that are not finished yet.",
  google: "Connect Google once for your account, then turn on Gmail or Google Calendar for each Skish under Tools in its settings.",
  mcp: "Connect services through MCP servers, and choose which Skishes may use their tools.",
  secrets: "Secrets are keys and tokens that stay on this host, and they never appear in chats or Skish workspaces.",
  providers: "Sign in to the AI services that the Skishes on this host run on.",
  people: "Add the people who use this host, and manage how they sign in.",
  access: "Choose which Skishes may run commands directly on this computer, and which MCP servers people may connect.",
  systemPrompt: "Edit the sections that Skishes puts together into the system prompt of every Skish.",
  hostFeatures: "Skishes installs this software on this host for everyone who uses it.",
  updates: "Choose how this host gets new versions of Skishes.",
  usage: "See what the household's Skishes use, what keeps failing, and what fills this host's disk, all counted on this machine.",
  logs: "See failed answers and other problems on this host, newest first, in a log that stays on this machine and holds no conversations.",
};

const ActionsSlot = createContext<HTMLElement | null>(null);

/**
 * The head of every Settings section: its name from the sidebar, one sentence, and room on the
 * right for the section's main action. A phone already shows the name in its page header, so
 * there the head leaves the name out.
 */
export function SettingsHead({ section, title, children }: { section: SettingsSection; title: boolean; children: ReactNode }) {
  const [slot, setSlot] = useState<HTMLDivElement | null>(null);
  return (
    <>
      <header className="settings-head">
        <div>
          {title && <h3>{SETTINGS_SECTIONS[section]}</h3>}
          <p className="field-note">{SECTION_SENTENCES[section]}</p>
        </div>
        <div className="settings-head-actions" ref={setSlot} />
      </header>
      <ActionsSlot.Provider value={slot}>{children}</ActionsSlot.Provider>
    </>
  );
}

/** A section's main action, such as Add secret, which shows on the right of the section's head. */
export function SectionActions({ children }: { children: ReactNode }) {
  const slot = useContext(ActionsSlot);
  return slot ? createPortal(children, slot) : null;
}
