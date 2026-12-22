import { describe, expect, test } from "bun:test";
import type { ContextPartKind } from "@skishes/protocol";
import { handoffInput } from "../src/chat.ts";
import { measureRequest, type MeasuredRequest, OVERFLOW_SUMMARY_PREFIX } from "../src/context-composition.ts";

const said = (text: string, extra: unknown[] = []) => ({ type: "message", role: "user", content: [{ type: "input_text", text }, ...extra] });
const replied = (text: string) => ({ type: "message", role: "assistant", content: [{ type: "output_text", text }] });
const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

function measure(items: unknown[], more: Partial<MeasuredRequest> = {}) {
  const { composition, bodyBytes } = measureRequest({ instructions: "x", tools: [], items, submittedInput: items.at(-1), ...more });
  const parts = composition!.parts;
  return {
    bodyBytes,
    scaled: composition!.scaled,
    parts,
    tokens: parts.reduce((sum, part) => sum + part.tokens, 0),
    size: (kind: ContextPartKind) => parts.find((part) => part.kind === kind)?.bytes ?? 0,
  };
}

describe("measureRequest", () => {
  test("takes memory and skills out of the instructions, and matches the body's sizes", () => {
    const items = [said("Before"), replied("Yes"), said("Hi")];
    const tools = [{ type: "function", name: "a" }, { type: "function", name: "b" }];
    const instructions = "x".repeat(100);
    const result = measure(items, { instructions, instructionParts: { memory: 30, skills: 20 }, tools });
    expect([result.size("instructions"), result.size("memory"), result.size("skills")]).toEqual([50, 30, 20]);
    expect(result.scaled).toBe(false);
    expect(result.bodyBytes).toEqual({ instructions: bytes(instructions), turnInput: bytes(items[2]), conversation: bytes(items.slice(0, 2)), tools: bytes(tools) });
  });

  test("scales the parts to the reported input tokens, also when there are fewer tokens than parts", () => {
    const items = [replied("Earlier ".repeat(40)), said("Look", [{ type: "skishes_image", attachmentId: "a1" }])];
    for (const inputTokens of [2, 5_003]) {
      const result = measure(items, { inputTokens });
      expect(result.scaled).toBe(true);
      expect(result.tokens).toBe(inputTokens);
      expect(Math.min(...result.parts.map((part) => part.tokens))).toBeGreaterThanOrEqual(0);
      // An image has almost no bytes here but many tokens.
      expect(result.parts.toSorted((a, b) => b.tokens - a.tokens)[0]!.kind).toBe("message");
    }
  });

  test("counts a new session's summary and recent messages apart from the new message", () => {
    const history = [{ role: "assistant", text: "Sure." }, { role: "user", text: "Plan a \"big\" trip." }] as const;
    const summary = "The person is planning a trip.\n\nThey like trains.";
    const plain = measure([said("And shoes?")]);
    for (const compacted of [undefined, { summary, length: 10_000 }, { summary: "", length: 10_000 }]) {
      const item = said(handoffInput([...history], "And shoes?", compacted));
      const result = measure([item]);
      expect(result.size("summary") > 0).toBe(Boolean(compacted?.summary));
      expect(result.size("messages")).toBeGreaterThan(bytes(history[1].text));
      // Only the line that announces the new message is left with it.
      expect(result.size("message") - plain.size("message")).toBeLessThan(50);
      expect(result.size("summary") + result.size("messages") + result.size("message")).toBe(bytes(item));
      // On the next turn, all of it is earlier conversation.
      const next = measure([item, said("Thanks")]);
      expect(next.size("summary")).toBe(result.size("summary"));
      expect(next.size("message")).toBe(bytes(said("Thanks")));
    }
  });

  test("counts the summaries of a turn that overflowed as summaries", () => {
    const overflow = said(`${OVERFLOW_SUMMARY_PREFIX} after reaching the model's context limit.]\n\nEarlier work.`);
    const checkpoint = { type: "compaction", encrypted_content: "opaque" };
    const result = measure([checkpoint, overflow, said("Go on.")]);
    expect(result.size("summary")).toBe(bytes(checkpoint) + bytes(overflow));
    expect(result.size("messages")).toBe(0);
  });
});
