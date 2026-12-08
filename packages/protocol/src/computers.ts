export type ComputerSetup =
  | { state: "unsupported"; reason: string }
  | { state: "missing"; packages: string[] }
  | { state: "installing"; packages: string[] }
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
}
