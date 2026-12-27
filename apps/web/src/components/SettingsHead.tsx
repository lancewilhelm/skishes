import { SETTINGS_SECTIONS, type SettingsSection } from "@skishes/protocol";
import { createContext, useContext, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

const ActionsSlot = createContext<HTMLElement | null>(null);

/**
 * The head of every Settings section: its name from the sidebar, and room on the right for the
 * section's main action. It has no introduction, because the controls below name what they do. A phone already shows the name in its page header, so
 * there the head leaves the name out.
 */
export function SettingsHead({ section, title, children }: { section: SettingsSection; title: boolean; children: ReactNode }) {
  const [slot, setSlot] = useState<HTMLDivElement | null>(null);
  return (
    <>
      <header className="settings-head">
        {title && <h3>{SETTINGS_SECTIONS[section]}</h3>}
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
