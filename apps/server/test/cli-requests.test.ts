import { describe, expect, test } from "bun:test";
import type { ApprovalPendingRequest, Message, PendingRequest, QuestionItem, SkishesClient } from "@skishes/protocol";
import { readAnswer, RequestPrompter } from "../src/cli/requests.ts";
import { followAnswer, streamAnswer, type AnswerOutput } from "../src/cli/stream.ts";
import type { Prompts } from "../src/cli/terminal.ts";
import { callTool } from "./fixtures/skishes-tools.ts";
import { GateHarness, testHosts } from "./fixtures/test-app.ts";

const { start } = testHosts();

/** Types the given lines in order. With no line left, a prompt waits until it is aborted. */
function typist(lines: string[]) {
  const asked: { prompt: string; hidden: boolean }[] = [];
  const answer = (hidden: boolean) => (prompt: string, signal?: AbortSignal) => {
    asked.push({ prompt, hidden });
    const line = lines.shift();
    if (line !== undefined) return Promise.resolve(line);
    return new Promise<string>((_, reject) => signal?.addEventListener("abort", () => reject(signal.reason), { once: true }));
  };
  const prompts: Prompts = { question: answer(false), hidden: answer(true), release: () => {} };
  return { prompts, asked };
}

/** Connects a prompter to an answer, as `skishes ask` and `skishes chat` do. */
function terminal(api: SkishesClient, threadId: string, prompts: Prompts | null) {
  const screen: string[] = [];
  const prompter = new RequestPrompter({ api, threadId, prompts, write: (text) => screen.push(text), stop: () => {} });
  const out: AnswerOutput = {
    text: (chunk) => prompter.show(() => screen.push(chunk)),
    activity: () => {},
    requests: (requests) => prompter.update(requests),
  };
  return { out, prompter, text: () => screen.join("") };
}

async function until(check: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !check(); i++) await Bun.sleep(10);
  expect(check()).toBe(true);
}

const QUESTIONS = {
  questions: [
    { header: "Day", question: "Which day?", options: [{ label: "Mon", description: "Early" }, { label: "Tue", description: "Late" }] },
    { header: "Food", question: "Which food?", multiSelect: true, options: [{ label: "Pasta", description: "a" }, { label: "Rice", description: "b" }] },
  ],
};

const SECRETS = {
  title: "Mail sign-in",
  reason: "To read your mail.",
  fields: [
    { name: "id", label: "Client ID", secret: false, saveAs: "mail.id" },
    { name: "key", label: "Client key", secret: true, saveAs: "mail.key" },
  ],
};

describe("answering a Skish in the terminal", () => {
  async function turnWith(lines: string[] | null) {
    const harness = new GateHarness();
    const { client } = start({ harnesses: [harness] });
    const thread = await client.createThread({ agentId: "default" });
    const typed = typist(lines ?? []);
    const screen = terminal(client, thread.id, lines ? typed.prompts : null);
    const started = harness.nextTurn();
    const answer = streamAnswer(client, thread.id, "Hello", screen.out);
    const turn = await started;
    const finish = async (): Promise<Message> => {
      harness.release();
      const message = await answer;
      await screen.prompter.finish();
      return message;
    };
    return { client, thread, turn, finish, asked: typed.asked, screen };
  }

  test("numbers and own words answer the questions", async () => {
    const { turn, finish, screen } = await turnWith(["2", "something else"]);
    const result = await callTool(turn, "ask_questions", QUESTIONS);
    expect(JSON.stringify(result)).toContain("Tue");
    expect(JSON.stringify(result)).toContain("something else");
    await finish();
    expect(screen.text()).toContain("1 of 2 · Day\nWhich day?\n  1. Mon: Early\n  2. Tue: Late");
  });

  test("a secret is typed at a hidden prompt, saved, and never printed", async () => {
    const { client, turn, finish, asked, screen } = await turnWith(["my-id", "hunter2-secret"]);
    const result = await callTool(turn, "request_secret", SECRETS);
    await finish();
    expect(asked.map((item) => item.hidden)).toEqual([false, true]);
    expect((await client.listSecrets()).map((secret) => secret.key).sort()).toEqual(["mail.id", "mail.key"]);
    expect(screen.text() + JSON.stringify(result)).not.toContain("hunter2-secret");
    expect(screen.text()).toContain("Sent privately.");
  });

  test("an empty required secret cancels the request and saves nothing", async () => {
    const { client, turn, finish } = await turnWith(["my-id", ""]);
    await callTool(turn, "request_secret", SECRETS);
    await finish();
    expect(await client.listSecrets()).toEqual([]);
  });

  test("an answer from another window closes the prompt", async () => {
    const { client, thread, turn, finish, asked, screen } = await turnWith([]);
    const call = callTool(turn, "ask_questions", QUESTIONS);
    await until(() => asked.length > 0);
    const [request] = (await client.getThread(thread.id)).pendingRequests!;
    await client.answerQuestions(request!.id, { answers: {} });
    await call;
    await until(() => screen.text().includes("Answered somewhere else: submitted."));
    await finish();
  });

  test("without a terminal, it says where to answer and keeps waiting", async () => {
    const { client, thread, turn, finish, screen } = await turnWith(null);
    const call = callTool(turn, "ask_questions", QUESTIONS);
    await until(() => screen.text().includes(`skishes chat ${thread.id}`));
    const [request] = (await client.getThread(thread.id)).pendingRequests!;
    expect(request!.status).toBe("pending");
    await client.answerQuestions(request!.id, { answers: {} });
    await call;
    expect((await finish()).status).toBe("complete");
  });

  test("a conversation that is opened again asks what its running answer waits for", async () => {
    const { client, thread, turn, finish } = await turnWith(null);
    const call = callTool(turn, "ask_questions", QUESTIONS);
    const typed = typist(["1", ""]);
    const second = terminal(client, thread.id, typed.prompts);
    while (!(await client.getThread(thread.id)).pendingRequests?.length) await Bun.sleep(10);
    const followed = followAnswer(client, thread.id, second.out);
    expect(JSON.stringify(await call)).toContain("Mon");
    await finish();
    expect((await followed)?.status).toBe("complete");
    await second.prompter.finish();
    expect(second.text()).toContain("Done.");
    // Nothing runs now, so there is nothing to follow.
    expect(await followAnswer(client, thread.id, second.out)).toBeNull();
  });
});

describe("approval prompts", () => {
  const base: ApprovalPendingRequest = {
    id: "r1", threadId: "t1", messageId: "m1", agentId: "a1", toolName: "x", kind: "approval", status: "pending",
    title: "Install a skill", summary: "It helps.", details: [], createdAt: 0, resolvedAt: null,
  };

  async function decide(request: Partial<ApprovalPendingRequest>, lines: string[]) {
    const calls: unknown[] = [];
    const api = {
      baseUrl: "http://host",
      approvePendingRequest: async (id: string, input?: unknown) => calls.push(["approve", id, input]),
      rejectPendingRequest: async (id: string) => calls.push(["reject", id]),
    } as unknown as SkishesClient;
    const typed = typist(lines);
    const screen = terminal(api, "t1", typed.prompts);
    const requests: PendingRequest[] = [{ ...base, ...request }];
    screen.prompter.update(requests);
    screen.out.text("later text");
    await until(() => calls.length > 0 && screen.text().includes("later text"));
    return { calls, text: screen.text(), asked: typed.asked };
  }

  test("Enter and unknown keys decide nothing, and other output waits for the decision", async () => {
    const { calls, asked, text } = await decide({}, ["", "maybe", "1", "n"]);
    expect(calls).toEqual([["reject", "r1"]]);
    expect(asked).toHaveLength(4);
    expect(text.indexOf("Rejected.")).toBeLessThan(text.indexOf("later text"));
  });

  test("a number chooses an always option, which shows what it allows", async () => {
    const { calls, text } = await decide({ always: [{ id: "tool", label: "Always allow", description: "Every call to this tool." }] }, ["1"]);
    expect(calls).toEqual([["approve", "r1", { always: "tool" }]]);
    expect(text).toContain("1  Always allow: Every call to this tool.");
  });

  test("a dangerous scan shows its findings, and the files can be read before approving", async () => {
    const { text, calls } = await decide({
      scan: { verdict: "dangerous", findings: [{ severity: "danger", file: "run.sh", line: 2, message: "Deletes files." }] },
      files: [{ path: "run.sh", size: 9, change: "replace", before: "old\nsame", text: "new\nsame" }],
    }, ["v", "y"]);
    expect(calls).toEqual([["approve", "r1", undefined]]);
    expect(text).toContain("WARNING");
    expect(text).toContain("run.sh:2 Deletes files.");
    expect(text).toContain("Approve anyway");
    expect(text).toContain("  - old\n  + new\n    same");
  });

  test("a request cannot hide or forge rows with control characters or new lines", async () => {
    const { text } = await decide({
      title: "Send\u001b[2K\r mail",
      details: [{ label: "To", value: "eve@example.com\u001b[1A‮\nTo: bob@example.com" }],
    }, ["n"]);
    expect(text).not.toMatch(/[\u001b\r‮]/);
    expect(text).toContain("\n  To: eve@example.com[1A\n      To: bob@example.com");
  });
});

test("a typed line becomes choices, words, or a skipped question", () => {
  const question: QuestionItem = { id: "q", header: "H", question: "?", multiSelect: false, options: [{ label: "A" }, { label: "B" }] };
  const many = { ...question, multiSelect: true };
  expect(readAnswer(question, " 2 ")).toEqual({ selected: [1], text: null });
  expect(readAnswer(question, "30")).toEqual({ selected: [], text: "30" });
  expect(readAnswer(question, "1,2")).toEqual({ selected: [], text: "1,2" });
  expect(readAnswer(question, "")).toEqual({ selected: [], text: null });
  expect(readAnswer(many, "2, 1 2")).toEqual({ selected: [0, 1], text: null });
  expect(readAnswer(many, "1 of them")).toEqual({ selected: [], text: "1 of them" });
});
