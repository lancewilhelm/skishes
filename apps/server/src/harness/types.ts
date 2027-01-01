import type { Activity, CompactionSettings, HarnessInfo, LastModelRequestStats, LoginStart, ModelInfo, ProviderUsage, SessionAction, TokenUsage } from "@skishes/protocol";
import type { AgentAccess } from "../agents.ts";
import type { InstructionParts } from "../context-composition.ts";
import type { SkishesTools } from "../skishes-tools.ts";
import type { VaultFiles } from "../vault-files.ts";

/** Harness-reported timing, model, and usage metadata captured during a turn. */
export interface TurnUsageReport {
  apiDurationMs?: number;
  sessionAction?: SessionAction;
  resolvedModel?: string | null;
  stopReason?: string | null;
  turns?: number;
  costUsd?: number;
  usage?: TokenUsage;
  lastModelRequest?: LastModelRequestStats;
  /** Raw provider payload stored only in Skishes' SQLite database for future analytics. */
  providerMeta?: Record<string, unknown>;
}

/** Normalized events that every harness adapter emits while a turn runs. */
export type HarnessEvent =
  /** The harness created or replaced the session. Store the ID to resume later. */
  | { type: "session"; sessionId: string }
  /** Append text to the answer. */
  | { type: "text"; text: string }
  /** Replace the whole answer text, for example after commentary moves into a step. */
  | { type: "text.set"; text: string }
  /** Add or update one step. Activities with the same ID replace each other. */
  | { type: "activity"; activity: Activity };

export type TurnOutcome =
  | { status: "completed"; report?: TurnUsageReport }
  | { status: "interrupted"; report?: TurnUsageReport }
  | { status: "failed"; error: string; report?: TurnUsageReport };

/** A message that the person sent during a turn, for the loop to add before its next model request. */
export interface SteeringInput {
  input: string;
  /** When the person sent it, as a line that goes with the message. */
  sentAt?: string;
  /** Image uploads in this message, which `TurnRequest.images.file` can find. */
  imageIds: readonly string[];
  /** PDF uploads in this message, which `TurnRequest.documents.file` can find. */
  documentIds?: readonly string[];
}

export interface TurnRequest {
  /** The household member who owns the agent. */
  personId?: string;
  /** The harness session to continue, or null to start a new one. */
  sessionId: string | null;
  /** The agent's workspace, used as the working directory. */
  cwd: string;
  /**
   * Set for a private Skish: its files, which are in its encrypted vault. The turn's file tools use
   * them in place of the host's folders, and it offers no commands, because those need plain files
   * on disk. See "Private Skishes" in docs/spec.md.
   */
  vaultFiles?: VaultFiles;
  /** What the agent may reach: network, and extra writable and read-only folders. */
  access: AgentAccess;
  /** Skishes' instructions for this run, added to the harness's own. */
  instructions: string;
  /** How much of `instructions` is memory and skills, for the context stats. */
  instructionParts?: InstructionParts;
  /** Model to request, or null for the harness default. */
  model: string | null;
  /**
   * Reasoning level to request, or null for the model's default. Adapters ignore a level
   * that the model does not offer.
   */
  effort: string | null;
  /** The context window in tokens that the person set for this agent's endpoint model, if any. */
  contextWindow?: number;
  /** Whether to use fast mode. Adapters ignore it when the model has none. */
  fast: boolean;
  /** When the person sent this turn's message, as a line that goes with the message. */
  sentAt?: string;
  /** In-process Skishes tools scoped to this turn. */
  skishesTools?: Omit<ReturnType<SkishesTools["forTurn"]>, "prepareActivity" | "markOutsideContent" | "webAddressProblem" | "hostLimits"> & {
    webAddressProblem?: ReturnType<SkishesTools["forTurn"]>["webAddressProblem"];
    hostLimits?: ReturnType<SkishesTools["forTurn"]>["hostLimits"];
    prepareActivity?: ReturnType<SkishesTools["forTurn"]>["prepareActivity"];
    markOutsideContent?: ReturnType<SkishesTools["forTurn"]>["markOutsideContent"];
  };
  /** Image uploads in this message and a lookup scoped to this conversation. */
  images?: {
    ids: readonly string[];
    file(id: string): { path: string; mimeType: string } | null;
  };
  /** PDF uploads in this message and a lookup scoped to this conversation. */
  documents?: {
    ids: readonly string[];
    file(id: string): { path: string; name: string } | null;
  };
  input: string;
  /**
   * The input for a new session when the saved one is gone: the earlier conversation and
   * then the new message. Absent when the conversation has no earlier messages.
   */
  inputWithHistory?: string;
  /**
   * Optional portable LoopItem[] history carried over from another native-loop provider when
   * switching providers mid-thread, so tool calls and results survive the switch.
   */
  seedHistory?: readonly unknown[];
  /**
   * Optional context-usage hint so the loop can warn the model before compaction or window
   * exhaustion without mutating the system prompt.
   */
  contextCue?: {
    /** Context tokens reported at the end of the previous turn in this same session. */
    previousTokens?: number;
    /** Feed compaction settings when automatic feed compaction is enabled for this thread. */
    compaction?: CompactionSettings;
  };
  /**
   * Takes the messages that the person sent to steer this turn, oldest first. The loop asks
   * after each round's tool calls and before it ends the turn. When it hands any over, Skishes
   * closes the answer so far and starts a new one after them, so the loop starts its answer
   * text again empty. Absent when the turn cannot be steered.
   */
  takeSteering?: () => SteeringInput[];
  /** Aborting the signal interrupts the turn. */
  signal: AbortSignal;
  emit: (event: HarnessEvent) => void;
}

export interface HarnessAdapter {
  readonly id: string;
  /** Short name, such as "ChatGPT". */
  readonly label: string;
  /** Reports whether the harness can run, without starting a turn. */
  status(): Promise<HarnessInfo>;
  /** Lists the models that a conversation can ask for. */
  listModels(): Promise<ModelInfo[]>;
  /** Runs one turn. The promise settles when the turn ends; it never rejects. */
  runTurn(request: TurnRequest): Promise<TurnOutcome>;
  /**
   * Sends one request with no tools and returns the answer's text, without a session. Skishes
   * uses it to summarize a feed when it compacts.
   */
  complete?(request: { model: string | null; instructions: string; input: string; signal: AbortSignal }): Promise<string>;
  /** How much of a subscription plan's allowance is used. Absent, or null, for providers that bill by the token. */
  usage?(options?: { fresh?: boolean }): Promise<ProviderUsage | null>;
  /** Starts a sign-in that Skishes or the provider's own program keeps. Absent when the provider has none, such as one with an API key. */
  startLogin?(): Promise<LoginStart>;
  /** Finishes a sign-in whose page gives the person a code to paste. Throws when the code is not accepted. */
  finishLogin?(code: string): Promise<void>;
  /** Whether this adapter accepts normalized LoopItem[] history via TurnRequest.seedHistory. */
  readonly acceptsSeedHistory?: boolean;
  /** Reports whether a saved session still exists in this adapter before a turn runs. */
  hasSession?(sessionId: string): boolean;
  /** Exports this adapter's normalized LoopItem[] history for a session, if it stores one. */
  exportHistory?(sessionId: string): unknown[];
  /** Deletes the provider's saved copy of a conversation. Throws if it exists and cannot be deleted. */
  deleteSession(sessionId: string): Promise<void>;
  /** Stops any process that the adapter started. */
  close(): Promise<void>;
}
