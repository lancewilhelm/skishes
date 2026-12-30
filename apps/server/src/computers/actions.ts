import { COMPUTER_KEYS, type ComputerInput } from "@skishes/protocol";

export type ComputerAction =
  | { action: "open"; url: string }
  | { action: "inspect"; from: number }
  | { action: "click"; element: number }
  | { action: "fill"; element: number; text: string }
  | { action: "scroll"; direction: "up" | "down" };

/** What a press or typing would act on. The person approves exactly this, so the page must still show it afterward. */
export interface ComputerTarget {
  /** The site's host name, with its port when it is not the usual one. */
  site: string;
  label: string;
}

export function readComputerTarget(raw: unknown): ComputerTarget | null {
  if (typeof raw !== "object" || raw === null) return null;
  const { site, label } = raw as Record<string, unknown>;
  return typeof site === "string" && typeof label === "string" ? { site, label } : null;
}

function readWebAddress(value: unknown): string {
  if (typeof value !== "string" || value.length > 4_096) throw new Error("Enter an HTTP or HTTPS URL.");
  const url = URL.parse(value);
  if (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password) {
    throw new Error("Enter an HTTP or HTTPS URL without credentials.");
  }
  return url.href;
}

const MAX_EVENTS = 50;

/** Reads what a person did in the viewer. The errors never repeat what they typed. */
export function readComputerInput(raw: unknown): ComputerInput[] {
  if (!Array.isArray(raw) || !raw.length || raw.length > MAX_EVENTS) throw new Error(`Send 1 to ${MAX_EVENTS} events.`);
  return raw.map((event: Record<string, unknown> | null): ComputerInput => {
    const place = () => {
      const { x, y } = event!;
      if (typeof x !== "number" || typeof y !== "number" || !(x >= 0 && x <= 1 && y >= 0 && y <= 1)) throw new Error("Choose a place in the picture.");
      return { x, y };
    };
    switch (event?.type) {
      case "down": case "move": case "up":
        return { type: event.type, ...place() };
      case "wheel":
        if (typeof event.by !== "number" || !(Math.abs(event.by) <= 5_000)) throw new Error("Scroll less at once.");
        return { type: "wheel", ...place(), by: event.by };
      case "text":
        if (typeof event.text !== "string" || !event.text || event.text.length > 2_000) throw new Error("Enter text under 2,000 characters.");
        return { type: "text", text: event.text };
      case "key": {
        const key = COMPUTER_KEYS.find((known) => known === event.key);
        if (!key) throw new Error("The browser does not take this key.");
        return { type: "key", key, shift: event.shift === true };
      }
      case "open":
        return { type: "open", url: readWebAddress(event.url) };
      case "back":
        return { type: "back" };
      case "shape":
        return { type: "shape", narrow: event.narrow === true };
      default:
        throw new Error("Send a known event.");
    }
  });
}

export function readComputerAction(raw: unknown): ComputerAction {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new Error("Send a computer action.");
  const args = raw as Record<string, unknown>;
  switch (args.action) {
    case "open": {
      return { action: "open", url: readWebAddress(args.url) };
    }
    case "inspect":
      if (args.from !== undefined && !(Number.isInteger(args.from) && (args.from as number) >= 0)) throw new Error("Start from a character number.");
      return { action: "inspect", from: (args.from as number | undefined) ?? 0 };
    case "click":
    case "fill": {
      const element = args.element;
      if (typeof element !== "number" || !Number.isInteger(element) || element < 1 || element > 60) {
        throw new Error("Use an element number from inspect.");
      }
      if (args.action === "click") return { action: "click", element };
      if (typeof args.text !== "string" || args.text.length > 2_000) throw new Error("Enter text under 2,000 characters.");
      return { action: "fill", element, text: args.text };
    }
    case "scroll":
      if (args.direction !== "up" && args.direction !== "down") throw new Error("Scroll up or down.");
      return { action: "scroll", direction: args.direction };
    default:
      throw new Error("Choose open, inspect, click, fill, or scroll.");
  }
}
