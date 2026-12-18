import { createHash, randomUUID } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync } from "node:fs";
import { rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import {
  DEFAULT_SPEECH_VOICE,
  SPEECH_ENGINES,
  speechEngine,
  speechVoices,
  type LocalSpeechVoice,
  type SpeechDevice,
  type SpeechEngine,
  type SpeechEngineSetup,
  type SpeechSetup,
} from "@skishes/protocol";
import script from "../../../scripts/local-voice.py" with { type: "text" };
import lock from "../../../scripts/local-voice.py.lock" with { type: "text" };
import caramelScript from "../../../scripts/local-voice-caramel.py" with { type: "text" };
import caramelLock from "../../../scripts/local-voice-caramel.py.lock" with { type: "text" };
import cudaScript from "../../../scripts/local-voice-cuda.py" with { type: "text" };
import cudaLock from "../../../scripts/local-voice-cuda.py.lock" with { type: "text" };
import { ChatError } from "./chat.ts";

interface Build {
  /** The script that uv runs. */
  name: string;
  files: Record<string, string>;
  revision: string;
}

const pocketCpu = build("local-voice.py", { "local-voice.py": script, "local-voice.py.lock": lock });
const pocketCuda = build("local-voice-cuda.py", {
  "local-voice.py": script, "local-voice-cuda.py": cudaScript, "local-voice-cuda.py.lock": cudaLock,
});
const caramel = build("local-voice-caramel.py", {
  "local-voice.py": script, "local-voice-caramel.py": caramelScript, "local-voice-caramel.py.lock": caramelLock,
});
const builds: Record<SpeechEngine, Partial<Record<SpeechDevice, Build>>> = {
  pocket: { cpu: pocketCpu, cuda: pocketCuda },
  caramel: { metal: caramel, cuda: caramel },
};
/**
 * What each engine keeps in the speech folder. Pocket TTS came first, so its files are at the top.
 * Both use the Parakeet model in `models/`, which stays until the last engine goes.
 */
const engineFiles: Record<SpeechEngine, { folder: string; paths: string[] }> = {
  pocket: {
    folder: ".",
    paths: [
      "device", "ready-cpu", "ready-cuda", ...Object.keys({ ...pocketCpu.files, ...pocketCuda.files }),
      "huggingface", "uv-cache", "models/pocket-tts",
    ],
  },
  caramel: { folder: "caramel", paths: ["caramel", "models/caramel-2"] },
};
const ENGINES = Object.keys(SPEECH_ENGINES) as SpeechEngine[];
const START_TIMEOUT_MS = 80_000;
/** The first check on an NVIDIA GPU also compiles Caramel's GPU code, which takes most of a minute. */
const CHECK_TIMEOUT_MS = 5 * 60_000;
/** Caramel and the CUDA packages are about 7 GB together. */
const INSTALL_TIMEOUT_MS = 2 * 60 * 60_000;
/** A worker holds gigabytes of memory, so it stops when nobody has used it for a while. */
const IDLE_MS = 10 * 60_000;
/** How long a replaced worker stays, so that startup and any requests that use it can finish. */
const RETIRE_MS = 80_000;
const LOG_HINT = "See speech/setup.log in the Skishes data folder.";

/**
 * How a setup starts: with a download, with only a check of what is installed, or with a check
 * that downloads if it fails.
 */
type SetupMode = "download" | "check" | "refresh";

interface SpeechEndpoint {
  url: string;
  token: string;
}

interface RunningSpeechWorker {
  device: SpeechDevice;
  endpoint: Promise<SpeechEndpoint>;
  exited: Promise<number>;
  timer?: ReturnType<typeof setTimeout>;
  stop(): void;
}

export class SpeechWorker {
  private readonly directory: string;
  private readonly lifetime = new AbortController();
  private readonly externalPort = process.env.SKISHES_VOICE_PORT;
  private readonly setups = new Map<SpeechEngine, NonNullable<SpeechEngineSetup["setup"]>>();
  /** The setup or removal that is running. Only one runs at a time, because engines share files. */
  private changing: Promise<void> | null = null;
  private readonly workers = new Map<string, RunningSpeechWorker>();

  constructor(home: string) {
    this.directory = resolve(home, "speech");
  }

  async status(): Promise<SpeechSetup> {
    const external = !!this.externalPort;
    const engine = (id: SpeechEngine): SpeechEngineSetup => ({
      device: external ? null : this.activeDevice(id),
      devices: external ? [] : this.devices(id),
      onDisk: !external && this.onDisk(id),
      setup: this.setups.get(id) ?? null,
    });
    const unavailable = external ? await this.checkExternal()
      : findUv() ? null : "Install uv on the Skishes host and reopen this page.";
    return { unavailable, external, engines: { pocket: engine("pocket"), caramel: engine("caramel") } };
  }

  async install(engine: SpeechEngine, requested: unknown): Promise<SpeechSetup> {
    const device = this.devices(engine).find((id) => id === requested);
    if (!device) throw new ChatError(400, `This host cannot run ${SPEECH_ENGINES[engine]} on that device.`);
    if (this.externalPort || this.lifetime.signal.aborted) return this.status();
    if (this.changing) throw new ChatError(409, "Wait for the current speech setup to finish.");
    const uv = findUv();
    const failed = this.setups.get(engine);
    if (!uv || (device === this.activeDevice(engine) && !failed)) return this.status();

    this.begin(uv, engine, device, !this.isInstalled(engine, device) || failed?.device === device ? "download" : "check");
    return this.status();
  }

  /**
   * Sets up each voice model again that worked before an update to Skishes changed its worker. It
   * uses the files on this host when they are enough, and downloads only what is missing.
   */
  async refresh(): Promise<void> {
    if (this.externalPort) return;
    for (const engine of ENGINES) {
      // Wait for a setup that the host owner started in the meantime.
      while (this.changing) await this.changing;
      const uv = findUv();
      const saved = this.readMarker(engine, "device");
      const device = this.devices(engine).find((id) => id === saved);
      if (!uv || this.lifetime.signal.aborted) return;
      if (!device || this.isInstalled(engine, device)) continue;
      this.begin(uv, engine, device, "refresh");
      await this.changing;
    }
  }

  private begin(uv: string, engine: SpeechEngine, device: SpeechDevice, mode: SetupMode): void {
    this.setups.set(engine, { state: "installing", device, step: mode === "download" ? "download" : "verify" });
    this.changing = this.installModels(uv, engine, device, mode).catch(() => {
      const setup = this.setups.get(engine);
      const detail = setup?.state === "installing" && setup.step === "verify"
        ? "Speech failed its transcription and playback check."
        : "Skishes could not install the speech dependencies and models.";
      this.setups.set(engine, { state: "failed", device, reason: `${detail} ${LOG_HINT}` });
    }).finally(() => {
      this.changing = null;
    });
  }

  /** Stops an engine and deletes its files. The last engine to go takes the whole speech folder with it. */
  async uninstall(engine: SpeechEngine): Promise<SpeechSetup> {
    if (this.externalPort || this.lifetime.signal.aborted) return this.status();
    if (this.changing) throw new ChatError(409, "Wait for the current speech setup to finish.");
    const removal = this.removeFiles(engine);
    this.changing = removal.catch(() => {}).finally(() => {
      this.changing = null;
    });
    await removal;
    await this.changing;
    return this.status();
  }

  /**
   * Returns the speech process for a voice, and starts it when needed. An agent keeps its voice when
   * the host owner uninstalls that voice's engine, so the result names the voice to use instead.
   */
  async endpoint(wanted: LocalSpeechVoice): Promise<SpeechEndpoint & { voice: LocalSpeechVoice }> {
    if (this.lifetime.signal.aborted) throw new ChatError(503, "Skishes is shutting down.");
    if (this.externalPort) {
      const endpoint = this.externalEndpoint();
      if (!endpoint) throw new ChatError(503, "Set SKISHES_VOICE_PORT to a valid port on the Skishes host.");
      return { ...endpoint, voice: speechEngine(wanted) === "pocket" ? wanted : DEFAULT_SPEECH_VOICE };
    }
    const own = speechEngine(wanted);
    const engine = [own, ...ENGINES].find((id) => this.activeDevice(id));
    const device = engine && this.activeDevice(engine);
    if (!engine || !device) {
      if (Array.from(this.setups.values()).some((setup) => setup.state === "installing")) {
        throw new ChatError(503, "Skishes is setting up local speech on this host. Try again in a few minutes.");
      }
      throw new ChatError(503, "The host owner sets up local speech in Settings → Host features. Set it up before starting a call.");
    }
    const voice = engine === own ? wanted : speechVoices(engine)[0]![0];
    const worker = this.workers.get(key(engine, device)) ?? this.startWorker(engine, device);
    this.stopAfter(worker, IDLE_MS);
    return { ...await worker.endpoint, voice };
  }

  async stop(): Promise<void> {
    this.lifetime.abort();
    for (const worker of this.workers.values()) clearTimeout(worker.timer);
    await Promise.allSettled([this.changing, ...Array.from(this.workers.values(), (worker) => worker.exited)]);
  }

  private startWorker(engine: SpeechEngine, device: SpeechDevice): RunningSpeechWorker {
    const uv = findUv();
    if (!uv) throw new ChatError(503, "Install uv on the Skishes host to start local speech.");
    const readyPath = join(this.directory, `port-${randomUUID()}`);
    const token = randomUUID();
    let proc: ReturnType<SpeechWorker["spawn"]>;
    try {
      proc = this.spawn(uv, engine, device, ["--port", "0", "--ready-file", readyPath], { token });
    } catch {
      throw this.startFailed(engine, device);
    }
    const stop = () => { proc.stdin?.end(); proc.kill(); };
    const worker: RunningSpeechWorker = {
      device,
      endpoint: this.waitForPort(readyPath, proc, token).then((endpoint) => {
        if (this.setups.get(engine)?.state === "failed" && this.setups.get(engine)?.device === device) this.setups.delete(engine);
        return endpoint;
      }, () => {
        stop();
        throw this.startFailed(engine, device);
      }),
      exited: proc.exited,
      stop,
    };
    const id = key(engine, device);
    this.workers.set(id, worker);
    void proc.exited.then(() => {
      clearTimeout(worker.timer);
      if (this.workers.get(id) === worker) this.workers.delete(id);
    });
    return worker;
  }

  private stopAfter(worker: RunningSpeechWorker, ms: number): void {
    clearTimeout(worker.timer);
    worker.timer = setTimeout(() => worker.stop(), ms).unref();
  }

  private async checkExternal(): Promise<string | null> {
    const endpoint = this.externalEndpoint();
    if (!endpoint) return "Set SKISHES_VOICE_PORT to a valid port on the Skishes host.";
    try {
      const health = await fetch(`${endpoint.url}/health`, {
        headers: { "x-skishes-voice-worker": endpoint.token },
        redirect: "error",
        signal: AbortSignal.timeout(1_500),
      });
      if (health.status === 204) return null;
      await health.body?.cancel();
    } catch {
      // The host owner manages this worker outside Skishes.
    }
    return "Start the speech worker configured on the Skishes host.";
  }

  private externalEndpoint(): SpeechEndpoint | null {
    const port = Number(this.externalPort);
    return validPort(port) ? { url: `http://127.0.0.1:${port}`, token: "1" } : null;
  }

  private devices(engine: SpeechEngine): SpeechDevice[] {
    const usable: SpeechDevice[] = ["cpu"];
    if (process.platform === "darwin" && process.arch === "arm64") usable.push("metal");
    if (process.platform === "linux" && process.arch === "x64" && existsSync("/dev/nvidiactl")) usable.push("cuda");
    return usable.filter((device) => builds[engine][device]);
  }

  private path(engine: SpeechEngine, file = ""): string {
    return join(this.directory, engineFiles[engine].folder, file);
  }

  private activeDevice(engine: SpeechEngine): SpeechDevice | null {
    const device = this.readMarker(engine, "device");
    return this.devices(engine).find((id) => id === device && this.isInstalled(engine, id)) ?? null;
  }

  private readMarker(engine: SpeechEngine, file: string): string | null {
    try {
      return readFileSync(this.path(engine, file), "utf8");
    } catch {
      return null;
    }
  }

  private isInstalled(engine: SpeechEngine, device: SpeechDevice): boolean {
    return this.readMarker(engine, `ready-${device}`) === builds[engine][device]?.revision;
  }

  private onDisk(engine: SpeechEngine): boolean {
    return engineFiles[engine].paths.some((path) => existsSync(join(this.directory, path)));
  }

  private async writeFile(engine: SpeechEngine, file: string, value: string): Promise<void> {
    const path = this.path(engine, file);
    await Bun.write(`${path}.tmp`, value);
    renameSync(`${path}.tmp`, path);
  }

  private async installModels(uv: string, engine: SpeechEngine, device: SpeechDevice, mode: SetupMode): Promise<void> {
    mkdirSync(this.path(engine), { recursive: true, mode: 0o700 });
    const { files, revision } = builds[engine][device]!;
    const check = async () => await this.spawn(uv, engine, device, ["--check"], {}).exited === 0;
    if (mode !== "check") {
      for (const [name, contents] of Object.entries(files)) await this.writeFile(engine, name, contents);
    }
    let passed = mode !== "download" && await check();
    if (mode === "download" || (mode === "refresh" && !passed)) {
      this.lifetime.signal.throwIfAborted();
      this.setups.set(engine, { state: "installing", device, step: "download" });
      const installer = this.spawn(uv, engine, device, ["--download"], { download: true });
      if (await installer.exited !== 0) throw new Error("Speech installation failed.");
      this.setups.set(engine, { state: "installing", device, step: "verify" });
      passed = await check();
    }
    if (!passed) throw new Error("Speech check failed.");
    await this.writeFile(engine, `ready-${device}`, revision);
    await this.writeFile(engine, "device", device);
    this.setups.delete(engine);
    for (const [id, worker] of this.workers) {
      if (id.startsWith(`${engine}-`) && worker.device !== device) this.stopAfter(worker, RETIRE_MS);
    }
  }

  private async removeFiles(engine: SpeechEngine): Promise<void> {
    // Remove the marker first, so that a new call does not start the engine again.
    rmSync(this.path(engine, "device"), { force: true });
    const running = Array.from(this.workers).filter(([id]) => id.startsWith(`${engine}-`)).map(([, worker]) => worker);
    for (const worker of running) worker.stop();
    await Promise.all(running.map((worker) => worker.exited));
    const last = ENGINES.every((id) => id === engine || !this.onDisk(id));
    const paths = last ? ["."] : engineFiles[engine].paths;
    for (const path of paths) await rm(join(this.directory, path), { recursive: true, force: true });
    this.setups.delete(engine);
  }

  private spawn(
    uv: string, engine: SpeechEngine, device: SpeechDevice, args: string[], options: { download?: boolean; token?: string },
  ) {
    const log = openSync(join(this.directory, "setup.log"), "a", 0o600);
    try {
      return Bun.spawn([
        uv, "run", "--no-config", "--locked", "--python", "3.12",
        ...(options.download ? [] : ["--offline"]),
        "--script", this.path(engine, builds[engine][device]!.name),
        "--models", join(this.directory, "models"), "--device", device, ...args,
      ], {
        cwd: this.path(engine),
        env: {
          HOME: homedir(),
          PATH: process.env.PATH,
          HF_HOME: this.path(engine, "huggingface"),
          UV_CACHE_DIR: this.path(engine, "uv-cache"),
          CUDA_VISIBLE_DEVICES: process.env.CUDA_VISIBLE_DEVICES,
          ...(options.token ? { SKISHES_SPEECH_TOKEN: options.token } : {}),
        },
        stdin: options.token ? "pipe" : "ignore",
        stdout: log,
        stderr: log,
        signal: options.token ? this.lifetime.signal : AbortSignal.any([
          this.lifetime.signal, AbortSignal.timeout(options.download ? INSTALL_TIMEOUT_MS : CHECK_TIMEOUT_MS),
        ]),
      });
    } finally {
      closeSync(log);
    }
  }

  private async waitForPort(path: string, proc: { exitCode: number | null }, token: string): Promise<SpeechEndpoint> {
    try {
      const deadline = performance.now() + START_TIMEOUT_MS;
      while (proc.exitCode === null && !this.lifetime.signal.aborted && performance.now() < deadline) {
        const port = Number(await Bun.file(path).text().catch(() => ""));
        if (validPort(port)) {
          return { url: `http://127.0.0.1:${port}`, token };
        }
        await Bun.sleep(100);
      }
      throw new Error("The speech worker did not start.");
    } finally {
      rmSync(path, { force: true });
    }
  }

  private startFailed(engine: SpeechEngine, device: SpeechDevice): ChatError {
    if (!this.changing && this.activeDevice(engine) === device) {
      this.setups.set(engine, { state: "failed", device, reason: `Skishes could not start local speech. ${LOG_HINT}` });
    }
    return new ChatError(503, "Skishes could not start local speech. The host owner can retry setup in Settings → Host features.");
  }
}

function findUv(): string | null {
  return Bun.which("uv", { PATH: process.env.PATH ?? "" });
}

function key(engine: SpeechEngine, device: SpeechDevice): string {
  return `${engine}-${device}`;
}

function build(name: string, files: Record<string, string>): Build {
  return { name, files, revision: fingerprint(...Object.values(files)) };
}

function fingerprint(...files: string[]): string {
  const hash = createHash("sha256").update(`${process.platform}/${process.arch}\n`);
  for (const file of files) hash.update(file);
  return hash.digest("hex");
}

function validPort(port: number): boolean {
  return Number.isInteger(port) && port > 0 && port <= 65_535;
}
