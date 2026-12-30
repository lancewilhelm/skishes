export type ComputerSetup =
  | { state: "unsupported"; reason: string }
  | { state: "missing"; packages: string[] }
  | { state: "installing"; packages: string[] }
  /** The host's package manager needs the password of this account. `reason` says why an earlier one did not work. */
  | { state: "password"; packages: string[]; account: string; reason?: string }
  | { state: "failed"; packages: string[]; reason: string }
  | { state: "ready" };

export interface ComputerLab {
  enabled: boolean;
  setup: ComputerSetup;
}

export interface AgentComputer {
  enabled: boolean;
  available: boolean;
  running: boolean;
  /** Whether the person has control of the browser, so that the agent cannot use or read it. */
  controlled: boolean;
  /** Whether the browser's profile exists, which can hold sign-ins. */
  saved: boolean;
}

/** The keys that a person can press in an agent's browser. Other characters go as text. */
export const COMPUTER_KEYS = [
  "Enter", "Tab", "Backspace", "Delete", "ArrowLeft", "ArrowUp", "ArrowRight", "ArrowDown", "Home", "End", "PageUp", "PageDown", "SelectAll",
] as const;
export type ComputerKey = (typeof COMPUTER_KEYS)[number];

/** What a person does in an agent's browser. Positions are fractions of the picture, from 0 to 1. */
export type ComputerInput =
  | { type: "down" | "move" | "up"; x: number; y: number }
  | { type: "wheel"; x: number; y: number; by: number }
  | { type: "text"; text: string }
  | { type: "key"; key: ComputerKey; shift?: boolean }
  | { type: "open"; url: string }
  | { type: "back" }
  | { type: "shape"; narrow: boolean };

export interface ComputerInputResult {
  url: string;
  /** Whether the field that has the focus takes a password. */
  password: boolean;
}
