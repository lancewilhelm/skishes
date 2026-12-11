// Helpers that every harness adapter uses to describe steps and to shape the answer.

import type { Activity } from "@skishes/protocol";
import type { HarnessEvent } from "./types.ts";

const MAX_DETAIL = 4000;

/** A step for text that the model wrote before it used a tool, such as "I'll check AP." */
export function noteActivity(id: string, text: string): Activity {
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

export function basename(path: string): string {
  return path.split("/").pop() ?? path;
}

export function truncate(text: string): string {
  return text.length > MAX_DETAIL ? `${text.slice(0, MAX_DETAIL)}\n…` : text;
}

export function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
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

/** Returns a plain-English step title for a built-in Skishes tool call, or null if unknown. */
export function describeSkishesTool(
  toolName: string,
  input: Record<string, unknown> = {},
  phase: "running" | "done" = "done",
): Pick<Activity, "kind" | "title"> | null {
  const running = phase === "running";
  const str = (key: string) => (typeof input[key] === "string" ? (input[key] as string).trim() : "");
  switch (toolName) {
    case "attach_file": {
      const label = str("name") || (str("path") ? basename(str("path")) : "");
      return {
        kind: "file",
        title: running
          ? (label ? `Attaching ${label}` : "Attaching a file")
          : (label ? `Attached ${label}` : "Attached a file"),
      };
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
    case "list_scheduled_tasks":
      return { kind: "tool", title: running ? "Checking scheduled tasks" : "Checked scheduled tasks" };
    case "create_scheduled_task": {
      const name = str("name");
      return {
        kind: "tool",
        title: running
          ? (name ? `Creating scheduled task: ${name}` : "Creating a scheduled task")
          : (name ? `Created scheduled task: ${name}` : "Created a scheduled task"),
      };
    }
    case "update_scheduled_task":
      return { kind: "tool", title: running ? "Updating a scheduled task" : "Updated a scheduled task" };
    case "delete_scheduled_task":
      return { kind: "tool", title: running ? "Deleting a scheduled task" : "Deleted a scheduled task" };
    case "conversation_search": {
      const query = str("query");
      return {
        kind: "search",
        title: running
          ? (query ? `Searching past conversations: ${query}` : "Searching past conversations")
          : (query ? `Searched past conversations: ${query}` : "Searched past conversations"),
      };
    }
    case "read_thread":
      return { kind: "search", title: running ? "Reading an earlier thread" : "Read an earlier thread" };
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
      const created = str("action") === "create";
      const label = name ? ` ${name}` : "";
      return {
        kind: "note",
        title: running
          ? (created ? `Creating skill${label}` : `Updating skill${label}`)
          : (created ? `Created skill${label}` : `Updated skill${label}`),
      };
    }
    case "memory": {
      const action = str("action");
      if (action === "list") return { kind: "note", title: running ? "Checking saved memory" : "Checked saved memory" };
      if (action === "add") return { kind: "note", title: running ? "Saving a memory" : "Saved a memory" };
      if (action === "replace") return { kind: "note", title: running ? "Updating a memory" : "Updated a memory" };
      if (action === "remove") return { kind: "note", title: running ? "Removing a memory" : "Removed a memory" };
      return { kind: "note", title: running ? "Using memory" : "Used memory" };
    }
    case "app_records_list":
      return { kind: "tool", title: running ? "Reading app data" : "Read app data" };
    case "app_records_put":
      return { kind: "tool", title: running ? "Updating app data" : "Updated app data" };
    case "app_records_delete":
      return { kind: "tool", title: running ? "Removing app data" : "Removed app data" };
    case "request_secret": {
      const title = str("title");
      return {
        kind: "tool",
        title: running
          ? (title ? `Requesting secret: ${title}` : "Requesting a secret privately")
          : (title ? `Requested secret: ${title}` : "Requested a secret privately"),
      };
    }
    case "list_secrets":
      return { kind: "tool", title: running ? "Checking saved secrets" : "Checked saved secrets" };
    case "gmail_setup_status":
      return { kind: "tool", title: running ? "Checking Gmail connection" : "Checked Gmail connection" };
    case "gmail_start_connect":
      return { kind: "tool", title: running ? "Preparing Gmail sign-in link" : "Prepared Gmail sign-in link" };
    case "get_my_profile":
      return { kind: "tool", title: running ? "Checking own profile" : "Checked own profile" };
    case "update_my_profile":
      return { kind: "tool", title: running ? "Updating own profile" : "Updated own profile" };
    case "list_coworkers":
      return { kind: "tool", title: running ? "Checking other agents" : "Checked other agents" };
    case "message_agent": {
      const id = str("agentId");
      return {
        kind: "agent",
        title: running
          ? (id ? `Messaging ${id}` : "Messaging another agent")
          : (id ? `Messaged ${id}` : "Messaged another agent"),
      };
    }
    case "list_agents":
      return { kind: "tool", title: running ? "Listing agents" : "Listed agents" };
    case "get_agent": {
      const id = str("agentId");
      return {
        kind: "tool",
        title: running
          ? (id ? `Reading agent profile: ${id}` : "Reading an agent profile")
          : (id ? `Read agent profile: ${id}` : "Read an agent profile"),
      };
    }
    case "create_agent": {
      const name = str("name");
      return {
        kind: "tool",
        title: running
          ? (name ? `Creating agent: ${name}` : "Creating an agent")
          : (name ? `Created agent: ${name}` : "Created an agent"),
      };
    }
    case "update_agent": {
      const id = str("agentId");
      return {
        kind: "tool",
        title: running
          ? (id ? `Updating agent: ${id}` : "Updating an agent")
          : (id ? `Updated agent: ${id}` : "Updated an agent"),
      };
    }
    case "fleet_list_tasks": {
      const id = str("agentId");
      return {
        kind: "tool",
        title: running
          ? (id ? `Checking scheduled tasks for ${id}` : "Checking fleet scheduled tasks")
          : (id ? `Checked scheduled tasks for ${id}` : "Checked fleet scheduled tasks"),
      };
    }
    case "fleet_create_task": {
      const name = str("name");
      const id = str("agentId");
      return {
        kind: "tool",
        title: running
          ? (name && id ? `Creating scheduled task "${name}" on ${id}` : "Creating a scheduled task on another agent")
          : (name && id ? `Created scheduled task "${name}" on ${id}` : "Created a scheduled task on another agent"),
      };
    }
    case "fleet_update_task":
      return {
        kind: "tool",
        title: running ? "Updating a scheduled task on another agent" : "Updated a scheduled task on another agent",
      };
    case "fleet_delete_task":
      return {
        kind: "tool",
        title: running ? "Deleting a scheduled task on another agent" : "Deleted a scheduled task on another agent",
      };
    case "fleet_list_threads": {
      const id = str("agentId");
      return {
        kind: "search",
        title: running
          ? (id ? `Listing recent threads for ${id}` : "Listing recent fleet threads")
          : (id ? `Listed recent threads for ${id}` : "Listed recent fleet threads"),
      };
    }
    case "fleet_search_conversations": {
      const query = str("query");
      return {
        kind: "search",
        title: running
          ? (query ? `Searching fleet conversations: ${query}` : "Searching fleet conversations")
          : (query ? `Searched fleet conversations: ${query}` : "Searched fleet conversations"),
      };
    }
    case "fleet_read_thread":
      return { kind: "search", title: running ? "Reading another agent's thread" : "Read another agent's thread" };
    case "fleet_usage_summary": {
      const id = str("agentId");
      return {
        kind: "tool",
        title: running
          ? (id ? `Auditing usage for ${id}` : "Auditing fleet usage and routines")
          : (id ? `Audited usage for ${id}` : "Audited fleet usage and routines"),
      };
    }
    case "fleet_get_memory": {
      const id = str("agentId");
      return {
        kind: "note",
        title: running
          ? (id ? `Checking saved memory for ${id}` : "Checking another agent's memory")
          : (id ? `Checked saved memory for ${id}` : "Checked another agent's memory"),
      };
    }
    case "gmail_search": {
      const q = str("query");
      return {
        kind: "search",
        title: running
          ? (q ? `Searching Gmail: ${q}` : "Searching Gmail")
          : (q ? `Searched Gmail: ${q}` : "Searched Gmail"),
      };
    }
    case "gmail_get_message":
      return { kind: "tool", title: running ? "Reading a Gmail message" : "Read a Gmail message" };
    case "gmail_get_thread":
      return { kind: "tool", title: running ? "Reading a Gmail thread" : "Read a Gmail thread" };
    case "gmail_list_labels":
      return { kind: "tool", title: running ? "Listing Gmail labels" : "Listed Gmail labels" };
    case "gmail_create_draft": {
      const subject = str("subject");
      return {
        kind: "tool",
        title: running
          ? (subject ? `Creating Gmail draft: ${subject}` : "Creating a Gmail draft")
          : (subject ? `Created Gmail draft: ${subject}` : "Created a Gmail draft"),
      };
    }
    case "gmail_send_message": {
      const to = str("to");
      return {
        kind: "tool",
        title: running
          ? (to ? `Requesting approval to email ${to}` : "Requesting approval to send email")
          : (to ? `Requested approval to email ${to}` : "Requested approval to send email"),
      };
    }
    case "gmail_modify_labels":
      return {
        kind: "tool",
        title: running ? "Requesting approval to update Gmail labels" : "Requested approval to update Gmail labels",
      };
    case "calendar_list_calendars":
      return { kind: "tool", title: running ? "Listing calendars" : "Listed calendars" };
    case "calendar_list_events": {
      const q = str("query");
      return {
        kind: "search",
        title: running
          ? (q ? `Searching the calendar: ${q}` : "Checking the calendar")
          : (q ? `Searched the calendar: ${q}` : "Checked the calendar"),
      };
    }
    case "calendar_get_event":
      return { kind: "tool", title: running ? "Reading a calendar event" : "Read a calendar event" };
    case "calendar_create_event": {
      const title = str("title");
      return {
        kind: "tool",
        title: running
          ? (title ? `Requesting approval to add "${title}"` : "Requesting approval to add an event")
          : (title ? `Requested approval to add "${title}"` : "Requested approval to add an event"),
      };
    }
    case "calendar_update_event":
      return {
        kind: "tool",
        title: running ? "Requesting approval to change a calendar event" : "Requested approval to change a calendar event",
      };
    case "calendar_delete_event":
      return {
        kind: "tool",
        title: running ? "Requesting approval to delete a calendar event" : "Requested approval to delete a calendar event",
      };
    default:
      return null;
  }
}
