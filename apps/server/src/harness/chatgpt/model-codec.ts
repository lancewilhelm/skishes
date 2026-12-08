import type { TokenUsage } from "@staf/protocol";

/** Model-facing history. ChatGPT stores its Responses items here without translation. */
export type LoopItem = Record<string, unknown> & { type?: string };

export interface FunctionCall extends LoopItem {
  call_id: string;
  name: string;
  arguments: string;
}

export interface ModelRequest {
  model: string;
  instructions: string;
  input: unknown[];
  tools: { name: string; description?: string; parameters: unknown }[];
  allowTools: boolean;
  maxOutputTokens?: number;
}

export interface ModelRound {
  resolvedModel: string | null;
  usage: TokenUsage | undefined;
  calls: FunctionCall[];
  truncated?: "text" | "tool_call";
}

export interface ModelCallbacks {
  text(delta: string): void;
  /** A tool call started. Its name or callId may be empty when the stream has not sent them yet. */
  toolStarted(name: string, callId?: string): void;
  item(item: LoopItem): void;
}

export interface ModelCodec {
  encode(input: ModelRequest): Record<string, unknown>;
  read(response: Response, callbacks: ModelCallbacks): Promise<ModelRound>;
}
