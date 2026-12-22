import { describe, expect, test } from "bun:test";
import { SETTINGS_PATHS } from "@skishes/protocol";
import { placeFromPath, splitLinks, mayShowSiteIcons } from "../src/links.ts";

describe("places in Skishes", () => {
  test("a path names an agent's page, a thread, the You page, or a Settings section", () => {
    expect(placeFromPath("/a/theo")).toEqual({ kind: "view", view: { agentId: "theo", page: { kind: "feed" } } });
    expect(placeFromPath("/a/theo/settings/memory")).toEqual({ kind: "view", view: { agentId: "theo", page: { kind: "settings", section: "memory" } } });
    expect(placeFromPath("/t/abc")).toMatchObject({ view: { page: { kind: "thread", threadId: "abc" } } });
    expect(placeFromPath("/you")).toMatchObject({ view: { page: { kind: "you" } } });
    expect(placeFromPath("/settings")).toEqual({ kind: "settings", section: null });
    expect(placeFromPath("/settings/system-prompt")).toEqual({ kind: "settings", section: "systemPrompt" });
    expect(SETTINGS_PATHS.every((path) => placeFromPath(path)?.kind === "settings")).toBe(true);
  });

  test("the root, a file, an unknown section, and a broken escape name no place", () => {
    for (const path of ["/", "/api/attachments/a/b.png", "/settings/nothing", "/a/theo/nothing", "/a/%E0%A4%A"]) {
      expect(placeFromPath(path)).toBeNull();
    }
  });
});

describe("web addresses in the person's message", () => {
  test("become links, without the punctuation around them", () => {
    expect(splitLinks("See https://example.com/a?b=1, then (https://example.com/c).")).toEqual([
      "See ", { href: "https://example.com/a?b=1" }, ", then (", { href: "https://example.com/c" }, ").",
    ]);
    expect(splitLinks("https://en.wikipedia.org/wiki/Skish_(game)")).toEqual([{ href: "https://en.wikipedia.org/wiki/Skish_(game)" }]);
  });

  test("need http or https, and other text stays whole", () => {
    for (const text of ["", "javascript:alert(1)", "example.com and a/b", "https://", "xhttps://example.com"]) {
      expect(splitLinks(text)).toEqual(text ? [text] : []);
    }
  });
});

test("a private Skish's chat never asks for website icons, and an unknown one waits", () => {
  const agents = [{ id: "helper" }, { id: "journal", locked: true }];
  expect(mayShowSiteIcons(agents, "helper")).toBe(true);
  expect(mayShowSiteIcons(agents, "journal")).toBe(false);
  expect(mayShowSiteIcons([], "journal")).toBe(false);
});
