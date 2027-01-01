import { describe, expect, test } from "bun:test";
import {
  anthropicCodec,
  DEFAULT_ANTHROPIC_MAX_TOKENS,
  encodeAnthropic,
} from "../src/harness/chatgpt/anthropic-codec.ts";
import type { LoopItem, ModelSettings } from "../src/harness/chatgpt/model-codec.ts";

const sse = (events: unknown[]) => events.map((event) => `event: message\r\ndata: ${JSON.stringify(event)}\r\n\r\n`).join("");
function stream(events: unknown[]): Response {
  const bytes = new TextEncoder().encode(sse(events));
  let cursor = 0;
  return new Response(new ReadableStream({
    pull(controller) {
      if (cursor === bytes.length) return controller.close();
      const end = Math.min(bytes.length, cursor + 7);
      controller.enqueue(bytes.slice(cursor, end));
      cursor = end;
    },
  }));
}

const start = { type: "message_start", message: { id: "msg_1", model: "claude-test", usage: { input_tokens: 10, cache_creation_input_tokens: 4, cache_read_input_tokens: 6, output_tokens: 1 } } };
const end = (reason: string) => [
  { type: "message_delta", delta: { stop_reason: reason, stop_sequence: null }, usage: { output_tokens: 9 } },
  { type: "message_stop" },
];

describe("Anthropic Messages codec", () => {
  test("encodes a PDF as a native document and refuses another type", () => {
    const encode = (file_data: string) => encodeAnthropic({
      model: "claude-test", instructions: "", allowTools: false, tools: [],
      input: [{ type: "message", role: "user", content: [{ type: "input_text", text: "Read" }, { type: "input_file", filename: "lease.pdf", file_data }] }],
    });
    expect(encode("data:application/pdf;base64,JVBERi0=").messages).toEqual([{ role: "user", content: [
      { type: "text", text: "Read" },
      { type: "document", source: { type: "base64", media_type: "application/pdf", data: "JVBERi0=" }, title: "lease.pdf" },
    ] }]);
    expect(() => encode("data:text/plain;base64,YWJj")).toThrow("PDF");
  });

  test("encodes images and parallel tool results in native messages", () => {
    expect(anthropicCodec.encode({
      model: "claude-test", instructions: "System", allowTools: true,
      tools: [{ name: "read", description: "Read it", parameters: { type: "object", properties: {} } }],
      input: [
        { type: "message", role: "user", content: [{ type: "input_text", text: "Look" }, { type: "input_image", image_url: "data:image/png;base64,YWJj" }] },
        { type: "message", role: "assistant", content: [{ type: "output_text", text: "Checking." }] },
        { type: "function_call", call_id: "a", name: "read", arguments: '{"path":"one"}' },
        { type: "function_call", call_id: "b", name: "read", arguments: '{"path":"two"}' },
        { type: "function_call_output", call_id: "a", output: "One" },
        { type: "function_call_output", call_id: "b", output: "Two" },
      ],
    })).toEqual({
      model: "claude-test", system: "System", max_tokens: DEFAULT_ANTHROPIC_MAX_TOKENS, cache_control: { type: "ephemeral" }, stream: true,
      tools: [{ name: "read", description: "Read it", input_schema: { type: "object", properties: {} } }],
      messages: [
        { role: "user", content: [{ type: "text", text: "Look" }, { type: "image", source: { type: "base64", media_type: "image/png", data: "YWJj" } }] },
        { role: "assistant", content: [{ type: "text", text: "Checking." }, { type: "tool_use", id: "a", name: "read", input: { path: "one" } }, { type: "tool_use", id: "b", name: "read", input: { path: "two" } }] },
        { role: "user", content: [{ type: "tool_result", tool_use_id: "a", content: "One" }, { type: "tool_result", tool_use_id: "b", content: "Two" }] },
      ],
    });
  });

  test("leaves out blank text that another provider stored, such as an answer that was only a reaction", () => {
    const { messages } = encodeAnthropic({
      model: "claude-test", instructions: "System", allowTools: true, tools: [],
      input: [
        { type: "message", role: "user", content: [{ type: "input_text", text: "Thanks!" }] },
        { type: "function_call", call_id: "a", name: "react", arguments: '{"emoji":"👍"}' },
        { type: "function_call_output", call_id: "a", output: "Reacted." },
        { type: "message", role: "assistant", content: [{ type: "output_text", text: "" }] },
        { type: "message", role: "user", content: [{ type: "input_text", text: "Next question" }] },
        { type: "message", role: "assistant", content: [{ type: "output_text", text: " \n" }, { type: "output_text", text: "Answer" }] },
      ],
    });
    expect(messages).toEqual([
      { role: "user", content: [{ type: "text", text: "Thanks!" }] },
      { role: "assistant", content: [{ type: "tool_use", id: "a", name: "react", input: { emoji: "👍" } }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "a", content: "Reacted." }, { type: "text", text: "Next question" }] },
      { role: "assistant", content: [{ type: "text", text: "Answer" }] },
    ]);
  });

  test("honors maxOutputTokens and puts cache_control only at the top level", () => {
    const encoded = encodeAnthropic({
      model: "claude-test",
      instructions: "System",
      allowTools: true,
      maxOutputTokens: 32_000,
      tools: [{ name: "read", description: "Read it", parameters: { type: "object", properties: {} } }],
      input: [{ type: "message", role: "user", content: [{ type: "input_text", text: "Hi" }] }],
    });
    expect(encoded.max_tokens).toBe(32_000);
    expect(encoded.cache_control).toEqual({ type: "ephemeral" });
    expect(JSON.stringify({ messages: encoded.messages, tools: encoded.tools })).not.toContain("cache_control");
  });

  test("turns effort into a thinking budget for models without adaptive thinking", () => {
    const encode = (settings: ModelSettings, maxOutputTokens?: number) => encodeAnthropic({
      model: "claude-test", instructions: "System", allowTools: true, tools: [], input: [],
      ...(maxOutputTokens ? { maxOutputTokens } : {}),
    }, settings);
    const budget = (effort: string, maxOutputTokens?: number) => encode({ budgetThinking: true, effort }, maxOutputTokens).thinking;
    const enabled = (budget_tokens: number) => ({ type: "enabled", budget_tokens });

    expect(DEFAULT_ANTHROPIC_MAX_TOKENS).toBe(32_768);
    expect(["low", "medium", "high"].map((effort) => budget(effort))).toEqual([2_048, 8_192, 16_384].map(enabled));
    expect(["xhigh", "max"].map((effort) => budget(effort, 128_000))).toEqual([enabled(32_768), enabled(32_768)]);
    // The budget always leaves room for the answer, and a limit with no room turns thinking off.
    expect(budget("max")).toEqual(enabled(24_576));
    expect(budget("high", 8_192)).toEqual(enabled(4_096));
    expect(budget("high", 2_047)).toBeUndefined();

    expect(encode({ budgetThinking: true, effort: "high" }).output_config).toEqual({ effort: "high" });
    expect(encode({ budgetThinking: true, budgetOnlyEffort: true, effort: "high" })).not.toContainKey("output_config");
    expect(encode({ budgetThinking: true })).not.toContainAnyKeys(["thinking", "output_config"]);
    expect(encode({ adaptiveThinking: true, budgetThinking: true, effort: "high" })).toMatchObject({
      thinking: { type: "adaptive" }, output_config: { effort: "high" },
    });
  });

  test("streams text and tool activity, persists blocks in order, and counts cached tokens", async () => {
    const items: LoopItem[] = [];
    const changes: string[] = [];
    const round = await anthropicCodec.read(stream([
      start,
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Hello é" } },
      { type: "content_block_stop", index: 0 },
      { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "toolu_1", name: "read", input: {} } },
      { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '{"path":' } },
      { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '"one"}' } },
      { type: "content_block_stop", index: 1 },
      { type: "content_block_start", index: 2, content_block: { type: "tool_use", id: "toolu_2", name: "read", input: {} } },
      { type: "content_block_delta", index: 2, delta: { type: "input_json_delta", partial_json: '{"path":"two"}' } },
      { type: "content_block_stop", index: 2 },
      ...end("tool_use"),
    ]), {
      text: (delta) => changes.push(delta),
      toolStarted: (name, callId) => changes.push(`tool:${name}:${callId ?? ""}`),
      item: (item) => items.push(item),
    });
    expect(changes).toEqual(["Hello é", "tool:read:toolu_1", "tool:read:toolu_2"]);
    expect(items).toEqual([
      { type: "message", role: "assistant", content: [{ type: "output_text", text: "Hello é" }] },
      { type: "function_call", call_id: "toolu_1", name: "read", arguments: '{"path":"one"}' },
      { type: "function_call", call_id: "toolu_2", name: "read", arguments: '{"path":"two"}' },
    ]);
    expect(round).toEqual({ resolvedModel: "claude-test", stopReason: "tool_use", calls: [
      { type: "function_call", call_id: "toolu_1", name: "read", arguments: '{"path":"one"}' },
      { type: "function_call", call_id: "toolu_2", name: "read", arguments: '{"path":"two"}' },
    ], usage: { inputTokens: 20, cachedInputTokens: 6, cacheCreationTokens: 4, outputTokens: 9, totalTokens: 29 } });
  });

  test("returns truncated text and drops truncated tool calls on max_tokens", async () => {
    const textItems: LoopItem[] = [];
    const textRound = await anthropicCodec.read(stream([
      start,
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Partial reply" } },
      { type: "content_block_stop", index: 0 },
      ...end("max_tokens"),
    ]), { text: () => {}, toolStarted: () => {}, item: (item) => textItems.push(item) });
    expect(textRound).toMatchObject({ resolvedModel: "claude-test", calls: [], truncated: "text" });
    expect(textItems).toEqual([{ type: "message", role: "assistant", content: [{ type: "output_text", text: "Partial reply" }] }]);

    const toolOnlyItems: LoopItem[] = [];
    const toolOnlyRound = await anthropicCodec.read(stream([
      start,
      { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "", signature: "" } },
      { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "Planning." } },
      { type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "sig" } },
      { type: "content_block_stop", index: 0 },
      { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "toolu_cut", name: "write_file", input: {} } },
      { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '{"path":"a.txt","content":"cut' } },
      { type: "content_block_stop", index: 1 },
      ...end("max_tokens"),
    ]), { text: () => {}, toolStarted: () => {}, item: (item) => toolOnlyItems.push(item) });
    expect(toolOnlyRound).toMatchObject({ resolvedModel: "claude-test", calls: [], truncated: "tool_call" });
    expect(toolOnlyItems).toEqual([]);

    const mixedItems: LoopItem[] = [];
    const mixedRound = await anthropicCodec.read(stream([
      start,
      { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "Plan", signature: "sig" } },
      { type: "content_block_stop", index: 0 },
      { type: "content_block_start", index: 1, content_block: { type: "text", text: "Writing file." } },
      { type: "content_block_stop", index: 1 },
      { type: "content_block_start", index: 2, content_block: { type: "tool_use", id: "toolu_cut", name: "write_file", input: {} } },
      { type: "content_block_delta", index: 2, delta: { type: "input_json_delta", partial_json: "{" } },
      { type: "content_block_stop", index: 2 },
      ...end("max_tokens"),
    ]), { text: () => {}, toolStarted: () => {}, item: (item) => mixedItems.push(item) });
    expect(mixedRound).toMatchObject({ resolvedModel: "claude-test", calls: [], truncated: "tool_call" });
    expect(mixedItems).toEqual([
      { type: "anthropic_thinking", block: { type: "thinking", thinking: "Plan", signature: "sig" } },
      { type: "message", role: "assistant", content: [{ type: "output_text", text: "Writing file." }] },
    ]);
  });

  test("rejects interrupted, unexpected stop reasons, and error streams", async () => {
    const callbacks = { text: () => {}, toolStarted: () => {}, item: () => {} };
    await expect(anthropicCodec.read(stream([start]), callbacks)).rejects.toThrow("before completion");
    await expect(anthropicCodec.read(stream([start, ...end("refusal")]), callbacks)).rejects.toThrow("refusal");
    await expect(anthropicCodec.read(stream([start, { type: "error", error: { type: "overloaded_error", message: "Overloaded" } }]), callbacks)).rejects.toThrow("Overloaded");
    await expect(anthropicCodec.read(stream([start, { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "x", name: "read", input: {} } }, { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: "{" } }, { type: "content_block_stop", index: 0 }, ...end("tool_use")]), callbacks)).rejects.toThrow();
  });
});
