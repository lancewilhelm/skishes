import { describe, expect, test } from "bun:test";
import type { Activity, Message } from "@staf/protocol";
import { isEcho, progressPhrase, ReplyReader, spokenText } from "../../web/src/voice-speech.ts";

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
