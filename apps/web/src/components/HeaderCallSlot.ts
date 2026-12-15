import { createContext } from "react";

/**
 * Where a conversation's call button goes: the header on desktop, and the phone layout's own
 * slot. It lives apart from the call code, which loads only when local voice calls are on.
 */
export const HeaderCallSlot = createContext<{ element: HTMLDivElement | null } | null>(null);
