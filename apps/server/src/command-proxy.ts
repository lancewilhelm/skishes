import { lookup } from "node:dns/promises";
import { createServer, request, type IncomingHttpHeaders } from "node:http";
import { BlockList, connect, createServer as createTcpServer, isIP, type Server, type Socket } from "node:net";
import { networkInterfaces } from "node:os";

/** A person's settings for commands. Host access is a separate grant on each agent. */
export interface CommandAccess {
  /** Private addresses that proxied commands may reach. */
  lan: readonly string[];
  /** Folders of installed tools that host commands also search. Sandboxed commands ignore them. */
  extraPaths?: readonly string[];
  /** Whether host commands also search the folders on the `PATH` of Skishes itself. */
  inheritHostPath?: boolean;
}

/** Addresses that stay blocked unless a grant names the exact IP and port. */
const privateLan = new BlockList();
privateLan.addSubnet("10.0.0.0", 8);
privateLan.addSubnet("172.16.0.0", 12);
privateLan.addSubnet("192.168.0.0", 16);
// Tailscale gives its peers addresses in this shared range.
privateLan.addSubnet("100.64.0.0", 10);
privateLan.addSubnet("fc00::", 7, "ipv6");

const reserved = new BlockList();
for (const [address, prefix] of [
  ["0.0.0.0", 8], ["127.0.0.0", 8], ["169.254.0.0", 16],
  ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["198.18.0.0", 15],
  ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
] as const) reserved.addSubnet(address, prefix);
for (const [address, prefix] of [["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20]] as const) {
  reserved.addSubnet(address, prefix, "ipv6");
}
const globalV6 = new BlockList();
globalV6.addSubnet("2000::", 3, "ipv6");

function bareHost(host: string): string {
  return host.startsWith("[") ? host.slice(1, -1) : host;
}

/** A grant names one private IP and port. It cannot name a subnet or a host that changes address. */
export function lanAuthority(value: string): string {
  const url = destination(value, true);
  const host = bareHost(url.hostname);
  const family = isIP(host);
  const type = family === 6 ? "ipv6" : "ipv4";
  if (!family || !privateLan.check(host, type) || (family === 6 && !/^f[cd]/i.test(host))) {
    throw new Error("A local network grant needs a private IP address and a port.");
  }
  return `${url.hostname}:${url.port || "443"}`;
}

function destination(value: string, tunnel: boolean): URL {
  if (tunnel && !/^(?:\[[a-f\d:]+\]|[a-z\d.-]+):\d+$/i.test(value)) throw new Error("Use a host and port.");
  const url = new URL(tunnel ? `https://${value}` : value);
  if (url.protocol !== (tunnel ? "https:" : "http:") || url.username || url.password || url.hash || url.port === "0") {
    throw new Error("Use an HTTP URL or an HTTPS tunnel.");
  }
  return url;
}

class DestinationDenied extends Error {}

/** Returns the address to dial, or refuses a destination that is neither public nor granted. */
export async function dialAddress(url: URL, port: number, lan: readonly string[]): Promise<string> {
  const host = bareHost(url.hostname);
  const family = isIP(host);
  const addresses = family ? [{ address: host, family }] : await lookup(host, { all: true });
  const local = new BlockList();
  for (const addresses of Object.values(networkInterfaces())) {
    for (const entry of addresses ?? []) local.addAddress(entry.address, entry.family === "IPv6" ? "ipv6" : "ipv4");
  }
  for (const entry of addresses) {
    const type = entry.family === 6 ? "ipv6" : "ipv4";
    const grant = lan.includes(`${url.hostname}:${port}`);
    const onLan = privateLan.check(entry.address, type) && (entry.family === 4 || /^f[cd]/i.test(entry.address));
    if (
      local.check(entry.address, type) || reserved.check(entry.address, type) ||
      (onLan ? !grant : entry.family === 6 && !globalV6.check(entry.address, "ipv6"))
    ) throw new DestinationDenied("That network destination is outside this agent's access.");
  }
  const address = addresses.find((entry) => entry.family === 4) ?? addresses[0];
  if (!address) throw new Error("The host has no address.");
  // Dial the admitted address directly. A second DNS lookup could select a different address.
  return address.address;
}

export function resolvePublicAddress(url: URL): Promise<string> {
  return dialAddress(url, Number(url.port || 443), []);
}

/** Whether a host is on the public internet. Throws when it has no address. */
export async function isPublicHost(url: URL): Promise<boolean> {
  try {
    await resolvePublicAddress(url);
    return true;
  } catch (error) {
    if (error instanceof DestinationDenied) return false;
    throw error;
  }
}

function forwardedHeaders(headers: IncomingHttpHeaders): IncomingHttpHeaders {
  const stripped = new Set([
    "connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "proxy-connection",
    "te", "trailer", "transfer-encoding", "upgrade",
    ...(headers.connection ?? "").toLowerCase().split(",").map((name) => name.trim()),
  ]);
  return Object.fromEntries(Object.entries(headers).filter(([name]) => !stripped.has(name)));
}

/** Long enough for a slow local model or an export to send its first byte. */
const IDLE_TIMEOUT_MS = 300_000;

function listen(server: Server, address: { path: string } | { host: string; port: number }): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(address, () => {
      server.off("error", reject);
      resolve();
    });
  });
}

/** A forward proxy for one command. It owns and closes all of that command's connections. */
export async function startCommandProxy(socketPath: string | null, lan: readonly string[]) {
  const sockets = new Set<Socket>();
  let closed = false;
  function track(socket: Socket) {
    if (closed) socket.destroy();
    sockets.add(socket);
    socket.setTimeout(IDLE_TIMEOUT_MS, () => socket.destroy());
    socket.once("close", () => sockets.delete(socket));
    return socket;
  }
  const server = createServer(async (incoming, outgoing) => {
    try {
      const url = destination(incoming.url ?? "", false);
      const port = Number(url.port || 80);
      const address = await dialAddress(url, port, lan);
      if (outgoing.destroyed || closed) return;
      const upstream = request({
        hostname: address,
        port,
        agent: false,
        method: incoming.method,
        path: url.pathname + url.search,
        headers: { ...forwardedHeaders(incoming.headers), host: url.host },
      }, (response) => {
        outgoing.writeHead(response.statusCode ?? 502, forwardedHeaders(response.headers));
        response.on("error", () => outgoing.destroy());
        response.pipe(outgoing);
      });
      upstream.on("socket", track);
      upstream.on("error", () => {
        if (outgoing.headersSent) outgoing.destroy();
        else outgoing.writeHead(502).end("The destination could not be reached.");
      });
      outgoing.on("close", () => upstream.destroy());
      incoming.on("error", () => upstream.destroy());
      incoming.pipe(upstream);
    } catch (error) {
      outgoing.writeHead(error instanceof DestinationDenied ? 403 : 400).end(
        error instanceof DestinationDenied ? error.message : "The proxy could not open that destination.",
      );
    }
  });
  server.on("connection", track);
  server.on("connect", async (incoming, socket, head) => {
    const client = socket as Socket;
    client.on("error", () => client.destroy());
    try {
      const url = destination(incoming.url ?? "", true);
      const port = Number(url.port || 443);
      const address = await dialAddress(url, port, lan);
      if (client.destroyed || closed) return;
      const upstream = track(connect({ host: address, port }));
      client.once("close", () => upstream.destroy());
      upstream.once("close", () => client.destroy());
      upstream.on("error", () => client.destroy());
      upstream.once("connect", () => {
        client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        if (head.length) upstream.write(head);
        client.pipe(upstream).pipe(client);
      });
    } catch (error) {
      client.end(`HTTP/1.1 ${error instanceof DestinationDenied ? "403 Forbidden" : "400 Bad Request"}\r\nConnection: close\r\n\r\n`);
    }
  });
  let sibling: Server | undefined;
  const close = () => {
    closed = true;
    server.close();
    sibling?.close();
    for (const socket of sockets) socket.destroy();
  };
  try {
    await listen(server, socketPath ? { path: socketPath } : { host: "127.0.0.1", port: 0 });
    const address = server.address();
    const port = address && typeof address !== "string" ? address.port : null;
    if (port !== null) {
      // Seatbelt's localhost rule covers both loopback families. Reserve this port in both.
      sibling = createTcpServer((socket) => socket.destroy());
      await listen(sibling, { host: "::1", port });
    }
    return { port, close };
  } catch (error) {
    close();
    throw error;
  }
}
