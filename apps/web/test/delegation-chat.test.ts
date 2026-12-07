import type { Activity, AgentDelegation } from "@staf/protocol";
import { describe, expect, test } from "bun:test";
import { delegationChat } from "../src/delegation-chat.ts";

function delegation(
  id: string,
  target: string,
  status: Activity["status"],
  startedAt: number,
  completedAt: number | undefined,
  extra: Partial<AgentDelegation> = {},
): Activity {
  return {
    id,
    kind: "agent",
    title: `Messaged ${target}`,
    status,
    startedAt,
    completedAt,
    delegation: { targetAgentId: target, targetAgentName: target, prompt: `Hi ${target}`, threadId: `t-${target}`, ...extra },
  };
}

const summary = (activities: Activity[]) =>
  delegationChat(activities, "director").map((e) => `${e.kind}:${e.senderId}${e.startsGroup ? "*" : ""}`);

describe("delegation chat", () => {
  test("parallel messages read in the order they happened, and the caller's messages share one name line", () => {
    const activities = [
      delegation("a", "maya", "done", 1_000, 4_000, { reply: "Drink water." }),
      delegation("b", "nora", "done", 1_100, 3_000, { reply: "Take your keys." }),
    ];
    expect(summary(activities)).toEqual(["sent:director*", "sent:director", "reply:nora*", "reply:maya*"]);
    const sent = delegationChat(activities, "director")[0];
    expect(sent).toMatchObject({ kind: "sent", targetId: "maya", text: "Hi maya" });
    const reply = delegationChat(activities, "director").find((e) => e.kind === "reply" && e.senderId === "maya");
    expect(reply).toMatchObject({ durationMs: 3_000, threadId: "t-maya", text: "Drink water." });
  });

  test("quiet, failed, and pending answers become their own entries, with pending ones last", () => {
    const activities = [
      delegation("a", "maya", "running", 1_000, undefined),
      delegation("b", "nora", "done", 1_100, 2_000, { quiet: true, reply: null }),
      delegation("c", "ivy", "failed", 1_200, 2_500, { error: "Timed out" }),
    ];
    expect(summary(activities)).toEqual([
      "sent:director*",
      "sent:director",
      "sent:director",
      "quiet:nora*",
      "failed:ivy*",
      "waiting:maya*",
    ]);
    expect(delegationChat(activities, "director").find((e) => e.kind === "failed")).toMatchObject({ error: "Timed out" });
  });

  test("messages from one agent far apart in time each show the name line", () => {
    const activities = [
      delegation("a", "maya", "done", 0, 1_000, { reply: "One" }),
      delegation("b", "maya", "done", 10 * 60_000, 10 * 60_000 + 500, { reply: "Two" }),
    ];
    expect(summary(activities)).toEqual(["sent:director*", "reply:maya*", "sent:director*", "reply:maya*"]);
  });
});
