import { describe, expect, test } from "bun:test";
import type { Message } from "@skishes/protocol";
import { mergeNewest, withoutThreadNotices } from "../src/transcript.ts";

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

  test("messages that arrived after the request stay behind a page that lacks them", () => {
    const loaded = { messages: range(1, 102), hasEarlier: false };
    const page = { messages: range(51, 100), hasEarlier: true };
    expect(ids(mergeNewest(loaded, page, range(1, 100)).messages)).toEqual(ids(range(1, 102)));
    // A message that was already loaded, and that the host no longer has, still goes.
    expect(ids(mergeNewest(loaded, page, range(1, 102)).messages)).toEqual(ids(range(1, 100)));
    // The first load of a conversation had nothing before it.
    expect(ids(mergeNewest({ messages: range(101, 101), hasEarlier: false }, page, []).messages)).toEqual(ids(range(51, 101)));
  });

  test("an empty page, such as a cleared feed, empties the conversation", () => {
    const loaded = { messages: range(1, 100), hasEarlier: true };
    expect(mergeNewest(loaded, { messages: [], hasEarlier: false })).toEqual({ messages: [], hasEarlier: false });
  });
});

describe("withoutThreadNotices", () => {
  test("drops the feed notices that link to a deleted thread and keeps everything else", () => {
    const notice = (id: string, threadId: string) =>
      ({
        id,
        role: "card",
        text: "",
        createdAt: 1,
        card: { kind: "agent-message", threadId, callerAgentId: "walter", callerAgentName: "Walter", prompt: "Hi", status: "done", startedAt: 1 },
      }) as unknown as Message;
    const bot = { id: "bot", role: "card", text: "", createdAt: 2, card: { kind: "thread-started", threadId: "gone", platform: "discord" } } as unknown as Message;
    const said = { id: "said", role: "user", text: "Hello", createdAt: 3 } as unknown as Message;
    const other = [said];
    const result = withoutThreadNotices({ feed: [notice("a", "gone"), notice("b", "kept"), bot, said], other }, "gone");
    expect(result.feed!.map((message) => message.id)).toEqual(["b", "said"]);
    expect(result.other).toBe(other);
  });
});
