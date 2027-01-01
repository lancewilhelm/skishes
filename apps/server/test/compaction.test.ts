import { describe, expect, test } from "bun:test";
import {
  estimateItemsTokens,
  isOverflowErrorMessage,
  splitHistoryForCompaction,
  summaryInput,
  summaryParts,
  MAX_SUMMARY_PARTS,
  summaryPartsFromLoopItems,
} from "../src/compaction.ts";

describe("compaction helpers", () => {
  test("splitHistoryForCompaction keeps tool-call pairs and reasoning attached to their steps", () => {
    const pad = "x".repeat(4_000);
    const items = [
      { type: "message", role: "user", content: [{ type: "input_text", text: `Turn 1 ${pad}` }] },
      { type: "reasoning", id: "r1", encrypted_content: "enc1", summary: [] },
      { type: "function_call", call_id: "c1", name: "read_file", arguments: '{"path":"a.txt"}' },
      { type: "function_call", call_id: "c2", name: "read_file", arguments: '{"path":"b.txt"}' },
      { type: "function_call_output", call_id: "c1", output: `out1 ${pad}` },
      { type: "function_call_output", call_id: "c2", output: `out2 ${pad}` },
      { type: "message", role: "assistant", content: [{ type: "output_text", text: `Answer 1 ${pad}` }] },
      { type: "message", role: "user", content: [{ type: "input_text", text: "Turn 2 short" }] },
      { type: "reasoning", id: "r2", encrypted_content: "enc2", summary: [] },
      { type: "function_call", call_id: "c3", name: "read_file", arguments: '{"path":"c.txt"}' },
      { type: "function_call_output", call_id: "c3", output: "short output" },
    ];

    const split = splitHistoryForCompaction(items, { keepTailTokens: 200 });
    expect(split).not.toBeNull();
    expect(split!.head.length).toBeGreaterThan(0);
    expect(split!.tail.length).toBeGreaterThan(0);
    expect(split!.tail[0]).toMatchObject({ type: "message", role: "user" });

    const tailCallIds = new Set(
      split!.tail.filter((item) => item.type === "function_call").map((item) => (item as { call_id: string }).call_id),
    );
    const tailOutputIds = new Set(
      split!.tail
        .filter((item) => item.type === "function_call_output")
        .map((item) => (item as { call_id: string }).call_id),
    );
    expect(tailOutputIds).toEqual(tailCallIds);

    const full = splitHistoryForCompaction(items, { keepTailTokens: 0 });
    expect(full).toEqual({ prefix: [], head: items, tail: [] });

    const activeUser = items[7]!;
    const pinnedMultiTurn = splitHistoryForCompaction(items, { keepTailTokens: 0, preserveItem: activeUser });
    expect(pinnedMultiTurn).not.toBeNull();
    expect(pinnedMultiTurn!.head).not.toContain(activeUser);
    expect(pinnedMultiTurn!.tail[0]).toBe(activeUser);

    const singleTurnLoop = [items[0]!, items[2]!, items[4]!, items[9]!, items[10]!];
    const pinnedSingleTurn = splitHistoryForCompaction(singleTurnLoop, { keepTailTokens: 0, preserveItem: singleTurnLoop[0]! });
    expect(pinnedSingleTurn).toEqual({
      prefix: [singleTurnLoop[0]!],
      head: singleTurnLoop.slice(1),
      tail: [],
    });

    const withCheckpoint = [
      { type: "compaction", id: "cmp_1", encrypted_content: "x".repeat(8_000) },
      items[0]!,
      items[6]!,
      items[7]!,
    ];
    const splitAfterCheckpoint = splitHistoryForCompaction(withCheckpoint, { keepTailTokens: 0, preserveItem: items[7]! });
    expect(splitAfterCheckpoint).not.toBeNull();
    expect(splitAfterCheckpoint!.prefix).toEqual([withCheckpoint[0]!]);
    expect(splitAfterCheckpoint!.head).toEqual([items[0]!, items[6]!]);
    expect(splitAfterCheckpoint!.tail).toEqual([items[7]!]);
    expect(splitHistoryForCompaction([withCheckpoint[0]!, items[7]!], { preserveItem: items[7]! })).toBeNull();

    expect(splitHistoryForCompaction([items[0]!], { preserveItem: items[0]! })).toBeNull();
  });

  test("summaryPartsFromLoopItems condenses tool calls, truncates outputs, replaces images, and sizes parts to contextWindow", () => {
    const items = [
      {
        type: "message",
        role: "user",
        content: [
          { type: "input_text", text: "Check the huge log." },
          { type: "skishes_image", attachmentId: "att-1" },
        ],
      },
      { type: "reasoning", id: "r1", encrypted_content: "opaque-secret-blob", summary: [] },
      { type: "function_call", call_id: "c1", name: "terminal", arguments: `{"command":"${"a".repeat(2_000)}"}` },
      { type: "function_call_output", call_id: "c1", output: `First line\n${"line\n".repeat(1_000)}Error: the disk is full` },
      { type: "message", role: "assistant", content: [{ type: "output_text", text: "Found the root cause." }] },
    ];

    const parts = summaryPartsFromLoopItems(items, { contextWindow: 16_000 });
    expect(parts).not.toBeNull();
    for (const part of parts!) expect(part.join("\n").length).toBeLessThan(35_000);
    const prompt = parts!.flat().join("\n");
    expect(prompt!).toContain("Check the huge log.");
    expect(prompt!).toContain("[attached image]");
    expect(prompt!).toContain('<tool-call name="terminal">');
    expect(prompt!).toContain("<tool-result>");
    expect(prompt!).toContain("… [truncated]");
    expect(prompt!).toContain("<tool-result>First line\n");
    expect(prompt!).toContain("Error: the disk is full</tool-result>");
    expect(prompt!).toContain("Found the root cause.");
    expect(prompt!).not.toContain("opaque-secret-blob");

    expect(summaryPartsFromLoopItems([{ type: "compaction", encrypted_content: "secret" }])).toBeNull();
    expect(
      summaryPartsFromLoopItems([
        { type: "compaction", encrypted_content: "secret" },
        { type: "message", role: "user", content: [{ type: "input_text", text: "Visible" }] },
      ]),
    ).toBeNull();
  });

  test("summaryPartsFromLoopItems keeps the start and the end of a long tool output", () => {
    const resultOf = (output: string) => summaryPartsFromLoopItems([{ type: "function_call_output", call_id: "c1", output }])!.flat().join("\n");
    const whole = "w".repeat(4_000);
    expect(resultOf(whole)).toBe(`<tool-result>${whole}</tool-result>`);

    const head = "h".repeat(2_400);
    const tail = "t".repeat(1_600);
    expect(resultOf(`${head}${"m".repeat(5_000)}${tail}`)).toBe(
      `<tool-result>${head}\n[... 5000 chars omitted ...]\n${tail}</tool-result>`,
    );
    // Cuts inside an emoji leave no half of it behind.
    expect(resultOf(`x${"😀".repeat(4_000)}y`).isWellFormed()).toBe(true);

    const args = "a".repeat(1_600);
    const call = (text: string) => summaryPartsFromLoopItems([{ type: "function_call", call_id: "c1", name: "terminal", arguments: text }])!.flat().join("\n");
    expect(call(args)).toBe(`<tool-call name="terminal">${args}</tool-call>`);
    expect(call(`${args}b`)).toBe(`<tool-call name="terminal">${args}… [truncated]</tool-call>`);
  });

  test("summaryInput includes condensed non-reasoning tool steps alongside message text", () => {
    const text = summaryInput("Earlier note.", summaryParts([
      { role: "user", text: "Run tests.", createdAt: 1_700_000_000_000 },
      {
        role: "assistant",
        text: "All green.",
        createdAt: 1_700_000_001_000,
        activities: [
          { id: "a1", kind: "reasoning", title: "Thought it through", detail: "internal", status: "done", startedAt: 1 },
          { id: "a2", kind: "command", title: "Ran bun test", detail: "42 passed ".repeat(60), status: "done", startedAt: 2 },
        ],
      },
    ])[0]!);
    expect(text).toContain("<earlier-summary>");
    expect(text).toContain("<tool-step>Ran bun test:");
    expect(text).toContain("… [truncated]");
    expect(text).not.toContain("Thought it through");
    expect(text).toContain("All green.");
  });

  test("summaryParts splits a long stretch oldest first and keeps every message up to the part limit", () => {
    const messages = Array.from({ length: 10 }, (_, i) => ({ role: "user" as const, text: `Message ${i} ${"x".repeat(80)}`, createdAt: 1_700_000_000_000 + i }));
    const parts = summaryParts(messages, 300);
    expect(parts.length).toBeGreaterThan(1);
    const flat = parts.flat().join("\n");
    for (let i = 0; i < 10; i++) expect(flat).toContain(`Message ${i} `);
    expect(parts[0]![0]).toContain("Message 0 ");
    expect(parts.at(-1)!.at(-1)).toContain("Message 9 ");
    for (const part of parts) expect(part.join("\n").length).toBeLessThanOrEqual(300 + part.length);

    // Past the part limit, the oldest messages are left out.
    const many = Array.from({ length: MAX_SUMMARY_PARTS + 3 }, (_, i) => ({ role: "user" as const, text: `Old ${i} ${"y".repeat(200)}`, createdAt: i }));
    const kept = summaryParts(many, 260);
    expect(kept).toHaveLength(MAX_SUMMARY_PARTS);
    expect(kept.flat().join("\n")).not.toContain("Old 0 ");
    expect(kept.at(-1)!.at(-1)).toContain(`Old ${MAX_SUMMARY_PARTS + 2} `);

    // A single message longer than a part is cut to fit.
    const [huge] = summaryParts([{ role: "user", text: "z".repeat(1_000), createdAt: 0 }], 300);
    expect(huge).toHaveLength(1);
    expect(huge![0]!.length).toBeLessThanOrEqual(300);
    expect(summaryParts([])).toEqual([[]]);
  });

  test("estimateItemsTokens accounts for text, tools, and images", () => {
    const small = estimateItemsTokens([
      { type: "message", role: "user", content: [{ type: "input_text", text: "Hello" }] },
    ]);
    const withImage = estimateItemsTokens([
      {
        type: "message",
        role: "user",
        content: [
          { type: "input_text", text: "Hello" },
          { type: "skishes_image", attachmentId: "att-1" },
        ],
      },
    ]);
    expect(small).toBeGreaterThan(0);
    expect(withImage - small).toBe(1_000);
  });

  test("isOverflowErrorMessage matches context window errors and ignores max_tokens or field-length errors", () => {
    expect(isOverflowErrorMessage("Request exceeds the context window.")).toBe(true);
    expect(isOverflowErrorMessage("prompt is too long: 210000 tokens > 200000 maximum")).toBe(true);
    // llama.cpp, then LM Studio.
    expect(isOverflowErrorMessage("request (5000 tokens) exceeds the available context size (4096 tokens), try increasing it")).toBe(true);
    expect(isOverflowErrorMessage("input (5000 tokens) is larger than the max context size (4096 tokens). skipping")).toBe(true);
    expect(isOverflowErrorMessage("The number of tokens to keep from the initial prompt is greater than the context length. Try to load the model with a larger context length, or provide a shorter input")).toBe(true);
    expect(isOverflowErrorMessage("Input is too long for messages[0].name")).toBe(false);
    expect(isOverflowErrorMessage("max_tokens: 100000 > 64000 maximum")).toBe(false);
  });
});
