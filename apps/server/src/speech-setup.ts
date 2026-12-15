import { createHash, randomUUID } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { SpeechDevice, SpeechSetup, SpeechSetupState } from "@skishes/protocol";
import script from "../../../scripts/local-voice.py" with { type: "text" };
import lock from "../../../scripts/local-voice.py.lock" with { type: "text" };
import cudaScript from "../../../scripts/local-voice-cuda.py" with { type: "text" };
import cudaLock from "../../../scripts/local-voice-cuda.py.lock" with { type: "text" };
import { ChatError } from "./chat.ts";

const builds = {
  cpu: { name: "local-voice.py", script, lock, revision: fingerprint(script, lock) },
  cuda: { name: "local-voice-cuda.py", script: cudaScript, lock: cudaLock, revision: fingerprint(script, cudaScript, cudaLock) },
};
const START_TIMEOUT_MS = 45_000;
const INSTALL_TIMEOUT_MS = 30 * 60_000;
const LOG_HINT = "See speech/setup.log in the Skishes data folder.";

interface SpeechEndpoint {
  url: string;
  token: string;
}

interface RunningSpeechWorker {
  endpoint: Promise<SpeechEndpoint>;
  exited: Promise<number>;
  retirement?: ReturnType<typeof setTimeout>;
  stop(): void;
}

type InstallStatus = Extract<SpeechSetupState, { state: "installing" | "failed" }>;

export class SpeechWorker {
  private readonly directory: string;
  private readonly lifetime = new AbortController();
  private readonly externalPort = process.env.SKISHES_VOICE_PORT;
  private setup: InstallStatus | null = null;
  private installation: Promise<void> | null = null;
  private readonly workers = new Map<SpeechDevice, RunningSpeechWorker>();

  constructor(home: string) {
    this.directory = resolve(home, "speech");
  }

  async status(): Promise<SpeechSetup> {
    if (this.externalPort) {
      const unavailable = (reason: string): SpeechSetup => ({ state: "unavailable", reason, activeDevice: null, cudaAvailable: false });
      const endpoint = this.externalEndpoint();
      if (!endpoint) return unavailable("Set SKISHES_VOICE_PORT to a valid port on the Skishes host.");
      try {
        const health = await fetch(`${endpoint.url}/health`, {
          headers: { "x-skishes-voice-worker": endpoint.token },
          redirect: "error",
          signal: AbortSignal.timeout(1_500),
        });
        if (health.status === 204) return { state: "ready", activeDevice: "external", cudaAvailable: false };
        await health.body?.cancel();
      } catch {
        // The host owner manages this worker outside Skishes.
      }
      return unavailable("Start the speech worker configured on the Skishes host.");
    }
    const activeDevice = this.activeDevice();
    const cudaAvailable = this.hasCuda();
    const host = { activeDevice, cudaAvailable };
    if (this.setup?.state === "installing") return { ...host, ...this.setup };
    if (!Bun.which("uv")) return { ...host, state: "unavailable", reason: "Install uv on the Skishes host and reopen Labs." };
    if (activeDevice === "cuda" && !cudaAvailable) {
      return { ...host, state: "failed", target: "cuda", reason: "The NVIDIA GPU is unavailable. Choose CPU to switch playback." };
    }
    return { ...host, ...(this.setup ?? { state: activeDevice ? "ready" : "missing" }) };
  }

  async install(device: SpeechDevice): Promise<SpeechSetup> {
    if (this.externalPort || this.installation || this.lifetime.signal.aborted) return this.status();
    if (device === "cuda" && !this.hasCuda()) throw new ChatError(400, "CUDA playback needs an NVIDIA GPU on a supported Linux host.");
    const uv = Bun.which("uv");
    if (!uv || (device === this.activeDevice() && !this.setup)) return this.status();

    const download = !this.isInstalled(device) || (this.setup?.state === "failed" && this.setup.target === device);
    this.setup = { state: "installing", target: device, step: download ? "download" : "verify" };
    this.installation = this.installModels(uv, device, download).catch(() => {
      const detail = this.setup?.state === "installing" && this.setup.step === "verify"
        ? "Speech failed its transcription and playback check."
        : "Skishes could not install the speech dependencies and models.";
      this.setup = { state: "failed", target: device, reason: `${detail} ${LOG_HINT}` };
    }).finally(() => {
      this.installation = null;
    });
    return this.status();
  }

  async endpoint(): Promise<SpeechEndpoint> {
    if (this.lifetime.signal.aborted) throw new ChatError(503, "Skishes is shutting down.");
    if (this.externalPort) {
      const endpoint = this.externalEndpoint();
      if (!endpoint) throw new ChatError(503, "Set SKISHES_VOICE_PORT to a valid port on the Skishes host.");
      return endpoint;
    }
    const device = this.activeDevice();
    if (!device) {
      throw new ChatError(503, "The host owner sets up local speech in Settings → Host features. Set it up before starting a call.");
    }
    const existing = this.workers.get(device);
    if (existing) return existing.endpoint;
    const uv = Bun.which("uv");
    if (!uv) throw new ChatError(503, "Install uv on the Skishes host to start local speech.");

    const readyPath = join(this.directory, `port-${randomUUID()}`);
    const token = randomUUID();
    try {
      const proc = this.spawn(uv, device, ["--port", "0", "--ready-file", readyPath], { token });
      const stop = () => { proc.stdin?.end(); proc.kill(); };
      const worker: RunningSpeechWorker = {
        endpoint: this.waitForPort(readyPath, proc, token).then((endpoint) => {
          if (this.setup?.state === "failed" && this.setup.target === device) this.setup = null;
          return endpoint;
        }, () => {
          stop();
          throw this.startFailed(device);
        }),
        exited: proc.exited,
        stop,
      };
      this.workers.set(device, worker);
      void proc.exited.then(() => { if (this.workers.get(device) === worker) this.workers.delete(device); });
      return worker.endpoint;
    } catch {
      throw this.startFailed(device);
    }
  }

  async stop(): Promise<void> {
    this.lifetime.abort();
    await Promise.allSettled([this.installation, ...Array.from(this.workers.values(), (worker) => worker.exited)]);
  }

  private externalEndpoint(): SpeechEndpoint | null {
    const port = Number(this.externalPort);
    return validPort(port) ? { url: `http://127.0.0.1:${port}`, token: "1" } : null;
  }

  private hasCuda(): boolean {
    return process.platform === "linux" && process.arch === "x64" && existsSync("/dev/nvidiactl");
  }

  private activeDevice(): SpeechDevice | null {
    const device = this.readMarker("device");
    return (device === "cpu" || device === "cuda") && this.isInstalled(device) ? device : null;
  }

  private readMarker(file: string): string | null {
    try {
      return readFileSync(join(this.directory, file), "utf8");
    } catch {
      return null;
    }
  }

  private isInstalled(device: SpeechDevice): boolean {
    return this.readMarker(`ready-${device}`) === builds[device].revision;
  }

  private async writeFile(file: string, value: string): Promise<void> {
    const path = join(this.directory, file);
    await Bun.write(`${path}.tmp`, value);
    renameSync(`${path}.tmp`, path);
  }

  private async installModels(uv: string, device: SpeechDevice, download: boolean): Promise<void> {
    mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    const build = builds[device];
    if (download) {
      await this.writeFile("local-voice.py", script);
      if (device === "cuda") await this.writeFile(build.name, build.script);
      await this.writeFile(`${build.name}.lock`, build.lock);
      const installer = this.spawn(uv, device, ["--download"], { download: true });
      if (await installer.exited !== 0) throw new Error("Speech installation failed.");
      this.setup = { state: "installing", target: device, step: "verify" };
    }
    const check = this.spawn(uv, device, ["--check"], {});
    if (await check.exited !== 0) throw new Error("Speech check failed.");
    const previous = this.activeDevice();
    await this.writeFile(`ready-${device}`, build.revision);
    await this.writeFile("device", device);
    this.setup = null;
    clearTimeout(this.workers.get(device)?.retirement);
    if (previous && previous !== device) this.retire(previous);
  }

  private retire(device: SpeechDevice): void {
    const worker = this.workers.get(device);
    if (!worker) return;
    // Allow startup and any requests already using this worker to finish.
    clearTimeout(worker.retirement);
    worker.retirement = setTimeout(() => {
      if (this.activeDevice() !== device && this.workers.get(device) === worker) worker.stop();
    }, 80_000).unref();
  }

  private spawn(uv: string, device: SpeechDevice, args: string[], options: { download?: boolean; token?: string }) {
    const log = openSync(join(this.directory, "setup.log"), "a", 0o600);
    try {
      return Bun.spawn([
        uv, "run", "--no-config", "--locked", "--python", "3.12",
        ...(options.download ? [] : ["--offline"]),
        "--script", join(this.directory, builds[device].name),
        "--models", join(this.directory, "models"), "--device", device, ...args,
      ], {
        cwd: this.directory,
        env: {
          HOME: homedir(),
          PATH: process.env.PATH,
          HF_HOME: join(this.directory, "huggingface"),
          UV_CACHE_DIR: join(this.directory, "uv-cache"),
          CUDA_VISIBLE_DEVICES: process.env.CUDA_VISIBLE_DEVICES,
          ...(options.token ? { SKISHES_SPEECH_TOKEN: options.token } : {}),
        },
        stdin: options.token ? "pipe" : "ignore",
        stdout: log,
        stderr: log,
        signal: options.token ? this.lifetime.signal : AbortSignal.any([
          this.lifetime.signal, AbortSignal.timeout(options.download ? INSTALL_TIMEOUT_MS : START_TIMEOUT_MS),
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

  private startFailed(device: SpeechDevice): ChatError {
    if (!this.installation && this.activeDevice() === device) {
      this.setup = { state: "failed", target: device, reason: `Skishes could not start local speech. ${LOG_HINT}` };
    }
    return new ChatError(503, "Skishes could not start local speech. The host owner can retry setup in Settings → Host features.");
  }
}

function fingerprint(...files: string[]): string {
  const hash = createHash("sha256").update(`${process.platform}/${process.arch}\n`);
  for (const file of files) hash.update(file);
  return hash.digest("hex");
}

function validPort(port: number): boolean {
  return Number.isInteger(port) && port > 0 && port <= 65_535;
}
