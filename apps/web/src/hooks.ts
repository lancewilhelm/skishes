import {
  type PointerEvent,
  type RefObject,
  type SyntheticEvent,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { SELECTING_ATTR } from "./select-text.ts";

/** The phone layout's media query. styles.css uses the same width. */
export const PHONE_LAYOUT = "(max-width: 760px)";

function phoneQuery(): MediaQueryList | null {
  return typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia(PHONE_LAYOUT)
    : null;
}

export function subscribeToPhoneLayout(onChange: () => void): () => void {
  const query = phoneQuery();
  query?.addEventListener("change", onChange);
  return () => query?.removeEventListener("change", onChange);
}

/** Whether the viewport is currently phone width. */
export function isPhoneViewport(): boolean {
  return phoneQuery()?.matches ?? false;
}

/** Whether the window is phone width, updated when it crosses the breakpoint. */
export function usePhoneLayout(): boolean {
  return useSyncExternalStore(subscribeToPhoneLayout, isPhoneViewport, () => false);
}

function subscribeToPageVisibility(onChange: () => void): () => void {
  document.addEventListener("visibilitychange", onChange);
  return () => document.removeEventListener("visibilitychange", onChange);
}

/** Whether the browser shows this page, instead of another tab or app. */
export function usePageVisible(): boolean {
  return useSyncExternalStore(subscribeToPageVisibility, () => document.visibilityState === "visible", () => false);
}

/** The current time, refreshed on an interval so that relative labels stay current. */
export function useNow(intervalMs: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(id);
  }, [intervalMs]);
  return now;
}

/**
 * Closes a popup when the person presses Escape or presses outside `root`. A press outside only
 * closes the popup: it does not reach what is under it, and its click does not run.
 */
export function useDismiss(open: boolean, root: RefObject<HTMLElement | null>, close: () => void): void {
  const latest = useRef(close);
  latest.current = close;
  useEffect(() => {
    if (!open) return;
    const onDown = (event: globalThis.PointerEvent) => {
      if (root.current?.contains(event.target as Node)) return;
      // The capture phase on document runs before React's handlers, so the press does not start
      // a long press or a drag, move focus, or follow a link.
      event.preventDefault();
      event.stopPropagation();
      dropNextClick();
      latest.current();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") latest.current();
    };
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, root]);
}

/** Drops the click that ends the current press. A press that turns into a scroll has no click, so the next press stops waiting. */
function dropNextClick(): void {
  const drop = (event: MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    stop();
  };
  const stop = () => {
    document.removeEventListener("click", drop, true);
    document.removeEventListener("pointerdown", stop, true);
  };
  document.addEventListener("click", drop, true);
  // A listener added during this pointerdown's dispatch does not run for it, only for the next press.
  document.addEventListener("pointerdown", stop, true);
}

const LONG_PRESS_MS = 500;
const LONG_PRESS_SLOP = 10;

/**
 * Handlers that call `onLongPress` when a finger rests on an element. The click that ends a
 * long press is dropped, so the element's own click does not run as well. A mouse never
 * long-presses. While the element has `data-selecting`, a press belongs to the browser's text
 * selection instead (see `select-text.ts`).
 */
export function useLongPress(onLongPress: () => void) {
  const timer = useRef<number | null>(null);
  const origin = useRef({ x: 0, y: 0 });
  const fired = useRef(false);
  const latest = useRef(onLongPress);
  latest.current = onLongPress;

  const cancel = () => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
  };
  useEffect(() => cancel, []);

  return {
    onPointerDown: (event: PointerEvent) => {
      fired.current = false;
      if (event.pointerType === "mouse" || (event.currentTarget as Element).hasAttribute(SELECTING_ATTR)) return;
      origin.current = { x: event.clientX, y: event.clientY };
      cancel();
      timer.current = window.setTimeout(() => {
        timer.current = null;
        fired.current = true;
        latest.current();
      }, LONG_PRESS_MS);
    },
    onPointerMove: (event: PointerEvent) => {
      const dx = event.clientX - origin.current.x;
      const dy = event.clientY - origin.current.y;
      if (dx * dx + dy * dy > LONG_PRESS_SLOP * LONG_PRESS_SLOP) cancel();
    },
    onPointerUp: cancel,
    onPointerCancel: cancel,
    onClickCapture: (event: SyntheticEvent) => {
      if (!fired.current) return;
      fired.current = false;
      event.preventDefault();
      event.stopPropagation();
    },
    onContextMenu: (event: SyntheticEvent) => {
      // Touch browsers open their own menu on a long press. Skishes' menu replaces it.
      if (fired.current || timer.current !== null) event.preventDefault();
    },
  };
}

/** Milliseconds since `startedAt`, updated each second while `active`, or undefined when not. */
export function useElapsed(active: boolean, startedAt: number): number | undefined {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [active, startedAt]);
  return active ? Math.max(0, now - startedAt) : undefined;
}
