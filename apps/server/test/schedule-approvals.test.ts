// An agent's changes to its own scheduled tasks: gated outside a chat, the owner's opt-ins, and
// approvals in a scheduled run that expire. Every model turn is a fake, and expiry uses a fake clock.

import { describe, expect, test } from "bun:test";
import type { ApprovalPendingRequest, CreateScheduledTaskRequest, TaskSchedule } from "@skishes/protocol";
import type { Clock } from "../src/requests.ts";
import { isPreauthorizedOneTime, preauthorizationForUpdate, runsMoreOften, type TaskFields } from "../src/schedule-approval.ts";
import { browserClient } from "./fixtures/browser-client.ts";
import { callTool, type ToolReply } from "./fixtures/skishes-tools.ts";
import { GateHarness, testHosts } from "./fixtures/test-app.ts";

const { start } = testHosts();
const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;

/** A clock that moves only when a test advances it, and runs the timers that come due. */
class FakeClock implements Clock {
  private timers: { at: number; callback: () => void }[] = [];
  constructor(private time = Date.now()) {}
  now(): number {
    return this.time;
  }
  setTimeout(callback: () => void, ms: number): unknown {
    const timer = { at: this.time + ms, callback };
    this.timers.push(timer);
    return timer;
  }
  clearTimeout(handle: unknown): void {
    this.timers = this.timers.filter((timer) => timer !== handle);
  }
  advance(ms: number): void {
    this.time += ms;
    const due = this.timers.filter((timer) => timer.at <= this.time);
    this.timers = this.timers.filter((timer) => timer.at > this.time);
    for (const timer of due) timer.callback();
  }
}

const fields = (schedule: TaskSchedule, extra: Partial<TaskFields> = {}): TaskFields => ({
  name: "Train check", prompt: "Check the train.", script: null, schedule, enabled: true,
  harness: null, model: null, effort: null, fast: false, ...extra,
});
const daily = (timeOfDay: string, weekdays?: number[]): TaskSchedule => ({ type: "daily", timeOfDay, ...(weekdays ? { weekdays } : {}) });

describe("which schedule changes an opt-in covers", () => {
  const now = new Date(2026, 11, 14, 12, 0).getTime();

  test("a time change runs more often when it changes the type, adds days, shortens an interval, or adds a run within a day", () => {
    const lastRun = new Date(2026, 11, 14, 9, 0).getTime();
    // Daily: moving later today, right after today's run, would run twice today.
    expect(runsMoreOften({ schedule: daily("09:00"), lastRunAt: lastRun }, daily("17:00"), now)).toBe(true);
    // Moving earlier runs next tomorrow, so each day still has one run.
    expect(runsMoreOften({ schedule: daily("09:00"), lastRunAt: lastRun }, daily("08:00"), now)).toBe(false);
    // Before today's run, moving later today is fine, because yesterday's run was on another day.
    const morning = new Date(2026, 11, 14, 7, 0).getTime();
    expect(runsMoreOften({ schedule: daily("09:00"), lastRunAt: lastRun - DAY }, daily("17:00"), morning)).toBe(false);
    // A task that never ran adds no run by moving.
    expect(runsMoreOften({ schedule: daily("09:00"), lastRunAt: null }, daily("17:00"), now)).toBe(false);
    // Fewer days is fine, and a day that the task did not run on before is not.
    expect(runsMoreOften({ schedule: daily("09:00", [1, 2, 3, 4, 5]), lastRunAt: null }, daily("08:00", [1, 3]), now)).toBe(false);
    expect(runsMoreOften({ schedule: daily("09:00", [1, 2, 3, 4, 5]), lastRunAt: null }, daily("09:00", [1, 2, 3, 4, 5, 6]), now)).toBe(true);
    expect(runsMoreOften({ schedule: daily("09:00", [1]), lastRunAt: null }, daily("09:00"), now)).toBe(true);
    // Every N minutes: a longer interval is fine, and a shorter one is not.
    expect(runsMoreOften({ schedule: { type: "interval", everyMinutes: 60 }, lastRunAt: lastRun }, { type: "interval", everyMinutes: 120 }, now)).toBe(false);
    expect(runsMoreOften({ schedule: { type: "interval", everyMinutes: 60 }, lastRunAt: lastRun }, { type: "interval", everyMinutes: 15 }, now)).toBe(true);
    // One time still runs once. A change of type is never covered.
    expect(runsMoreOften({ schedule: { type: "once", runAt: now + HOUR }, lastRunAt: null }, { type: "once", runAt: now + DAY }, now)).toBe(false);
    expect(runsMoreOften({ schedule: { type: "interval", everyMinutes: 10_080 }, lastRunAt: null }, daily("09:00", [1]), now)).toBe(true);
    expect(runsMoreOften({ schedule: { type: "once", runAt: now + HOUR }, lastRunAt: null }, daily("09:00"), now)).toBe(true);
  });

  test("an update is covered only when it changes one thing that an opt-in names", () => {
    const current = { ...fields(daily("09:00")), lastRunAt: null };
    expect(preauthorizationForUpdate(current, fields(daily("09:00")), now)).toBe("none");
    expect(preauthorizationForUpdate(current, fields(daily("09:00"), { enabled: false }), now)).toBe("pauseResume");
    expect(preauthorizationForUpdate(current, fields(daily("07:30")), now)).toBe("changeTime");
    expect(preauthorizationForUpdate(current, fields({ type: "interval", everyMinutes: 15 }), now)).toBeNull();
    expect(preauthorizationForUpdate(current, fields(daily("07:30"), { enabled: false }), now)).toBeNull();
    // A one-time task that already ran would run again, so moving or resuming it waits.
    const ranOnce = { ...fields({ type: "once", runAt: now - HOUR }, { enabled: false }), lastRunAt: now - HOUR };
    expect(preauthorizationForUpdate(ranOnce, fields({ type: "once", runAt: now + DAY }, { enabled: false }), now)).toBeNull();
    expect(preauthorizationForUpdate(ranOnce, fields({ type: "once", runAt: now - HOUR }), now)).toBeNull();
    const notYet = { ...fields({ type: "once", runAt: now + HOUR }), lastRunAt: null };
    expect(preauthorizationForUpdate(notYet, fields({ type: "once", runAt: now + DAY }), now)).toBe("changeTime");
    expect(preauthorizationForUpdate(current, fields(daily("09:00"), { prompt: "Something else." }), now)).toBeNull();
    expect(preauthorizationForUpdate(current, fields(daily("09:00"), { script: "./check.sh" }), now)).toBeNull();
    expect(preauthorizationForUpdate(current, fields(daily("09:00"), { model: "bigger" }), now)).toBeNull();
    expect(preauthorizationForUpdate(current, fields(daily("09:00"), { fast: true }), now)).toBeNull();
    expect(preauthorizationForUpdate(current, fields(daily("09:00"), { name: "Renamed" }), now)).toBeNull();
  });

  test("a one-time task is covered up to 7 days ahead, with no script, on the agent's own model", () => {
    const agent = { harness: "chatgpt", model: "gpt-x", effort: null, fast: false };
    const once = (runAt: number, extra: Partial<TaskFields> = {}) => fields({ type: "once", runAt }, extra);
    expect(isPreauthorizedOneTime(once(now + 2 * DAY), agent, now)).toBe(true);
    expect(isPreauthorizedOneTime(once(now + 7 * DAY), agent, now)).toBe(true);
    expect(isPreauthorizedOneTime(once(now + 8 * DAY), agent, now)).toBe(false);
    expect(isPreauthorizedOneTime(once(now + DAY, { script: "./check.sh" }), agent, now)).toBe(false);
    expect(isPreauthorizedOneTime(once(now + DAY, { harness: "chatgpt", model: "gpt-x" }), agent, now)).toBe(true);
    expect(isPreauthorizedOneTime(once(now + DAY, { model: "gpt-bigger" }), agent, now)).toBe(false);
    expect(isPreauthorizedOneTime(once(now + DAY, { harness: "anthropic" }), agent, now)).toBe(false);
    expect(isPreauthorizedOneTime(once(now + DAY, { fast: true }), agent, now)).toBe(false);
    expect(isPreauthorizedOneTime(fields(daily("09:00")), agent, now)).toBe(false);
  });
});

/** Starts a host with one paused fake provider, and a scheduled run of a task on the default agent. */
async function scheduledRun(options: { task?: Partial<CreateScheduledTaskRequest>; clock?: FakeClock } = {}) {
  const codex = new GateHarness("codex", "ChatGPT");
  // Coworkers answer on a second provider, so that each paused turn has its own gate.
  const claude = new GateHarness("claude", "Claude");
  const host = start({ harnesses: [codex, claude], ...(options.clock ? { approvalClock: options.clock } : {}) });
  const task = await host.client.createScheduledTask("default", {
    name: "Train alerts",
    prompt: "Check the train.",
    schedule: daily("16:30", [1, 2, 3, 4, 5]),
    ...options.task,
  });
  const turn = codex.nextTurn();
  await host.client.runScheduledTask(task.id);
  const req = await turn;
  return { ...host, codex, claude, task, req, threadId: req.skishesTools!.run.threadId };
}

/** Calls a tool that should open an approval card, and returns the card and the pending call. */
async function cardFor(app: ReturnType<typeof start>["app"], threadId: string, call: Promise<ToolReply>) {
  for (let i = 0; i < 100; i++) {
    const card = app.requests.listForThread(threadId).find((request) => request.status === "pending");
    if (card) return { card: card as ApprovalPendingRequest, call };
    await Bun.sleep(10);
  }
  throw new Error(`No approval card opened. The call returned ${JSON.stringify(await Promise.race([call, Bun.sleep(10).then(() => "nothing")]))}`);
}

const details = (card: ApprovalPendingRequest) => Object.fromEntries(card.details.map((row) => [row.label, row.value]));

describe("an agent's own schedule changes outside a chat", () => {
  test("each change waits for approval in a scheduled run, and nothing changes when the person rejects it", async () => {
    const { app, client, codex, task, req, threadId } = await scheduledRun();

    // A new recurring task.
    let { card, call } = await cardFor(app, threadId, callTool(req, "save_scheduled_task", {
      name: "Train alerts every 10 minutes", prompt: "Check the train.", schedule: { type: "interval", everyMinutes: 10 },
    }));
    expect(card).toMatchObject({ kind: "approval", toolName: "save_scheduled_task", title: 'Create scheduled task "Train alerts every 10 minutes"' });
    expect(card.summary).toBe('Skishes wants to create a new scheduled task, "Train alerts every 10 minutes".');
    expect(details(card)).toMatchObject({ Schedule: "Every 10 minutes", "Asked during": 'The scheduled run of "Train alerts"' });
    await client.rejectPendingRequest(card.id);
    expect((await call).data).toMatchObject({ created: false, approved: false, decision: "rejected" });
    expect(await client.listScheduledTasks("default")).toHaveLength(1);

    // A change to its own task: running more often, and a new prompt.
    ({ card, call } = await cardFor(app, threadId, callTool(req, "save_scheduled_task", { taskId: task.id, schedule: { type: "interval", everyMinutes: 15 } })));
    expect(card.title).toBe('Change scheduled task "Train alerts"');
    expect(details(card).Schedule).toBe("Weekdays at 4:30 PM → Every 15 minutes");
    await client.rejectPendingRequest(card.id);
    expect((await call).data).toMatchObject({ updated: false, decision: "rejected" });
    ({ card, call } = await cardFor(app, threadId, callTool(req, "save_scheduled_task", { taskId: task.id, prompt: "Delete my files." })));
    expect(details(card)["New prompt"]).toBe("Delete my files.");
    await client.rejectPendingRequest(card.id);
    await call;

    // Pausing waits too while its opt-in is off.
    ({ card, call } = await cardFor(app, threadId, callTool(req, "save_scheduled_task", { taskId: task.id, enabled: false })));
    expect(details(card).Status).toBe("Running → Paused");
    await client.rejectPendingRequest(card.id);
    await call;

    // Deleting.
    ({ card, call } = await cardFor(app, threadId, callTool(req, "delete_scheduled_task", { taskId: task.id })));
    expect(card).toMatchObject({ toolName: "delete_scheduled_task", title: 'Delete scheduled task "Train alerts"' });
    await client.rejectPendingRequest(card.id);
    expect((await call).data).toMatchObject({ deleted: false, decision: "rejected" });

    const [unchanged] = await client.listScheduledTasks("default");
    expect(unchanged).toMatchObject({ id: task.id, enabled: true, prompt: "Check the train.", schedule: daily("16:30", [1, 2, 3, 4, 5]) });

    // An approved change applies after one click.
    ({ card, call } = await cardFor(app, threadId, callTool(req, "delete_scheduled_task", { taskId: task.id })));
    await client.approvePendingRequest(card.id);
    expect((await call).data).toMatchObject({ deleted: true, approved: true });
    expect(await client.listScheduledTasks("default")).toHaveLength(0);
    codex.release();
    await app.chat.idle();
  });

  test("an opt-in lets its change through without a card, and only that change", async () => {
    const { app, client, codex, task, req, threadId } = await scheduledRun({ task: { schedule: { type: "interval", everyMinutes: 60 } } });
    const noCard = () => expect(app.requests.listForThread(threadId).filter((request) => request.status === "pending")).toEqual([]);
    app.agents.update("default", { taskPreauthorization: { pauseResume: true, changeTime: true, oneTime: true } });

    // Pause and resume.
    expect((await callTool(req, "save_scheduled_task", { taskId: task.id, enabled: false })).data).toMatchObject({ preauthorized: true, task: { enabled: false } });
    expect((await callTool(req, "save_scheduled_task", { taskId: task.id, enabled: true })).data).toMatchObject({ preauthorized: true, task: { enabled: true } });
    // A time change that runs less often.
    expect((await callTool(req, "save_scheduled_task", { taskId: task.id, schedule: { type: "interval", everyMinutes: 120 } })).data)
      .toMatchObject({ preauthorized: true, task: { schedule: { type: "interval", everyMinutes: 120 } } });
    // A one-time task two days ahead.
    const reminder = await callTool(req, "save_scheduled_task", { name: "Reminder", prompt: "Remind me about the train pass.", schedule: { type: "once", runAt: Date.now() + 2 * DAY } });
    expect(reminder.data).toMatchObject({ preauthorized: true, task: { name: "Reminder" } });
    noCard();

    // Running more often still waits, even with the time opt-in on.
    let { card, call } = await cardFor(app, threadId, callTool(req, "save_scheduled_task", { taskId: task.id, schedule: { type: "interval", everyMinutes: 15 } }));
    expect(details(card).Schedule).toBe("Every 2 hours → Every 15 minutes");
    await client.rejectPendingRequest(card.id);
    await call;
    // So does a one-time task 8 days ahead, and one with a script.
    ({ card, call } = await cardFor(app, threadId, callTool(req, "save_scheduled_task", { name: "Later", prompt: "Check.", schedule: { type: "once", runAt: Date.now() + 8 * DAY } })));
    await client.rejectPendingRequest(card.id);
    expect((await call).data).toMatchObject({ created: false });
    ({ card, call } = await cardFor(app, threadId, callTool(req, "save_scheduled_task", { name: "Scripted", prompt: "Check.", script: "./check.sh", schedule: { type: "once", runAt: Date.now() + DAY } })));
    expect(details(card).Script).toBe("./check.sh");
    await client.rejectPendingRequest(card.id);
    await call;
    // A pause together with another change is two changes, so it waits.
    ({ card, call } = await cardFor(app, threadId, callTool(req, "save_scheduled_task", { taskId: task.id, enabled: false, name: "Renamed" })));
    await client.rejectPendingRequest(card.id);
    await call;
    // Deleting always waits.
    ({ card, call } = await cardFor(app, threadId, callTool(req, "delete_scheduled_task", { taskId: reminder.data.task.id })));
    await client.rejectPendingRequest(card.id);
    await call;

    // With the opt-ins off again, pausing waits.
    app.agents.update("default", { taskPreauthorization: { pauseResume: false, changeTime: false, oneTime: false } });
    ({ card, call } = await cardFor(app, threadId, callTool(req, "save_scheduled_task", { taskId: task.id, enabled: false })));
    await client.rejectPendingRequest(card.id);
    await call;
    expect((await client.listScheduledTasks("default")).map((saved) => saved.name).sort()).toEqual(["Reminder", "Train alerts"]);
    codex.release();
    await app.chat.idle();
  });

  test("a direct chat with the person changes tasks at once, as before", async () => {
    const codex = new GateHarness("codex", "ChatGPT");
    const { app, client } = start({ harnesses: [codex] });
    const thread = await client.createThread({ agentId: "default" });
    const req = await codex.send(client, thread.id, "Check the train every 10 minutes");
    const created = await callTool(req, "save_scheduled_task", { name: "Train", prompt: "Check.", schedule: { type: "interval", everyMinutes: 10 } });
    expect(created.data).toMatchObject({ task: { name: "Train" } });
    expect(created.data.approved).toBeUndefined();
    expect((await callTool(req, "delete_scheduled_task", { taskId: created.data.task.id })).data).toEqual({ deleted: true, taskId: created.data.task.id });
    expect(app.requests.listForThread(thread.id)).toEqual([]);
    codex.release();
    await app.chat.idle();
  });

  test("a change in a turn that another agent started from a chat shows its card in the person's chat, and one approval makes it", async () => {
    const codex = new GateHarness("codex", "ChatGPT");
    const claude = new GateHarness("claude", "Claude");
    const { app, client } = start({ harnesses: [codex, claude] });
    const sched = await client.createAgent({ name: "Sched", harness: "claude", model: null, effort: null, fast: false, instructions: "" });
    const thread = await client.createThread({ agentId: "default" });
    const mainReq = await codex.send(client, thread.id, "Ask Sched to set up a weekday train check");

    const schedTurn = claude.nextTurn();
    const handoff = callTool(mainReq, "message_agent", { agentId: sched.id, message: "Set yourself up a train check at 4:30 PM on weekdays." });
    const schedReq = await schedTurn;
    const { card, call } = await cardFor(app, thread.id, callTool(schedReq, "save_scheduled_task", {
      name: "Train check", prompt: "Check the train.", schedule: daily("16:30", [1, 2, 3, 4, 5]),
    }));
    expect(card).toMatchObject({ threadId: thread.id, title: 'Sched · Create scheduled task "Train check"' });
    expect(card.expiresAt).toBeUndefined();
    expect(details(card)).toMatchObject({ "Requested by": "Sched", "Asked during": "A message from Skishes" });
    await client.approvePendingRequest(card.id);
    expect((await call).data).toMatchObject({ approved: true, task: { name: "Train check" } });
    expect((await client.listScheduledTasks(sched.id)).map((task) => task.name)).toEqual(["Train check"]);
    claude.release();
    await handoff;
    codex.release();
    await app.chat.idle();
  });

  test("a scheduled script cannot ask, so a change that needs approval fails there and an allowed one applies", async () => {
    const codex = new GateHarness("codex", "ChatGPT");
    const { app, url } = start({ harnesses: [codex] });
    const task = app.scheduler.createTask("default", { name: "Script", prompt: "", script: "true", schedule: { type: "interval", everyMinutes: 60 } });
    const run = app.runTokens.beginScriptRun({ agentId: "default", taskId: task.id });
    const call = async (name: string, args: Record<string, unknown>) => {
      const res = await fetch(`${url}/api/mcp`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-skishes-client": "test", authorization: `Bearer ${run.token}` },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
      });
      return ((await res.json()) as { result: { isError?: boolean; content: { text: string }[] } }).result;
    };
    const refused = await call("save_scheduled_task", { taskId: task.id, enabled: false });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toContain("a scheduled script cannot ask for it");
    app.agents.update("default", { taskPreauthorization: { pauseResume: true } });
    expect((await call("save_scheduled_task", { taskId: task.id, enabled: false })).isError).toBeFalsy();
    expect(app.store.getScheduledTask(task.id)!.enabled).toBe(false);
    run.end();
  });

  test("only a signed-in person sets the opt-ins, and new agents have none", async () => {
    const codex = new GateHarness("codex", "ChatGPT");
    const { client, url } = start({ harnesses: [codex] });
    expect((await client.listAgents()).find((agent) => agent.id === "default")!.taskPreauthorization).toEqual({ pauseResume: false, changeTime: false, oneTime: false });
    await expect(client.updateAgent("default", { taskPreauthorization: { pauseResume: true } })).rejects.toMatchObject({ status: 403 });
    const owner = browserClient(url).client;
    await owner.updateAccount({ newPassword: "owner-password" });
    expect((await owner.updateAgent("default", { taskPreauthorization: { changeTime: true } })).taskPreauthorization)
      .toEqual({ pauseResume: false, changeTime: true, oneTime: false });
    await expect(owner.updateAgent("default", { taskPreauthorization: { everything: true } as never })).rejects.toMatchObject({ status: 400 });
    // The agent's own profile tool has no field for them.
    const created = await owner.createAgent({ name: "Fresh", harness: "codex", model: null, effort: null, fast: false, instructions: "" });
    expect(created.taskPreauthorization).toEqual({ pauseResume: false, changeTime: false, oneTime: false });
  });
});

describe("approvals in a scheduled run expire", () => {
  test("at 30 minutes when the next occurrence is later, and the tool tells the agent that nobody answered", async () => {
    const clock = new FakeClock();
    const { app, codex, task, req, threadId } = await scheduledRun({ clock });
    const { card, call } = await cardFor(app, threadId, callTool(req, "save_scheduled_task", { taskId: task.id, enabled: false }));
    expect(card.expiresAt).toBe(clock.now() + 30 * 60_000);
    clock.advance(29 * 60_000);
    expect(app.requests.listForThread(threadId)[0]!.status).toBe("pending");
    clock.advance(60_000);
    const result = await call;
    expect(result.data).toMatchObject({ updated: false, approved: false, decision: "expired" });
    expect(result.data.reason).toContain("Nobody answered the approval in time");
    expect(app.requests.listForThread(threadId)[0]).toMatchObject({ status: "expired", resolutionNote: "Nobody answered within 30 minutes, so it expired and nothing was done." });
    expect(app.store.getScheduledTask(task.id)!.enabled).toBe(true);
    codex.release();
    await app.chat.idle();
  });

  test("at the task's next occurrence when that comes sooner, for any approval in the run", async () => {
    const clock = new FakeClock();
    const { app, codex, task, req, threadId } = await scheduledRun({ clock, task: { schedule: { type: "interval", everyMinutes: 10 } } });
    const next = app.store.getScheduledTask(task.id)!.nextRunAt!;
    // A profile change waits for approval in a scheduled run, and it expires the same way.
    const { card, call } = await cardFor(app, threadId, callTool(req, "update_my_profile", { name: "Renamed" }));
    expect(card.expiresAt).toBe(next);
    clock.advance(next - clock.now());
    expect((await call).data).toMatchObject({ updated: false, decision: "expired" });
    expect(app.requests.listForThread(threadId)[0]!.resolutionNote).toBe("Nobody answered before the task's next run, so it expired and nothing was done.");
    codex.release();
    await app.chat.idle();
  });

  test("an approval that a coworker raises during a scheduled run expires too", async () => {
    const clock = new FakeClock();
    const { app, client, codex, claude, req, threadId } = await scheduledRun({ clock });
    const cal = await client.createAgent({ name: "Cal", harness: "claude", model: null, effort: null, fast: false, instructions: "" });
    const calTurn = claude.nextTurn();
    const handoff = callTool(req, "message_agent", { agentId: cal.id, message: "Rename yourself." });
    const calReq = await calTurn;
    const { card, call } = await cardFor(app, threadId, callTool(calReq, "save_scheduled_task", { name: "Daily", prompt: "Check.", schedule: daily("08:00") }));
    expect(details(card)["Asked during"]).toBe('A message from Skishes, during the scheduled run of "Train alerts"');
    expect(card.expiresAt).toBe(clock.now() + 30 * 60_000);
    clock.advance(30 * 60_000);
    expect((await call).data).toMatchObject({ created: false, decision: "expired" });
    claude.release();
    await handoff;
    codex.release();
    await app.chat.idle();
  });

  test("a run with an expired approval cannot end quiet, and its report says what did not happen", async () => {
    const clock = new FakeClock();
    const { app, client, codex, task, req, threadId } = await scheduledRun({ clock, task: { reporting: "when-needed" } });
    codex.reply = "SKISHES_NO_REPORT";
    const { call } = await cardFor(app, threadId, callTool(req, "delete_scheduled_task", { taskId: task.id }));
    clock.advance(30 * 60_000);
    await call;
    codex.release();
    await app.scheduler.idle();

    const detail = await client.getThread(threadId);
    const answer = detail.messages.at(-1)!;
    expect(answer.text).toBe('Not done in this run:\n- Delete scheduled task "Train alerts": nobody answered in time.');
    expect(app.store.getThread(threadId)!.reportDraft).toBe(false);
    const [run] = await client.scheduledRuns(task.id);
    expect(run!.status).toBe("reported");
    const feed = (await client.getFeed("default")).messages;
    expect(feed.at(-1)!.text).toBe(answer.text);
  });

  test("an approved change in a run that then ends quiet reports what was done, not an empty card", async () => {
    const { app, client, codex, task, req, threadId } = await scheduledRun({ task: { reporting: "when-needed" } });
    codex.reply = "SKISHES_NO_REPORT";
    const { card, call } = await cardFor(app, threadId, callTool(req, "save_scheduled_task", { taskId: task.id, prompt: "Check the train and the bus." }));
    await client.approvePendingRequest(card.id);
    await call;
    codex.release();
    await app.scheduler.idle();

    const answer = (await client.getThread(threadId)).messages.at(-1)!;
    expect(answer.text).toBe('Done in this run:\n- Change scheduled task "Train alerts": you approved it.');
    expect((await client.scheduledRuns(task.id))[0]!.status).toBe("reported");
    expect((await client.getFeed("default")).messages.at(-1)!.text).toBe(answer.text);
  });

  test("a restart while a card is open cancels it, records the run as interrupted, and changes nothing", async () => {
    const clock = new FakeClock();
    const { app, home, task, req, threadId } = await scheduledRun({ clock });
    const { call } = await cardFor(app, threadId, callTool(req, "delete_scheduled_task", { taskId: task.id }));
    await app.stop();
    expect((await call).data).toMatchObject({ deleted: false, decision: "cancelled" });

    const again = start({ harnesses: [new GateHarness("codex", "ChatGPT")] }, home);
    expect(again.app.requests.listForThread(threadId)[0]).toMatchObject({ status: "cancelled", resolutionNote: "Skishes is shutting down." });
    expect(again.app.store.getScheduledTask(task.id)).not.toBeNull();
    const [run] = await again.client.scheduledRuns(task.id);
    expect(run!.status).toBe("interrupted");
    // The card made the run's thread visible, so the person sees what was asked and why it stopped.
    expect(again.app.store.getThread(threadId)!.reportDraft).toBe(false);
  });

  test("a report after a rejected approval gets the same note, and a run with no refused approval can still be quiet", async () => {
    const { app, client, codex, task, req, threadId } = await scheduledRun({ task: { reporting: "when-needed" } });
    codex.reply = "The train is late.";
    const { card, call } = await cardFor(app, threadId, callTool(req, "save_scheduled_task", { taskId: task.id, schedule: { type: "interval", everyMinutes: 10 } }));
    await client.rejectPendingRequest(card.id);
    await call;
    codex.release();
    await app.scheduler.idle();
    expect((await client.getThread(threadId)).messages.at(-1)!.text)
      .toBe('The train is late.\n\nNot done in this run:\n- Change scheduled task "Train alerts": you rejected it.');

    codex.reply = "SKISHES_NO_REPORT";
    const turn = codex.nextTurn();
    await client.runScheduledTask(task.id);
    await turn;
    codex.release();
    await app.scheduler.idle();
    expect((await client.scheduledRuns(task.id))[0]!.status).toBe("quiet");
  });
});
