/**
 * Lets an avatar notice a mouse pointer close to it. Each avatar gets a pull from -1 to 1 on
 * each axis, and turns its face that way. One pass measures every avatar on the page, at most
 * once per frame, and only when the pointer moves, the page scrolls, or an avatar appears.
 */

/** How close the pointer must be to an avatar's edge, in pixels. */
export const NEAR_REACH = 48;

type Pull = { x: number; y: number };
const NONE: Pull = { x: 0, y: 0 };

/**
 * The pull of a pointer at `dx`, `dy` from the center of an avatar that is `size` pixels wide.
 * It grows as the pointer comes closer, and fades to zero again over the avatar's middle, so
 * the avatar faces forward when the pointer is on top of it.
 */
export function nearPull(dx: number, dy: number, size: number): Pull {
  const distance = Math.hypot(dx, dy);
  const near = (1 - (distance - size / 2) / NEAR_REACH) * 1.6;
  if (size <= 0 || distance === 0 || near <= 0) return NONE;
  const t = Math.min(1, near);
  const pull = t * t * (3 - 2 * t) * Math.min(1, distance / (size / 2));
  return { x: (dx / distance) * pull, y: (dy / distance) * pull };
}

const watched = new Map<Element, (x: number, y: number) => void>();
let pointer: Pull | null = null;
let frameId = 0;

function measure(): void {
  frameId = 0;
  // Read every box before changing anything, so the browser lays out the page once.
  const pulls = [...watched].map(([element, set]) => {
    if (!pointer) return { set, pull: NONE };
    const box = element.getBoundingClientRect();
    return { set, pull: nearPull(pointer.x - box.left - box.width / 2, pointer.y - box.top - box.height / 2, box.width) };
  });
  for (const { set, pull } of pulls) set(pull.x, pull.y);
}

function schedule(): void {
  if (!frameId && watched.size > 0) frameId = requestAnimationFrame(measure);
}

let listening = false;
function listenOnce(): void {
  if (listening) return;
  listening = true;
  window.addEventListener("pointermove", (event) => {
    // A finger has no hover, so it would leave avatars looking at the last tap.
    if (event.pointerType === "touch") return;
    pointer = { x: event.clientX, y: event.clientY };
    schedule();
  }, { passive: true });
  document.documentElement.addEventListener("pointerleave", () => {
    pointer = null;
    schedule();
  });
  window.addEventListener("scroll", () => pointer && schedule(), { passive: true, capture: true });
}

/** Calls `set` with the pointer's pull on `element` until the returned function runs. Reduced motion turns it off. */
export function watchNear(element: Element, set: (x: number, y: number) => void): () => void {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return () => {};
  listenOnce();
  watched.set(element, set);
  if (pointer) schedule();
  return () => void watched.delete(element);
}
