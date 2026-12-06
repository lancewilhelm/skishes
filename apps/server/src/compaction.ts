import type { Message } from "@staf/protocol";

/** How long Staf waits for a summary before it compacts with the recent messages alone. */
export const SUMMARY_TIMEOUT_MS = 3 * 60_000;
/** The most characters of conversation that one summary request reads. The newest are kept. */
const SUMMARY_INPUT_LENGTH = 200_000;

export const SUMMARY_INSTRUCTIONS = [
  "You summarize a long conversation between a person and their AI assistant, so that the assistant can continue it in a fresh session that sees only your summary and the last few messages.",
  "",
  "Write Markdown, at most about 800 words, in the third person (\"The person asked…\", \"The assistant agreed to…\"). Keep:",
  "- what the person is working on and cares about right now;",
  "- decisions and the reasons for them;",
  "- facts, names, dates, numbers, and links that later turns may need;",
  "- tasks that the assistant promised, and anything still open or waiting for an answer.",
  "",
  "Leave out greetings, small talk, and settled matters that will not come up again. When an earlier summary is given, merge it with the new messages into one summary, and drop what the new messages made obsolete. Write only what the conversation says. Answer with the summary alone.",
].join("\n");

/**
 * The input of one summary request: the earlier summary, if any, and the messages since it,
 * oldest first, cut from the oldest end when the conversation is very long.
 */
export function summaryInput(previous: string, messages: Array<Pick<Message, "role" | "text" | "createdAt">>): string {
  const turns: string[] = [];
  let length = 0;
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]!;
    const tag = message.role === "user" ? "person" : message.role === "card" ? "staf-update" : "assistant";
    const turn = `<${tag} at="${new Date(message.createdAt).toISOString()}">\n${message.text.trim()}\n</${tag}>`;
    if (length + turn.length > SUMMARY_INPUT_LENGTH) break;
    turns.unshift(turn);
    length += turn.length;
  }
  return [
    ...(previous.trim() ? [`<earlier-summary>\n${previous.trim()}\n</earlier-summary>`] : []),
    `<conversation>\n${turns.join("\n")}\n</conversation>`,
    previous.trim() ? "Write the updated summary." : "Write the summary.",
  ].join("\n\n");
}
