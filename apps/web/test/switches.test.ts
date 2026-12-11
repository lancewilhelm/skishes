import { describe, expect, test } from "bun:test";
import type { Message } from "@skishes/protocol";
import { sameMessageIds, switchPoints } from "../src/switches.ts";

let next = 0;
function user(): Message {
  const id = `m${next++}`;
  return { id, threadId: "t", role: "user", text: "hi", activities: [], attachments: [], status: "complete", createdAt: next };
}
function answer(harness: string | undefined, model?: string | null): Message {
  const id = `m${next++}`;
  return {
    id,
    threadId: "t",
    role: "assistant",
    text: "hello",
    activities: [],
    attachments: [],
    status: "complete",
    createdAt: next,
    ...(harness ? { harness } : {}),
    ...(model !== undefined ? { model } : {}),
  };
}

/** The divider rule as stated: find each user message's next answer and the answer before it. */
function expectedDividers(messages: Message[]): Record<string, { harness: string; model: string | null; sameHarness: boolean }> {
  const out: Record<string, { harness: string; model: string | null; sameHarness: boolean }> = {};
  messages.forEach((message, index) => {
    if (message.role !== "user") return;
    const after = messages.slice(index + 1).find((m) => m.role === "assistant");
    const before = messages.slice(0, index).findLast((m) => m.role === "assistant");
    if (!after?.harness || !before?.harness) return;
    if (after.harness === before.harness && (after.model ?? null) === (before.model ?? null)) return;
    out[message.id] = { harness: after.harness, model: after.model ?? null, sameHarness: after.harness === before.harness };
  });
  return out;
}

describe("conversation dividers", () => {
  test("mark the user messages whose answer changed harness or model", () => {
    const first = user();
    const a1 = answer("codex", "gpt-a");
    const same = user();
    const a2 = answer("codex", "gpt-a");
    const modelChange = user();
    const a3 = answer("codex", "gpt-b");
    const harnessChange = user();
    const queued = user();
    const a4 = answer("claude", null);
    const noHarness = user();
    const a5 = answer(undefined);
    const afterUnknown = user();
    const a6 = answer("codex", "gpt-b");
    const unanswered = user();
    const transcript = [first, a1, same, a2, modelChange, a3, harnessChange, queued, a4, noHarness, a5, afterUnknown, a6, unanswered];

    expect(Object.fromEntries(switchPoints(transcript))).toEqual({
      [modelChange.id]: { harness: "codex", model: "gpt-b", sameHarness: true },
      [harnessChange.id]: { harness: "claude", model: null, sameHarness: false },
      [queued.id]: { harness: "claude", model: null, sameHarness: false },
    });
  });

  test("match the stated rule on a 2,000-message conversation", () => {
    const transcript: Message[] = [];
    for (let turn = 0; turn < 1000; turn++) {
      transcript.push(user());
      transcript.push(answer(turn % 50 < 25 ? "codex" : "claude", turn % 10 < 5 ? "a" : null));
    }
    const points = Object.fromEntries(switchPoints(transcript));
    expect(Object.keys(points).length).toBeGreaterThan(100);
    expect(points).toEqual(expectedDividers(transcript));
  });

  test("a streamed reply keeps the same messages, and a new message does not", () => {
    const transcript = [user(), answer("codex", "a")];
    const streamed = [transcript[0]!, { ...transcript[1]!, text: "hello and more" }];
    expect(sameMessageIds(transcript, streamed)).toBe(true);
    expect(sameMessageIds(transcript, [...transcript, user()])).toBe(false);
    expect(sameMessageIds(transcript, [transcript[0]!, answer("codex", "a")])).toBe(false);
  });
});
