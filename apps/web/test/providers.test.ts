import { describe, expect, test } from "bun:test";
import type { HarnessInfo } from "@skishes/protocol";
import { providerChoices } from "../src/providers.ts";

function provider(id: string, ready: boolean): HarnessInfo {
  return { id, label: id, program: id, signIn: "skishes", ready };
}

describe("provider choices", () => {
  test("shows the ready providers", () => {
    const chatgpt = provider("chatgpt", true);
    const anthropic = provider("anthropic", true);
    const local = provider("local", false);
    expect(providerChoices([chatgpt, anthropic, local])).toEqual([chatgpt, anthropic]);
  });

  test("keeps the current provider visible when it needs setup", () => {
    const chatgpt = provider("chatgpt", false);
    const anthropic = provider("anthropic", true);
    expect(providerChoices([chatgpt, anthropic], "chatgpt")).toEqual([chatgpt, anthropic]);
  });
});
