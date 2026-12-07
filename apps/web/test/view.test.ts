import { describe, expect, test } from "bun:test";
import { conversationId, pathForView, type View, viewFromPath } from "../src/view.ts";

describe("views", () => {
  test("each agent page has a path that reads back as the same view", () => {
    const views: View[] = [
      { agentId: "staf", page: { kind: "feed" } },
      { agentId: "my agent", page: { kind: "threads" } },
      { agentId: "staf", page: { kind: "new-thread" } },
      { agentId: "staf", page: { kind: "apps" } },
      { agentId: "staf", page: { kind: "app", slug: "budget" } },
    ];
    for (const view of views) expect(viewFromPath(pathForView(view), "default")).toEqual(view);
  });

  test("a thread path opens the thread and keeps the fallback agent until the thread loads", () => {
    const path = pathForView({ agentId: "travel", page: { kind: "thread", threadId: "t/1" } });
    expect(path).toBe("/t/t%2F1");
    expect(viewFromPath(path, "staf")).toEqual({ agentId: "staf", page: { kind: "thread", threadId: "t/1" } });
  });

  test("the Apps tab and each app have their own paths under the agent", () => {
    expect(pathForView({ agentId: "staf", page: { kind: "apps" } })).toBe("/a/staf/apps");
    expect(pathForView({ agentId: "staf", page: { kind: "app", slug: "budget" } })).toBe("/a/staf/apps/budget");
  });

  test("a view with no agent yet is the root path", () => {
    expect(pathForView({ agentId: "", page: { kind: "feed" } })).toBe("/");
    expect(viewFromPath("/", "")).toEqual({ agentId: "", page: { kind: "feed" } });
  });

  test("any other path opens the fallback agent's feed", () => {
    expect(viewFromPath("/", "staf")).toEqual({ agentId: "staf", page: { kind: "feed" } });
    expect(viewFromPath("/somewhere/else", "staf")).toEqual({ agentId: "staf", page: { kind: "feed" } });
  });

  test("the composer sends to the open thread or the loaded feed, and starts a thread elsewhere", () => {
    const feeds = { staf: "feed-1" };
    expect(conversationId({ agentId: "staf", page: { kind: "feed" } }, feeds)).toBe("feed-1");
    expect(conversationId({ agentId: "travel", page: { kind: "feed" } }, feeds)).toBeNull();
    expect(conversationId({ agentId: "staf", page: { kind: "thread", threadId: "t1" } }, feeds)).toBe("t1");
    expect(conversationId({ agentId: "staf", page: { kind: "threads" } }, feeds)).toBeNull();
    expect(conversationId({ agentId: "staf", page: { kind: "new-thread" } }, feeds)).toBeNull();
    expect(conversationId({ agentId: "staf", page: { kind: "apps" } }, feeds)).toBeNull();
    expect(conversationId({ agentId: "staf", page: { kind: "app", slug: "budget" } }, feeds)).toBeNull();
  });
});
