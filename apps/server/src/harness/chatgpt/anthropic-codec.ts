import type { TokenUsage } from "@skishes/protocol";
import { readEvents, type FunctionCall, type LoopItem, type ModelCallbacks, type ModelCodec, type ModelRequest, type ModelRound, type ModelSettings } from "./model-codec.ts";

export const DEFAULT_ANTHROPIC_MAX_TOKENS = 32_768;
export const MAX_ANTHROPIC_OUTPUT_TOKENS = 128_000;

/** Thinking tokens for each effort level, for models that take a fixed budget. */
const THINKING_BUDGETS: Record<string, number> = { low: 2_048, medium: 8_192, high: 16_384, xhigh: 32_768, max: 32_768 };
/** Anthropic refuses a smaller budget. */
const MIN_THINKING_BUDGET = 1_024;
/** Thinking counts toward `max_tokens`, so this much stays free for the answer, or half of a smaller limit. */
const ANSWER_RESERVE = 8_192;

type ObjectValue = Record<string, unknown>;
type Thinking = { type: "thinking"; thinking: string; signature: string } | { type: "redacted_thinking"; data: string };
type Block = { type: "text"; text: string } | { type: "tool"; id: string; name: string; json: string } | Thinking;

function object(value: unknown): ObjectValue | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? Object(value) : undefined;
}

function toolInput(value: string): ObjectValue {
  const parsed: unknown = JSON.parse(value);
  const result = object(parsed);
  if (!result) throw new Error("Anthropic tool input must be a JSON object.");
  return result;
}

function thinking(value: unknown): Thinking | undefined {
  const block = object(value);
  if (block?.type === "thinking" && typeof block.thinking === "string" && typeof block.signature === "string") {
    return { type: "thinking", thinking: block.thinking, signature: block.signature };
  }
  if (block?.type === "redacted_thinking" && typeof block.data === "string") {
    return { type: "redacted_thinking", data: block.data };
  }
}

/** The thinking budget for an effort level, or undefined when `maxTokens` leaves no room for one. */
function thinkingBudget(effort: string, maxTokens: number): number | undefined {
  const wanted = THINKING_BUDGETS[effort];
  if (wanted === undefined) return undefined;
  const budget = Math.min(wanted, maxTokens - Math.min(ANSWER_RESERVE, Math.ceil(maxTokens / 2)));
  return budget >= MIN_THINKING_BUDGET ? budget : undefined;
}

export function encodeAnthropic(input: ModelRequest, settings: ModelSettings = {}) {
  const messages: { role: "user" | "assistant"; content: ObjectValue[] }[] = [];
  const append = (role: "user" | "assistant", blocks: ObjectValue[]) => {
    if (!blocks.length) return;
    const previous = messages.at(-1);
    if (previous?.role === role) previous.content.push(...blocks);
    else messages.push({ role, content: blocks });
  };
  for (const value of input.input) {
    const item = object(value);
    if (!item) continue;
    if (item.type === "message" && (item.role === "user" || item.role === "assistant") && Array.isArray(item.content)) {
      const blocks: ObjectValue[] = [];
      for (const value of item.content) {
        const part = object(value);
        if (!part) continue;
        if ((part.type === "input_text" || part.type === "output_text") && typeof part.text === "string") {
          // Anthropic rejects a text block that has no visible text. Other providers can store one,
          // such as a ChatGPT answer that was only a reaction.
          if (part.text.trim()) blocks.push({ type: "text", text: part.text });
        } else if (part.type === "input_image" && typeof part.image_url === "string") {
          const match = /^data:(image\/(?:jpeg|png|gif|webp));base64,([A-Za-z0-9+/=]+)$/i.exec(part.image_url);
          if (!match) throw new Error("Anthropic requires a supported base64 image data URL.");
          blocks.push({ type: "image", source: { type: "base64", media_type: match[1]!.toLowerCase(), data: match[2] } });
        } else if (part.type === "input_file" && typeof part.file_data === "string") {
          const match = /^data:application\/pdf;base64,([A-Za-z0-9+/=]+)$/.exec(part.file_data);
          if (!match) throw new Error("Anthropic requires a base64 PDF data URL.");
          blocks.push({
            type: "document",
            source: { type: "base64", media_type: "application/pdf", data: match[1] },
            ...(typeof part.filename === "string" && part.filename ? { title: part.filename } : {}),
          });
        }
      }
      append(item.role, blocks);
    } else if (item.type === "function_call" && typeof item.call_id === "string" && typeof item.name === "string" && typeof item.arguments === "string") {
      append("assistant", [{ type: "tool_use", id: item.call_id, name: item.name, input: toolInput(item.arguments) }]);
    } else if (item.type === "function_call_output" && typeof item.call_id === "string" && typeof item.output === "string") {
      append("user", [{ type: "tool_result", tool_use_id: item.call_id, content: item.output }]);
    } else if (item.type === "anthropic_thinking") {
      const block = thinking(item.block);
      if (block) append("assistant", [block]);
    }
  }
  const maxTokens = input.maxOutputTokens ?? DEFAULT_ANTHROPIC_MAX_TOKENS;
  const budget = !settings.adaptiveThinking && settings.budgetThinking && settings.effort
    ? thinkingBudget(settings.effort, maxTokens)
    : undefined;
  return {
    model: input.model,
    max_tokens: maxTokens,
    cache_control: { type: "ephemeral" },
    system: input.instructions,
    messages,
    stream: true,
    ...(settings.adaptiveThinking ? { thinking: { type: "adaptive" } } : {}),
    ...(budget ? { thinking: { type: "enabled", budget_tokens: budget } } : {}),
    ...(settings.effort && !settings.budgetOnlyEffort ? { output_config: { effort: settings.effort } } : {}),
    ...(settings.fast ? { speed: "fast" } : {}),
    ...(input.allowTools && input.tools.length ? { tools: input.tools.map((tool) => ({ name: tool.name, ...(tool.description ? { description: tool.description } : {}), input_schema: tool.parameters })) } : {}),
  };
}

export async function readAnthropicRound(events: AsyncIterable<unknown>, callbacks: ModelCallbacks): Promise<ModelRound> {
  let resolvedModel: string | null = null;
  let usage: TokenUsage | undefined;
  let stopReason: string | undefined;
  let stopped = false;
  let hasText = false;
  const blocks = new Map<number, Block>();
  const calls: FunctionCall[] = [];
  const items: LoopItem[] = [];
  const mergeUsage = (value: unknown) => {
    const u = object(value);
    if (!u) return;
    usage ??= {};
    const read = typeof u.cache_read_input_tokens === "number" ? u.cache_read_input_tokens : undefined;
    const creation = typeof u.cache_creation_input_tokens === "number" ? u.cache_creation_input_tokens : undefined;
    if (read !== undefined) usage.cachedInputTokens = read;
    if (creation !== undefined) usage.cacheCreationTokens = creation;
    if (typeof u.input_tokens === "number") usage.inputTokens = u.input_tokens + (read ?? 0) + (creation ?? 0);
    if (typeof u.output_tokens === "number") usage.outputTokens = u.output_tokens;
    if (usage.inputTokens !== undefined && usage.outputTokens !== undefined) usage.totalTokens = usage.inputTokens + usage.outputTokens;
  };
  for await (const value of events) {
    const event = object(value);
    if (!event) throw new Error("Invalid Anthropic stream event.");
    switch (event.type) {
      case "message_start": {
        const message = object(event.message);
        if (typeof message?.model === "string") resolvedModel = message.model;
        mergeUsage(message?.usage);
        break;
      }
      case "content_block_start": {
        const content = object(event.content_block);
        if (typeof event.index !== "number" || !content || blocks.has(event.index)) throw new Error("Invalid Anthropic content block.");
        if (content.type === "text" && typeof content.text === "string") {
          blocks.set(event.index, { type: "text", text: content.text });
          if (content.text) callbacks.text(content.text);
        } else if (content.type === "tool_use" && typeof content.id === "string" && typeof content.name === "string") {
          const initial = object(content.input);
          blocks.set(event.index, { type: "tool", id: content.id, name: content.name, json: initial && Object.keys(initial).length ? JSON.stringify(initial) : "" });
          callbacks.toolStarted(content.name, content.id);
        } else {
          const block = thinking(content);
          if (!block) throw new Error(`Unsupported Anthropic content block: ${String(content.type)}.`);
          blocks.set(event.index, block);
        }
        break;
      }
      case "content_block_delta": {
        const block = typeof event.index === "number" ? blocks.get(event.index) : undefined;
        const delta = object(event.delta);
        if (!block || !delta) throw new Error("Invalid Anthropic content delta.");
        if (block.type === "text" && delta.type === "text_delta" && typeof delta.text === "string") {
          block.text += delta.text;
          callbacks.text(delta.text);
        } else if (block.type === "tool" && delta.type === "input_json_delta" && typeof delta.partial_json === "string") {
          block.json += delta.partial_json;
        } else if (block.type === "thinking" && delta.type === "thinking_delta" && typeof delta.thinking === "string") {
          block.thinking += delta.thinking;
        } else if (block.type === "thinking" && delta.type === "signature_delta" && typeof delta.signature === "string") {
          block.signature += delta.signature;
        } else throw new Error("Unsupported Anthropic content delta.");
        break;
      }
      case "content_block_stop": {
        const block = typeof event.index === "number" ? blocks.get(event.index) : undefined;
        if (!block || typeof event.index !== "number") throw new Error("Invalid Anthropic content block stop.");
        blocks.delete(event.index);
        if (block.type === "text") {
          if (block.text) hasText = true;
          items.push({ type: "message", role: "assistant", content: [{ type: "output_text", text: block.text }] });
        } else if (block.type === "tool") {
          const call: FunctionCall = { type: "function_call", call_id: block.id, name: block.name, arguments: block.json || "{}" };
          calls.push(call);
          items.push(call);
        } else {
          items.push({ type: "anthropic_thinking", block });
        }
        break;
      }
      case "message_delta": {
        const delta = object(event.delta);
        if (typeof delta?.stop_reason === "string") stopReason = delta.stop_reason;
        mergeUsage(event.usage);
        break;
      }
      case "message_stop":
        stopped = true;
        break;
      case "error": {
        const error = object(event.error);
        throw new Error(typeof error?.message === "string" ? `Anthropic: ${error.message}` : "Anthropic stream failed.");
      }
    }
    if (stopped) break;
  }
  if (!stopped || blocks.size || !stopReason) throw new Error("Anthropic stream ended before completion.");
  if (stopReason === "max_tokens") {
    const hadToolCalls = calls.length > 0;
    const kept = hadToolCalls ? items.filter((item) => item.type !== "function_call") : items;
    const emitted = hasText ? kept : kept.filter((item) => item.type !== "anthropic_thinking");
    for (const item of emitted) callbacks.item(item);
    return { resolvedModel, usage, calls: [], truncated: hadToolCalls ? "tool_call" : "text" };
  }
  if (stopReason !== "end_turn" && stopReason !== "tool_use" && stopReason !== "stop_sequence") {
    throw new Error(`Anthropic stopped without completing the response: ${stopReason}.`);
  }
  for (const call of calls) toolInput(call.arguments);
  if ((stopReason === "tool_use") !== (calls.length > 0)) {
    throw new Error("Anthropic returned an inconsistent tool response.");
  }
  for (const item of items) callbacks.item(item);
  return { resolvedModel, usage, calls, stopReason, ...(items.some((item) => item.type === "anthropic_thinking") ? { reasoned: true } : {}) };
}

export const anthropicCodec: ModelCodec = {
  encode: encodeAnthropic,
  async read(response, callbacks) {
    if (!response.body) throw new Error("Anthropic returned an empty stream.");
    return readAnthropicRound(readEvents(response.body), callbacks);
  },
};
