import { expect, test } from "bun:test";
import { resolveScriptRunner } from "../src/config.ts";

test("scheduled scripts run sandboxed on macOS, and elsewhere only when the owner opts in", () => {
  expect(resolveScriptRunner("darwin", {})).toBe("mac-sandbox");
  expect(resolveScriptRunner("darwin", { STAF_ALLOW_UNSANDBOXED_SCRIPTS: "1" })).toBe("mac-sandbox");
  expect(resolveScriptRunner("linux", {})).toBe("refused");
  expect(resolveScriptRunner("linux", { STAF_ALLOW_UNSANDBOXED_SCRIPTS: "true" })).toBe("refused");
  expect(resolveScriptRunner("linux", { STAF_ALLOW_UNSANDBOXED_SCRIPTS: "1" })).toBe("unsandboxed");
  expect(resolveScriptRunner("freebsd", { STAF_ALLOW_UNSANDBOXED_SCRIPTS: "1" })).toBe("unsandboxed");
});
