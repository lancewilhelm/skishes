import { SseParser, type TokenUsage } from "@skishes/protocol";

/** Model-facing history. ChatGPT stores its Responses items here without translation. */
export type LoopItem = Record<string, unknown> & { type?: string };

export interface FunctionCall extends LoopItem {
  call_id: string;
  name: string;
  arguments: string;
}

/** A PDF in a user message, in the form that the Responses API takes. The other codecs translate it. */
export interface InputFile {
  type: "input_file";
  filename: string;
  /** A `data:application/pdf;base64,` URL. */
  file_data: string;
}

export interface ModelRequest {
  model: string;
  instructions: string;
  input: unknown[];
  tools: { name: string; description?: string; parameters: unknown }[];
  allowTools: boolean;
  /**
   * Tools that the request does not send as definitions but that the model may still call by
   * name, such as the ones that load_tools offers. Skishes keeps this field out of every
   * provider's request body.
   */
  callable?: string[];
  maxOutputTokens?: number;
}

/** Reasoning and speed settings for one request. The adapter keeps only what the model offers. */
export interface ModelSettings {
  /** A reasoning level from the model's `efforts`. Absent asks for the model's default. */
  effort?: string;
  /** Whether to ask for the model's fast mode. */
  fast?: boolean;
  /** Whether to turn on adaptive thinking, for models that accept it. */
  adaptiveThinking?: boolean;
  /** Whether `effort` sets a fixed thinking budget, for models that have no adaptive thinking. */
  budgetThinking?: boolean;
  /** Whether `effort` sets only the thinking budget, because the model refuses an effort setting. */
  budgetOnlyEffort?: boolean;
}

export interface ModelRound {
  resolvedModel: string | null;
  usage: TokenUsage | undefined;
  calls: FunctionCall[];
  truncated?: "text" | "tool_call";
  /** Why the provider says that the model stopped, such as "stop". It explains an answer with nothing in it. */
  stopReason?: string;
  /** Whether the model sent any thinking, also in a field that Skishes does not keep. */
  reasoned?: boolean;
}

export interface ModelCallbacks {
  text(delta: string): void;
  /** A tool call started. Its name or callId may be empty when the stream has not sent them yet. */
  toolStarted(name: string, callId?: string): void;
  item(item: LoopItem): void;
}

export interface ModelCodec {
  encode(input: ModelRequest, settings?: ModelSettings): Record<string, unknown>;
  read(response: Response, callbacks: ModelCallbacks): Promise<ModelRound>;
}

/** The JSON events of a server-sent event stream. */
export async function* readEvents<T>(body: NonNullable<Response["body"]>): AsyncGenerator<T> {
  const parser = new SseParser();
  for await (const chunk of body) {
    for (const data of parser.push(chunk)) {
      if (data.trim() !== "[DONE]") yield JSON.parse(data) as T;
    }
  }
}
