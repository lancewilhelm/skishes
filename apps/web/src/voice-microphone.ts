import { END_FRAMES, FRAME_MS, LEAD_FRAMES, SpeechGate, type Playback } from "./voice-gate.ts";

export type { Playback } from "./voice-gate.ts";

const MAX_FRAMES = 19_600 / FRAME_MS;

export async function openMicrophone({
  context,
  signal,
  playback,
  onSpeech,
  onUtterance,
  onEnded,
}: {
  context: AudioContext;
  signal: AbortSignal;
  playback: () => Playback;
  /** `overPlayback` is true when the person started talking while the agent's voice played. */
  onSpeech: (overPlayback: boolean) => void;
  onUtterance: (audio: ArrayBuffer, overPlayback: boolean) => void;
  onEnded: () => void;
}): Promise<{ heardEcho(): void; setMuted(muted: boolean): void }> {
  await context.audioWorklet.addModule("/voice-capture.js");
  signal.throwIfAborted();
  const stream = await requestMicrophone(signal);
  const tracks = stream.getAudioTracks();
  if (signal.aborted) {
    tracks.forEach((track) => track.stop());
    signal.throwIfAborted();
  }
  signal.addEventListener("abort", () => tracks.forEach((track) => track.stop()), { once: true });

  const source = context.createMediaStreamSource(stream);
  const capture = new AudioWorkletNode(context, "skishes-voice-capture");
  const silent = context.createGain();
  silent.gain.value = 0;
  source.connect(capture).connect(silent).connect(context.destination);
  for (const track of tracks) track.addEventListener("ended", onEnded);
  capture.addEventListener("processorerror", onEnded);
  signal.addEventListener("abort", () => {
    capture.port.close();
    source.disconnect();
    capture.disconnect();
    silent.disconnect();
  }, { once: true });

  let leading: Float32Array[] = [];
  let utterance: Float32Array[] | null = null;
  let overPlayback = false;
  let muted = false;
  const gate = new SpeechGate();
  capture.port.onmessage = ({ data }: MessageEvent<unknown>) => {
    if (!(data instanceof Float32Array) || muted || signal.aborted) return;
    const rms = Math.sqrt(data.reduce((sum, sample) => sum + sample * sample, 0) / data.length);
    const state = playback();
    const event = gate.next(rms, state);
    if (utterance) {
      utterance.push(data);
      if (event === "end" || utterance.length >= MAX_FRAMES) {
        // Keep a little of the silence that ended the utterance.
        const frames = event === "end" ? utterance.slice(0, utterance.length - (END_FRAMES - 2)) : utterance;
        utterance = null;
        gate.reset();
        onUtterance(encodePcm(frames, context.sampleRate), overPlayback);
      }
      return;
    }
    leading.push(data);
    if (leading.length > LEAD_FRAMES) leading.shift();
    if (event === "start") {
      utterance = leading;
      leading = [];
      overPlayback = state !== "silent";
      onSpeech(overPlayback);
    }
  };
  return {
    heardEcho: () => gate.heardEcho(),
    setMuted(next) {
      muted = next;
      for (const track of tracks) track.enabled = !muted;
      leading = [];
      utterance = null;
      gate.reset();
    },
  };
}

async function requestMicrophone(signal: AbortSignal): Promise<MediaStream> {
  try {
    try {
      return await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
    } catch (error) {
      // A browser can reject the requested audio settings even when its default microphone works.
      if (!(error instanceof DOMException) || !["NotFoundError", "OverconstrainedError"].includes(error.name)) {
        throw error;
      }
      signal.throwIfAborted();
      return await navigator.mediaDevices.getUserMedia({ audio: true });
    }
  } catch (error) {
    if (!(error instanceof DOMException)) throw error;
    switch (error.name) {
      case "NotAllowedError":
      case "SecurityError":
        throw new Error("Allow microphone access for Skishes in your browser, then try again.");
      case "NotFoundError":
      case "OverconstrainedError":
        throw new Error("This browser could not find a microphone. Select a connected microphone or open Skishes in Chrome.");
      case "NotReadableError":
      case "AbortError":
        throw new Error("This browser could not start the microphone. Reconnect it or choose a different input, then try again.");
      default:
        throw error;
    }
  }
}

/** Average source samples into 16 kHz mono, signed little-endian PCM. */
function encodePcm(frames: Float32Array[], rate: number): ArrayBuffer {
  const input = new Float32Array(frames.reduce((sum, frame) => sum + frame.length, 0));
  let offset = 0;
  for (const frame of frames) {
    input.set(frame, offset);
    offset += frame.length;
  }
  const ratio = rate / 16_000;
  const count = Math.floor(input.length / ratio);
  const audio = new DataView(new ArrayBuffer(count * 2));
  for (let i = 0; i < count; i++) {
    const first = Math.floor(i * ratio);
    const end = Math.max(first + 1, Math.floor((i + 1) * ratio));
    let sum = 0;
    for (let j = first; j < end; j++) sum += input[j] ?? 0;
    const sample = Math.max(-1, Math.min(1, sum / (end - first)));
    audio.setInt16(i * 2, Math.round(sample * 32767), true);
  }
  return audio.buffer;
}
