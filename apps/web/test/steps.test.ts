import { describe, expect, test } from "bun:test";
import type { Activity } from "@skishes/protocol";
import { stepsLine } from "../src/steps.ts";

function step(id: string, title: string, status: Activity["status"] = "done", kind: Activity["kind"] = "command"): Activity {
  return { id, kind, title, status, startedAt: 1, ...(status === "running" ? {} : { completedAt: 2 }) };
}

const read = step("1", "Read sidebar.ts", "done", "file");
const thought = step("2", "Thought it through", "done", "reasoning");
const running = step("3", "Running bun run test", "running");

describe("stepsLine beside the status row", () => {
  const live = { streaming: true, statusRow: true };

  test("says nothing until a step finishes", () => {
    expect(stepsLine([], live)).toBeNull();
    expect(stepsLine([running], live)).toBeNull();
  });

  test("names the last finished step and how many finished, not the running one", () => {
    expect(stepsLine([read, running], live)).toEqual({ lead: read, label: "Read sidebar.ts", finished: 1, live: false });
  });

  test("keeps the last action's name when the model has thought since then", () => {
    expect(stepsLine([read, thought, running], live)).toMatchObject({ label: "Read sidebar.ts", finished: 2 });
    expect(stepsLine([thought, running], live)).toMatchObject({ label: "Thought it through", finished: 1 });
  });

  test("a failed step counts as finished and leads the line", () => {
    const failed = step("4", "Ran bun run test", "failed");
    expect(stepsLine([read, failed, running], live)).toMatchObject({ lead: failed, finished: 2 });
  });

  test("sums up the steps once the answer ends", () => {
    expect(stepsLine([read, thought], { streaming: false, statusRow: true })).toMatchObject({ label: "Took 2 steps", live: false });
  });
});

test("stepsLine names the running step where no status row does, as in a voice call", () => {
  expect(stepsLine([read, running], { streaming: true, statusRow: false })).toEqual({ lead: running, label: "Running bun run test…", live: true });
});
