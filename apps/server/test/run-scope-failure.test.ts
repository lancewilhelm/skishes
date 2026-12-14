import { expect, mock, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The macOS process calls are not a documented API. If they fail, cleanup must not keep a host
// from starting or turn a finished command into an error.
mock.module("../src/mac-native.ts", () => ({
  macNative: () => {
    throw new Error("libSystem is unavailable");
  },
}));
const { RunScopes } = await import("../src/run-scope.ts");

test.if(process.platform === "darwin")("a failing process lookup is logged, and cleanup goes on", () => {
  const scopes = new RunScopes(mkdtempSync(join(tmpdir(), "skishes-runs-")));
  const errors: unknown[][] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => void errors.push(args);
  try {
    expect(scopes.start().end()).toBe(0);
    expect(scopes.sweepHost()).toBe(0);
  } finally {
    console.error = original;
  }
  expect(errors).toHaveLength(2);
  expect(String(errors[0]![1])).toContain("libSystem is unavailable");
});
