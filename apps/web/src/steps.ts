import { summarizeSteps, type Activity } from "@skishes/protocol";
import { withEllipsis } from "./avatar/mood.ts";

/** The closed line above an answer that stands for its steps. */
export interface StepsLine {
  /** The step whose icon the line shows. */
  lead: Activity;
  label: string;
  /** How many steps have finished, when the label names only the last of them. */
  finished?: number;
  /** Whether the line names a step that is still running. */
  live: boolean;
}

/**
 * What the line says about an answer's steps, or null when it has nothing to say yet.
 * `statusRow` means that the row above the message box already names the running step, so the
 * line names the last finished one instead.
 */
export function stepsLine(
  activities: readonly Activity[],
  { streaming, statusRow }: { streaming: boolean; statusRow: boolean },
): StepsLine | null {
  if (activities.length === 0) return null;
  const running = streaming ? activities.findLast((activity) => activity.status === "running") : undefined;
  if (streaming && statusRow) {
    const finished = activities.filter((activity) => activity.status !== "running");
    // A model thinks between most steps, so a finished thought would replace every action's name.
    const lead = finished.findLast((activity) => activity.kind !== "reasoning") ?? finished.at(-1);
    return lead ? { lead, label: lead.title, finished: finished.length, live: false } : null;
  }
  if (running) return { lead: running, label: withEllipsis(running.title), live: true };
  return { lead: activities.at(-1)!, label: summarizeSteps([...activities]), live: false };
}
