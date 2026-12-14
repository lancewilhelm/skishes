import { connect, createServer } from "node:net";

/** Opens a loopback port inside the Linux sandbox with one upstream, the host proxy socket. */
export async function startCommandRelay(socket: string, port: number) {
  const relay = createServer((client) => {
    const proxy = connect(socket);
    client.on("error", () => proxy.destroy());
    client.on("close", () => proxy.destroy());
    proxy.on("error", () => client.destroy());
    proxy.on("close", () => client.end());
    client.pipe(proxy).pipe(client);
  });
  await new Promise<void>((resolve, reject) => {
    relay.once("error", reject);
    relay.listen(port, "127.0.0.1", resolve);
  });
  return relay;
}

/**
 * Runs a command with the relay beside it. The command gets the relay's own stdin: an MCP
 * command server reads its requests there, and an agent's command gets the empty stdin that
 * Skishes gives the sandbox.
 */
export async function runCommandRelay(args: string[]): Promise<number> {
  const [socket, port, script] = args;
  if (!socket || !port || script === undefined) return 2;
  const relay = await startCommandRelay(socket, Number(port));
  try {
    const command = Bun.spawn(["/bin/sh", "-c", script], { stdin: "inherit", stdout: "inherit", stderr: "inherit" });
    return await command.exited;
  } finally {
    relay.close();
  }
}

if (import.meta.main) process.exit(await runCommandRelay(process.argv.slice(2)));
