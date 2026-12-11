import { resolveScriptRunner } from "../../src/script-runner.ts";

/**
 * Test scripts run confined where this machine can confine them (macOS, or Linux with a
 * working bubblewrap), and directly on a test machine without a sandbox.
 */
export const TEST_SCRIPT_RUNNER = resolveScriptRunner(process.platform, {
  ...process.env,
  SKISHES_ALLOW_UNSANDBOXED_SCRIPTS: "1",
});
