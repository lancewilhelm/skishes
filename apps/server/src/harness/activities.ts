// Helpers that every harness adapter uses to describe steps and to shape the answer.

import type { Activity } from "@skishes/protocol";
import type { HarnessEvent } from "./types.ts";

const MAX_DETAIL = 4000;

/** A step for text that the model wrote before it used a tool, such as "I'll check AP." */
function noteActivity(id: string, text: string): Activity {
  const now = Date.now();
  const line = firstLine(text);
  const activity: Activity = {
    id,
    kind: "note",
    title: line,
    status: "done",
    startedAt: now,
    completedAt: now,
  };
  if (text.trim() !== line) activity.detail = text.trim();
  return activity;
}

/**
 * Tracks the visible answer for harnesses that stream plain text with no label for
 * commentary. Text streams into the answer at once. When a tool starts after some text,
 * that text was commentary: it moves into a note step, and the answer starts again empty.
 */
export class AnswerText {
  private visible = "";
  private notes = 0;

  constructor(private readonly emit: (event: HarnessEvent) => void) {}

  get text(): string {
    return this.visible;
  }

  append(text: string): void {
    if (!text) return;
    this.visible += text;
    this.emit({ type: "text", text });
  }

  /** Starts a new, empty answer, such as after the person steers the turn. It emits nothing. */
  restart(): void {
    this.visible = "";
  }

  /** Separates a new block of text from the previous one with a blank line. */
  separate(): void {
    if (this.visible.trim() && !this.visible.endsWith("\n\n")) {
      this.append(this.visible.endsWith("\n") ? "\n" : "\n\n");
    }
  }

  /** Call before reporting a tool step. Text before a call that is not a step stays in the answer. */
  toolStarted(name: string): void {
    if (!showsAsStep(name)) return;
    const text = this.visible.trim();
    this.visible = "";
    if (!text) return;
    this.emit({ type: "text.set", text: "" });
    this.emit({ type: "activity", activity: noteActivity(`note-${++this.notes}`, text) });
  }
}

export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

export function firstLine(text: string): string {
  const line = text.trim().split("\n")[0] ?? "";
  return line.length > 120 ? `${line.slice(0, 117)}…` : line;
}

function basename(path: string): string {
  return path.split("/").pop() ?? path;
}

export function truncate(text: string): string {
  return text.length > MAX_DETAIL ? `${text.slice(0, MAX_DETAIL)}\n…` : text;
}

/** Whether a tool call shows as a step. A reaction shows on the person's message instead. */
export function showsAsStep(toolName: string): boolean {
  return toolName !== "react";
}

/** Extracts a live heading from a streaming reasoning summary, or null while still incomplete. */
export function reasoningTitle(summary: string): string | null {
  const trimmed = summary.trim();
  if (!trimmed) return null;
  const bold = [...trimmed.matchAll(/\*\*([^\n]+?)\*\*/g)];
  for (let i = bold.length - 1; i >= 0; i--) {
    const title = cleanReasoningTitle(bold[i]![1]!);
    if (title) return title;
  }
  if (trimmed.startsWith("*") || trimmed.includes("**")) return null;
  if (!/[\n.?!]/.test(trimmed)) return null;
  return cleanReasoningTitle(firstLine(trimmed));
}

function cleanReasoningTitle(raw: string): string | null {
  const cleaned = raw
    .replace(/^#+\s*/, "")
    .replace(/[*`]+/g, "")
    .trim()
    .replace(/[.…]+$/, "")
    .trim();
  return cleaned ? firstLine(cleaned) : null;
}

type StepKind = Activity["kind"];

/** Step titles, while running and when done, for Skishes tools whose title ignores the arguments. */
const FIXED_TITLES: Record<string, readonly [StepKind, string, string]> = {
  list_scheduled_tasks: ["tool", "Checking scheduled tasks", "Checked scheduled tasks"],
  check_in: ["tool", "Planning a check-in", "Planned a check-in"],
  load_tools: ["tool", "Loading more tools", "Loaded more tools"],
  // Names from before create and update were merged, for steps in earlier conversations.
  update_scheduled_task: ["tool", "Updating a scheduled task", "Updated a scheduled task"],
  delete_scheduled_task: ["tool", "Deleting a scheduled task", "Deleted a scheduled task"],
  read_thread: ["search", "Reading an earlier thread", "Read an earlier thread"],
  app_records_list: ["tool", "Reading app data", "Read app data"],
  app_records_put: ["tool", "Updating app data", "Updated app data"],
  app_records_delete: ["tool", "Removing app data", "Removed app data"],
  list_secrets: ["tool", "Checking saved secrets", "Checked saved secrets"],
  request_host_access: ["tool", "Asking to open a private place", "Asked to open a private place"],
  ask_questions: ["tool", "Waiting for your answers", "Asked you questions"],
  gmail_setup_status: ["tool", "Checking Gmail connection", "Checked Gmail connection"],
  gmail_start_connect: ["tool", "Preparing Gmail sign-in link", "Prepared Gmail sign-in link"],
  get_my_profile: ["tool", "Checking own profile", "Checked own profile"],
  update_my_profile: ["tool", "Updating own profile", "Updated own profile"],
  list_coworkers: ["tool", "Checking other agents", "Checked other agents"],
  start_thread: ["agent", "Starting a thread", "Started a thread"],
  start_group: ["agent", "Starting a group chat", "Started a group chat"],
  suggest_group: ["agent", "Suggesting a group chat", "Suggested a group chat"],
  list_agents: ["tool", "Listing agents", "Listed agents"],
  fleet_update_task: ["tool", "Updating a scheduled task on another agent", "Updated a scheduled task on another agent"],
  fleet_delete_task: ["tool", "Deleting a scheduled task on another agent", "Deleted a scheduled task on another agent"],
  fleet_read_thread: ["search", "Reading another agent's thread", "Read another agent's thread"],
  gmail_get_message: ["tool", "Reading a Gmail message", "Read a Gmail message"],
  gmail_get_thread: ["tool", "Reading a Gmail thread", "Read a Gmail thread"],
  gmail_download_attachment: ["file", "Downloading a Gmail attachment", "Downloaded a Gmail attachment"],
  gmail_list_labels: ["tool", "Listing Gmail labels", "Listed Gmail labels"],
  gmail_modify_labels: ["tool", "Requesting approval to update Gmail labels", "Requested approval to update Gmail labels"],
  calendar_list_calendars: ["tool", "Listing calendars", "Listed calendars"],
  calendar_get_event: ["tool", "Reading a calendar event", "Read a calendar event"],
  calendar_update_event: ["tool", "Requesting approval to change a calendar event", "Requested approval to change a calendar event"],
  calendar_delete_event: ["tool", "Requesting approval to delete a calendar event", "Requested approval to delete a calendar event"],
};

/**
 * Step titles for tools whose title names one argument: its kind, the argument, then the
 * running title with and without a value, and the done title with and without one. `%`
 * stands for the argument's trimmed value.
 */
export type NamedTitles = readonly [kind: StepKind, key: string, runningWith: string, runningWithout: string, doneWith: string, doneWithout: string];

const NAMED_TITLES: Record<string, NamedTitles> = {
  create_scheduled_task: ["tool", "name", "Creating scheduled task: %", "Creating a scheduled task", "Created scheduled task: %", "Created a scheduled task"],
  conversation_search: ["search", "query", "Searching past conversations: %", "Searching past conversations", "Searched past conversations: %", "Searched past conversations"],
  request_secret: ["tool", "title", "Requesting secret: %", "Requesting a secret privately", "Requested secret: %", "Requested a secret privately"],
  message_agent: ["agent", "agentId", "Messaging %", "Messaging another agent", "Messaged %", "Messaged another agent"],
  get_agent: ["tool", "agentId", "Reading agent profile: %", "Reading an agent profile", "Read agent profile: %", "Read an agent profile"],
  create_agent: ["tool", "name", "Creating agent: %", "Creating an agent", "Created agent: %", "Created an agent"],
  update_agent: ["tool", "agentId", "Updating agent: %", "Updating an agent", "Updated agent: %", "Updated an agent"],
  fleet_list_tasks: ["tool", "agentId", "Checking scheduled tasks for %", "Checking fleet scheduled tasks", "Checked scheduled tasks for %", "Checked fleet scheduled tasks"],
  fleet_list_threads: ["search", "agentId", "Listing recent threads for %", "Listing recent fleet threads", "Listed recent threads for %", "Listed recent fleet threads"],
  fleet_search_conversations: ["search", "query", "Searching fleet conversations: %", "Searching fleet conversations", "Searched fleet conversations: %", "Searched fleet conversations"],
  fleet_usage_summary: ["tool", "agentId", "Auditing usage for %", "Auditing fleet usage and routines", "Audited usage for %", "Audited fleet usage and routines"],
  fleet_get_memory: ["note", "agentId", "Checking saved memory for %", "Checking another agent's memory", "Checked saved memory for %", "Checked another agent's memory"],
  gmail_search: ["search", "query", "Searching Gmail: %", "Searching Gmail", "Searched Gmail: %", "Searched Gmail"],
  gmail_create_draft: ["tool", "subject", "Creating Gmail draft: %", "Creating a Gmail draft", "Created Gmail draft: %", "Created a Gmail draft"],
  gmail_send_message: ["tool", "to", "Requesting approval to email %", "Requesting approval to send email", "Requested approval to email %", "Requested approval to send email"],
  calendar_list_events: ["search", "query", "Searching the calendar: %", "Checking the calendar", "Searched the calendar: %", "Checked the calendar"],
  calendar_create_event: ["tool", "title", 'Requesting approval to add "%"', "Requesting approval to add an event", 'Requested approval to add "%"', "Requested approval to add an event"],
};

/** The entry for `name` in a title table. Tool names come from the model, so inherited keys never match. */
export function titlesFor<T>(table: Record<string, T>, name: string): T | undefined {
  return Object.hasOwn(table, name) ? table[name] : undefined;
}

/** The kind and title from `titles` for an argument's value. */
export function namedTitle([kind, , ...titles]: NamedTitles, value: string, running: boolean): Pick<Activity, "kind" | "title"> {
  return { kind, title: titles[(running ? 0 : 2) + (value ? 0 : 1)]!.replace("%", () => value) };
}

/**
 * Returns a plain-English step title for a built-in Skishes tool call, or null if unknown.
 * `agentName` is the calling agent's name, which a memory step uses for its notes.
 */
export function describeSkishesTool(
  toolName: string,
  input: Record<string, unknown> = {},
  phase: "running" | "done" = "done",
  agentName = "",
): Pick<Activity, "kind" | "title"> | null {
  const running = phase === "running";
  const str = (key: string) => (typeof input[key] === "string" ? (input[key] as string).trim() : "");
  const fixed = titlesFor(FIXED_TITLES, toolName);
  if (fixed) return { kind: fixed[0], title: running ? fixed[1] : fixed[2] };
  const named = titlesFor(NAMED_TITLES, toolName);
  if (named) return namedTitle(named, str(named[1]), running);
  switch (toolName) {
    case "attach_file": {
      const label = str("name") || (str("path") ? basename(str("path")) : "");
      return namedTitle(["file", "name", "Attaching %", "Attaching a file", "Attached %", "Attached a file"], label, running);
    }
    case "image_generate": {
      const hasSource =
        Boolean(str("image_url")) ||
        (Array.isArray(input.reference_image_urls) && input.reference_image_urls.some((v) => typeof v === "string" && v.trim()));
      return {
        kind: "tool",
        title: running
          ? (hasSource ? "Editing an image" : "Generating an image")
          : (hasSource ? "Edited an image" : "Generated an image"),
      };
    }
    case "skill_view": {
      const name = str("name");
      const file = str("file_path");
      if (file && file !== "SKILL.md") {
        return { kind: "note", title: running ? `Reading ${file} from skill ${name}` : `Read ${file} from skill ${name}` };
      }
      return { kind: "note", title: running ? (name ? `Loading skill ${name}` : "Loading a skill") : (name ? `Used skill ${name}` : "Used a skill") };
    }
    case "skill_manage": {
      const name = str("name") || /^name:\s*["']?([a-z0-9-]+)/m.exec(str("content"))?.[1] || "";
      const action = str("action");
      const created = action === "create";
      const label = name ? ` ${name}` : "";
      if (action === "list") return { kind: "note", title: running ? "Checking your skills" : "Checked your skills" };
      if (action === "turn_on") return { kind: "note", title: running ? `Turning on skill${label}` : `Turned on skill${label}` };
      if (action === "turn_off") return { kind: "note", title: running ? `Turning off skill${label}` : `Turned off skill${label}` };
      return {
        kind: "note",
        title: running
          ? (created ? `Creating skill${label}` : `Updating skill${label}`)
          : (created ? `Created skill${label}` : `Updated skill${label}`),
      };
    }
    case "memory": {
      // Name the block, so the step says which memory changed.
      const block = str("block");
      const notes = agentName.trim() ? `${agentName.trim()}'s notes` : "Skish notes";
      const where = block === "profile" ? "About you" : block === "notes" ? notes : "";
      const action = str("action");
      if (action === "list") {
        const what = where || "saved memory";
        return { kind: "note", title: running ? `Checking ${what}` : `Checked ${what}` };
      }
      const titles: Record<string, [string, string, string]> = {
        add: ["Saving", "Saved", "to"],
        replace: ["Updating", "Updated", "in"],
        remove: ["Removing", "Removed", "from"],
      };
      const verbs = titlesFor(titles, action);
      if (verbs) return { kind: "note", title: `${verbs[running ? 0 : 1]} a memory${where ? ` ${verbs[2]} ${where}` : ""}` };
      return { kind: "note", title: running ? "Using memory" : "Used memory" };
    }
    case "save_scheduled_task": {
      const name = str("name");
      if (str("taskId")) return { kind: "tool", title: running ? "Updating a scheduled task" : "Updated a scheduled task" };
      return {
        kind: "tool",
        title: running
          ? (name ? `Creating scheduled task: ${name}` : "Creating a scheduled task")
          : (name ? `Created scheduled task: ${name}` : "Created a scheduled task"),
      };
    }
    case "fleet_save_task":
    case "fleet_create_task": {
      if (toolName === "fleet_save_task" && str("taskId")) {
        return {
          kind: "tool",
          title: running ? "Updating a scheduled task on another agent" : "Updated a scheduled task on another agent",
        };
      }
      const name = str("name");
      const id = str("agentId");
      return {
        kind: "tool",
        title: running
          ? (name && id ? `Creating scheduled task "${name}" on ${id}` : "Creating a scheduled task on another agent")
          : (name && id ? `Created scheduled task "${name}" on ${id}` : "Created a scheduled task on another agent"),
      };
    }
    default:
      return null;
  }
}
