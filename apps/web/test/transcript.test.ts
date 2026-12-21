import { describe, expect, test } from "bun:test";
import type { Message } from "@skishes/protocol";
import { grownStretch, mergeNewest, newestStretch, stretchAround, stretchBounds, withoutThreadNotices } from "../src/transcript.ts";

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

describe("the drawn stretch of a conversation", () => {
  const long = range(1, 1000);
  const whole = { from: null, to: null };
  const shown = (stretch: Parameters<typeof stretchBounds>[1], messages = long) => {
    const [start, end] = stretchBounds(messages, stretch);
    return [messages[start]!.id, messages[end - 1]!.id];
  };

  test("a short conversation is drawn whole, and a long one opens at its newest messages", () => {
    expect(newestStretch(range(1, 150))).toEqual(whole);
    expect(newestStretch([])).toEqual(whole);
    expect(shown(newestStretch(long))).toEqual(["m951", "m1000"]);
    // An open end takes in new messages.
    expect(shown(newestStretch(long), range(1, 1003))).toEqual(["m951", "m1003"]);
  });

  test("an old message opens with the ones around it, and a near one keeps what is drawn", () => {
    expect(shown(stretchAround(long, whole, 99))).toEqual(["m75", "m149"]);
    expect(shown(stretchAround(long, whole, 0))).toEqual(["m1", "m50"]);
    expect(shown(stretchAround(long, whole, 990))).toEqual(["m966", "m1000"]);
    const newest = newestStretch(long);
    expect(stretchAround(long, newest, 970)).toBe(newest);
    expect(shown(stretchAround(long, newest, 400))).toEqual(["m376", "m450"]);
    expect(stretchAround(range(1, 100), whole, 5)).toEqual(whole);
  });

  test("it grows one step at a time to both ends, and older messages from the host join an open start", () => {
    let stretch = stretchAround(long, whole, 99);
    stretch = grownStretch(long, stretch, "after");
    expect(shown(stretch)).toEqual(["m75", "m199"]);
    stretch = grownStretch(long, grownStretch(long, stretch, "before"), "before");
    expect(stretch.from).toBeNull();
    expect(shown(stretch)).toEqual(["m1", "m199"]);
    expect(shown(stretch, [message(0), ...long])).toEqual(["m0", "m199"]);
    while (stretch.to !== null) stretch = grownStretch(long, stretch, "after");
    expect(shown(stretch)).toEqual(["m1", "m1000"]);
  });

  test("a message that is gone, such as in a cleared feed, opens its end", () => {
    expect(stretchBounds(range(500, 520), { from: "m75", to: "m149" })).toEqual([0, 21]);
    expect(stretchBounds([], { from: "m75", to: "m149" })).toEqual([0, 0]);
  });
});
