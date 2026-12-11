import { describe, expect, test } from "bun:test";
import type { Message } from "@skishes/protocol";
import { mergeNewest } from "../src/transcript.ts";

function message(n: number, text = `Message ${n}`): Message {
  return { id: `m${n}`, threadId: "t", role: "user", text, activities: [], attachments: [], status: "complete", createdAt: n };
}

const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => message(from + i));
const ids = (messages: Message[]) => messages.map((m) => m.id);

describe("mergeNewest", () => {
  test("the first load takes the host's page", () => {
    const page = { messages: range(51, 100), hasEarlier: true };
    expect(mergeNewest(undefined, page)).toEqual(page);
  });

  test("a refetch keeps the older pages that the reader loaded, and takes the host's newest messages", () => {
    const loaded = { messages: range(1, 100), hasEarlier: false };
    const page = { messages: [...range(53, 99), message(100, "edited"), message(101), message(102)], hasEarlier: true };
    const merged = mergeNewest(loaded, page);
    expect(ids(merged.messages)).toEqual(ids(range(1, 102)));
    expect(merged.messages[99]!.text).toBe("edited");
    expect(merged.hasEarlier).toBe(false);
  });

  test("a page that does not reach the loaded messages replaces them", () => {
    const loaded = { messages: range(1, 100), hasEarlier: false };
    const page = { messages: range(151, 200), hasEarlier: true };
    expect(mergeNewest(loaded, page)).toEqual(page);
  });

  test("an empty page, such as a cleared feed, empties the conversation", () => {
    const loaded = { messages: range(1, 100), hasEarlier: true };
    expect(mergeNewest(loaded, { messages: [], hasEarlier: false })).toEqual({ messages: [], hasEarlier: false });
  });
});
