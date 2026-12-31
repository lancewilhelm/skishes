import { describe, expect, test } from "bun:test";
import type { Message, ThreadSummary } from "@skishes/protocol";
import { firstNewMessage, newLineLabel, withLatestRead } from "../src/unread.ts";

const message = (id: string, createdAt: number, extra: Partial<Message> = {}): Message => ({
  id, threadId: "t", role: "assistant", text: "Hi", activities: [], attachments: [], status: "complete", createdAt, ...extra,
});

describe("the line above new messages", () => {
  test("goes above the first answer or report that arrived after the person left off", () => {
    const messages = [
      message("old", 10),
      // It started before the person left, and ended after.
      message("ended later", 20, { completedAt: 60 }),
      message("report", 70, { role: "card", card: { kind: "report", threadId: "r", taskId: "k", outcome: "reported" } }),
    ];
    const line = { threadId: "t", readAt: 50, count: 2 };
    expect(firstNewMessage(messages, line)).toBe("ended later");
    expect(firstNewMessage(messages, { ...line, readAt: 65 })).toBe("report");
    expect(firstNewMessage(messages, { ...line, readAt: 80 })).toBeNull();
    expect(firstNewMessage(messages, { ...line, readAt: undefined })).toBe("old");
    expect(firstNewMessage(messages, null)).toBeNull();
  });

  test("skips the person's messages, summaries, and answers that show nothing", () => {
    const messages = [
      message("mine", 10, { role: "user" }),
      message("summary", 20, { role: "card", card: { kind: "summary" } }),
      message("only a reaction", 30, { text: "" }),
      message("stopped", 40, { status: "interrupted" }),
      message("failed", 50, { text: "", status: "failed" }),
    ];
    expect(firstNewMessage(messages, { threadId: "t", readAt: 0, count: 1 })).toBe("failed");
  });

  test("says how many are new and since when", () => {
    const now = new Date(2026, 11, 30, 12, 0).getTime();
    const at = (day: number) => new Date(2026, 11, day, 8, 2).getTime();
    const label = (readAt: number | undefined) => newLineLabel({ threadId: "t", readAt, count: 2 }, { now, locale: "en-US" }).replace(/\u202f/g, " ");
    expect(label(at(30))).toBe("2 new since 8:02 AM");
    expect(label(at(29))).toBe("2 new since yesterday at 8:02 AM");
    expect(label(undefined)).toBe("2 new");
  });
});
test("a response from before the read does not bring the messages back as new", () => {
  const thread = (extra: Partial<ThreadSummary>) => ({ id: "t", title: "Feed", ...extra }) as ThreadSummary;
  const read = thread({ readAt: 50 });
  expect(withLatestRead(read, thread({ readAt: 20, unread: 9, title: "Renamed" }))).toMatchObject({ readAt: 50, unread: undefined, title: "Renamed" });
  expect(withLatestRead(read, thread({ readAt: 50, unread: 1 })).unread).toBe(1);
  expect(withLatestRead(undefined, thread({ unread: 3 })).unread).toBe(3);
});