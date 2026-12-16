// The desktop sidebar's width. The person drags its right edge to resize it. Dragging it far
// enough below the narrowest width collapses it to avatars, and dragging a collapsed sidebar
// out past the same point expands it again.

import { readStorage, writeStorage } from "./storage.ts";

export const SIDEBAR_DEFAULT_WIDTH = 264;
export const SIDEBAR_MIN_WIDTH = 220;
export const SIDEBAR_MAX_WIDTH = 440;
/** The width of the collapsed sidebar, which shows one avatar per agent. */
export const SIDEBAR_COLLAPSED_WIDTH = 65;
/** A drag that would make the sidebar narrower than this collapses it. */
export const SIDEBAR_COLLAPSE_AT = 150;
/** How far one arrow key press moves the edge. */
export const SIDEBAR_KEY_STEP = 16;

const WIDTH_KEY = "skishes.sidebarWidth";
const COLLAPSED_KEY = "skishes.sidebarCollapsed";

export interface SidebarLayout {
  collapsed: boolean;
  /** The expanded width, which the sidebar keeps while it is collapsed. */
  width: number;
}

export function clampSidebarWidth(width: number): number {
  return Math.round(Math.min(SIDEBAR_MAX_WIDTH, Math.max(SIDEBAR_MIN_WIDTH, width)));
}

/**
 * The layout while the edge is dragged. `pointerWidth` is the width that the pointer asks for,
 * and `startWidth` is the expanded width when the drag began. A drag into the collapse zone
 * keeps `startWidth`, so expanding again later returns to the width the person had before.
 */
export function dragSidebar(pointerWidth: number, startWidth: number): SidebarLayout {
  if (pointerWidth < SIDEBAR_COLLAPSE_AT) return { collapsed: true, width: startWidth };
  return { collapsed: false, width: clampSidebarWidth(pointerWidth) };
}

/**
 * The layout after an arrow key on the edge. Left at the narrowest width collapses the
 * sidebar, and right on a collapsed sidebar expands it to the width it had.
 */
export function stepSidebar(layout: SidebarLayout, direction: -1 | 1): SidebarLayout {
  if (layout.collapsed) return direction > 0 ? { ...layout, collapsed: false } : layout;
  if (direction < 0 && layout.width <= SIDEBAR_MIN_WIDTH) return { ...layout, collapsed: true };
  return { collapsed: false, width: clampSidebarWidth(layout.width + direction * SIDEBAR_KEY_STEP) };
}

/** The saved layout. This browser keeps it, like the collapsed state before it. */
export function readSidebarLayout(): SidebarLayout {
  const saved = Number(readStorage("localStorage", WIDTH_KEY));
  return {
    collapsed: readStorage("localStorage", COLLAPSED_KEY) === "true",
    width: Number.isFinite(saved) && saved > 0 ? clampSidebarWidth(saved) : SIDEBAR_DEFAULT_WIDTH,
  };
}

export function saveSidebarLayout(layout: SidebarLayout): void {
  writeStorage("localStorage", COLLAPSED_KEY, String(layout.collapsed));
  writeStorage(
    "localStorage",
    WIDTH_KEY,
    layout.width === SIDEBAR_DEFAULT_WIDTH ? null : String(layout.width),
  );
}
