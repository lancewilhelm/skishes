import { describe, expect, test } from "bun:test";
import { anthropicCodec } from "../src/harness/chatgpt/anthropic-codec.ts";
import type { LoopItem } from "../src/harness/chatgpt/model-codec.ts";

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
      model: "claude-test", system: "System", max_tokens: 4096, stream: true,
      tools: [{ name: "read", description: "Read it", input_schema: { type: "object", properties: {} } }],
      messages: [
        { role: "user", content: [{ type: "text", text: "Look" }, { type: "image", source: { type: "base64", media_type: "image/png", data: "YWJj" } }] },
        { role: "assistant", content: [{ type: "text", text: "Checking." }, { type: "tool_use", id: "a", name: "read", input: { path: "one" } }, { type: "tool_use", id: "b", name: "read", input: { path: "two" } }] },
        { role: "user", content: [{ type: "tool_result", tool_use_id: "a", content: "One" }, { type: "tool_result", tool_use_id: "b", content: "Two" }] },
      ],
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
    ]), { text: (delta) => changes.push(delta), toolStarted: () => changes.push("tool"), item: (item) => items.push(item) });
    expect(changes).toEqual(["Hello é", "tool", "tool"]);
    expect(items).toEqual([
      { type: "message", role: "assistant", content: [{ type: "output_text", text: "Hello é" }] },
      { type: "function_call", call_id: "toolu_1", name: "read", arguments: '{"path":"one"}' },
      { type: "function_call", call_id: "toolu_2", name: "read", arguments: '{"path":"two"}' },
    ]);
    expect(round).toEqual({ resolvedModel: "claude-test", calls: [
      { type: "function_call", call_id: "toolu_1", name: "read", arguments: '{"path":"one"}' },
      { type: "function_call", call_id: "toolu_2", name: "read", arguments: '{"path":"two"}' },
    ], usage: { inputTokens: 20, cachedInputTokens: 6, cacheCreationTokens: 4, outputTokens: 9, totalTokens: 29 } });
  });

  test("rejects interrupted, truncated, and error streams", async () => {
    const callbacks = { text: () => {}, toolStarted: () => {}, item: () => {} };
    await expect(anthropicCodec.read(stream([start]), callbacks)).rejects.toThrow("before completion");
    await expect(anthropicCodec.read(stream([start, ...end("max_tokens")]), callbacks)).rejects.toThrow("max_tokens");
    await expect(anthropicCodec.read(stream([start, { type: "error", error: { type: "overloaded_error", message: "Overloaded" } }]), callbacks)).rejects.toThrow("Overloaded");
    await expect(anthropicCodec.read(stream([start, { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "x", name: "read", input: {} } }, { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: "{" } }, { type: "content_block_stop", index: 0 }, ...end("tool_use")]), callbacks)).rejects.toThrow();
  });
});
