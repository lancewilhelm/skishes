import { logoutAccount, openSettings, useAuth } from "../store.ts";
import { Icon } from "./Icon.tsx";

/** Settings and Sign out, at the top of the You page. */
export function YouHeaderActions({ iconOnly = false }: { iconOnly?: boolean }) {
  const auth = useAuth();
  // On a phone, the buttons match the header's round back button.
  const className = iconOnly ? "icon-button mobile-icon-button" : "button";
  const size = iconOnly ? 20 : 15;
  return (
    <div className="app-head-actions you-head-actions">
      <button type="button" className={className} onClick={() => openSettings()} aria-label={iconOnly ? "Settings" : undefined}>
        <Icon name="settings" size={size} />
        {!iconOnly && "Settings"}
      </button>
      {auth?.authRequired && (
        <button type="button" className={className} onClick={() => void logoutAccount()} aria-label={iconOnly ? "Sign out" : undefined}>
          <Icon name="logout" size={size} />
          {!iconOnly && "Sign out"}
        </button>
      )}
    </div>
  );
}
