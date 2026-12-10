/** Whether the agent's voice is playing, and whether the person may talk over it. */
export type Playback = "silent" | "interruptible" | "uninterruptible";

/** The microphone delivers 40 ms frames. */
export const FRAME_MS = 40;
/** How many quiet frames end an utterance. */
export const END_FRAMES = 16;
/** How many frames before the start of speech an utterance keeps. */
export const LEAD_FRAMES = 9;

const SPEECH_LEVEL = 0.015;
/** With the agent silent, speech starts after this many loud frames in a row. */
const START_FRAMES = 3;
/**
 * While the agent speaks, speech starts when this many of the last few frames are loud and
 * one of them is 2.5 times as loud as needed. Counting within a window, rather than in a row,
 * lets a short word such as "stop" through: it has only a few loud frames, with a quiet one
 * at the "t". The agent's echo rarely has such a peak above its usual level.
 */
const PLAYBACK_WINDOW = 6;
const PLAYBACK_LOUD = 3;
const PLAYBACK_PEAK = 2.5;
/** While the agent speaks, speech must be this much louder than its echo in the microphone. */
const ECHO_MARGIN = 2.5;
/**
 * The browser's echo cancellation needs a few seconds of the agent's voice to adjust, and so
 * does the echo estimate. During the call's first 3 seconds of playback, speech must be up
 * to twice as loud. The extra margin shrinks to nothing over those seconds.
 */
const WARMUP_FRAMES = 3_000 / FRAME_MS;
/** After an echo, speech must beat the echo's peak by this much. */
const LEARNED_MARGIN = 1.2;
/** The learned echo level halves after about 14 seconds of the agent's voice. */
const LEARNED_DECAY = 0.998;

/**
 * Decides when the person starts and stops talking, one microphone frame at a time.
 * While the agent's voice plays, it measures how loud the agent's echo is in the
 * microphone and needs speech well above it. With headphones the echo is close to
 * nothing, so the person can interrupt at a normal speaking level.
 */
export class SpeechGate {
  /** The usual level of the agent's echo in the microphone. It adapts during playback. */
  private echo = SPEECH_LEVEL;
  /** A level that a confirmed echo reached, which speech during playback must beat. */
  private learned = 0;
  /** Frames of playback heard so far in the call. */
  private played = 0;
  private loud = 0;
  /** The last few frames' levels, as multiples of the level that counts as loud. */
  private recent: number[] = [];
  /** The loudest frame in the window that started the current utterance. */
  private startPeak = 0;
  private quiet = 0;
  private speaking = false;

  /** Reads one frame's RMS level. Returns "start" when speech begins and "end" when it ends. */
  next(rms: number, playback: Playback): "start" | "end" | null {
    const level = playback === "silent" ? SPEECH_LEVEL : this.playbackLevel();
    if (this.speaking) {
      this.quiet = rms >= level ? 0 : this.quiet + 1;
      if (this.quiet < END_FRAMES) return null;
      this.reset();
      return "end";
    }
    // Clamping keeps the person's voice from raising the estimate fast enough to hide it.
    if (playback !== "silent") {
      this.echo += (Math.min(rms, level) - this.echo) * 0.05;
      this.learned *= LEARNED_DECAY;
      this.played++;
    }
    if (playback === "uninterruptible") {
      this.loud = 0;
      this.recent = [];
      return null;
    }
    this.loud = rms >= level ? this.loud + 1 : 0;
    this.recent = [...this.recent.slice(1 - PLAYBACK_WINDOW), rms / level];
    const started = playback === "silent"
      ? this.loud >= START_FRAMES
      : this.recent.filter((ratio) => ratio >= 1).length >= PLAYBACK_LOUD
        && Math.max(...this.recent) >= PLAYBACK_PEAK;
    if (!started) return null;
    const peak = Math.max(...this.recent) * level;
    this.reset();
    this.startPeak = playback === "silent" ? 0 : peak;
    this.speaking = true;
    return "start";
  }

  /**
   * Records that the last utterance over the agent was its own echo, such as when a hand
   * cupped around the phone sends the speaker's sound into the microphone. Until the
   * learned level fades, speech must be louder than that echo's peak.
   */
  heardEcho(): void {
    this.learned = Math.max(this.learned, (this.startPeak * LEARNED_MARGIN) / PLAYBACK_PEAK);
  }

  private playbackLevel(): number {
    const warmup = 1 + Math.max(0, 1 - this.played / WARMUP_FRAMES);
    return Math.max(SPEECH_LEVEL, this.echo * ECHO_MARGIN * warmup, this.learned);
  }

  /** Forgets the current utterance, such as after a mute. Keeps the echo level. */
  reset(): void {
    this.speaking = false;
    this.quiet = 0;
    this.loud = 0;
    this.recent = [];
  }
}
