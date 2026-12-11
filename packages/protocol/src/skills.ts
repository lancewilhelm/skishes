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
  /** Why Skishes cannot use the skill, such as a SKILL.md without a description. */
  problem?: string;
  /** Where the skill was installed from. Skills that a person wrote, uploaded, or asked an agent for have none. */
  source?: SkillSource;
}

/** The kinds of places that Skishes installs skills from. */
export type SkillSourceKind = "github" | "skills.sh" | "clawhub" | "well-known" | "url";

/** Where a skill came from, so that Skishes can show it and fetch it again to update it. */
export interface SkillSource {
  kind: SkillSourceKind;
  /** What Skishes fetches to update the skill, such as a GitHub folder URL or "@owner/slug" on ClawHub. */
  ref: string;
  /** A page that shows the skill. */
  url: string;
  /** The commit or release that Skishes installed, when the source has one. */
  version?: string;
  /** The SHA-256 of the installed files, which tells whether an update changed anything. */
  hash: string;
  /** When Skishes installed it, in milliseconds since the epoch. */
  installedAt: number;
}

/** One risky pattern that the scan found in a skill's files. */
export interface SkillScanFinding {
  /** "danger" for patterns that can harm the computer or leak data, "caution" for ones to check. */
  severity: "danger" | "caution";
  /** The file, relative to the skill's folder. */
  file: string;
  /** The line, counted from 1, when the finding is in a text file. */
  line?: number;
  /** What the pattern can do, in a short sentence. */
  message: string;
  /** The text that matched, shortened. */
  excerpt?: string;
}

/** The result of Skishes' scan of a skill before it installs it. */
export interface SkillScan {
  verdict: "clean" | "caution" | "dangerous";
  findings: SkillScanFinding[];
}

/** A skill that Skishes fetched or received and scanned, waiting for the person to install it. */
export interface SkillPreview {
  /** Pass it to installSkill. It expires after 15 minutes. */
  id: string;
  name: string;
  description: string;
  /** The text of SKILL.md, so that the person can read it first. */
  content: string;
  files: { path: string; size: number }[];
  scan: SkillScan;
  /** Where it came from. An uploaded skill has none. */
  source?: SkillSource;
  /** Whether the person already has a skill with this name, which installing replaces. */
  existing: boolean;
  /** Whether the installed skill came from the same source with the same files. */
  unchanged: boolean;
}

/** One skill to pick, when a source such as a GitHub repository holds several. */
export interface SkillChoice {
  name: string;
  description?: string;
  /** Pass it to previewSkillInstall to fetch this skill. */
  ref: string;
}

/** What previewing a source returns: one skill to review, or several to pick from. */
export type SkillPreviewResult = { kind: "preview"; preview: SkillPreview } | { kind: "choices"; choices: SkillChoice[] };

/** One skill found in a registry search. */
export interface SkillSearchResult {
  registry: "skills.sh" | "clawhub";
  name: string;
  description?: string;
  /** Pass it to previewSkillInstall. */
  ref: string;
  url: string;
  installs?: number;
}

export interface SkillSearchResponse {
  results: SkillSearchResult[];
  /** Registries that did not answer, with the reason. */
  errors: { registry: SkillSearchResult["registry"]; error: string }[];
}

export interface InstallSkillRequest {
  /** The preview's id. */
  id: string;
  /** Replace a skill with the same name. */
  replace?: boolean;
  /** Install even though the scan found dangerous patterns. */
  acceptRisk?: boolean;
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
