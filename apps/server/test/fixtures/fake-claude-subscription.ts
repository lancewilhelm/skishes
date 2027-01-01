import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";

const args = process.argv.slice(2);
assert.equal(process.env.ANTHROPIC_API_KEY, undefined);
assert.equal(process.env.ANTHROPIC_BASE_URL, undefined);
if (args.includes("--version")) {
  console.log(args.includes("old-version") ? "2.1.300 (Claude Code)" : "2.1.337 (Claude Code)");
  process.exit(0);
}
// "signed-out <file>" starts without a sign-in, and a successful sign-in creates the file.
const signInFile = args.includes("signed-out") ? args[args.indexOf("signed-out") + 1] : undefined;
if (args.includes("login")) {
  assert(signInFile);
  // Claude Code would open a browser on the host without this.
  assert.equal(process.env.BROWSER, "true");
  console.log("Opening browser to sign in…");
  console.log("If the browser didn't open, visit:\nhttps://claude.example/oauth/authorize?fixture=1");
  process.stdout.write("Paste code here if prompted > ");
  for await (const line of console) {
    if (line !== "good#code") {
      console.error("Couldn't log in: That code wasn't accepted.");
      process.exit(1);
    }
    writeFileSync(signInFile, "");
    process.exit(0);
  }
  process.exit(1);
}
if (args.includes("auth")) {
  console.log(JSON.stringify({ loggedIn: signInFile === undefined || existsSync(signInFile), authMethod: args.includes("api-key") ? "api-key" : "claude.ai", apiProvider: "firstParty" }));
  process.exit(0);
}

assert.equal(args[args.indexOf("--tools") + 1], "");
assert(args.includes("--safe-mode") && args.includes("--no-session-persistence"));
if (!args.includes("--settings")) {
  // A usage check sends the Agent SDK's get_usage control request and runs no model.
  for await (const line of console) {
    const request = JSON.parse(line);
    assert.deepEqual(request.request, { subtype: "get_usage" });
    console.log(JSON.stringify({ type: "control_response", response: {
      subtype: "success", request_id: request.request_id, response: {
        subscription_type: "max",
        rate_limits_available: true,
        rate_limits: {
          five_hour: { utilization: 42, utilization_precise: 41.6, resets_at: "2026-12-10T02:30:00.000000+00:00" },
          seven_day: { utilization: 75, resets_at: "2026-12-13T13:00:00.000000+00:00" },
          seven_day_opus: null,
        },
      },
    } }));
  }
  process.exit(0);
}
const file = args[args.indexOf("--settings") + 1]!;
assert.equal(statSync(file).mode & 0o777, 0o600);
if (args.includes("crash") || statSync(file).size > 2 * 1024 * 1024) {
  console.error(`Error: Settings file exceeds the 2MiB limit: ${file}`);
  process.exit(1);
}
const settings = JSON.parse(readFileSync(file, "utf8"));
assert.equal(settings.fastMode, false);
const extraBody = JSON.parse(settings.env.CLAUDE_CODE_EXTRA_BODY);
assert.equal("cache_control" in extraBody, false);
assert.equal("max_tokens" in extraBody, false);
const { messages, tools } = extraBody;
// Only the newest block carries a cache breakpoint. Claude Code adds its own, and the API allows four.
const newest = messages.at(-1).content.at(-1);
assert.deepEqual(newest.cache_control, { type: "ephemeral" });
delete newest.cache_control;
assert.equal(JSON.stringify(extraBody).includes("cache_control"), false);
if (args.includes("describe")) {
  // Answers with what the request holds, so that tests can see which images arrived.
  const blocks = messages.flatMap((message: { content: Array<Record<string, any>> }) => message.content);
  const images = blocks.filter((block: { type: string }) => block.type === "image").map(({ source }: any) => ({ type: source.media_type, data: source.data }));
  const documents = blocks.filter((block: { type: string }) => block.type === "document").map(({ title, source }: any) => ({ title, type: source.media_type, data: source.data }));
  if (args.includes("damaged-pdf") && documents.length) {
    const text = "API Error: 400 messages.0.content.1.pdf.source.base64.data: The PDF specified was not valid.";
    console.log(JSON.stringify({ type: "assistant", error: "invalid_request", message: { model: "<synthetic>", content: [{ type: "text", text }] } }));
    process.exit(0);
  }
  if (args.includes("damaged") && images.length) {
    const text = "API Error: an image in the conversation could not be processed and was removed. Re-read the file with a different approach if you still need it.";
    console.log(JSON.stringify({ type: "assistant", error: "invalid_request", message: { model: "<synthetic>", content: [{ type: "text", text }] } }));
    process.exit(0);
  }
  const omitted = blocks.filter((block: { text?: string }) => block.text?.includes("attachment was omitted")).length;
  for (const event of [
    { type: "message_start", message: { model: "claude-fixture" } },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: JSON.stringify({ images, documents, omitted }) } },
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: "end_turn" } },
    { type: "message_stop" },
  ]) console.log(JSON.stringify({ type: "stream_event", event }));
  process.exit(0);
}
if (args.includes("slow-stream") || args.includes("stall")) {
  // "slow-stream" writes a little at a time for longer than the test's idle timeout. "stall" goes silent after its first words.
  const send = (event: Record<string, unknown>) => console.log(JSON.stringify({ type: "stream_event", event }));
  send({ type: "message_start", message: { model: "claude-fixture" } });
  send({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
  for (let part = 0; part < 8; part++) {
    send({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "word " } });
    await Bun.sleep(args.includes("stall") ? 60_000 : 300);
  }
  send({ type: "content_block_stop", index: 0 });
  send({ type: "message_delta", delta: { stop_reason: "end_turn" } });
  send({ type: "message_stop" });
  process.exit(0);
}
assert(tools.some((tool: { name: string }) => tool.name === "read_file"));
if (args.includes("api-error")) {
  // Claude Code reports an API rejection as a synthetic assistant message with an error code.
  const text = "API Error: 400 messages: text content blocks must be non-empty";
  console.log(JSON.stringify({ type: "assistant", error: "invalid_request", message: { model: "<synthetic>", content: [{ type: "text", text }] } }));
  console.log(JSON.stringify({ type: "result", is_error: true, result: text }));
  process.exit(0);
}

const event = (event: Record<string, unknown>) => console.log(JSON.stringify({ type: "stream_event", event }));
const block = (content_block: Record<string, unknown>, index = 0) => {
  event({ type: "content_block_start", index, content_block });
  event({ type: "content_block_stop", index });
};

// Skishes passes a full model ID, never one of Claude Code's aliases.
assert.match(args[args.indexOf("--model") + 1]!, /^claude-[a-z]+-\d/);
// Report the requested level in the model name, so that tests can see what Skishes passed.
const effort = args.includes("--effort") ? args[args.indexOf("--effort") + 1] : undefined;
if (effort !== undefined) assert(["low", "medium", "high", "xhigh", "max"].includes(effort));
event({ type: "message_start", message: { model: effort ? `claude-fixture-${effort}` : "claude-fixture" } });
const last = messages.at(-1).content[0];
if (last.type === "tool_result") {
  assert.equal(last.tool_use_id, "toolu_read");
  assert.equal(last.content, "1|fixture result");
  assert.deepEqual(messages.at(-2).content, [
    { type: "thinking", thinking: "Check the file.", signature: "fixture-signature" },
    { type: "tool_use", id: "toolu_read", name: "read_file", input: { path: "sample.txt" } },
  ]);
  block({ type: "text", text: last.content.slice(2) });
  event({ type: "message_delta", delta: { stop_reason: "end_turn" } });
} else {
  assert.equal(last.text, "What is in sample.txt?");
  event({ type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "", signature: "" } });
  event({ type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "Check the file." } });
  event({ type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "fixture-signature" } });
  event({ type: "content_block_stop", index: 0 });
  block({ type: "tool_use", id: "toolu_read", name: "read_file", input: { path: "sample.txt" } }, 1);
  event({ type: "message_delta", delta: { stop_reason: "tool_use" } });
}
event({ type: "message_stop" });
