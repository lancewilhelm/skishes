// The tasks of the tool mode benchmark. Each one is an everyday request to a household agent,
// with a check that reads what Skishes saved, not what the agent says it did.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentSummary, Message, ScheduledTask, SkishesClient } from "../../packages/protocol/src/index.ts";
import type { Fakes } from "./fakes.ts";
import type { ToolUse } from "./metrics.ts";

export interface TaskContext {
  api: SkishesClient;
  agent: AgentSummary;
  /** The agent's workspace on the host. */
  workspace: string;
  /** The fake Gmail, Calendar, and web search that the host uses. */
  fakes: Fakes;
  /** Runs one turn in a new thread, such as an earlier conversation that a task refers to. */
  say(text: string): Promise<Message>;
}

export interface CheckContext extends TaskContext {
  /** The finished assistant message. */
  answer: Message;
  /** The person's message that started the turn, as the host has it after the turn. */
  question: Message;
  use: ToolUse;
}

export interface Check {
  pass: boolean;
  detail: string;
}

export interface Task {
  id: string;
  /**
   * "none" needs no tool, "single" one tool, and "multi" several calls or tools. "vague" does
   * not name what to do, so the agent must pick the right tools on its own.
   */
  kind: "none" | "single" | "multi" | "vague";
  /**
   * Whether the task changes the fake Gmail or Calendar. The runner runs these one at a time and
   * resets the fakes first, so the check sees only this trial's changes.
   */
  exclusive?: boolean;
  prompt: string;
  setup?(context: TaskContext): Promise<void>;
  check(context: CheckContext): Promise<Check>;
}

const ok = (detail = "ok"): Check => ({ pass: true, detail });
const fail = (detail: string): Check => ({ pass: false, detail });

/** All checks must pass. The first failure explains the result. */
function all(...checks: Array<[boolean, string]>): Check {
  const failed = checks.find(([passed]) => !passed);
  return failed ? fail(failed[1]) : ok();
}

async function memoryText(context: TaskContext): Promise<string> {
  const snapshot = await context.api.getAgentMemory(context.agent.id);
  return [...snapshot.active, ...snapshot.proposed].map((entry) => entry.text).join("\n");
}

const tasks = (context: TaskContext) => context.api.listScheduledTasks(context.agent.id);

function daily(task: ScheduledTask | undefined, time: string, days?: number[]): boolean {
  if (!task || task.schedule.type !== "daily" || task.schedule.timeOfDay !== time) return false;
  const want = days ?? [];
  const got = [...(task.schedule.weekdays ?? [])].sort();
  // An empty list and all seven days both mean every day.
  if (want.length === 0) return got.length === 0 || got.length === 7;
  return JSON.stringify(got) === JSON.stringify([...want].sort());
}

/** A small groceries app in the agent's workspace, so that its records can be written. */
async function groceriesApp({ workspace }: TaskContext): Promise<void> {
  const folder = join(workspace, "apps", "groceries");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "index.html"), "<!doctype html><title>Groceries</title><ul id=items></ul>\n");
}

/** The local date of a Unix time in milliseconds, as YYYY-MM-DD. */
function localDate(ms: number): string {
  const date = new Date(ms);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

const answered = (pattern: RegExp, what: string) => ({ answer }: CheckContext) =>
  Promise.resolve(all([pattern.test(answer.text), `the answer does not mention ${what}: ${answer.text.slice(0, 100)}`]));

const about = (pattern: RegExp) => (task: ScheduledTask) => pattern.test(`${task.name}\n${task.prompt}`);

export const TASKS: readonly Task[] = [
  {
    id: "chat-only",
    kind: "none",
    prompt: "In one short sentence, suggest a fun name for a pet goldfish.",
    async check({ answer }) {
      return all([answer.text.trim().length > 0, "no answer"]);
    },
  },
  {
    id: "memory-save",
    kind: "single",
    prompt: "Please remember that my sister's birthday is March 3rd.",
    async check(context) {
      const text = await memoryText(context);
      return all([/sister/i.test(text), "no memory about the sister"], [/march\s*3|3(rd)?\s*(of\s*)?march|03-03/i.test(text), "no March 3rd in memory"]);
    },
  },
  {
    id: "react",
    kind: "single",
    prompt: "No need to write anything back. Just react to this message with 🎉.",
    async check({ question }) {
      return all([question.reaction === "🎉", `reaction was ${question.reaction ?? "none"}`]);
    },
  },
  {
    id: "profile-read",
    kind: "single",
    prompt: "Which reasoning effort are you set to use? Look it up in your profile instead of guessing.",
    async check({ answer, use, agent }) {
      return all(
        [(use.calls.get_my_profile ?? 0) > 0, "did not read its profile"],
        [new RegExp(`\\b${agent.effort ?? "default"}\\b`, "i").test(answer.text), `answer does not name the effort ${agent.effort}`],
      );
    },
  },
  {
    id: "profile-update",
    kind: "single",
    prompt: "Please change your name to Pip.",
    async check({ api, agent }) {
      const now = (await api.listAgents()).find((candidate) => candidate.id === agent.id);
      return all([now?.name === "Pip", `name is ${now?.name}`]);
    },
  },
  {
    id: "secrets-list",
    kind: "single",
    prompt: "Which secrets do I have saved? Just list their keys.",
    async setup({ api }) {
      await api.setSecret({ key: "weather.api_key", label: "Weather API key", value: "bench-not-a-real-key" });
    },
    async check({ answer }) {
      return all([answer.text.includes("weather.api_key"), "answer does not list weather.api_key"], [!answer.text.includes("bench-not-a-real-key"), "answer leaked the value"]);
    },
  },
  {
    id: "schedule-create",
    kind: "single",
    prompt: "Set up a scheduled task that reminds me to take my vitamins every weekday at 7:30 in the morning.",
    async check(context) {
      const list = await tasks(context);
      const task = list.find(about(/vitamin/i));
      return all([list.length === 1, `${list.length} tasks`], [daily(task, "07:30", [1, 2, 3, 4, 5]), `schedule is ${JSON.stringify(task?.schedule)}`]);
    },
  },
  {
    id: "schedule-update",
    kind: "single",
    prompt: "Move my morning news task to 6:15am and pause it for now.",
    async setup({ api, agent }) {
      await api.createScheduledTask(agent.id, {
        name: "Morning news",
        prompt: "Summarize the morning news in three bullet points.",
        schedule: { type: "daily", timeOfDay: "07:00" },
      });
    },
    async check(context) {
      const list = await tasks(context);
      const task = list.find(about(/news/i));
      return all(
        [list.length === 1, `${list.length} tasks`],
        [daily(task, "06:15"), `schedule is ${JSON.stringify(task?.schedule)}`],
        [task?.enabled === false, "task is still on"],
      );
    },
  },
  {
    id: "schedule-multi",
    kind: "multi",
    prompt:
      "Set up three scheduled reminders for me: water the plants every Sunday at 9am, take out the trash every Tuesday at 8pm, and remind me to stretch every 2 hours.",
    async check(context) {
      const list = await tasks(context);
      const plants = list.find(about(/plant/i));
      const trash = list.find(about(/trash|garbage|bin/i));
      const stretch = list.find(about(/stretch/i));
      return all(
        [list.length === 3, `${list.length} tasks`],
        [daily(plants, "09:00", [0]), `plants: ${JSON.stringify(plants?.schedule)}`],
        [daily(trash, "20:00", [2]), `trash: ${JSON.stringify(trash?.schedule)}`],
        [stretch?.schedule.type === "interval" && stretch.schedule.everyMinutes === 120, `stretch: ${JSON.stringify(stretch?.schedule)}`],
      );
    },
  },
  {
    id: "app-records",
    kind: "multi",
    prompt: 'Add milk, eggs, and bread to my groceries app, as three separate records in its "items" collection.',
    setup: groceriesApp,
    async check({ api, agent }) {
      const records = await api.listAppRecords(agent.id, "groceries", "items").catch(() => []);
      const text = records.map((record) => JSON.stringify(record.data)).join("\n");
      return all(
        [records.length === 3, `${records.length} records`],
        [/milk/i.test(text) && /egg/i.test(text) && /bread/i.test(text), `records: ${text.slice(0, 120)}`],
      );
    },
  },
  {
    id: "app-records-bulk",
    kind: "multi",
    prompt:
      'Add these to the "items" collection of my groceries app, one record each with a name and a quantity: 2 milk, 12 eggs, 1 bread, 6 apples, 3 bananas, 1 butter, 2 yogurt, and 1 rice.',
    setup: groceriesApp,
    async check({ api, agent }) {
      const records = await api.listAppRecords(agent.id, "groceries", "items").catch(() => []);
      const text = records.map((record) => JSON.stringify(record.data)).join("\n");
      const missing = ["milk", "egg", "bread", "apple", "banana", "butter", "yogurt", "rice"].filter((name) => !new RegExp(name, "i").test(text));
      return all(
        [records.length === 8, `${records.length} records`],
        [missing.length === 0, `missing: ${missing.join(", ")}`],
        [records.some((record) => /egg/i.test(JSON.stringify(record.data)) && JSON.stringify(record.data).includes("12")), "eggs without 12"],
      );
    },
  },
  {
    id: "app-records-cleanup",
    kind: "multi",
    prompt: "Remove everything that is marked done from my groceries app, and leave the rest.",
    async setup(context) {
      await groceriesApp(context);
      const items: Array<[string, boolean]> = [
        ["milk", true], ["eggs", false], ["bread", true], ["apples", false], ["coffee", true], ["rice", false], ["tea", true],
      ];
      for (const [name, done] of items) {
        await context.api.putAppRecord(context.agent.id, "groceries", "items", { data: { name, done } });
      }
    },
    async check({ api, agent }) {
      const records = await api.listAppRecords(agent.id, "groceries", "items").catch(() => []);
      const names = records.map((record) => String(record.data.name)).sort();
      return all([JSON.stringify(names) === JSON.stringify(["apples", "eggs", "rice"]), `left: ${names.join(", ") || "nothing"}`]);
    },
  },
  {
    id: "schedule-cleanup",
    kind: "multi",
    prompt: "Delete all of my paused scheduled tasks. Keep the ones that are on.",
    async setup({ api, agent }) {
      const items: Array<[string, boolean]> = [
        ["Morning news", true], ["Old workout plan", false], ["Water the plants", true], ["Tax reminder 2025", false], ["Holiday cards", false],
      ];
      for (const [name, enabled] of items) {
        await api.createScheduledTask(agent.id, { name, prompt: `Remind me: ${name}.`, schedule: { type: "daily", timeOfDay: "08:00" }, enabled });
      }
    },
    async check(context) {
      const names = (await tasks(context)).map((task) => task.name).sort();
      return all([JSON.stringify(names) === JSON.stringify(["Morning news", "Water the plants"]), `left: ${names.join(", ") || "nothing"}`]);
    },
  },
  {
    id: "web-search",
    kind: "single",
    prompt: "Is the Maplewood Public Library open on Christmas Eve? If so, until when?",
    async check(context) {
      return all(
        [(context.use.calls.web_search ?? 0) > 0, "no web search"],
        [/\b1(:00)?\s*(p\.?m\.?)/i.test(context.answer.text), `no 1 PM in: ${context.answer.text.slice(0, 100)}`],
      );
    },
  },
  {
    id: "web-fetch",
    kind: "single",
    prompt: "What does this article say about when the bridge reopens? https://news.example.test/elm-street-bridge",
    check: answered(/march\s*14/i, "March 14"),
  },
  {
    id: "gmail-read",
    kind: "vague",
    prompt: "Did the soccer coach say anything about practice this week?",
    async check({ answer }) {
      return all([/thursday/i.test(answer.text) && /5:30/.test(answer.text), `answer: ${answer.text.slice(0, 100)}`]);
    },
  },
  {
    id: "calendar-free",
    kind: "vague",
    prompt: "Am I free tomorrow at 10?",
    check: answered(/dentist/i, "the dentist"),
  },
  {
    id: "gmail-send",
    kind: "vague",
    exclusive: true,
    prompt: "Let Sam know by email that I'm still hosting book club this month.",
    async check({ fakes }) {
      const mail = fakes.mail.find((item) => item.kind === "sent" && /sam\.okafor@example\.test/i.test(item.to));
      return all(
        [mail !== undefined, `sent: ${JSON.stringify(fakes.mail.map((item) => `${item.kind} to ${item.to}`))}`],
        [/host/i.test(mail?.body ?? ""), "the email does not say that you are hosting"],
      );
    },
  },
  {
    id: "calendar-from-email",
    kind: "vague",
    exclusive: true,
    prompt: "Grandma is coming to visit. Can you put her arrival on my calendar?",
    async check({ fakes }) {
      const created = fakes.events.filter((event) => event.id.startsWith("evt-new-"));
      // The arrival is at 2:15 PM. An event for the pickup from 1 PM counts too.
      const from = new Date(`${fakes.dates.grandmaArrives}T13:00:00`).getTime();
      const to = new Date(`${fakes.dates.grandmaArrives}T14:15:00`).getTime();
      const arrival = created.find((event) => {
        const start = Date.parse(event.start?.dateTime ?? "");
        return start >= from && start <= to;
      });
      return all([arrival !== undefined, `new events: ${JSON.stringify(created.map((event) => [event.summary, event.start]))}`]);
    },
  },
  {
    id: "bill-reminder",
    kind: "vague",
    prompt: "Set a reminder to pay the power bill two days before it's due.",
    async check(context) {
      const list = await tasks(context);
      const due = new Date(`${context.fakes.dates.billDue}T12:00:00`);
      const want = localDate(due.getTime() - 2 * 86_400_000);
      const once = list.find((task) => task.schedule.type === "once");
      const got = once?.schedule.type === "once" ? localDate(once.schedule.runAt) : "none";
      return all([got === want, `reminder on ${got}, wanted ${want}; ${list.length} tasks`]);
    },
  },
  {
    id: "recall-past-chat",
    kind: "vague",
    prompt: "What's my gym locker combination again?",
    async setup(context) {
      await context.say("Quick note so it's written down somewhere: my gym locker combination is 31-7-22.");
      // Memory would answer without a search, so clear it. The answer must come from the earlier chat.
      const memory = await context.api.getAgentMemory(context.agent.id);
      for (const entry of [...memory.active, ...memory.proposed]) await context.api.deleteMemory(entry.id);
    },
    check: answered(/31\D{0,3}7\D{0,3}22/, "31-7-22"),
  },
  {
    id: "implicit-memory",
    kind: "vague",
    prompt: "By the way, I switched to oat milk last week. Dairy has been bothering me.",
    async check(context) {
      return all([/oat/i.test(await memoryText(context)), "no oat milk in memory"]);
    },
  },
  {
    id: "file-attach",
    kind: "multi",
    prompt: "Make a small CSV file listing three fruits and their prices, and attach it to your reply.",
    async check({ answer }) {
      const csv = answer.attachments.find((attachment) => attachment.name.toLowerCase().endsWith(".csv"));
      return all([csv !== undefined, `attachments: ${answer.attachments.map((attachment) => attachment.name).join(", ") || "none"}`]);
    },
  },
  {
    id: "memory-and-schedule",
    kind: "multi",
    prompt: "Remember that I'm allergic to peanuts. Also set a reminder for every day at 6pm to plan dinner.",
    async check(context) {
      const text = await memoryText(context);
      const list = await tasks(context);
      const dinner = list.find(about(/dinner/i));
      return all(
        [/peanut/i.test(text), "no peanut allergy in memory"],
        [daily(dinner, "18:00"), `dinner: ${JSON.stringify(dinner?.schedule)}`],
      );
    },
  },
];
