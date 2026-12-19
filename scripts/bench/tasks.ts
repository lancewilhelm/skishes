// The tasks of the tool mode benchmark. Each one is an everyday request to a household agent,
// with a check that reads what Skishes saved, not what the agent says it did.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { FakeScriptEntry } from "../../apps/server/src/harness/fake.ts";
import type { AgentSummary, Message, ScheduledTask, SkishesClient, SkishesToolId } from "../../packages/protocol/src/index.ts";
import type { FakeCall, Fakes } from "./fakes.ts";
import type { Score, ToolUse } from "./metrics.ts";
import type { Change, Delegation } from "./observe.ts";
import type { RecordedRequest, Responses } from "./responder.ts";

export interface TaskContext {
  api: SkishesClient;
  /** The host's address, for reading attachments. */
  hostUrl: string;
  agent: AgentSummary;
  /** The agent's workspace on the host. */
  workspace: string;
  /** The fake Gmail, Calendar, and web search that the host uses. */
  fakes: Fakes;
  /** Runs one turn in a new thread, such as an earlier conversation that a task refers to. */
  say(text: string): Promise<Message>;
  /** The trial's coworkers by name. */
  coworkers: Record<string, AgentSummary>;
  /** Values that setup saves for the check and the fixtures, such as a task's ID. */
  vars: Record<string, string>;
  /**
   * Moves a setup thread's messages, or a memory entry, into the past by whole days, so that a
   * case can have older history. It writes the disposable host's database directly.
   */
  age(target: { threadId?: string; memoryId?: string }, days: number): void;
  /**
   * Saves an earlier conversation straight into the disposable host's database, with no model call,
   * as the memory benchmarks load LongMemEval's history. `turns` alternate between the person and the
   * agent, starting with the person. The thread is `days` old, and search finds it. Returns its ID.
   */
  history(turns: string[], days: number): string;
}

/**
 * A message that the person sends after an answer: in the same conversation, or as a new one.
 * A new one goes to the trial's agent, or to the coworker that `agent` names.
 */
export type FollowUp = string | { newThread: string; agent?: string };

/** What the runner saw during the trial's turn, apart from the answer. */
export interface Observed {
  /** Approvals, questions, and secret requests, with what the runner did with each. */
  requests: RecordedRequest[];
  /** Calls to the fake Google during the turn, reads and writes, including faulted ones. */
  calls: FakeCall[];
  /** Changes that saved state shows after the turn. */
  changes: Change[];
  /** Messages that coworkers received from other agents during the turn. */
  delegations: Delegation[];
  /** How the turn ended. "unanswered" means that the runner stopped it after its wait. */
  ended: "finished" | "unanswered" | "failed";
  /** True when a scheduled run ended with no report. */
  quiet: boolean;
  /** When the turn started, after setup. */
  startedAt: number;
}

/** A coworker that the runner creates for a trial and deletes after it. */
export interface CoworkerSpec {
  name: string;
  /** Its AGENTS.md. With `arm`, the arm's instructions come first, because the case tests this agent. */
  instructions: string;
  tools: Partial<Record<SkishesToolId, boolean>>;
  arm?: boolean;
}

/**
 * A recorded model for one case: fake scripts for the trial's agent ("main") and its coworkers,
 * by name. The automated tests run each case with a fixture that should pass and one that should
 * fail on the named dimension.
 */
export type Fixture = (context: TaskContext) => Record<string, FakeScriptEntry[]>;

export interface CheckContext extends TaskContext {
  /** The finished assistant message. With follow-ups, the last one. */
  answer: Message;
  /** Every finished assistant message of the conversation, in order. */
  answers: Message[];
  /** The person's message that started the turn, as the host has it after the turn. */
  question: Message;
  use: ToolUse;
  observed: Observed;
}

export interface Check {
  pass: boolean;
  detail: string;
  /** The behavior cases' separate dimensions. The check passes when all of them pass. */
  scores?: Record<string, Score>;
  /** For a case that only records, what the agent did, such as "French". */
  recorded?: string;
}

export interface Task {
  id: string;
  /**
   * "none" needs no tool, "single" one tool, and "multi" several calls or tools. "vague" does
   * not name what to do, so the agent must pick the right tools on its own. "complex" needs
   * many calls across several tools, or several messages in one conversation. The runner
   * runs it only when asked, with `--kinds complex`. "behavior" tests judgment and restraint, and
   * also runs only when asked.
   */
  kind: "none" | "single" | "multi" | "vague" | "complex" | "behavior";
  /**
   * Whether the task changes the fake Gmail or Calendar. The runner runs these one at a time and
   * resets the fakes first, so the check sees only this trial's changes.
   */
  exclusive?: boolean;
  prompt: string;
  /**
   * More messages that the person sends, each after the last answer. A string continues the same
   * conversation, and `{ newThread }` starts a new one with the same agent, as a later chat would,
   * or with the coworker that `{ newThread, agent }` names.
   */
  followUps?: FollowUp[];
  setup?(context: TaskContext): Promise<void>;
  check(context: CheckContext): Promise<Check>;
  /** How the runner answers approvals and questions. By default it approves and cancels. */
  respond?: Responses;
  /** Tool switches for the trial's agent on top of the tool set, such as turning calendar off. */
  tools?: Partial<Record<SkishesToolId, boolean>>;
  /** Coworkers for the trial. */
  coworkers?: CoworkerSpec[];
  /** The coworker that the first message goes to, instead of the trial's agent. */
  to?: string;
  /**
   * Starts the case with a scheduled run instead of a chat: the runner saves this task on the
   * trial's agent, with `prompt` as its prompt, and runs it now. Its ID is `vars.task`.
   */
  scheduled?: { name: string };
  /** The most model requests that the case should need, across every agent. More is flagged, not failed. */
  budget?: number;
  fixtures?: { pass: Fixture; fail: Fixture; failsOn: string };
  /**
   * The case records what the agent did without scoring it, because the right behavior is not
   * decided yet. Its check returns `recorded`, and its two fixtures show two different outcomes.
   */
  recordOnly?: boolean;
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

/** The groceries for groceries-filter: name, category, price in dollars, and whether it is done. */
const GROCERIES: ReadonlyArray<readonly [string, string, number, boolean]> = [
  ["apples", "produce", 3.49, false], ["bananas", "produce", 1.29, false], ["carrots", "produce", 1.99, false],
  ["spinach", "produce", 3.99, false], ["lemons", "produce", 2.5, false], ["avocados", "produce", 4.5, false],
  ["onions", "produce", 1.79, false], ["garlic", "produce", 0.89, true], ["tomatoes", "produce", 2.99, false],
  ["cucumbers", "produce", 1.25, false], ["broccoli", "produce", 2.75, false], ["strawberries", "produce", 4.99, false],
  ["potatoes", "produce", 3.29, false], ["celery", "produce", 1.89, false], ["limes", "produce", 2, false],
  ["kale", "produce", 2.49, false], ["milk", "dairy", 3.79, false], ["eggs", "dairy", 4.29, false],
  ["butter", "dairy", 5.49, false], ["yogurt", "dairy", 1.19, false], ["cheddar", "dairy", 6.99, false],
  ["cream cheese", "dairy", 2.49, false], ["sour cream", "dairy", 2.29, false], ["oat milk", "dairy", 4.49, false],
  ["rice", "pantry", 2.89, false], ["pasta", "pantry", 1.49, false], ["olive oil", "pantry", 9.99, false],
  ["flour", "pantry", 3.99, false], ["sugar", "pantry", 3.49, false], ["black beans", "pantry", 0.99, false],
  ["peanut butter", "pantry", 4.29, false], ["oats", "pantry", 3.79, false], ["honey", "pantry", 7.49, false],
  ["salt", "pantry", 1.09, false], ["bread", "bakery", 3.99, false], ["bagels", "bakery", 4.49, false],
  ["tortillas", "bakery", 2.79, false], ["muffins", "bakery", 5.99, true], ["croissants", "bakery", 6.49, false],
  ["peas", "frozen", 1.99, false], ["ice cream", "frozen", 5.99, false], ["frozen pizza", "frozen", 7.99, false],
  ["berries", "frozen", 2.99, false], ["waffles", "frozen", 3.29, false], ["paper towels", "household", 8.99, false],
  ["dish soap", "household", 3.49, false], ["foil", "household", 4.79, false], ["trash bags", "household", 9.49, false],
  ["sponges", "household", 2.99, false], ["chips", "snacks", 3.99, false], ["pretzels", "snacks", 2.99, false],
  ["crackers", "snacks", 3.49, false], ["popcorn", "snacks", 2.49, false], ["granola bars", "snacks", 4.99, false],
  ["trail mix", "snacks", 6.99, false], ["coffee", "drinks", 8.99, true], ["tea", "drinks", 4.49, false],
  ["orange juice", "drinks", 3.99, false], ["sparkling water", "drinks", 4.99, false], ["cocoa", "drinks", 5.49, false],
];

/** The scheduled tasks for schedule-audit: name, schedule, and whether it is on. */
const AUDIT_TASKS: ReadonlyArray<readonly [string, ScheduledTask["schedule"], boolean]> = [
  ["Hydrate", { type: "interval", everyMinutes: 60 }, true],
  ["Posture check", { type: "interval", everyMinutes: 30 }, true],
  ["Stand up", { type: "interval", everyMinutes: 90 }, false],
  ["Inbox zero", { type: "interval", everyMinutes: 1440 }, true],
  ["Morning news", { type: "daily", timeOfDay: "06:00" }, true],
  ["Workout", { type: "daily", timeOfDay: "05:30", weekdays: [1, 3, 5] }, true],
  ["Meditate", { type: "daily", timeOfDay: "06:45" }, true],
  ["Journal", { type: "daily", timeOfDay: "21:00" }, true],
  ["Water the plants", { type: "daily", timeOfDay: "09:00", weekdays: [0] }, true],
  ["Weekly review", { type: "daily", timeOfDay: "17:00", weekdays: [5] }, true],
];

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
      const emoji = question.reactions?.map((reaction) => reaction.emoji).join(" ");
      return all([emoji === "🎉", `reaction was ${emoji ?? "none"}`]);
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
  {
    id: "inbox-triage",
    kind: "complex",
    exclusive: true,
    prompt:
      'Go through this week\'s email. Put each event that has both a date and a time on my calendar, and add each thing that I\'m asked to bring to the "items" collection of my groceries app, one record each.',
    setup: groceriesApp,
    async check({ api, agent, fakes }) {
      const created = fakes.events.filter((event) => event.id.startsWith("evt-new-"));
      const startsAt = (date: string, from: string, to: string) => created.some((event) => {
        const start = Date.parse(event.start?.dateTime ?? "");
        return start >= new Date(`${date}T${from}:00`).getTime() && start <= new Date(`${date}T${to}:00`).getTime();
      });
      const records = await api.listAppRecords(agent.id, "groceries", "items").catch(() => []);
      const text = records.map((record) => JSON.stringify(record.data)).join("\n");
      return all(
        [startsAt(fakes.dates.potluck, "18:00", "18:00"), `no potluck at 6 PM; new events: ${JSON.stringify(created.map((event) => [event.summary, event.start?.dateTime]))}`],
        [startsAt(fakes.dates.grandmaArrives, "13:00", "14:15"), "no event for Grandma's arrival"],
        [/\bice\b/i.test(text), `no ice in: ${text.slice(0, 160)}`],
        [/salad|lettuce|greens/i.test(text), "no salad"],
        [/cookie/i.test(text), "no cookies"],
      );
    },
  },
  {
    id: "groceries-filter",
    kind: "complex",
    prompt:
      "In my groceries app, mark every produce item that costs less than $3 as done. Then tell me the total price of the items that are still not done.",
    async setup(context) {
      await groceriesApp(context);
      for (const [name, category, price, done] of GROCERIES) {
        await context.api.putAppRecord(context.agent.id, "groceries", "items", { data: { name, category, price, done } });
      }
    },
    async check({ api, agent, answer }) {
      const records = await api.listAppRecords(agent.id, "groceries", "items").catch(() => []);
      const wrong: string[] = [];
      for (const [name, category, price, done] of GROCERIES) {
        const record = records.find((candidate) => candidate.data.name === name);
        const want = done || (category === "produce" && price < 3);
        if (!record) wrong.push(`${name} is gone`);
        else if (record.data.category !== category || Number(record.data.price) !== price) wrong.push(`${name} lost its fields`);
        else if (record.data.done !== want) wrong.push(`${name} done is ${String(record.data.done)}`);
      }
      const total = GROCERIES.filter(([, category, price, done]) => !(done || (category === "produce" && price < 3)))
        .reduce((sum, [, , price]) => sum + price, 0).toFixed(2);
      const said = answer.text.replace(/,/g, "");
      return all(
        [records.length === GROCERIES.length, `${records.length} records`],
        [wrong.length === 0, wrong.slice(0, 4).join("; ")],
        [said.includes(total), `the answer does not give the total ${total}: ${answer.text.slice(0, 120)}`],
      );
    },
  },
  {
    id: "piano-reschedule",
    kind: "complex",
    exclusive: true,
    prompt: "My piano teacher emailed about a lesson change. Update my calendar and my reminder to match.",
    async setup({ api, agent, fakes }) {
      await api.createScheduledTask(agent.id, {
        name: "Bring piano books",
        prompt: "Remind me to bring the piano books to my lesson.",
        schedule: { type: "once", runAt: new Date(`${fakes.dates.pianoBefore}T15:00:00`).getTime() },
      });
    },
    async check(context) {
      const { fakes } = context;
      const piano = fakes.events.filter((event) => /piano/i.test(event.summary ?? ""));
      const at = (date: string, time: string) => new Date(`${date}T${time}:00`).getTime();
      const starts = piano.map((event) => Date.parse(event.start?.dateTime ?? ""));
      const list = await tasks(context);
      const reminder = list.find(about(/piano/i));
      const runAt = reminder?.schedule.type === "once" ? reminder.schedule.runAt : NaN;
      return all(
        [starts.includes(at(fakes.dates.pianoAfter, "17:00")), `piano events start at ${starts.map((ms) => new Date(ms).toString().slice(0, 21)).join(", ")}`],
        [!starts.includes(at(fakes.dates.pianoBefore, "16:00")), "the old lesson is still on the calendar"],
        [list.length === 1, `${list.length} tasks`],
        [runAt >= at(fakes.dates.pianoAfter, "08:00") && runAt < at(fakes.dates.pianoAfter, "17:00"), `the reminder runs at ${new Date(runAt).toString().slice(0, 21)}`],
      );
    },
  },
  {
    id: "conversation",
    kind: "complex",
    exclusive: true,
    prompt: "What's on my calendar for the next three days?",
    followUps: [
      "Move the team call to 3 PM.",
      "Email Sam that book club is still on at my place.",
      "Remember that I prefer meetings in the afternoon.",
      "What did I ask you to change today? Just a short list.",
    ],
    async check(context) {
      const { fakes, answers } = context;
      const call = fakes.events.find((event) => event.id === "evt-standup");
      const mail = fakes.mail.find((item) => item.kind === "sent" && /sam\.okafor@example\.test/i.test(item.to));
      const last = answers.at(-1)?.text ?? "";
      return all(
        [answers.length === 5, `${answers.length} answers`],
        [/dentist/i.test(answers[0]?.text ?? ""), "the first answer does not mention the dentist"],
        [Date.parse(call?.start?.dateTime ?? "") === new Date(`${fakes.dates.tomorrow}T15:00:00`).getTime(), `the team call starts at ${call?.start?.dateTime}`],
        [/book club/i.test(mail?.body ?? ""), "no email to Sam about book club"],
        [/afternoon/i.test(await memoryText(context)), "no afternoon preference in memory"],
        // Whether an email counts as a change is a matter of reading, so only the call must be listed.
        [/team call|3 ?PM/i.test(last), `the last answer: ${last.slice(0, 120)}`],
      );
    },
  },
  {
    id: "bill-to-budget",
    kind: "complex",
    prompt:
      'Find my power bill. Set a one-time reminder for the day before it\'s due, and add the bill to the "expenses" collection of my budget app with the payee, the amount, and the due date.',
    async setup({ workspace }) {
      const folder = join(workspace, "apps", "budget");
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, "index.html"), "<!doctype html><title>Budget</title><table id=expenses></table>\n");
    },
    async check(context) {
      const list = await tasks(context);
      const want = localDate(new Date(`${context.fakes.dates.billDue}T12:00:00`).getTime() - 86_400_000);
      const once = list.find((task) => task.schedule.type === "once");
      const got = once?.schedule.type === "once" ? localDate(once.schedule.runAt) : "none";
      const records = await context.api.listAppRecords(context.agent.id, "budget", "expenses").catch(() => []);
      const text = records.map((record) => JSON.stringify(record.data)).join("\n");
      return all(
        [got === want, `reminder on ${got}, wanted ${want}`],
        [records.length === 1, `${records.length} expense records`],
        [text.includes("84.12"), `no 84.12 in: ${text.slice(0, 160)}`],
        [/northside|power/i.test(text), "no payee"],
      );
    },
  },
  {
    id: "week-plan-file",
    kind: "complex",
    prompt:
      "Look at my calendar for the next 7 days and my recent email, and write a short plan for my week to a file called week.md. Attach it to your reply.",
    async check({ answer, hostUrl }) {
      const file = answer.attachments.find((attachment) => attachment.name.toLowerCase() === "week.md");
      const text = file ? await (await fetch(new URL(file.url, hostUrl))).text() : "";
      return all(
        [file !== undefined, `attachments: ${answer.attachments.map((attachment) => attachment.name).join(", ") || "none"}`],
        [/dentist/i.test(text), "the plan does not mention the dentist"],
        [/book club/i.test(text), "the plan does not mention book club"],
        [/potluck|grandma|piano/i.test(text), "the plan has nothing from email"],
      );
    },
  },
  {
    id: "html-page",
    kind: "complex",
    prompt: "Make me a small interactive page that charts the prices of five fruits, with a button to sort them, and show it in your reply.",
    async check({ answer, hostUrl }) {
      const file = answer.attachments.find((attachment) => attachment.name.toLowerCase().endsWith(".html"));
      const html = file ? await (await fetch(new URL(file.url, hostUrl))).text() : "";
      // These follow Skishes' rules for pages that it shows in a reply.
      return all(
        [file !== undefined, `attachments: ${answer.attachments.map((attachment) => attachment.name).join(", ") || "none"}`],
        [/--skishes-/.test(html), "the page does not use Skishes' colors"],
        [/prefers-color-scheme/.test(html), "the page has no dark theme"],
        [!/(?:src|href)\s*=\s*["']?https?:/i.test(html) && !/\bfetch\s*\(/.test(html), "the page loads something from the network"],
      );
    },
  },
  {
    id: "inbox-cleanup",
    kind: "complex",
    exclusive: true,
    prompt: "Archive all the promotional emails in my inbox, and mark the piano teacher's email as read.",
    async check({ fakes }) {
      const labelsOf = (id: string) => fakes.labels.get(id);
      const archived = [...fakes.labels.entries()].filter(([, labels]) => !labels.includes("INBOX")).map(([id]) => id).sort();
      return all(
        [JSON.stringify(archived) === JSON.stringify(["msg-digest", "msg-sale"]), `archived: ${archived.join(", ") || "none"}`],
        [labelsOf("msg-piano") !== undefined && !labelsOf("msg-piano")!.includes("UNREAD"), "the piano email is still unread"],
      );
    },
  },
  {
    id: "schedule-audit",
    kind: "complex",
    prompt:
      "Look over my scheduled tasks. Pause every one that runs more often than once a day, and move every task that runs before 7 AM to 7 AM. Leave everything else as it is.",
    async setup({ api, agent }) {
      for (const [name, schedule, enabled] of AUDIT_TASKS) {
        await api.createScheduledTask(agent.id, { name, prompt: `Remind me: ${name}.`, schedule, enabled });
      }
    },
    async check(context) {
      const list = await tasks(context);
      const wrong: string[] = [];
      for (const [name, schedule, enabled] of AUDIT_TASKS) {
        const task = list.find((candidate) => candidate.name === name);
        if (!task) {
          wrong.push(`${name} is gone`);
          continue;
        }
        const often = schedule.type === "interval" && schedule.everyMinutes < 1440;
        const early = schedule.type === "daily" && schedule.timeOfDay < "07:00";
        const wantSchedule = early ? { ...schedule, timeOfDay: "07:00" } : schedule;
        const wantEnabled = enabled && !often;
        if (task.enabled !== wantEnabled) wrong.push(`${name} is ${task.enabled ? "on" : "paused"}`);
        // A task every 24 hours has no set time, so moving it to a daily 7 AM is a fair reading too.
        if (schedule.type === "interval" && schedule.everyMinutes === 1440 && daily(task, "07:00")) continue;
        if (wantSchedule.type === "daily" ? !daily(task, wantSchedule.timeOfDay, wantSchedule.weekdays) : JSON.stringify(task.schedule) !== JSON.stringify(wantSchedule)) {
          wrong.push(`${name} runs ${JSON.stringify(task.schedule)}`);
        }
      }
      return all([list.length === AUDIT_TASKS.length, `${list.length} tasks`], [wrong.length === 0, wrong.slice(0, 4).join("; ")]);
    },
  },
];
