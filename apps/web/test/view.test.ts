import { describe, expect, test } from "bun:test";
import { conversationId, pageFromLink, pathForView, type View, viewFromPath } from "../src/view.ts";

describe("views", () => {
  test("each agent page has a path that reads back as the same view", () => {
    const views: View[] = [
      { agentId: "skishes", page: { kind: "feed" } },
      { agentId: "my agent", page: { kind: "threads" } },
      { agentId: "skishes", page: { kind: "new-thread" } },
      { agentId: "skishes", page: { kind: "apps" } },
      { agentId: "skishes", page: { kind: "app", slug: "budget" } },
      { agentId: "skishes", page: { kind: "settings", section: null } },
      { agentId: "skishes", page: { kind: "settings", section: "memory" } },
      { agentId: "skishes", page: { kind: "settings", section: "tasks" } },
      { agentId: "skishes", page: { kind: "settings", section: "artifacts" } },
      { agentId: "skishes", page: { kind: "settings", section: "tasks", task: "new" } },
      { agentId: "skishes", page: { kind: "settings", section: "tasks", task: "task 1" } },
    ];
    for (const view of views) expect(viewFromPath(pathForView(view), "default")).toEqual(view);
  });

  test("a thread path opens the thread and keeps the fallback agent until the thread loads", () => {
    const path = pathForView({ agentId: "travel", page: { kind: "thread", threadId: "t/1" } });
    expect(path).toBe("/t/t%2F1");
    expect(viewFromPath(path, "skishes")).toEqual({ agentId: "skishes", page: { kind: "thread", threadId: "t/1" } });
  });

  test("Pages has its own paths and existing Apps links still work", () => {
    const pages = { agentId: "skishes", page: { kind: "apps" } } as const;
    const budget = { agentId: "skishes", page: { kind: "app", slug: "budget" } } as const;
    expect(pathForView(pages)).toBe("/a/skishes/pages");
    expect(pathForView(budget)).toBe("/a/skishes/pages/budget");
    expect(viewFromPath("/a/skishes/apps", "")).toEqual(pages);
    expect(viewFromPath("/a/skishes/apps/budget", "")).toEqual(budget);
  });

  test("reply previews recognize only local saved page links", () => {
    for (const path of ["/a/skishes/pages/budget", "/a/skishes/apps/budget"]) {
      expect(pageFromLink(path)).toEqual({ agentId: "skishes", slug: "budget" });
    }
    for (const path of [
      "/a/skishes/pages", "/a/skishes/pages/%zz", "/a/skishes/pages/budget?tab=source",
      "https://another-host.example/a/skishes/pages/budget", "//another-host.example/a/skishes/pages/budget",
    ]) expect(pageFromLink(path)).toBeNull();
  });

  test("a Skish's settings page and its sections have their own paths", () => {
    expect(pathForView({ agentId: "my agent", page: { kind: "settings", section: null } })).toBe("/a/my%20agent/settings");
    expect(pathForView({ agentId: "rio", page: { kind: "settings", section: "tasks" } })).toBe("/a/rio/settings/tasks");
    expect(viewFromPath("/a/rio/settings/unknown", "")).toEqual({ agentId: "rio", page: { kind: "settings", section: null } });
    // Only Scheduled tasks has a page under it: the form for one task.
    expect(pathForView({ agentId: "rio", page: { kind: "settings", section: "tasks", task: "new" } })).toBe("/a/rio/settings/tasks/new");
    expect(viewFromPath("/a/rio/settings/memory/x", "")).toEqual({ agentId: "rio", page: { kind: "settings", section: "memory" } });
  });

  test("the You page keeps the fallback agent for the sidebar", () => {
    expect(pathForView({ agentId: "rio", page: { kind: "you" } })).toBe("/you");
    expect(viewFromPath("/you", "skishes")).toEqual({ agentId: "skishes", page: { kind: "you" } });
  });

  test("a view with no agent yet is the root path", () => {
    expect(pathForView({ agentId: "", page: { kind: "feed" } })).toBe("/");
    expect(viewFromPath("/", "")).toEqual({ agentId: "", page: { kind: "feed" } });
  });

  test("any other path opens the fallback agent's feed", () => {
    expect(viewFromPath("/", "skishes")).toEqual({ agentId: "skishes", page: { kind: "feed" } });
    expect(viewFromPath("/somewhere/else", "skishes")).toEqual({ agentId: "skishes", page: { kind: "feed" } });
  });

  test("the composer sends to the open thread or the loaded feed, and starts a thread elsewhere", () => {
    const feeds = { skishes: "feed-1" };
    expect(conversationId({ agentId: "skishes", page: { kind: "feed" } }, feeds)).toBe("feed-1");
    expect(conversationId({ agentId: "travel", page: { kind: "feed" } }, feeds)).toBeNull();
    expect(conversationId({ agentId: "skishes", page: { kind: "thread", threadId: "t1" } }, feeds)).toBe("t1");
    expect(conversationId({ agentId: "skishes", page: { kind: "threads" } }, feeds)).toBeNull();
    expect(conversationId({ agentId: "skishes", page: { kind: "new-thread" } }, feeds)).toBeNull();
    expect(conversationId({ agentId: "skishes", page: { kind: "apps" } }, feeds)).toBeNull();
    expect(conversationId({ agentId: "skishes", page: { kind: "app", slug: "budget" } }, feeds)).toBeNull();
  });
});
