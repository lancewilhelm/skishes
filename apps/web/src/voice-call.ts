import type { Message } from "@staf/protocol";
import { api, getState } from "./store.ts";
import { openMicrophone } from "./voice-microphone.ts";

export type CallStatus =
  | "Connecting"
  | "Listening"
  | "Transcribing"
  | "Waiting for reply"
  | "Speaking";

type SpokenReply = {
  message: Message;
  speech: AbortController;
  offset: number;
  playing: boolean;
};

export class LocalVoiceCall {
  readonly startedAt = Date.now();
  readonly id = crypto.randomUUID();
  private readonly lifetime = new AbortController();
  private readonly context = new AudioContext();
  private reply: SpokenReply | null = null;
  private queuedText = "";
  private sending = false;
  private microphone: Awaited<ReturnType<typeof openMicrophone>> | null = null;
  private recording = false;
  private transcribing = false;

  constructor(
    private readonly threadId: string,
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
      onSpeech: () => {
        this.recording = true;
        this.stopPlayback();
        this.onStatus("Listening");
      },
      onUtterance: (audio) => void this.transcribe(audio).catch((error) => this.fail(error)),
      onEnded: () => this.fail(new Error("The microphone disconnected. Start the call again.")),
    });
    if (!signal.aborted) this.onStatus("Listening");
  }

  setMuted(muted: boolean): void {
    this.microphone?.setMuted(muted);
    if (muted && this.recording) {
      this.recording = false;
      void this.advance().catch((error) => this.fail(error));
    }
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

  private async transcribe(audio: ArrayBuffer): Promise<void> {
    this.recording = false;
    if (this.transcribing || this.lifetime.signal.aborted) return;
    this.transcribing = true;
    this.onStatus("Transcribing");
    try {
      const text = (await api.transcribeVoice(audio, this.lifetime.signal)).trim();
      if (text) this.queuedText = [this.queuedText, text].filter(Boolean).join(" ");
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
          offset: 0,
          playing: false,
        };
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
    try {
      while (!signal.aborted) {
        const chunk = nextSpeech(reply.message, reply.offset);
        if (!chunk) break;
        reply.offset += chunk.length;
        const text = spokenText(chunk);
        if (!text) continue;
        const wav = await api.synthesizeVoice(text, signal);
        if (signal.aborted) return;
        const buffer = await this.context.decodeAudioData(wav);
        if (signal.aborted) return;
        this.onStatus("Speaking");
        await this.play(buffer, signal);
      }
      if (!signal.aborted) this.onStatus(reply.message.status === "streaming" ? "Waiting for reply" : "Listening");
    } catch (error) {
      if (!signal.aborted) throw error;
    } finally {
      reply.playing = false;
    }
  }

  private play(buffer: AudioBuffer, signal: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      const source = this.context.createBufferSource();
      source.buffer = buffer;
      source.connect(this.context.destination);
      const stop = () => source.stop();
      signal.addEventListener("abort", stop, { once: true });
      source.addEventListener("ended", () => {
        signal.removeEventListener("abort", stop);
        source.disconnect();
        resolve();
      }, { once: true });
      source.start();
    });
  }

  private stopPlayback(): void {
    this.reply?.speech.abort();
  }

  private fail(error: unknown): void {
    if (!this.lifetime.signal.aborted) this.onError(error);
  }
}

function nextSpeech(message: Message, offset: number): string {
  const rest = message.text.slice(offset);
  const sentence = /[.!?](?:["'”)]*)(?=\s)|\n\n/.exec(rest);
  if (sentence && sentence.index < 360) return rest.slice(0, sentence.index + sentence[0].length);
  if (rest.length > 360) {
    const space = rest.lastIndexOf(" ", 360);
    return rest.slice(0, space > 200 ? space : 360);
  }
  return message.status === "streaming" ? "" : rest;
}

function spokenText(text: string): string {
  return text
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[*_`#~]/g, "")
    .trim();
}
