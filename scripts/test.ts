// Runs the tests with temporary folders of their own, and deletes them afterwards. Most tests make folders and
// leave them, which filled /tmp on a computer that ran the suite often. Arguments go to `bun test`.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const temp = mkdtempSync(join(tmpdir(), "skishes-tests-"));
// A host's own folders hold sockets, and macOS limits the length of their paths, so these stay close to /tmp.
const hostTemp = mkdtempSync("/tmp/skt-");
// Bun allows each test 5 seconds. Tests that hash passwords or shrink images came close to that on a busy computer.
const tests = Bun.spawn(
  [process.execPath, "test", "--parallel", "--timeout", "20000", "--preload", join(import.meta.dir, "test-setup.ts"), ...process.argv.slice(2)],
  { env: { ...process.env, TMPDIR: temp, SKISHES_TEST_HOST_TEMP: hostTemp }, stdio: ["inherit", "inherit", "inherit"] },
);
// Wait for the tests to stop before the folders go.
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => tests.kill(signal));
const code = await tests.exited;
for (const folder of [temp, hostTemp]) rmSync(folder, { recursive: true, force: true });
process.exit(code);
