import { COMPUTER_KEYS, type ComputerInput } from "@skishes/protocol";

/** The keys that an agent can press. Escape is not a viewer key, because it closes the viewer for the person. */
export const AGENT_KEYS = [...COMPUTER_KEYS, "Escape"] as const;
export type AgentKey = (typeof AGENT_KEYS)[number];

export type ComputerAction =
  | { action: "open"; url: string }
  | { action: "inspect"; from: number; controlsFrom: number }
  | { action: "click"; element: number }
  | { action: "fill"; element: number; text: string }
  | { action: "scroll"; direction: "up" | "down" }
  | { action: "key"; key: AgentKey; shift: boolean }
  | { action: "tabs" }
  | { action: "select_tab"; tab: number }
  | { action: "screenshot" }
  | { action: "downloads" }
  | { action: "save_download"; filename: string; path?: string };

/** What a press, a key, or typing would act on. The person approves exactly this, so the page must still show it afterward. */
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

/** What Chromium adds to the name of a file that it is still downloading. */
export const PARTIAL_DOWNLOAD = ".crdownload";

/** The name of one file in the downloads folder. It cannot lead to another folder. */
export function readDownloadName(value: unknown): string {
  if (typeof value !== "string" || !value || value === "." || value === ".." || /[/\\\0]/.test(value) || Buffer.byteLength(value) > 255) {
    throw new Error("Use a filename from downloads, without a folder.");
  }
  if (value.endsWith(PARTIAL_DOWNLOAD)) throw new Error("This download is not complete yet.");
  return value;
}

/** An optional position to read on from, which starts at 0. */
function readOffset(value: unknown, problem: string): number {
  if (value === undefined) return 0;
  if (!Number.isSafeInteger(value) || (value as number) < 0) throw new Error(problem);
  return value as number;
}

export function readComputerAction(raw: unknown): ComputerAction {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new Error("Send a computer action.");
  const args = raw as Record<string, unknown>;
  switch (args.action) {
    case "open": {
      return { action: "open", url: readWebAddress(args.url) };
    }
    case "inspect":
      return {
        action: "inspect",
        from: readOffset(args.from, "Start from a character number."),
        controlsFrom: readOffset(args.controlsFrom, "Start from a control number, such as moreElementsFrom."),
      };
    case "click":
    case "fill": {
      const element = args.element;
      if (typeof element !== "number" || !Number.isSafeInteger(element) || element < 1) {
        throw new Error("Use an element number from inspect.");
      }
      if (args.action === "click") return { action: "click", element };
      if (typeof args.text !== "string" || args.text.length > 2_000) throw new Error("Enter text under 2,000 characters.");
      return { action: "fill", element, text: args.text };
    }
    case "scroll":
      if (args.direction !== "up" && args.direction !== "down") throw new Error("Scroll up or down.");
      return { action: "scroll", direction: args.direction };
    case "key": {
      const key = AGENT_KEYS.find((known) => known === args.key);
      if (!key) throw new Error(`Choose one of these keys: ${AGENT_KEYS.join(", ")}.`);
      if (args.shift !== undefined && typeof args.shift !== "boolean") throw new Error("Set shift to true or false.");
      return { action: "key", key, shift: args.shift === true };
    }
    case "tabs":
      return { action: "tabs" };
    case "select_tab":
      if (typeof args.tab !== "number" || !Number.isSafeInteger(args.tab) || args.tab < 1) throw new Error("Use a tab number from tabs.");
      return { action: "select_tab", tab: args.tab };
    case "screenshot":
      return { action: "screenshot" };
    case "downloads":
      return { action: "downloads" };
    case "save_download": {
      const filename = readDownloadName(args.filename);
      if (args.path === undefined) return { action: "save_download", filename };
      if (typeof args.path !== "string" || !args.path.trim() || args.path.length > 1_024) throw new Error("Give a file path inside your workspace.");
      return { action: "save_download", filename, path: args.path };
    }
    default:
      throw new Error("Choose open, inspect, click, fill, scroll, key, tabs, select_tab, screenshot, downloads, or save_download.");
  }
}
