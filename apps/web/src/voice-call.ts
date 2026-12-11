import { DEFAULT_SPEECH_VOICE, type LocalSpeechVoice, type Message } from "@skishes/protocol";
import { api, getState } from "./store.ts";
import { openMicrophone, type Playback } from "./voice-microphone.ts";
import { isEcho, isStopRequest, progressPhrase, ReplyReader, spokenText } from "./voice-speech.ts";

export type CallStatus =
  | "Connecting"
  | "Listening"
  | "Transcribing"
  | "Waiting for reply"
  | "Speaking";

type SpokenClip = { text: string; buffer: AudioBuffer };

type SpokenReply = {
  message: Message;
  speech: AbortController;
  reader: ReplyReader;
  playing: boolean;
  /** Whether the agent has said anything in this reply. */
  spoke: boolean;
  /** How many progress updates Skishes has spoken for this reply. */
  updates: number;
};

/** How much of the agent's audio to repeat after a pause, so that it resumes mid-word less often. */
const RESUME_OVERLAP_S = 0.2;
/** How long a room keeps echoing the agent's voice after playback stops. */
const ECHO_TAIL_MS = 350;
/** The first spoken update when the agent has said nothing, and the time between later ones. */
const FIRST_UPDATE_MS = 6_000;
const UPDATE_MS = 20_000;
const REVIEW_PROMPT = "I need your approval to continue. It's on the screen.";

export class LocalVoiceCall {
  readonly startedAt = Date.now();
  readonly id = crypto.randomUUID();
  private readonly lifetime = new AbortController();
  private readonly context = new AudioContext();
  /** Set while the agent's voice waits to learn whether the person talked over it. */
  private hold: { released: Promise<void>; release: () => void } | null = null;
  /** Stops each source that is playing now, to pause it. */
  private readonly sources = new Set<() => void>();
  private reply: SpokenReply | null = null;
  private queuedText = "";
  private sending = false;
  private microphone: Awaited<ReturnType<typeof openMicrophone>> | null = null;
  private recording = false;
  private transcribing = false;
  /** A short progress update that plays while the agent works. */
  private cue: { controller: AbortController; done: Promise<void> } | null = null;
  private readonly cueAudio = new Map<string, AudioBuffer>();
  /** What the agent said recently, to recognize its echo in the microphone. */
  private heard: { text: string; at: number }[] = [];
  private sounding = 0;
  private echoUntil = 0;
  private lastSoundAt = Date.now();
  private reviewNeeded = false;
  private reviewAnnounced = false;

  constructor(
    private readonly threadId: string,
    private readonly agentId: string,
    private readonly onStatus: (status: CallStatus) => void,
    private readonly onError: (error: unknown) => void,
  ) {}

  async start(): Promise<void> {
    const { signal } = this.lifetime;
    await this.context.resume();
    await api.checkLocalVoice(signal);
    this.microphone = await openMicrophone({
      context: this.context,
      signal,
      playback: () => this.playback(),
      onSpeech: (overPlayback) => {
        this.recording = true;
        this.cue?.controller.abort();
        if (overPlayback) {
          // Pause the agent until the transcript shows whether this was the person or an echo.
          this.pausePlayback();
          this.onStatus("Listening");
        } else {
          this.stopPlayback();
          this.onStatus("Listening");
        }
      },
      onUtterance: (audio, overPlayback) => void this.transcribe(audio, overPlayback).catch((error) => this.fail(error)),
      onEnded: () => this.fail(new Error("The microphone disconnected. Start the call again.")),
    });
    if (signal.aborted) return;
    this.onStatus("Listening");
    const ticks = setInterval(() => this.tick(), 500);
    signal.addEventListener("abort", () => clearInterval(ticks), { once: true });
  }

  setMuted(muted: boolean): void {
    this.microphone?.setMuted(muted);
    if (muted && this.recording) {
      this.recording = false;
      this.resumePlayback();
      void this.advance().catch((error) => this.fail(error));
    }
  }

  /** Stops the agent's voice. The agent keeps working on its reply. */
  interrupt(): void {
    this.cue?.controller.abort();
    if (!this.reply?.playing) return;
    this.stopPlayback();
    this.onStatus(this.reply.message.status === "streaming" ? "Waiting for reply" : "Listening");
  }

  /** Tells the call that the agent waits for the person to approve a request on the screen. */
  setReviewNeeded(needed: boolean): void {
    if (needed && !this.reviewNeeded) this.reviewAnnounced = false;
    this.reviewNeeded = needed;
  }

  close(): void {
    this.lifetime.abort();
    this.stopPlayback();
    void this.context.close().catch(() => {});
  }

  update(messages: readonly Message[]): void {
    const reply = this.reply;
    if (!reply || this.lifetime.signal.aborted) return;
    const updated = messages.find((message) => message.id === reply.message.id);
    if (updated) reply.message = updated;
    if (reply.message.status === "failed") {
      this.fail(new Error(reply.message.error ?? "The agent could not reply. Check the conversation."));
      return;
    }
    if (reply.message.status === "interrupted") this.stopPlayback();
    void this.advance().catch((error) => this.fail(error));
  }

  /** The agent's current voice, so that a change in its settings applies during the call. */
  private voice(): LocalSpeechVoice {
    return getState().agents.find((agent) => agent.id === this.agentId)?.voice ?? DEFAULT_SPEECH_VOICE;
  }

  private playback(): Playback {
    // While the agent is paused, the person is the only one talking.
    if (this.hold) return "silent";
    const active = this.reply?.playing || this.cue !== null || this.sounding > 0 || performance.now() < this.echoUntil;
    if (!active) return "silent";
    return getState().preferences.voiceInterruption === "tap" ? "uninterruptible" : "interruptible";
  }

  private async transcribe(audio: ArrayBuffer, overPlayback: boolean): Promise<void> {
    this.recording = false;
    if (this.transcribing || this.lifetime.signal.aborted) {
      if (overPlayback) this.resumePlayback();
      return;
    }
    this.transcribing = true;
    this.onStatus("Transcribing");
    try {
      const text = (await api.transcribeVoice(audio, this.lifetime.signal)).trim();
      if (overPlayback && isEcho(text, this.recentSpeech())) {
        this.microphone?.heardEcho();
        this.resumePlayback();
        if (this.reply?.playing) this.onStatus("Speaking");
      } else if (overPlayback && isStopRequest(text)) {
        // "Stop" over the agent works like the Stop button. The agent does not need to answer it.
        this.interrupt();
      } else if (text) {
        if (overPlayback) this.stopPlayback();
        this.queuedText = [this.queuedText, text].filter(Boolean).join(" ");
      }
    } finally {
      this.transcribing = false;
    }
    await this.advance();
  }

  private async advance(): Promise<void> {
    if (this.lifetime.signal.aborted || this.recording || this.transcribing || this.sending) return;
    if (this.queuedText) {
      if (this.reply?.message.status === "streaming") {
        this.onStatus("Waiting for reply");
        return;
      }
      const text = this.queuedText;
      this.queuedText = "";
      this.sending = true;
      this.stopPlayback();
      this.onStatus("Waiting for reply");
      try {
        const { assistantMessage } = await api.sendVoiceMessage(this.threadId, { text, voiceCallId: this.id });
        if (this.lifetime.signal.aborted) return;
        this.reply = {
          message: assistantMessage,
          speech: new AbortController(),
          reader: new ReplyReader(),
          playing: false,
          spoke: false,
          updates: 0,
        };
        this.lastSoundAt = Date.now();
      } finally {
        this.sending = false;
      }
      this.update(getState().messages[this.threadId] ?? []);
      return;
    }
    if (this.reply && !this.reply.speech.signal.aborted) {
      await this.speak(this.reply);
    } else {
      this.onStatus("Listening");
    }
  }

  private async speak(reply: SpokenReply): Promise<void> {
    if (reply.playing) return;
    const { signal } = reply.speech;
    reply.playing = true;
    let upcoming: Promise<SpokenClip | null> | null = null;
    try {
      while (!signal.aborted) {
        // Use the clip that was made during the last one, or make one now if the text was not ready then.
        const clip = (upcoming && await upcoming) ?? await this.nextClip(reply, signal);
        upcoming = null;
        if (!clip || signal.aborted) break;
        // Make the next clip while this one plays, so that sentences follow without a gap.
        upcoming = this.nextClip(reply, signal);
        upcoming.catch(() => {});
        // Let a progress update finish before the reply starts.
        await this.cue?.done;
        if (signal.aborted) return;
        this.onStatus("Speaking");
        reply.spoke = true;
        this.remember(clip.text);
        await this.play(clip.buffer, signal);
      }
      if (!signal.aborted) this.onStatus(reply.message.status === "streaming" ? "Waiting for reply" : "Listening");
    } catch (error) {
      if (!signal.aborted) throw error;
    } finally {
      reply.playing = false;
    }
  }

  /** Makes the audio for the reply's next piece of text, or returns null when no text is ready. */
  private async nextClip(reply: SpokenReply, signal: AbortSignal): Promise<SpokenClip | null> {
    for (;;) {
      const chunk = reply.reader.next(reply.message);
      if (!chunk) return null;
      const text = spokenText(chunk);
      if (!text) continue;
      const wav = await api.synthesizeVoice(text, this.voice(), signal);
      return { text, buffer: await this.context.decodeAudioData(wav) };
    }
  }

  /**
   * Keeps a person who is not looking at the screen informed while the agent works: a spoken
   * update when the agent has been quiet for a while, and a prompt when it needs approval.
   */
  private tick(): void {
    const reply = this.reply;
    if (!reply || reply.message.status !== "streaming" || reply.playing || this.cue) return;
    if (this.recording || this.transcribing || this.sending || this.queuedText) return;
    if (this.reviewNeeded) {
      if (!this.reviewAnnounced) {
        this.reviewAnnounced = true;
        this.say(REVIEW_PROMPT);
      }
      return;
    }
    // After the person stops a reply, Skishes stays quiet until the agent finishes.
    if (reply.speech.signal.aborted || !getState().preferences.voiceProgress) return;
    const started = reply.spoke || reply.updates > 0;
    if (Date.now() - this.lastSoundAt < (started ? UPDATE_MS : FIRST_UPDATE_MS)) return;
    this.say(progressPhrase(reply.message, reply.spoke ? reply.updates + 1 : reply.updates));
    reply.updates++;
  }

  private say(text: string): void {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, this.lifetime.signal]);
    const done = (async () => {
      const voice = this.voice();
      const key = `${voice}:${text}`;
      let buffer = this.cueAudio.get(key);
      if (!buffer) {
        buffer = await this.context.decodeAudioData(await api.synthesizeVoice(text, voice, signal));
        this.cueAudio.set(key, buffer);
      }
      if (signal.aborted) return;
      this.remember(text);
      await this.play(buffer, signal);
    })().catch(() => {
      // A missed update is not worth ending the call. The reply still plays.
    }).finally(() => {
      if (this.cue?.controller === controller) this.cue = null;
    });
    this.cue = { controller, done };
  }

  /** Plays a clip to its end. A pause stops it, and playback continues from there after the pause. */
  private async play(buffer: AudioBuffer, signal: AbortSignal): Promise<void> {
    let offset = 0;
    while (!signal.aborted && offset < buffer.duration) {
      if (this.hold) {
        await Promise.race([this.hold.released, aborted(signal)]);
        continue;
      }
      const played = await this.playFrom(buffer, offset, signal);
      offset = this.hold ? Math.max(0, offset + played - RESUME_OVERLAP_S) : buffer.duration;
    }
  }

  /** Plays a clip from `offset` seconds until it ends or stops. Returns how many seconds played. */
  private playFrom(buffer: AudioBuffer, offset: number, signal: AbortSignal): Promise<number> {
    return new Promise((resolve) => {
      const source = this.context.createBufferSource();
      source.buffer = buffer;
      source.connect(this.context.destination);
      const startedAt = this.context.currentTime;
      const stop = () => source.stop();
      signal.addEventListener("abort", stop, { once: true });
      this.sources.add(stop);
      this.sounding++;
      source.addEventListener("ended", () => {
        signal.removeEventListener("abort", stop);
        this.sources.delete(stop);
        source.disconnect();
        this.sounding--;
        this.echoUntil = performance.now() + ECHO_TAIL_MS;
        this.lastSoundAt = Date.now();
        resolve(this.context.currentTime - startedAt);
      }, { once: true });
      source.start(0, offset);
    });
  }

  private pausePlayback(): void {
    if (this.hold) return;
    let release = () => {};
    const released = new Promise<void>((resolve) => { release = resolve; });
    this.hold = { released, release };
    for (const stop of this.sources) stop();
  }

  private resumePlayback(): void {
    const hold = this.hold;
    this.hold = null;
    hold?.release();
  }

  private remember(text: string): void {
    const now = Date.now();
    this.heard = [...this.heard.filter((item) => now - item.at < 30_000), { text, at: now }];
  }

  private recentSpeech(): string {
    return this.heard.map((item) => item.text).join(" ");
  }

  private stopPlayback(): void {
    this.reply?.speech.abort();
    this.cue?.controller.abort();
    this.resumePlayback();
  }

  private fail(error: unknown): void {
    if (!this.lifetime.signal.aborted) this.onError(error);
  }
}

function aborted(signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) resolve();
    else signal.addEventListener("abort", () => resolve(), { once: true });
  });
}
