import { describe, expect, test } from "bun:test";
import type { Activity, Message } from "@skishes/protocol";
import { SpeechGate, type Playback } from "../../web/src/voice-gate.ts";
import { isEcho, isStopRequest, progressPhrase, ReplyReader, spokenText } from "../../web/src/voice-speech.ts";

type Reply = Pick<Message, "text" | "status" | "activities">;

function readAll(reader: ReplyReader, message: Reply): string[] {
  const chunks: string[] = [];
  for (let chunk = reader.next(message); chunk; chunk = reader.next(message)) chunks.push(chunk);
  return chunks;
}

function note(id: string, text: string): Activity {
  return { id, kind: "note", title: text, status: "done", startedAt: 0 };
}

describe("ReplyReader", () => {
  test("reads whole sentences while the reply streams, and the rest when it ends", () => {
    const reader = new ReplyReader();
    expect(readAll(reader, { text: "Sure. The forecast is", status: "streaming", activities: [] })).toEqual(["Sure."]);
    expect(readAll(reader, { text: "Sure. The forecast is sunny", status: "complete", activities: [] }))
      .toEqual([" The forecast is sunny"]);
  });

  test("reads a preamble once and then the start of the answer after a tool call", () => {
    const reader = new ReplyReader();
    // The preamble streams and is read before the tool starts.
    expect(readAll(reader, { text: "Let me check. ", status: "streaming", activities: [] })).toEqual(["Let me check."]);
    // The loop moves it into a note step and starts the answer again.
    expect(readAll(reader, { text: "", status: "streaming", activities: [note("note-1", "Let me check.")] })).toEqual([]);
    expect(readAll(reader, {
      text: "It is sunny. Highs near 20.",
      status: "complete",
      activities: [note("note-1", "Let me check.")],
    })).toEqual(["It is sunny.", " Highs near 20."]);
  });

  test("reads a preamble that moved into a note step before the reader saw it", () => {
    const reader = new ReplyReader();
    expect(readAll(reader, {
      text: "Found it.",
      status: "complete",
      activities: [note("note-1", "Let me look that up."), { ...note("search-1", "Searched"), kind: "search" }],
    })).toEqual(["Let me look that up.", "Found it."]);
  });

  test("reads the unread end of a preamble", () => {
    const reader = new ReplyReader();
    expect(readAll(reader, { text: "Okay. I'll look", status: "streaming", activities: [] })).toEqual(["Okay."]);
    expect(readAll(reader, { text: "", status: "streaming", activities: [note("note-1", "Okay. I'll look it up.")] }))
      .toEqual([" I'll look it up."]);
  });
});

describe("spoken text", () => {
  test("leaves out Markdown, list markers, and addresses", () => {
    expect(spokenText("- **Bold** see [the docs](https://x.test) or https://y.test/z")).toBe("Bold see the docs or a link");
    expect(spokenText("Ask @Nora Quinn at nora@example.com")).toBe("Ask Nora Quinn at nora@example.com");
  });

  test("leaves out custom emoji, but not a name that is not one", () => {
    const emoji = [{ name: "party_parrot" }];
    expect(spokenText("Done. :party_parrot:", emoji)).toBe("Done.");
    expect(spokenText(":party_parrot:", emoji)).toBe("");
    expect(spokenText("Set :key: at 10:30:45", emoji)).toBe("Set :key: at 10:30:45");
  });
});

describe("echo check", () => {
  const said = "The forecast for Lisbon is sunny with highs near twenty degrees.";

  test("treats the agent's own words as echo", () => {
    expect(isEcho("forecast for Lisbon is sunny", said)).toBe(true);
    expect(isEcho("", said)).toBe(true);
  });

  test("treats new words and requests to stop as the person", () => {
    expect(isEcho("what about Porto tomorrow", said)).toBe(false);
    expect(isEcho("wait, the forecast", said)).toBe(false);
  });
});

describe("progress updates", () => {
  test("says the agent is working, then what it is doing", () => {
    const searching: Activity = { id: "s", kind: "search", title: "Searching", status: "running", startedAt: 0 };
    expect(progressPhrase({ activities: [] }, 0)).toBe("One moment.");
    expect(progressPhrase({ activities: [searching] }, 1)).toBe("Still working on it. I'm searching the web.");
    expect(progressPhrase({ activities: [{ ...searching, status: "done" }] }, 2)).toBe("Still on it.");
  });
});

describe("stop requests", () => {
  test("recognizes a short request to stop", () => {
    for (const heard of ["Stop.", "Okay, stop.", "Wait!", "Hold on.", "OK please stop"]) expect(isStopRequest(heard)).toBe(true);
  });

  test("leaves a question or instruction for the agent", () => {
    for (const heard of ["Stop, what about Porto?", "Wait, use metric units", "Okay.", ""]) expect(isStopRequest(heard)).toBe(false);
  });
});

/** The frame levels of a spoken "Stop.", relative to its loudest frame. The "t" makes a quiet frame. */
const STOP_SHAPE = [0.06, 0.24, 0.21, 0.06, 1, 0.77, 0.38, 0.15, 0.02, 0.09, 0.08, 0.02];

function feed(gate: SpeechGate, levels: number[], playback: Playback): Array<"start" | "end" | null> {
  return levels.map((level) => gate.next(level, playback));
}

describe("speech gate", () => {
  test("with headphones, a normal \"stop\" interrupts the agent", () => {
    const gate = new SpeechGate();
    // Three seconds of playback that the microphone barely hears.
    expect(feed(gate, Array(75).fill(0.002), "interruptible")).not.toContain("start");
    expect(feed(gate, STOP_SHAPE.map((x) => x * 0.08), "interruptible")).toContain("start");
  });

  test("on a speaker, the agent's echo does not interrupt it, but the person's voice does", () => {
    const gate = new SpeechGate();
    // Three seconds of echo that rises and falls like speech.
    const echo = Array.from({ length: 75 }, (_, i) => (i % 3 === 2 ? 0.015 : 0.05));
    feed(gate, echo, "interruptible");
    expect(feed(gate, echo, "interruptible")).not.toContain("start");
    expect(feed(gate, STOP_SHAPE.map((x) => Math.max(x * 0.4, 0.05)), "interruptible")).toContain("start");
  });

  test("needs louder speech during the call's first seconds of playback", () => {
    const gate = new SpeechGate();
    const burst = [0.1, 0.1, 0.1];
    expect(feed(gate, burst, "interruptible")).not.toContain("start");
    feed(gate, Array(75).fill(0.01), "interruptible");
    expect(feed(gate, burst, "interruptible")).toContain("start");
  });

  test("after an echo, needs speech louder than that echo until it fades", () => {
    const gate = new SpeechGate();
    // A hand cupped around the phone sends a burst of the agent's voice into the microphone.
    const burst = [0.1, 0.1, 0.1];
    feed(gate, Array(75).fill(0.01), "interruptible");
    expect(feed(gate, burst, "interruptible")).toContain("start");
    // The agent pauses while the utterance is transcribed, and the transcript is echo.
    expect(feed(gate, Array(16).fill(0.001), "silent").at(-1)).toBe("end");
    gate.heardEcho();
    expect(feed(gate, burst, "interruptible")).not.toContain("start");
    // The person can still stop the agent by speaking up.
    expect(feed(gate, STOP_SHAPE.map((x) => x * 0.2), "interruptible")).toContain("start");
    feed(gate, Array(16).fill(0.001), "silent");
    // Thirty seconds of the agent's voice later, the same burst counts again.
    feed(gate, Array(750).fill(0.01), "interruptible");
    expect(feed(gate, burst, "interruptible")).toContain("start");
  });

  test("ignores the microphone while the agent speaks in tap mode", () => {
    const gate = new SpeechGate();
    expect(feed(gate, Array(20).fill(0.3), "uninterruptible")).not.toContain("start");
  });

  test("starts after three loud frames when the agent is silent, and ends after a pause", () => {
    const gate = new SpeechGate();
    expect(feed(gate, [0.02, 0.02, 0.02], "silent")).toEqual([null, null, "start"]);
    expect(feed(gate, Array(16).fill(0.001), "silent").at(-1)).toBe("end");
  });
});
