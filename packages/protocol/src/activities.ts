import type { Activity } from "./types.ts";

/** One line that sums up the steps behind an answer, such as "Searched the web · 4 steps". */
export function summarizeSteps(activities: Activity[]): string {
  const gmail = activities.filter((a) => a.title.includes("Gmail")).length;
  const web = activities.filter((a) => (a.kind === "search" || a.kind === "page") && !a.title.includes("Gmail")).length;
  const agentCalls = activities.filter((a) => a.kind === "agent").length;
  const steps = activities.filter((a) => a.kind !== "note" && a.kind !== "reasoning").length;
  const count = activities.length;
  const suffix = count === 1 ? "1 step" : `${count} steps`;
  if (agentCalls > 0 && agentCalls === steps) return `Messaged agents · ${suffix}`;
  if (gmail > 0 && gmail === steps) return `Checked Gmail · ${suffix}`;
  if (web > 0 && web === steps) return `Searched the web · ${suffix}`;
  if (steps === 0) return `Worked it through · ${suffix}`;
  return `Took ${suffix}`;
}
