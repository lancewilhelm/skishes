import { describe, expect, test } from "bun:test";
import type { QuestionPendingRequest } from "@skishes/protocol";
import { callTool, toolNames } from "./fixtures/skishes-tools.ts";
import { GateHarness, testHosts } from "./fixtures/test-app.ts";

const { start } = testHosts();

const DINNER = [
  {
    header: "Restaurant",
    question: "Which restaurant should I book?",
    options: [
      { label: "Lucia's Trattoria", description: "Italian, a 10-minute walk" },
      { label: "Kin Thai" },
    ],
  },
  { header: "Time", question: "What time?", options: [{ label: "5:30" }, { label: "7:00" }] },
  {
    header: "Diet",
    question: "Anything I should tell the restaurant?",
    multiSelect: true,
    options: [{ label: "Vegetarian" }, { label: "Nut allergy" }, { label: "Gluten-free" }],
  },
];

/** Waits until the thread has a pending question and returns it. */
async function pendingQuestion(client: ReturnType<typeof start>["client"], threadId: string): Promise<QuestionPendingRequest> {
  for (let attempt = 0; attempt < 50; attempt++) {
    const detail = await client.getThread(threadId);
    const request = detail.pendingRequests?.find((item) => item.kind === "question" && item.status === "pending");
    if (request?.kind === "question") return request;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("No pending question appeared.");
}

describe("ask_questions", () => {
  test("pauses the turn until the person answers, then returns each answer", async () => {
    const harness = new GateHarness();
    const { app, client } = start({ harnesses: [harness] });
    const thread = await client.createThread({ agentId: "default" });
    const turn = await harness.send(client, thread.id, "Book dinner for Saturday.");

    expect(toolNames(turn)).toContain("ask_questions");
    const call = callTool(turn, "ask_questions", { questions: DINNER });
    const request = await pendingQuestion(client, thread.id);

    expect(request.title).toBe("3 questions");
    expect(request.questions.map((question) => question.id)).toEqual(["q1", "q2", "q3"]);
    expect(request.questions[2]!.multiSelect).toBe(true);
    expect((await client.getThread(thread.id)).thread).toMatchObject({ pendingRequests: 1, pendingQuestion: true });

    const answered = await client.answerQuestions(request.id, {
      answers: {
        q1: { selected: [0], text: null },
        q2: { selected: [], text: "  Around 6 if they can  " },
        q3: { selected: [], text: null },
      },
    });
    expect(answered.status).toBe("submitted");
    expect(answered.kind === "question" && answered.answers).toEqual({
      q1: { selected: [0], text: null },
      q2: { selected: [], text: "Around 6 if they can" },
      q3: { selected: [], text: null },
    });

    const reply = await call;
    expect(reply.isError).toBe(false);
    expect(reply.data).toEqual({
      status: "answered",
      answers: [
        { header: "Restaurant", question: "Which restaurant should I book?", chosen: ["Lucia's Trattoria"], skipped: false },
        { header: "Time", question: "What time?", chosen: [], text: "Around 6 if they can", skipped: false },
        { header: "Diet", question: "Anything I should tell the restaurant?", chosen: [], skipped: true },
      ],
    });

    const after = await client.getThread(thread.id);
    expect(after.thread.pendingRequests ?? 0).toBe(0);
    expect(after.thread.pendingQuestion).toBeUndefined();
    const record = after.pendingRequests?.find((item) => item.id === request.id);
    expect(record?.status).toBe("submitted");

    harness.release();
    await app.chat.idle();
  });

  test("rejects answers that do not fit the questions", async () => {
    const harness = new GateHarness();
    const { app, client } = start({ harnesses: [harness] });
    const thread = await client.createThread({ agentId: "default" });
    const turn = await harness.send(client, thread.id, "Book dinner.");
    const call = callTool(turn, "ask_questions", { questions: DINNER });
    const request = await pendingQuestion(client, thread.id);

    await expect(client.answerQuestions(request.id, { answers: { q1: { selected: [0, 1], text: null } } })).rejects.toThrow("only one");
    await expect(client.answerQuestions(request.id, { answers: { q1: { selected: [5], text: null } } })).rejects.toThrow("does not exist");
    await expect(client.answerQuestions(request.id, { answers: { q9: { selected: [0], text: null } } })).rejects.toThrow("Unknown question");
    await expect(client.approvePendingRequest(request.id)).rejects.toThrow("a question, not an approval");

    // Missing answers count as skipped, and several choices are fine on a multi-select question.
    await client.answerQuestions(request.id, { answers: { q3: { selected: [2, 0], text: null } } });
    const reply = await call;
    const answers = (reply.data as { answers: { chosen: string[]; skipped: boolean }[] }).answers;
    expect(answers.map((answer) => answer.skipped)).toEqual([true, true, false]);
    expect(answers[2]!.chosen).toEqual(["Vegetarian", "Gluten-free"]);
    await expect(client.answerQuestions(request.id, { answers: {} })).rejects.toThrow("already been answered");

    harness.release();
    await app.chat.idle();
  });

  test("checks the questions that the agent asks", async () => {
    const harness = new GateHarness();
    const { app, client } = start({ harnesses: [harness] });
    const thread = await client.createThread({ agentId: "default" });
    const turn = await harness.send(client, thread.id, "Ask me things.");

    const tooMany = await callTool(turn, "ask_questions", { questions: [...DINNER, ...DINNER] });
    expect(tooMany.isError).toBe(true);
    expect(tooMany.text).toContain("at most 4");

    const oneOption = await callTool(turn, "ask_questions", {
      questions: [{ header: "Time", question: "What time?", options: [{ label: "7:00" }] }],
    });
    expect(oneOption.isError).toBe(true);
    expect(oneOption.text).toContain("2 to 6 options");

    const twins = await callTool(turn, "ask_questions", {
      questions: [{ header: "Time", question: "What time?", options: [{ label: "7:00" }, { label: "7:00" }] }],
    });
    expect(twins.isError).toBe(true);
    expect(twins.text).toContain("two options labeled");

    const longHeader = await callTool(turn, "ask_questions", {
      questions: [{ header: "A header that is far too long", question: "What?", options: [{ label: "A" }, { label: "B" }] }],
    });
    expect(longHeader.isError).toBe(true);
    expect(longHeader.text).toContain("at most 24");
    expect((await client.getThread(thread.id)).pendingRequests ?? []).toHaveLength(0);

    harness.release();
    await app.chat.idle();
  });

  test("stopping the turn cancels the questions", async () => {
    const harness = new GateHarness();
    const { app, client } = start({ harnesses: [harness] });
    const thread = await client.createThread({ agentId: "default" });
    const turn = await harness.send(client, thread.id, "Book dinner.");
    const call = callTool(turn, "ask_questions", { questions: DINNER.slice(0, 1) });
    const request = await pendingQuestion(client, thread.id);
    expect(request.title).toBe("Which restaurant should I book?");

    await client.interrupt(thread.id);
    const reply = await call;
    expect(reply.data).toEqual({ status: "cancelled", reason: "The turn was stopped." });
    const after = await client.getThread(thread.id);
    expect(after.pendingRequests?.find((item) => item.id === request.id)?.status).toBe("cancelled");

    harness.release();
    await app.chat.idle();
  });

  test("scheduled runs cannot ask questions", async () => {
    const harness = new GateHarness();
    const { app, client } = start({ harnesses: [harness] });
    const task = await client.createScheduledTask("default", {
      name: "Morning check",
      prompt: "Check things",
      schedule: { type: "daily", timeOfDay: "06:00" },
    });
    const next = harness.nextTurn();
    await client.runScheduledTask(task.id);
    const turn = await next;

    expect(toolNames(turn)).not.toContain("ask_questions");
    const reply = await callTool(turn, "ask_questions", { questions: DINNER });
    expect(reply.isError).toBe(true);
    expect(reply.text).toContain("interactive chat");

    harness.release();
    await app.chat.idle();
  });
});
