import { expect, test } from "bun:test";
import { createServer } from "node:net";
import { join } from "node:path";

/** A loopback port that is free now. */
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

// A command server on Linux runs behind this relay and reads its requests from stdin.
test("the sandbox network relay passes its stdin to the command", async () => {
  const relay = Bun.spawn(
    [process.execPath, join(import.meta.dir, "../src/command-relay.ts"), "/nonexistent/proxy.sock", String(await freePort()), "head -n 1"],
    { stdin: "pipe", stdout: "pipe", stderr: "pipe" },
  );
  relay.stdin.write('{"jsonrpc":"2.0","id":1,"method":"initialize"}\n');
  await relay.stdin.end();
  expect(await relay.exited).toBe(0);
  expect(await new Response(relay.stdout).text()).toBe('{"jsonrpc":"2.0","id":1,"method":"initialize"}\n');
});
