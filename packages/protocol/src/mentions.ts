type MentionPart<T> = string | { agent: T; text: string };

/**
 * Splits sent text at each @name of a known agent, so that the message can show the same chip
 * that the composer showed. Longer names win, so "@Edgar (L1)" is not read as "@Edgar".
 */
export function splitMentions<T extends { name: string }>(text: string, agents: readonly T[]): MentionPart<T>[] {
  if (!text.includes("@") || agents.length === 0) return [text];
  const byLength = [...agents].sort((a, b) => b.name.length - a.name.length);
  const parts: MentionPart<T>[] = [];
  let last = 0;
  for (let at = text.indexOf("@"); at !== -1; at = text.indexOf("@", at + 1)) {
    if (at > 0 && !/[\s([{]/u.test(text[at - 1]!)) continue;
    const agent = byLength.find((candidate) => {
      if (!candidate.name || !text.startsWith(candidate.name, at + 1)) return false;
      const next = text[at + 1 + candidate.name.length];
      return next === undefined || !/[\p{L}\p{N}_]/u.test(next);
    });
    if (!agent) continue;
    if (at > last) parts.push(text.slice(last, at));
    const end = at + 1 + agent.name.length;
    parts.push({ agent, text: text.slice(at, end) });
    last = end;
    at = end - 1;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}

/** The agents that a text mentions by @name, each once, in the order of their first mention. */
export function mentionedAgents<T extends { name: string }>(text: string, agents: readonly T[]): T[] {
  return [...new Set(splitMentions(text, agents).flatMap((part) => (typeof part === "string" ? [] : [part.agent])))];
}
