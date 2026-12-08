export type ComputerAction =
  | { action: "open"; url: string }
  | { action: "inspect" }
  | { action: "click"; element: number }
  | { action: "fill"; element: number; text: string }
  | { action: "scroll"; direction: "up" | "down" };

export function readComputerAction(raw: unknown): ComputerAction {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new Error("Send a computer action.");
  const args = raw as Record<string, unknown>;
  switch (args.action) {
    case "open": {
      if (typeof args.url !== "string" || args.url.length > 4_096) throw new Error("Enter an HTTP or HTTPS URL.");
      const url = URL.parse(args.url);
      if (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password) {
        throw new Error("Enter an HTTP or HTTPS URL without credentials.");
      }
      return { action: "open", url: url.href };
    }
    case "inspect":
      return { action: "inspect" };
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
