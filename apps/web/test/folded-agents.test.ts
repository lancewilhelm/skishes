import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFoldedAgents } from "../src/folded-agents.ts";

const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
let saved: string | null = null;

beforeEach(() => {
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: () => saved } });
});
afterEach(() => {
  if (original) Object.defineProperty(globalThis, "localStorage", original);
  else Reflect.deleteProperty(globalThis, "localStorage");
});

describe("folded agents", () => {
  test("reads the saved agents, and folds none when the list is missing or damaged", () => {
    saved = '["chef","atlas"]';
    expect([...readFoldedAgents()]).toEqual(["chef", "atlas"]);
    for (const value of [null, "not json", "{}", "null", "[1]"]) {
      saved = value;
      expect(readFoldedAgents().size).toBe(0);
    }
  });
});
