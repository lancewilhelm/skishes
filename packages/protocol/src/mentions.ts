type MentionPart<T> = string | { agent: T; text: string };

/**
 * Splits sent text at each @name of a known agent, so that the message can show the same chip
 * that the composer showed. Longer names win, so "@Edgar (L1)" is not read as "@Edgar".
 *
 * A model often leaves out the part of a name in parentheses, so "@Edgar" also finds
 * "Edgar (L1)" while no other agent has that short name. "@Edgar (L2)" does not, because it
 * names a different agent.
 */
export function splitMentions<T extends { name: string }>(text: string, agents: readonly T[]): MentionPart<T>[] {
  if (!text.includes("@") || agents.length === 0) return [text];
  const byLength = mentionNames(agents).sort((a, b) => b.name.length - a.name.length);
  const parts: MentionPart<T>[] = [];
  let last = 0;
  for (let at = text.indexOf("@"); at !== -1; at = text.indexOf("@", at + 1)) {
    if (at > 0 && !/[\s([{]/u.test(text[at - 1]!)) continue;
    const found = byLength.find(({ name, short }) => {
      if (!name || !text.startsWith(name, at + 1)) return false;
      const rest = text.slice(at + 1 + name.length);
      return !/^[\p{L}\p{N}_]/u.test(rest) && !(short && rest.startsWith(" ("));
    });
    if (!found) continue;
    if (at > last) parts.push(text.slice(last, at));
    const end = at + 1 + found.name.length;
    parts.push({ agent: found.agent, text: text.slice(at, end) });
    last = end;
    at = end - 1;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}

/** Each agent's name, and its name without a final part in parentheses when only it has that one. */
function mentionNames<T extends { name: string }>(agents: readonly T[]): { agent: T; name: string; short: boolean }[] {
  const full = agents.map((agent) => ({ agent, name: agent.name, short: false }));
  const short = agents.flatMap((agent) => {
    const name = /^(.*\S)\s*\([^()]*\)$/u.exec(agent.name)?.[1];
    return name ? [{ agent, name, short: true }] : [];
  });
  const count = (name: string) => [...full, ...short].filter((item) => item.name === name).length;
  return [...full, ...short.filter(({ name }) => count(name) === 1)];
}

/** The agents that a text mentions by @name, each once, in the order of their first mention. */
export function mentionedAgents<T extends { name: string }>(text: string, agents: readonly T[]): T[] {
  return [...new Set(splitMentions(text, agents).flatMap((part) => (typeof part === "string" ? [] : [part.agent])))];
}

/** Stands for every agent of a shared conversation when the person writes @everyone. */
export const EVERYONE = { id: "everyone", name: "everyone" } as const;

/** What a message in a shared conversation can mention: its agents, and everyone at once. */
export function mentionTargets<T extends { name: string }>(members: readonly T[]): (T | typeof EVERYONE)[] {
  return [...members, EVERYONE];
}

/** The agents of a shared conversation that the person's message asks by name, or all of them for @everyone. */
export function askedMembers<T extends { name: string }>(text: string, members: readonly T[]): T[] {
  const asked = mentionedAgents(text, mentionTargets(members));
  return asked.includes(EVERYONE) ? [...members] : asked.filter((item): item is T => item !== EVERYONE);
}

/**
 * The agents that another agent's Markdown asks by @name, which gives each of them a turn. A
 * mention in quoted text or in code asks nobody, and neither does @everyone.
 */
export function agentsAskedByAgent<T extends { name: string }>(markdown: string, members: readonly T[]): T[] {
  const own = markdown
    .replace(/^ {0,3}(```+|~~~+)[\s\S]*?(?:^ {0,3}\1[^\n]*$|(?![\s\S]))/gm, " ")
    .replace(/`[^`\n]*`/g, " ")
    .replace(/^ {0,3}>.*$/gm, " ")
    .replace(/\*+/g, " ");
  return mentionedAgents(own, members);
}
