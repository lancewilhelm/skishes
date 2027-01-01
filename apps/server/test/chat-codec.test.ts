import { describe, expect, test } from "bun:test";
import { chatCodec, createChatCodec } from "../src/harness/chatgpt/chat-codec.ts";
import { OMITTED_DOCUMENT_NOTE } from "../src/harness/chatgpt/documents.ts";
import type { LoopItem, ModelRequest } from "../src/harness/chatgpt/model-codec.ts";

const request: ModelRequest = {
  model: "provider/model",
  instructions: "Be helpful.",
  input: [],
  tools: [{ name: "lookup", description: "Find a place", parameters: { type: "object" } }],
  allowTools: true,
};

function stream(events: unknown[], options: { done?: boolean; crlf?: boolean } = {}): Response {
  const newline = options.crlf ? "\r\n" : "\n";
  const body = events.map((event) => `data: ${JSON.stringify(event)}${newline}${newline}`).join("")
    + (options.done === false ? "" : `data: [DONE]${newline}${newline}`);
  const bytes = new TextEncoder().encode(body);
  // Fragment UTF-8, SSE frames, and CRLF boundaries as a real network can.
  return new Response(new ReadableStream({
    start(controller) {
      for (let i = 0; i < bytes.length; i++) controller.enqueue(bytes.slice(i, i + 1));
      controller.close();
    },
  }));
}

function collector() {
  const items: LoopItem[] = [];
  const actions: string[] = [];
  return { items, actions, callbacks: {
    text: (delta: string) => actions.push(`text:${delta}`),
    toolStarted: (name: string, callId?: string) => actions.push(`tool:${name}:${callId ?? ""}`),
    item: (item: LoopItem) => items.push(item),
  } };
}

describe("Chat Completions codec", () => {
  test("encodes a PDF as a file part only for a server that takes documents", () => {
    const input = [{ type: "message", role: "user", content: [{ type: "input_file", filename: "lease.pdf", file_data: "data:application/pdf;base64,JVBERi0=" }] }];
    expect(createChatCodec({ allowDocuments: true }).encode({ ...request, input }).messages).toContainEqual({
      role: "user", content: [{ type: "file", file: { filename: "lease.pdf", file_data: "data:application/pdf;base64,JVBERi0=" } }],
    });
    expect(chatCodec.encode({ ...request, input }).messages).toContainEqual({
      role: "user", content: [{ type: "text", text: OMITTED_DOCUMENT_NOTE }],
    });
  });

  test("encodes images, assistant tool calls, outputs, and optional tools", () => {
    const body = chatCodec.encode({ ...request, input: [
      { type: "message", role: "user", content: [{ type: "input_text", text: "Look" }, { type: "input_image", image_url: "data:image/png;base64,aA==" }] },
      { type: "message", role: "assistant", content: [{ type: "output_text", text: "Checking." }], reasoning_details: [{ type: "reasoning.encrypted", data: "secret" }] },
      { type: "function_call", call_id: "call_1", name: "lookup", arguments: '{"q":"one"}' },
      { type: "function_call", call_id: "call_2", name: "lookup", arguments: '{"q":"two"}' },
      { type: "function_call_output", call_id: "call_1", output: "one" },
      { type: "function_call_output", call_id: "call_2", output: "two" },
    ] });
    expect(body.messages).toEqual([
      { role: "system", content: "Be helpful." },
      { role: "user", content: [{ type: "text", text: "Look" }, { type: "image_url", image_url: { url: "data:image/png;base64,aA==" } }] },
      { role: "assistant", content: "Checking.", reasoning_details: [{ type: "reasoning.encrypted", data: "secret" }], tool_calls: [
        { id: "call_1", type: "function", function: { name: "lookup", arguments: '{"q":"one"}' } },
        { id: "call_2", type: "function", function: { name: "lookup", arguments: '{"q":"two"}' } },
      ] },
      { role: "tool", tool_call_id: "call_1", content: "one" },
      { role: "tool", tool_call_id: "call_2", content: "two" },
    ]);
    expect(body.tools).toEqual([{ type: "function", function: request.tools[0] }]);
    expect(body.stream_options).toEqual({ include_usage: true });
    expect(chatCodec.encode({ ...request, allowTools: false }).tools).toBeUndefined();
  });

  test("streams interleaved text and indexed calls, retains reasoning, and reports usage", async () => {
    const collected = collector();
    const round = await chatCodec.read(stream([
      { model: "resolved/model", choices: [{ index: 0, delta: { role: "assistant", content: "Café " }, finish_reason: null }] },
      { choices: [{ index: 0, delta: { reasoning_details: [{ index: 0, type: "reasoning.encrypted", data: "ab" }], tool_calls: [
        { index: 1, id: "call_b", type: "function", function: { name: "lookup", arguments: '{"q":' } },
      ] }, finish_reason: null }] },
      { choices: [{ index: 0, delta: { content: "check", tool_calls: [
        { index: 0, id: "call_a", type: "function", function: { name: "lookup", arguments: '{"q":"a"}' } },
        { index: 1, function: { arguments: '"b"}' } },
      ], reasoning_details: [{ index: 0, data: "cd" }] }, finish_reason: "tool_calls" }] },
      { choices: [], usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120, prompt_tokens_details: { cached_tokens: 70 }, completion_tokens_details: { reasoning_tokens: 5 } } },
    ], { crlf: true }), collected.callbacks);
    expect(collected.actions).toEqual(["text:Café ", "tool:lookup:call_b", "text:check", "tool:lookup:call_a"]);
    expect(round).toEqual({ resolvedModel: "resolved/model", stopReason: "tool_calls", reasoned: true, usage: { inputTokens: 100, outputTokens: 20, totalTokens: 120, cachedInputTokens: 70, reasoningTokens: 5 }, calls: [
      { type: "function_call", call_id: "call_a", name: "lookup", arguments: '{"q":"a"}' },
      { type: "function_call", call_id: "call_b", name: "lookup", arguments: '{"q":"b"}' },
    ] });
    expect(collected.items).toEqual([
      { type: "message", role: "assistant", content: [{ type: "output_text", text: "Café check" }], reasoning_details: [{ index: 0, type: "reasoning.encrypted", data: "abcd" }] },
      ...round.calls,
    ]);
    const replay = chatCodec.encode({ ...request, input: collected.items });
    expect(replay.messages).toEqual([
      { role: "system", content: "Be helpful." },
      { role: "assistant", content: "Café check", reasoning_details: [{ index: 0, type: "reasoning.encrypted", data: "abcd" }], tool_calls: [
        { id: "call_a", type: "function", function: { name: "lookup", arguments: '{"q":"a"}' } },
        { id: "call_b", type: "function", function: { name: "lookup", arguments: '{"q":"b"}' } },
      ] },
    ]);
  });

  test("adds Anthropic cache_control breakpoints only when enabled for anthropic/* models", () => {
    const openrouterCodec = createChatCodec({ anthropicCache: true });
    const withImage = openrouterCodec.encode({
      ...request,
      model: "anthropic/claude-sonnet-4.6",
      input: [
        { type: "message", role: "user", content: [{ type: "input_text", text: "First" }] },
        { type: "message", role: "assistant", content: [{ type: "output_text", text: "Answer" }] },
        { type: "message", role: "user", content: [{ type: "input_text", text: "Look" }, { type: "input_image", image_url: "data:image/png;base64,aA==" }] },
      ],
    });
    expect(withImage.messages).toEqual([
      { role: "system", content: [{ type: "text", text: "Be helpful.", cache_control: { type: "ephemeral" } }] },
      { role: "user", content: [{ type: "text", text: "First" }] },
      { role: "assistant", content: "Answer" },
      { role: "user", content: [{ type: "text", text: "Look", cache_control: { type: "ephemeral" } }, { type: "image_url", image_url: { url: "data:image/png;base64,aA==" } }] },
    ]);

    const imageOnly = openrouterCodec.encode({
      ...request,
      model: "anthropic/claude-sonnet-4.6",
      input: [
        { type: "message", role: "user", content: [{ type: "input_image", image_url: "data:image/png;base64,aA==" }] },
      ],
    });
    expect((imageOnly.messages as unknown[]).at(-1)).toEqual({
      role: "user",
      content: [{ type: "image_url", image_url: { url: "data:image/png;base64,aA==" } }],
    });

    const withToolResult = openrouterCodec.encode({
      ...request,
      model: "anthropic/claude-sonnet-4.6",
      input: [
        { type: "message", role: "user", content: [{ type: "input_text", text: "Check" }] },
        { type: "function_call", call_id: "call_1", name: "lookup", arguments: '{"q":"one"}' },
        { type: "function_call_output", call_id: "call_1", output: "result body" },
      ],
    });
    expect((withToolResult.messages as unknown[]).at(-1)).toEqual({
      role: "tool",
      tool_call_id: "call_1",
      content: [{ type: "text", text: "result body", cache_control: { type: "ephemeral" } }],
    });

    const nonAnthropic = openrouterCodec.encode({
      ...request,
      model: "openai/gpt-5",
      input: [{ type: "message", role: "user", content: [{ type: "input_text", text: "Hi" }] }],
    });
    expect(JSON.stringify(nonAnthropic.messages)).not.toContain("cache_control");

    const localAnthropicName = chatCodec.encode({
      ...request,
      model: "anthropic/claude-sonnet-4.6",
      input: [{ type: "message", role: "user", content: [{ type: "input_text", text: "Hi" }] }],
    });
    expect(JSON.stringify(localAnthropicName.messages)).not.toContain("cache_control");
  });

  test("returns truncated status on finish_reason length and drops incomplete tool calls", async () => {
    const textCollected = collector();
    const textRound = await chatCodec.read(stream([
      { model: "resolved/model", choices: [{ index: 0, delta: { content: "Cut off" }, finish_reason: "length" }] },
    ]), textCollected.callbacks);
    expect(textRound).toEqual({ resolvedModel: "resolved/model", usage: undefined, calls: [], truncated: "text" });
    expect(textCollected.items).toEqual([
      { type: "message", role: "assistant", content: [{ type: "output_text", text: "Cut off" }] },
    ]);

    const toolCollected = collector();
    const toolRound = await chatCodec.read(stream([
      { model: "resolved/model", choices: [{ index: 0, delta: { content: "Writing...", tool_calls: [{ index: 0, function: { arguments: '{"cut' } }] }, finish_reason: "length" }] },
    ]), toolCollected.callbacks);
    expect(toolRound).toEqual({ resolvedModel: "resolved/model", usage: undefined, calls: [], truncated: "tool_call" });
    expect(toolCollected.items).toEqual([
      { type: "message", role: "assistant", content: [{ type: "output_text", text: "Writing..." }] },
    ]);
  });

  test("surfaces stream errors and rejects incomplete streams and tool calls", async () => {
    await expect(chatCodec.read(stream([{ error: { message: "provider failed" } }]), collector().callbacks)).rejects.toThrow("provider failed");
    await expect(chatCodec.read(stream([{ choices: [{ index: 0, delta: { content: "partial" } }] }], { done: false }), collector().callbacks)).rejects.toThrow("ended the answer early");
    await expect(chatCodec.read(stream([{ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: "{}" } }] }, finish_reason: "tool_calls" }] }]), collector().callbacks)).rejects.toThrow("incomplete tool call");
    await expect(chatCodec.read(stream([{ choices: [{ index: 0, delta: {}, finish_reason: "content_filter" }] }]), collector().callbacks)).rejects.toThrow("content_filter");
    await expect(chatCodec.read(stream([{ choices: [{ index: 0, delta: {}, finish_reason: "error" }] }]), collector().callbacks)).rejects.toThrow("error");
  });

  test("announces toolStarted once name and id are both available across split chunks without duplicates", async () => {
    const collected = collector();
    const round = await chatCodec.read(stream([
      { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "call_split", type: "function" }] }, finish_reason: null }] },
      { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { name: "lookup", arguments: '{"q":' } }] }, finish_reason: null }] },
      { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: '"a"}' } }] }, finish_reason: "tool_calls" }] },
    ]), collected.callbacks);
    expect(collected.actions).toEqual(["tool::call_split", "tool:lookup:call_split"]);
    expect(round.calls).toEqual([{ type: "function_call", call_id: "call_split", name: "lookup", arguments: '{"q":"a"}' }]);
  });

  test("merges interleaved assistant text and tool calls into one assistant message before tool results", () => {
    const encoded = chatCodec.encode({
      model: "gpt-5",
      instructions: "Be concise.",
      allowTools: true,
      tools: [],
      input: [
        { type: "message", role: "user", content: [{ type: "input_text", text: "Check two files" }] },
        { type: "function_call", call_id: "c_a", name: "read_file", arguments: '{"path":"a.txt"}' },
        { type: "message", role: "assistant", content: [{ type: "output_text", text: "Now checking b.txt too." }] },
        { type: "function_call", call_id: "c_b", name: "read_file", arguments: '{"path":"b.txt"}' },
        { type: "function_call_output", call_id: "c_a", output: "real output A" },
        { type: "function_call_output", call_id: "c_b", output: "real output B" },
      ],
    });
    const messages = encoded.messages as Array<Record<string, unknown>>;
    expect(messages.map((m) => m.role)).toEqual(["system", "user", "assistant", "tool", "tool"]);
    expect(messages[2]).toMatchObject({
      role: "assistant",
      content: "Now checking b.txt too.",
      tool_calls: [
        { id: "c_a", type: "function", function: { name: "read_file", arguments: '{"path":"a.txt"}' } },
        { id: "c_b", type: "function", function: { name: "read_file", arguments: '{"path":"b.txt"}' } },
      ],
    });
    expect(messages[3]).toEqual({ role: "tool", tool_call_id: "c_a", content: "real output A" });
    expect(messages[4]).toEqual({ role: "tool", tool_call_id: "c_b", content: "real output B" });
  });
});
