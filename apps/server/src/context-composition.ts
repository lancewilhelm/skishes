import type { ContextComposition, ContextPart, ContextPartKind, LastModelRequestStats } from "@skishes/protocol";
import { LOAD_TOOLS } from "./harness/chatgpt/tool-router.ts";

/** Starts the summary that Skishes' own loop writes when a request overflows the model's context. */
export const OVERFLOW_SUMMARY_PREFIX = "[Skishes: earlier turns in this conversation were compacted";

/** The order in which clients receive the parts. */
const KINDS: readonly ContextPartKind[] = [
  "instructions", "memory", "skills", "tools", "loadedTools", "summary", "messages", "toolResults", "message",
];
/** About four bytes of English text or JSON make one token. */
const BYTES_PER_TOKEN = 4;
/** A rough count for each image, whose data Skishes leaves out of the byte counts. */
const IMAGE_TOKENS = 1_000;
/**
 * The start of a message that carries earlier conversation into a new session: a note from
 * Skishes, then a summary, the recent messages, or both. `handoffInput` and `sharedInput` in
 * chat.ts write it.
 */
const EARLIER_CONVERSATION =
  /^\[Skishes: [^\n]*\]\n\n(?=<(?:summary|conversation)>\n)(<summary>\n[\s\S]*?\n<\/summary>\n\n)?(?:<conversation>\n[\s\S]*?\n<\/conversation>\n\n)?/;

/** UTF-8 bytes of the memory block and the skills list inside a turn's instructions. */
export interface InstructionParts {
  memory: number;
  skills: number;
}

export interface MeasuredRequest {
  instructions: string;
  instructionParts?: InstructionParts;
  /** The tool definitions that the request sends, or none when the model has tools turned off. */
  tools: readonly unknown[];
  /** Every conversation item in the request, including the new message. */
  items: readonly unknown[];
  /** The item that holds this turn's message. */
  submittedInput: unknown;
  /** The input tokens that the provider reported for this request. */
  inputTokens?: number;
}

/** Measures what fills one model request, and the size of each section of its body. */
export function measureRequest(request: MeasuredRequest): Pick<LastModelRequestStats, "bodyBytes" | "composition"> {
  const sizes = new Map<ContextPartKind, { bytes: number; images: number }>();
  const add = (kind: ContextPartKind, bytes: number, images = 0) => {
    const size = sizes.get(kind) ?? { bytes: 0, images: 0 };
    sizes.set(kind, { bytes: size.bytes + bytes, images: size.images + images });
  };

  const { memory, skills } = request.instructionParts ?? { memory: 0, skills: 0 };
  add("instructions", Buffer.byteLength(request.instructions) - memory - skills);
  add("memory", memory);
  add("skills", skills);

  const toolBytes = request.tools.map(jsonBytes);
  add("tools", total(toolBytes));

  const loadCalls = new Set<unknown>();
  const conversation: number[] = [];
  let turnInput = 0;
  for (const raw of request.items) {
    const item = raw as { type?: unknown; name?: unknown; call_id?: unknown; content?: unknown };
    const bytes = jsonBytes(item);
    const isNew = item === request.submittedInput;
    if (isNew) turnInput = bytes;
    else conversation.push(bytes);

    if (item.type === "function_call" || item.type === "function_call_output") {
      // A provider can use a call ID again, so each call decides what its ID stands for.
      if (item.type === "function_call") {
        if (item.name === LOAD_TOOLS) loadCalls.add(item.call_id);
        else loadCalls.delete(item.call_id);
      }
      add(loadCalls.has(item.call_id) ? "loadedTools" : "toolResults", bytes);
      continue;
    }
    const content = Array.isArray(item.content) ? (item.content as Array<{ type?: unknown; text?: unknown }>) : [];
    const text = typeof content[0]?.text === "string" ? content[0].text : "";
    if (item.type === "compaction" || text.startsWith(OVERFLOW_SUMMARY_PREFIX)) {
      add("summary", bytes);
      continue;
    }
    const [earlier = "", summary = ""] = EARLIER_CONVERSATION.exec(text) ?? [];
    const summaryBytes = textBytes(summary);
    const earlierBytes = textBytes(earlier) - summaryBytes;
    add("summary", summaryBytes);
    add("messages", earlierBytes);
    add(isNew ? "message" : "messages", bytes - summaryBytes - earlierBytes, content.filter(isImage).length);
  }

  return {
    bodyBytes: {
      instructions: jsonBytes(request.instructions),
      turnInput,
      conversation: arrayBytes(conversation),
      tools: arrayBytes(toolBytes),
    },
    composition: compose(sizes, request.inputTokens),
  };
}

function compose(sizes: ReadonlyMap<ContextPartKind, { bytes: number; images: number }>, inputTokens: number | undefined): ContextComposition {
  const estimates = KINDS.flatMap((kind) => {
    const size = sizes.get(kind);
    return size && size.bytes > 0 ? [{ kind, bytes: size.bytes, estimate: size.bytes / BYTES_PER_TOKEN + size.images * IMAGE_TOKENS }] : [];
  });
  const estimated = total(estimates.map((part) => part.estimate));
  const scaled = inputTokens !== undefined && inputTokens > 0 && estimated > 0;
  const scale = scaled ? inputTokens / estimated : 1;
  // Rounding the running total, not each part, keeps the sum equal to the reported count.
  let running = 0;
  const parts = estimates.map(({ kind, bytes, estimate }): ContextPart => {
    const before = Math.round(running * scale);
    running += estimate;
    return { kind, bytes, tokens: Math.round(running * scale) - before };
  });
  return { parts, scaled };
}

function total(values: readonly number[]): number {
  return values.reduce((sum, value) => sum + value, 0);
}

/** UTF-8 JSON size, without inline image data. */
function jsonBytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value, (key, part) =>
    key === "image_url" && typeof part === "string" && part.startsWith("data:image/") ? undefined : part,
  ));
}

/** The bytes that a piece of text takes inside a JSON string. */
function textBytes(text: string): number {
  return text ? jsonBytes(text) - 2 : 0;
}

/** The JSON size of an array whose items have these sizes: the items, commas, and brackets. */
function arrayBytes(items: readonly number[]): number {
  return items.length === 0 ? 0 : total(items) + items.length + 1;
}

function isImage(part: { type?: unknown }): boolean {
  // Sessions saved before Staf became Skishes call the reference staf_image.
  return part.type === "skishes_image" || part.type === "staf_image" || part.type === "input_image";
}
