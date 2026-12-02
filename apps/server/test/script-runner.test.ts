import { expect, test } from "bun:test";
import { resolveScriptRunner } from "../src/script-runner.ts";

const working = () => ({ ok: true as const, bwrap: "/usr/bin/bwrap" });
const missing = () => ({ ok: false as const, reason: "the bwrap command is not installed" });

test("macOS always runs scheduled scripts in its own sandbox", () => {
  expect(resolveScriptRunner("darwin", {}, missing)).toEqual({ kind: "mac-sandbox" });
  expect(resolveScriptRunner("darwin", { STAF_ALLOW_UNSANDBOXED_SCRIPTS: "1" }, missing)).toEqual({ kind: "mac-sandbox" });
});

test("Linux confines scheduled scripts with bubblewrap when it works, even with the opt-in", () => {
  expect(resolveScriptRunner("linux", {}, working)).toEqual({ kind: "bubblewrap", bwrap: "/usr/bin/bwrap" });
  expect(resolveScriptRunner("linux", { STAF_ALLOW_UNSANDBOXED_SCRIPTS: "1" }, working)).toEqual({
    kind: "bubblewrap",
    bwrap: "/usr/bin/bwrap",
  });
});

test("Linux without a working bubblewrap refuses scripts and says how to install it", () => {
  const refused = resolveScriptRunner("linux", {}, missing);
  expect(refused.kind).toBe("refused");
  const reason = refused.kind === "refused" ? refused.reason : "";
  expect(reason).toContain("the bwrap command is not installed");
  expect(reason).toContain("sudo pacman -S bubblewrap");
  expect(reason).toContain("sudo apt install bubblewrap");
  expect(reason).toContain("STAF_ALLOW_UNSANDBOXED_SCRIPTS=1");
  expect(resolveScriptRunner("linux", { STAF_ALLOW_UNSANDBOXED_SCRIPTS: "true" }, missing).kind).toBe("refused");
  expect(resolveScriptRunner("linux", { STAF_ALLOW_UNSANDBOXED_SCRIPTS: "1" }, missing)).toEqual({ kind: "unsandboxed" });
});

test("other systems run scheduled scripts only when the owner opts in", () => {
  expect(resolveScriptRunner("freebsd", {}, working).kind).toBe("refused");
  expect(resolveScriptRunner("freebsd", { STAF_ALLOW_UNSANDBOXED_SCRIPTS: "1" }, working)).toEqual({ kind: "unsandboxed" });
});
