import { afterEach, expect, jest, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SpeechWorker } from "../src/speech-setup.ts";

const gpu = process.platform === "darwin" && process.arch === "arm64" ? "metal" as const : null;
const path = process.env.PATH;
const homes: string[] = [];
const workers: SpeechWorker[] = [];

afterEach(async () => {
  await Promise.all(workers.splice(0).map((worker) => worker.stop()));
  process.env.PATH = path;
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

/** Runs speech setup with a fake `uv`, which writes the files that each step of the real worker would. */
function start() {
  const home = mkdtempSync(join(tmpdir(), "skishes-speech-"));
  homes.push(home);
  const bin = join(home, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "uv"), `#!${process.execPath}
import { appendFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
const args = process.argv.slice(2);
const value = (name) => args[args.indexOf(name) + 1];
const engine = value("--script").includes("caramel") ? "caramel-2" : "pocket-tts";
const step = ["--download", "--check", "--ready-file"].find((name) => args.includes(name));
appendFileSync(${JSON.stringify(join(home, "calls"))}, engine + " " + step + "\\n");
if (existsSync(${JSON.stringify(join(home, "fail"))})) process.exit(1);
const incomplete = ${JSON.stringify(join(home, "incomplete"))};
if (step === "--check" && existsSync(incomplete)) process.exit(1);
if (step === "--download") {
  rmSync(incomplete, { force: true });
  for (const folder of ["parakeet", engine]) mkdirSync(value("--models") + "/" + folder, { recursive: true });
  mkdirSync(process.env.UV_CACHE_DIR, { recursive: true });
}
if (step === "--ready-file") {
  writeFileSync(value("--ready-file"), "4321");
  process.stdin.on("end", () => process.exit(0)).resume();
}
`);
  chmodSync(join(bin, "uv"), 0o755);
  process.env.PATH = `${bin}:${path}`;
  const worker = new SpeechWorker(home);
  workers.push(worker);
  return { worker, home, speech: join(home, "speech"), calls: () => readFileSync(join(home, "calls"), "utf8").trim().split("\n") };
}

async function settled(worker: SpeechWorker) {
  for (;;) {
    const status = await worker.status();
    if (!Object.values(status.engines).some((engine) => engine.setup?.state === "installing")) return status;
    await Bun.sleep(10);
  }
}

test("installs an engine, starts it for its voices, and uninstalls every file", async () => {
  const { worker, speech, calls } = start();
  expect((await worker.status()).engines.pocket).toMatchObject({ device: null, onDisk: false, setup: null });
  await expect(worker.endpoint("alba")).rejects.toMatchObject({ status: 503 });

  expect((await worker.install("pocket", "cpu")).engines.pocket.setup).toMatchObject({ state: "installing", step: "download" });
  await expect(worker.uninstall("pocket")).rejects.toMatchObject({ status: 409 });
  expect((await settled(worker)).engines.pocket).toMatchObject({ device: "cpu", onDisk: true, setup: null });
  // An agent whose voice is from an engine that is not installed still speaks.
  expect(await worker.endpoint("caramel_male_normal")).toMatchObject({ url: "http://127.0.0.1:4321", voice: "alba" });
  expect((await worker.endpoint("vera")).voice).toBe("vera");
  expect(calls()).toEqual(["pocket-tts --download", "pocket-tts --check", "pocket-tts --ready-file"]);

  expect((await worker.uninstall("pocket")).engines.pocket).toMatchObject({ device: null, onDisk: false, setup: null });
  expect(existsSync(speech)).toBe(false);
  await expect(worker.endpoint("vera")).rejects.toMatchObject({ status: 503 });
});

test("a failed setup can be retried or removed", async () => {
  const { worker, home, speech } = start();
  writeFileSync(join(home, "fail"), "");
  await worker.install("pocket", "cpu");
  expect((await settled(worker)).engines.pocket).toMatchObject({ device: null, onDisk: true, setup: { state: "failed", device: "cpu" } });
  rmSync(join(home, "fail"));
  await worker.install("pocket", "cpu");
  expect((await settled(worker)).engines.pocket).toMatchObject({ device: "cpu", setup: null });
  // A worker from an older version of Skishes must be set up again, and can still be uninstalled.
  writeFileSync(join(speech, "ready-cpu"), "older");
  expect((await worker.status()).engines.pocket).toMatchObject({ device: null, onDisk: true });
  expect((await worker.uninstall("pocket")).engines.pocket.onDisk).toBe(false);
});

test("stops a speech process after 10 minutes without use, and starts it again for the next call", async () => {
  const { worker, calls } = start();
  await worker.install("pocket", "cpu");
  await settled(worker);
  const starts = () => calls().filter((call) => call.endsWith("--ready-file")).length;
  const first = await worker.endpoint("alba");
  jest.useFakeTimers();
  try {
    // Each use starts the 10 minutes again.
    await worker.endpoint("alba");
    jest.advanceTimersByTime(9 * 60_000);
    expect((await worker.endpoint("alba")).token).toBe(first.token);
    jest.advanceTimersByTime(9 * 60_000);
    expect((await worker.endpoint("alba")).token).toBe(first.token);
    jest.advanceTimersByTime(10 * 60_000);
  } finally {
    jest.useRealTimers();
  }
  expect(starts()).toBe(1);
  let next = first;
  while (next.token === first.token) {
    await Bun.sleep(10);
    next = await worker.endpoint("alba");
  }
  expect(starts()).toBe(2);
});

test("sets up a voice model again after an update, and downloads only when files are missing", async () => {
  const { worker, home, speech, calls } = start();
  // A host that never set up speech is left alone.
  await worker.refresh();
  expect(existsSync(speech)).toBe(false);
  await worker.install("pocket", "cpu");
  await settled(worker);
  await worker.refresh();
  expect(calls()).toHaveLength(2);

  async function update() {
    writeFileSync(join(speech, "ready-cpu"), "older");
    const updated = new SpeechWorker(home);
    workers.push(updated);
    const refreshed = updated.refresh();
    await expect(updated.endpoint("alba")).rejects.toThrow("Skishes is setting up local speech");
    await refreshed;
    expect((await updated.status()).engines.pocket).toMatchObject({ device: "cpu", setup: null });
    return calls();
  }
  expect((await update()).slice(2)).toEqual(["pocket-tts --check"]);
  writeFileSync(join(home, "incomplete"), "");
  expect((await update()).slice(3)).toEqual(["pocket-tts --check", "pocket-tts --download", "pocket-tts --check"]);

  // Uninstalling stays final.
  await worker.uninstall("pocket");
  await worker.refresh();
  expect(existsSync(speech)).toBe(false);
});

test("rejects a device that the host does not have", async () => {
  const { worker } = start();
  await expect(worker.install("caramel", "cpu")).rejects.toMatchObject({ status: 400 });
  await expect(worker.install("pocket", "tpu")).rejects.toMatchObject({ status: 400 });
});

test.skipIf(!gpu)("uninstalling one engine leaves the other working", async () => {
  const { worker, speech } = start();
  for (const [engine, device] of [["pocket", "cpu"], ["caramel", gpu]] as const) {
    await worker.install(engine, device);
    expect((await settled(worker)).engines[engine].device).toBe(device);
  }
  expect((await worker.endpoint("caramel_male_happy")).voice).toBe("caramel_male_happy");

  await worker.uninstall("pocket");
  expect(readdirSync(speech).sort()).toEqual(["caramel", "models", "setup.log"]);
  expect(readdirSync(join(speech, "models")).sort()).toEqual(["caramel-2", "parakeet"]);
  expect((await worker.endpoint("alba")).voice).toBe("caramel_female_normal");

  await worker.install("pocket", "cpu");
  await settled(worker);
  await worker.uninstall("caramel");
  expect(existsSync(join(speech, "caramel"))).toBe(false);
  expect(readdirSync(join(speech, "models")).sort()).toEqual(["parakeet", "pocket-tts"]);
  expect((await worker.endpoint("caramel_male_happy")).voice).toBe("alba");
});
