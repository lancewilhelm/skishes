const FRAME_MS = 40;
const START_FRAMES = 3;
const END_FRAMES = 16;
const MAX_FRAMES = 19_600 / FRAME_MS;
const SPEECH_LEVEL = 0.015;
/**
 * While the agent's voice plays, its echo from a speaker reaches the microphone even with the
 * browser's echo cancellation on. Speech must then last longer and be well above the level
 * that the echo usually reaches.
 */
const PLAYBACK_START_FRAMES = 8;
const ECHO_MARGIN = 2.5;

/** Whether the agent's voice is playing, and whether the person may talk over it. */
export type Playback = "silent" | "interruptible" | "uninterruptible";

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
}): Promise<{ setMuted(muted: boolean): void }> {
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
  const capture = new AudioWorkletNode(context, "staf-voice-capture");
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
  let loud = 0;
  let quiet = 0;
  let muted = false;
  // The usual level of the agent's echo in the microphone. It adapts during playback.
  let echo = SPEECH_LEVEL * 2;
  capture.port.onmessage = ({ data }: MessageEvent<unknown>) => {
    if (!(data instanceof Float32Array) || muted || signal.aborted) return;
    const rms = Math.sqrt(data.reduce((sum, sample) => sum + sample * sample, 0) / data.length);
    const state = playback();
    const level = state === "silent" ? SPEECH_LEVEL : Math.max(SPEECH_LEVEL * 2, echo * ECHO_MARGIN);
    if (utterance) {
      utterance.push(data);
      quiet = rms >= level ? 0 : quiet + 1;
      if (quiet >= END_FRAMES || utterance.length >= MAX_FRAMES) {
        const frames = utterance.slice(0, utterance.length - Math.max(0, quiet - 2));
        utterance = null;
        loud = 0;
        quiet = 0;
        onUtterance(encodePcm(frames, context.sampleRate), overPlayback);
      }
      return;
    }
    // Clamping keeps the person's voice from raising the estimate fast enough to hide it.
    if (state !== "silent") echo += (Math.min(rms, level) - echo) * 0.05;
    leading.push(data);
    if (leading.length > PLAYBACK_START_FRAMES + 3) leading.shift();
    if (state === "uninterruptible") {
      loud = 0;
      return;
    }
    loud = rms >= level ? loud + 1 : 0;
    if (loud >= (state === "silent" ? START_FRAMES : PLAYBACK_START_FRAMES)) {
      utterance = leading.slice(-(loud + 3));
      leading = [];
      overPlayback = state !== "silent";
      onSpeech(overPlayback);
    }
  };
  return {
    setMuted(next) {
      muted = next;
      for (const track of tracks) track.enabled = !muted;
      leading = [];
      utterance = null;
      loud = quiet = 0;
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
        throw new Error("Allow microphone access for Staf in your browser, then try again.");
      case "NotFoundError":
      case "OverconstrainedError":
        throw new Error("This browser could not find a microphone. Select a connected microphone or open Staf in Chrome.");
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
