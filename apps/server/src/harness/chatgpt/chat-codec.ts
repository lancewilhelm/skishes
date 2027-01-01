import { SseParser, type TokenUsage } from "@skishes/protocol";
import { OMITTED_DOCUMENT_NOTE } from "./documents.ts";
import type { FunctionCall, LoopItem, ModelCodec, ModelRequest, ModelRound } from "./model-codec.ts";

type JsonObject = Record<string, unknown>;
type ChatMessage = JsonObject & { role: string };

function object(value: unknown): JsonObject | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined;
}

function markCacheBreakpoint(message: ChatMessage): void {
  if (typeof message.content === "string") {
    if (message.content.length > 0) {
      message.content = [{ type: "text", text: message.content, cache_control: { type: "ephemeral" } }];
    }
    return;
  }
  if (Array.isArray(message.content) && message.content.length > 0) {
    for (let index = message.content.length - 1; index >= 0; index--) {
      const part = object(message.content[index]);
      if (part && part.type === "text" && typeof part.text === "string" && part.text.length > 0) {
        if (part.cache_control !== undefined) return;
        const parts = [...message.content];
        parts[index] = { ...part, cache_control: { type: "ephemeral" } };
        message.content = parts;
        return;
      }
    }
  }
}

interface ChatCodecOptions {
  /** Whether to mark cache breakpoints for Anthropic models. */
  anthropicCache?: boolean;
  /** Whether the server takes PDFs as `file` parts. Without it, a PDF becomes a note. */
  allowDocuments?: boolean;
}

function encode(input: ModelRequest, options?: ChatCodecOptions): Record<string, unknown> {
  const messages: ChatMessage[] = [{ role: "system", content: input.instructions }];
  for (const raw of input.input) {
    const item = object(raw);
    if (!item) continue;
    if (item.type === "message" && (item.role === "user" || item.role === "assistant") && Array.isArray(item.content)) {
      const parts = item.content.flatMap<JsonObject>((rawPart: unknown) => {
        const part = object(rawPart);
        if ((part?.type === "input_text" || part?.type === "output_text") && typeof part.text === "string") {
          return [{ type: "text", text: part.text }];
        }
        if (part?.type === "input_image" && typeof part.image_url === "string") {
          return [{ type: "image_url", image_url: { url: part.image_url } }];
        }
        if (part?.type === "input_file" && typeof part.file_data === "string") {
          return options?.allowDocuments
            ? [{ type: "file", file: { filename: part.filename, file_data: part.file_data } }]
            : [{ type: "text", text: OMITTED_DOCUMENT_NOTE }];
        }
        return [];
      });
      if (item.role === "assistant") {
        const text = parts.map((part) => (typeof part.text === "string" ? part.text : "")).join("");
        const previous = messages.at(-1);
        if (previous && previous.role === "assistant") {
          if (text) previous.content = typeof previous.content === "string" && previous.content ? `${previous.content}\n\n${text}` : text;
          if (Array.isArray(item.reasoning_details)) {
            const prevDetails = Array.isArray(previous.reasoning_details) ? previous.reasoning_details : [];
            previous.reasoning_details = [...prevDetails, ...item.reasoning_details];
          }
        } else {
          messages.push({
            role: "assistant",
            content: text,
            ...(Array.isArray(item.reasoning_details) ? { reasoning_details: item.reasoning_details } : {}),
          });
        }
      } else {
        messages.push({ role: "user", content: parts });
      }
    } else if (item.type === "function_call" && typeof item.call_id === "string" && typeof item.name === "string" && typeof item.arguments === "string") {
      let assistant = messages.at(-1);
      if (!assistant || assistant.role !== "assistant") {
        assistant = { role: "assistant", content: null };
        messages.push(assistant);
      }
      const toolCalls: unknown[] = Array.isArray(assistant.tool_calls) ? assistant.tool_calls : [];
      toolCalls.push({ id: item.call_id, type: "function", function: { name: item.name, arguments: item.arguments } });
      assistant.tool_calls = toolCalls;
    } else if (item.type === "function_call_output" && typeof item.call_id === "string" && typeof item.output === "string") {
      messages.push({ role: "tool", tool_call_id: item.call_id, content: item.output });
    }
  }
  if (options?.anthropicCache && input.model.startsWith("anthropic/")) {
    if (messages[0]) markCacheBreakpoint(messages[0]);
    if (messages.length > 1) markCacheBreakpoint(messages[messages.length - 1]!);
  }
  return {
    model: input.model,
    messages,
    stream: true,
    stream_options: { include_usage: true },
    ...(input.allowTools && input.tools.length ? {
      tools: input.tools.map((tool) => ({ type: "function", function: { name: tool.name, ...(tool.description === undefined ? {} : { description: tool.description }), parameters: tool.parameters } })),
      tool_choice: "auto",
    } : {}),
  };
}

type PendingCall = { id: string; name: string; arguments: string; announcedWithId: boolean };

function count(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function usageFrom(raw: unknown): TokenUsage | undefined {
  const usage = object(raw);
  if (!usage) return undefined;
  const prompt = object(usage.prompt_tokens_details);
  const completion = object(usage.completion_tokens_details);
  const inputTokens = count(usage.prompt_tokens);
  const outputTokens = count(usage.completion_tokens);
  const totalTokens = count(usage.total_tokens);
  const cachedInputTokens = count(prompt?.cached_tokens);
  const reasoningTokens = count(completion?.reasoning_tokens);
  return {
    ...(inputTokens === undefined ? {} : { inputTokens }),
    ...(outputTokens === undefined ? {} : { outputTokens }),
    ...(totalTokens === undefined ? {} : { totalTokens }),
    ...(cachedInputTokens === undefined ? {} : { cachedInputTokens }),
    ...(reasoningTokens === undefined ? {} : { reasoningTokens }),
  };
}

/** Merge streamed reasoning details by index so encrypted data and text survive replay. */
function mergeReasoning(details: Map<number, JsonObject>, incoming: unknown[]): void {
  for (const [position, raw] of incoming.entries()) {
    const detail = object(raw);
    if (!detail) continue;
    const index = typeof detail.index === "number" ? detail.index : position;
    const previous = details.get(index) ?? {};
    const merged = { ...previous, ...detail };
    for (const key of ["text", "summary", "data"]) {
      if (typeof previous[key] === "string" && typeof detail[key] === "string") merged[key] = previous[key] + detail[key];
    }
    details.set(index, merged);
  }
}

async function read(response: Response, callbacks: Parameters<ModelCodec["read"]>[1]): Promise<ModelRound> {
  if (!response.body) throw new Error("The model returned an empty stream.");
  const parser = new SseParser();
  const pending = new Map<number, PendingCall>();
  const reasoning = new Map<number, JsonObject>();
  let text = "";
  let resolvedModel: string | null = null;
  let usage: TokenUsage | undefined;
  let done = false;
  let finishReason: string | undefined;
  let reasoned = false;
  for await (const chunk of response.body) {
    for (const data of parser.push(chunk)) {
      if (data === "[DONE]") { done = true; break; }
      let decoded: unknown;
      try { decoded = JSON.parse(data); } catch { throw new Error("The model returned invalid stream data."); }
      const event = object(decoded);
      if (!event) throw new Error("The model returned invalid stream data.");
      if (event.error) {
        const error = object(event.error);
        const code = typeof error?.code === "string" && error.code ? error.code : null;
        const message =
          typeof error?.message === "string" && error.message
            ? error.message
            : typeof event.error === "string" && event.error
              ? event.error
              : code ?? "no reason given";
        const err = new Error(`The model stopped the answer: ${message}`);
        if (code) (err as { code?: string }).code = code;
        throw err;
      }
      if (typeof event.model === "string" && event.model) resolvedModel = event.model;
      usage = usageFrom(event.usage) ?? usage;
      if (!Array.isArray(event.choices)) continue;
      for (const rawChoice of event.choices) {
        const choice = object(rawChoice);
        if (!choice || (typeof choice.index === "number" && choice.index !== 0)) continue;
        if (typeof choice.finish_reason === "string") finishReason = choice.finish_reason;
        const delta = object(choice.delta);
        if (!delta) continue;
        if (typeof delta.content === "string" && delta.content) {
          text += delta.content;
          callbacks.text(delta.content);
        }
        // llama.cpp and other local servers send thinking as plain text in one of these fields.
        if ([delta.reasoning_content, delta.reasoning].some((part) => typeof part === "string" && part)) reasoned = true;
        if (Array.isArray(delta.reasoning_details)) mergeReasoning(reasoning, delta.reasoning_details);
        if (!Array.isArray(delta.tool_calls)) continue;
        for (const rawCall of delta.tool_calls) {
          const call = object(rawCall);
          if (!call || typeof call.index !== "number" || !Number.isInteger(call.index) || call.index < 0) throw new Error("The model returned a tool call without an index.");
          let current = pending.get(call.index);
          const started = !current;
          if (!current) {
            current = { id: "", name: "", arguments: "", announcedWithId: false };
            pending.set(call.index, current);
          }
          const fn = object(call.function);
          if (typeof call.id === "string") current.id += call.id;
          if (typeof fn?.name === "string") current.name += fn.name;
          if (typeof fn?.arguments === "string") current.arguments += fn.arguments;
          if (started) {
            callbacks.toolStarted(current.name, current.id || undefined);
            if (current.name && current.id) current.announcedWithId = true;
          } else if (!current.announcedWithId && current.name && current.id) {
            current.announcedWithId = true;
            callbacks.toolStarted(current.name, current.id);
          }
        }
      }
    }
    if (done) break;
  }
  if (!done) throw new Error("The model ended the answer early.");
  if (finishReason === "content_filter" || finishReason === "error") {
    throw new Error(`The model stopped the answer: ${finishReason}.`);
  }
  const emitAssistantItem = () => {
    if (text || reasoning.size) {
      const item: LoopItem = {
        type: "message", role: "assistant", content: text ? [{ type: "output_text", text }] : [],
        ...(reasoning.size ? { reasoning_details: [...reasoning.entries()].sort(([a], [b]) => a - b).map(([, detail]) => detail) } : {}),
      };
      callbacks.item(item);
    }
  };
  if (finishReason === "length") {
    emitAssistantItem();
    return { resolvedModel, usage, calls: [], truncated: pending.size > 0 ? "tool_call" : "text" };
  }
  const calls: FunctionCall[] = [...pending.entries()].sort(([a], [b]) => a - b).map(([, call]) => {
    if (!call.id || !call.name) throw new Error("The model returned an incomplete tool call.");
    return { type: "function_call", call_id: call.id, name: call.name, arguments: call.arguments };
  });
  emitAssistantItem();
  for (const call of calls) callbacks.item(call);
  return {
    resolvedModel,
    usage,
    calls,
    ...(finishReason ? { stopReason: finishReason } : {}),
    ...(reasoned || reasoning.size ? { reasoned: true } : {}),
  };
}

export function createChatCodec(options?: ChatCodecOptions): ModelCodec {
  return {
    encode: (input) => encode(input, options),
    read,
  };
}

export const chatCodec: ModelCodec = createChatCodec();
