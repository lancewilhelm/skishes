import { describe, expect, test } from "bun:test";
import type { HarnessInfo } from "@staf/protocol";
import { providerChoices } from "../src/providers.ts";

function provider(id: string, ready: boolean): HarnessInfo {
  return { id, label: id, program: id, signIn: "machine", ready };
}

describe("provider choices", () => {
  test("shows ready choices and removes the duplicate Codex choice when Staf is signed in", () => {
    const codex = provider("codex", true);
    const chatgpt = provider("chatgpt", true);
    const claude = provider("claude", true);
    const gemini = provider("antigravity", false);
    const providers = [codex, chatgpt, claude, gemini];
    expect(providerChoices(providers)).toEqual([chatgpt, claude]);
    expect(providerChoices(providers, "codex")).toEqual([codex, chatgpt, claude]);
  });

  test("keeps Codex available before the new sign-in and shows a current provider that needs setup", () => {
    const codex = provider("codex", true);
    const chatgpt = provider("chatgpt", false);
    const claude = provider("claude", false);
    expect(providerChoices([codex, chatgpt, claude], "claude")).toEqual([codex, claude]);
  });

  test("respects provider limits for a scheduled task", () => {
    const chatgpt = provider("chatgpt", true);
    const gemini = provider("antigravity", true);
    const blocked = new Set(["antigravity"]);
    expect(providerChoices([gemini, chatgpt], undefined, blocked)).toEqual([chatgpt]);
    expect(providerChoices([gemini, chatgpt], "antigravity", blocked)).toEqual([gemini, chatgpt]);
  });
});
