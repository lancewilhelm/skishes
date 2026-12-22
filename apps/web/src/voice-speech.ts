import { type Activity, type ActivityKind, type CustomEmoji, type Message, splitCustomEmoji } from "@skishes/protocol";

const MAX_CHUNK = 360;

/**
 * Reads a streaming reply aloud in pieces. When a tool starts, the loop moves the text that
 * the agent wrote so far into a note step and starts the answer again. The reader follows
 * that move, so it neither repeats the note nor skips the start of the new answer.
 */
export class ReplyReader {
  /** The start of the current answer that the reader already returned. */
  private taken = "";
  /** How many note steps the reader has handled. */
  private notes = 0;
  /** The unread end of a note step. A note step is complete, so all of it can be read. */
  private pending = "";

  /** Returns the next piece to speak, or "" when the reader must wait for more text. */
  next(message: Pick<Message, "text" | "status" | "activities">): string {
    for (;;) {
      if (this.pending) {
        const chunk = nextChunk(this.pending, true);
        this.pending = this.pending.slice(chunk.length);
        return chunk;
      }
      const notes = message.activities.filter((activity) => activity.kind === "note");
      if (notes.length > this.notes) {
        const full = noteText(notes[this.notes++]!);
        const said = this.taken.trim();
        this.taken = "";
        this.pending = !said ? full : full.startsWith(said) ? full.slice(said.length) : "";
        continue;
      }
      // The answer started again, and its note step has not arrived yet.
      if (!message.text.startsWith(this.taken)) return "";
      const chunk = nextChunk(message.text.slice(this.taken.length), message.status !== "streaming");
      this.taken += chunk;
      return chunk;
    }
  }
}

function noteText(note: Activity): string {
  return (note.detail ?? note.title).trim();
}

/** Returns the next sentence, or a long run of text cut at a space. Waits for more text otherwise. */
function nextChunk(rest: string, complete: boolean): string {
  const sentence = /[.!?](?:["'”)]*)(?=\s)|\n\n/.exec(rest);
  if (sentence && sentence.index < MAX_CHUNK) return rest.slice(0, sentence.index + sentence[0].length);
  if (rest.length > MAX_CHUNK) {
    const space = rest.lastIndexOf(" ", MAX_CHUNK);
    return rest.slice(0, space > 200 ? space : MAX_CHUNK);
  }
  return complete ? rest : "";
}

/** Removes Markdown marks and the names of custom emoji so that the voice does not read them. */
export function spokenText(text: string, emoji: readonly Pick<CustomEmoji, "name">[] = []): string {
  return splitCustomEmoji(text, emoji)
    .filter((part) => typeof part === "string")
    .join("")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/g, "a link")
    .replace(/(^|[\s([{])@(?=\p{L})/gu, "$1")
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+/gm, "")
    .replace(/[*_`#~|]/g, "")
    .trim();
}

const STOP_WORDS = /\b(?:stop|wait|hold on|hang on|pause|cancel|never mind|nevermind|shut up|quiet)\b/;

/**
 * Whether a transcript heard during playback is most likely the agent's own voice from the
 * speaker. Most of its words must match what the agent just said. Words that ask the agent
 * to stop always count as the person.
 */
export function isEcho(heard: string, spoken: string): boolean {
  const text = heard.toLowerCase();
  const words = text.match(/[\p{L}\p{N}']+/gu) ?? [];
  if (!words.length) return true;
  if (STOP_WORDS.test(text)) return false;
  const said = new Set(spoken.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? []);
  return words.filter((word) => said.has(word)).length / words.length >= 0.7;
}

const STOP_REQUEST_WORDS = new Set([
  "stop", "wait", "hold", "hang", "on", "pause", "cancel", "shut", "up", "quiet", "enough", "never", "mind", "nevermind", "shh",
  "okay", "ok", "please", "alright", "all", "right", "that's", "thats", "hey", "um", "uh", "oh", "no",
]);

/**
 * Whether a transcript only asks the agent to stop talking, such as "Okay, stop." Said over
 * the agent, it works like the Stop button, so the agent does not answer it.
 */
export function isStopRequest(heard: string): boolean {
  const text = heard.toLowerCase();
  const words = text.match(/[\p{L}\p{N}']+/gu) ?? [];
  return words.length > 0 && STOP_WORDS.test(text) && words.every((word) => STOP_REQUEST_WORDS.has(word));
}

const STEP_PHRASES: Record<ActivityKind, string> = {
  search: "I'm searching the web.",
  page: "I'm reading a page.",
  command: "I'm running a command.",
  file: "I'm working with some files.",
  agent: "I'm checking with another Skish.",
  tool: "I'm using a tool.",
  note: "",
  reasoning: "I'm thinking it through.",
  other: "",
};
const STILL = ["Still working on it.", "Still on it.", "Still going."];

/**
 * A short spoken update while the agent works and says nothing. The first one says that the
 * agent is working. Later ones say what it is doing now, from its newest running step.
 */
export function progressPhrase(message: Pick<Message, "activities">, count: number): string {
  if (count === 0) return "One moment.";
  const step = message.activities.findLast((activity) => activity.status === "running");
  const doing = step ? STEP_PHRASES[step.kind] : "";
  return [STILL[(count - 1) % STILL.length], doing].filter(Boolean).join(" ");
}
