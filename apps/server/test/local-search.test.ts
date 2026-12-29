import { expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { LocalSearchServer, type Podman } from "../src/web/local-search.ts";
import { tempConfig } from "./fixtures/web-search.ts";

/** A Podman that remembers what it was asked. `answer` can fail or wait for a command. */
function fakeServer(options: { config?: ReturnType<typeof tempConfig>; answer?: (command: string, signal?: AbortSignal) => Promise<void> | void; have?: boolean } = {}) {
  const config = options.config ?? tempConfig();
  const calls: string[] = [];
  const inputs: string[] = [];
  const failures: string[] = [];
  const podman: Podman = async (args, { input, signal } = {}) => {
    const command = args.join(" ");
    calls.push(command);
    if (input) inputs.push(input);
    await options.answer?.(command, signal);
    if (command.startsWith("image exists") && !options.have) throw new Error("missing");
    return "";
  };
  const folder = join(config.folder, "searxng");
  const server = new LocalSearchServer({
    folder, config, podman, unavailable: () => null, isUp: async () => true, resumeWaitMs: 1, onFailure: (message) => failures.push(message),
  });
  return { config, calls, inputs, failures, folder, server };
}

async function until(done: () => boolean): Promise<void> {
  while (!done()) await Bun.sleep(1);
}

test("installing downloads the image by digest, starts the pod on this computer only, and has Skishes use it", async () => {
  const { server, calls, inputs, config, folder } = fakeServer();
  config.configure("firecrawl", { apiKey: "fc-fixture" });
  config.setOrder(["firecrawl"]);
  expect(() => server.url()).toThrow("not running");
  server.start();
  expect(() => server.start()).toThrow("Wait until");
  expect(() => server.url()).toThrow("starting");
  await until(() => server.status().state === "running");
  const pulls = calls.filter((call) => call.startsWith("pull"));
  expect(pulls).toHaveLength(1);
  expect(pulls.every((call) => /@sha256:[0-9a-f]{64}$/.test(call))).toBe(true);

  const pod = JSON.parse(inputs[0]!.split("\n---\n")[1]!) as { spec: { containers: { name: string; imagePullPolicy: string; ports?: unknown[] }[]; initContainers: { name: string }[] } };
  expect(pod.spec.containers.flatMap((container) => container.ports ?? []))
    .toEqual([{ containerPort: 8080, hostIP: "127.0.0.1", hostPort: Number(new URL(server.url()).port) }]);
  expect(pod.spec.containers.every((container) => container.imagePullPolicy === "Never")).toBe(true);
  expect(pod.spec.initContainers.map((container) => container.name)).toEqual(["public-only"]);
  expect(inputs[0]).not.toContain("{{");
  // The secret is new at every start, so it is not on the disk.
  expect(readFileSync(join(folder, "installed.json"), "utf8")).toContain("{{secret}}");

  // Whoever installs it wants to use it, also after choosing an order before.
  expect(config.order()).toEqual(["local", "firecrawl"]);
  await server.stop();
  expect(calls.at(-1)).toBe("kube down --force -");
  expect(config.order()).toEqual(["firecrawl"]);
  expect(server.status()).toMatchObject({ state: "stopped", installed: true });
  await server.remove();
  expect(calls.filter((call) => call.startsWith("image rm"))).toHaveLength(1);
  expect(existsSync(folder)).toBe(false);
});

test("a cancelled download changes nothing", async () => {
  const { server, config } = fakeServer({
    answer: (command, signal) => command.startsWith("pull")
      ? new Promise((_resolve, reject) => signal!.addEventListener("abort", () => reject(new Error("stopped")))) : undefined,
  });
  server.start();
  await until(() => server.status().state === "downloading");
  await server.cancel();
  expect(server.status()).toMatchObject({ state: "stopped", installed: false });
  expect(config.isReady("local")).toBe(false);
});

test("a failed download says why, and Skishes keeps the provider that it had", async () => {
  const { server, config, failures } = fakeServer({
    answer: (command) => { if (command.startsWith("pull")) throw new Error("no space left on device"); },
  });
  server.start();
  await until(() => server.status().state === "failed");
  expect(server.status()).toMatchObject({ state: "failed", reason: "no space left on device" });
  expect(failures).toHaveLength(1);
  expect(config.order()).toEqual(["exa"]);
});

test("a restart starts the installed version again without a download, also when the network is late", async () => {
  const first = fakeServer();
  first.server.start();
  await until(() => first.server.status().state === "running");
  await first.server.close();
  expect(first.config.isReady("local")).toBe(true);

  // An older version is installed.
  const file = join(first.folder, "installed.json");
  const installed = JSON.parse(readFileSync(file, "utf8"));
  writeFileSync(file, JSON.stringify({ ...installed, revision: "older", images: ["old@sha256:1"] }));
  let plays = 0;
  const next = fakeServer({ config: first.config, answer: (command) => { if (command.startsWith("kube play") && ++plays < 3) throw new Error("no route"); } });
  next.server.resume();
  await until(() => next.server.status().state === "running");
  expect(plays).toBe(3);
  expect(next.calls.some((call) => call.startsWith("pull"))).toBe(false);
  expect(next.server.status().updateAvailable).toBe(true);

  // A cancelled update leaves the running server alone.
  const address = next.server.url();
  next.server.start();
  await next.server.cancel();
  expect(next.server.url()).toBe(address);
  expect(next.server.status()).toMatchObject({ state: "running", updateAvailable: true });

  next.server.start();
  await until(() => next.calls.includes("image rm old@sha256:1"));
  await until(() => next.server.status().state === "running");
  expect(next.server.status().updateAvailable).toBe(false);
  await next.server.close();
});
