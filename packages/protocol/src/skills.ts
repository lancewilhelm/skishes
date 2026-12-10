/** One skill in a person's library: a folder with a SKILL.md file in the Agent Skills format. */
export interface SkillSummary {
  /** The skill's name, which is also its folder name and its /command. */
  name: string;
  /** What the skill does and when to use it. Empty when the skill has a problem. */
  description: string;
  /** Whether the skill appears in the composer's / menu. Set `user-invocable: false` to hide it. */
  userInvocable: boolean;
  /** Whether agents may pick the skill on their own. Set `disable-model-invocation: true` to stop them. */
  modelInvocable: boolean;
  /** The skill's other files, relative to its folder, such as "scripts/fetch.py". */
  files: string[];
  /** When the skill last changed, in milliseconds since the epoch. */
  updatedAt: number;
  /** Why Staf cannot use the skill, such as a SKILL.md without a description. */
  problem?: string;
}

export interface SkillDetail extends SkillSummary {
  /** The text of SKILL.md. */
  content: string;
}

/** Makes a skill from SKILL.md text, or replaces a skill's SKILL.md. */
export interface SaveSkillRequest {
  content: string;
}

/** The skill that a / command names in a message, such as "/meal-plan". */
export const SKILL_COMMAND_PATTERN = /(?:^|(?<=[\s([{]))\/([a-z0-9]+(?:-[a-z0-9]+)*)(?=$|[\s.,!?;:)\]}])/g;

/**
 * The skills that a message invokes with /name, in the order the message names them. A name
 * counts when it starts the message or follows white space or an opening bracket, and ends at
 * white space, punctuation, or the end, so a path such as /usr/bin does not count.
 */
export function invokedSkillNames(text: string, available: ReadonlySet<string>): string[] {
  const names: string[] = [];
  for (const match of text.matchAll(SKILL_COMMAND_PATTERN)) {
    const name = match[1]!;
    if (available.has(name) && !names.includes(name)) names.push(name);
  }
  return names;
}
