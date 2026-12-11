import type { ThreadSource } from "@skishes/protocol";

/** The most characters of a thread's title. */
export const TITLE_LENGTH = 60;
/** The most characters of each message that the title model reads. */
const TITLE_INPUT_LENGTH = 2_000;
/** How long Skishes waits for a title before it keeps the one that it has. */
export const TITLE_TIMEOUT_MS = 30_000;

export const TITLE_INSTRUCTIONS = `Write a title for the conversation below, in 2 to 6 words, in the conversation's language.
Name what the conversation is about, not the greeting or who is writing.
Answer with the title only: no quotes, no "Title:", no trailing period, and no emoji.`;

/** The sources whose threads get a title from the title model. Scheduled runs keep their task names. */
const TITLED_SOURCES: ReadonlySet<ThreadSource> = new Set(["chat", "agent", "discord", "slack"]);

export function wantsModelTitle(source: ThreadSource): boolean {
  return TITLED_SOURCES.has(source);
}

/** A line of text cut to `length` characters, with an ellipsis when it was longer. */
export function excerpt(text: string, length = 200): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > length ? `${line.slice(0, length - 1)}…` : line;
}

/** Who wrote a thread's first message, for the title model, when the person wrote it. */
export const TITLE_INPUT_FROM_PERSON = "Person";

/** What the title model reads: who wrote the first message, the message, and the answer. */
export function titleInput(first: { from: string; text: string }, answer: string): string {
  const parts = [`${first.from}:\n${cut(first.text)}`];
  if (answer.trim()) parts.push(`Reply:\n${cut(answer)}`);
  return parts.join("\n\n");
}

/**
 * The model's answer as a title: its first line, without quotes, a "Title:" label, Markdown
 * marks, or a trailing period. Returns null when nothing is left.
 */
export function cleanTitle(answer: string): string | null {
  const line = answer.trim().split("\n")[0] ?? "";
  const title = line
    .replace(/^\s*(?:#+\s*)?(?:title\s*:\s*)?/iu, "")
    .replace(/[*_`]/gu, "")
    .trim()
    .replace(/^["'“”‘’«»]+|["'“”‘’«»]+$/gu, "")
    .replace(/[.。]+$/u, "")
    .trim();
  return title ? excerpt(title, TITLE_LENGTH) : null;
}

function cut(text: string): string {
  const trimmed = text.trim();
  return trimmed.length > TITLE_INPUT_LENGTH ? `${trimmed.slice(0, TITLE_INPUT_LENGTH)}…` : trimmed;
}
