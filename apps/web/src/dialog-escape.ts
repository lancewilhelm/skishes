import { useEffect, useRef } from "react";

/**
 * Runs `onEscape` for the Escape key while a dialog is open, and keeps the key from New Skish and
 * Settings, which close on Escape from the document. It listens on the window before them, because
 * focus can leave the dialog when its content changes.
 */
export function useDialogEscape(onEscape: () => void): void {
  const latest = useRef(onEscape);
  latest.current = onEscape;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      latest.current();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);
}
