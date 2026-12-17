// The system prompt. Skishes builds each agent's prompt from sections of built-in guidance, then
// adds the agent's own instructions and its memory. The host owner can read and change each
// section in Settings → System prompt.

/** One section of Skishes' built-in guidance, as the host owner sees it. */
export interface SystemPromptSection {
  id: string;
  /** A short name for the section, such as "Memory". */
  label: string;
  /** When Skishes adds the section, such as "When the Memory tool is on". */
  when: string;
  /** The text that Skishes ships. */
  defaultText: string;
  /** The text that Skishes sends: the owner's version, or the default. An empty text leaves the section out. */
  text: string;
  /** Whether the owner changed this section. */
  edited: boolean;
  /** Words in the text that Skishes replaces for each agent, such as `{agentId}`. */
  placeholders?: string[];
}

export interface SystemPromptSettings {
  sections: SystemPromptSection[];
}

/** New text for sections by ID. Null puts a section back to its default. */
export interface SystemPromptPatch {
  sections: Record<string, string | null>;
}

/** The assembled prompt for one of the owner's agents, without its conversation memory. */
export interface SystemPromptPreview {
  text: string;
}

/** The longest text that one section may hold. */
export const SYSTEM_PROMPT_SECTION_LENGTH = 8_000;
