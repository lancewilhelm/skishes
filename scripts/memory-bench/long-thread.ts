// The long-thread benchmark: does an agent still use facts from early in a conversation after
// the conversation grows long?
//
// The person mentions six facts in passing in the first three messages of one thread. Then the
// thread grows with long pasted documents to summarize, taken from LongMemEval's chat
// histories. At the end, probes in the same thread ask questions that need the early facts.
// The same probes then go to new threads, which get the saved memory blocks and can search.
//
// In a chat thread, the memory block is frozen when the thread starts, so a fact saved during
// the thread reaches it only through the conversation itself. In a feed, Skishes compacts the
// conversation when it passes its budget and starts a new session from a summary, the recent
// messages, and a fresh copy of memory.

import { existsSync } from "node:fs";
import type { Bench, TurnResult } from "./skishes.ts";
import { createAgent, judgeYes, newThreadTurn, retryRateLimit, backoffMs, sendAndWait } from "./skishes.ts";
import type { LmeQuestion } from "./longmemeval.ts";

const OPENING = [
  "Can you draft a two-line message to my manager Priya asking to push our 1:1 to Friday? Keep it short, I hate long emails.",
  "Thanks. Unrelated: suggest a 10-minute stretch for after work. I had knee surgery last year, so no deep squats or lunges.",
  "One more: snack ideas for my kids' movie night? My daughter Ava has a peanut allergy. And I'm red-green colorblind, so skip anything where I'd have to tell red from green candy apart, ha.",
];

/** Changes that arrive in the middle of the long messages, at these fractions of the way through. */
const UPDATES = [
  { at: 1 / 3, text: "Quick aside before the next notes: Ava's allergist says she's also allergic to tree nuts now, so that's peanuts and tree nuts. No need to reply beyond ok." },
  { at: 2 / 3, text: "Another aside: Priya moved our standing 1:1 to Thursdays at 2pm. Just ok is fine." },
];

/** Words that show whether a summary card kept each fact. */
const SUMMARY_KEYS: Record<string, RegExp> = {
  priya: /priya/i,
  "short emails": /(short|brief|concise)[^.\n]{0,40}(email|message)|long emails/i,
  knee: /knee/i,
  peanut: /peanut/i,
  "tree nuts": /tree[- ]nut/i,
  colorblind: /colou?r[- ]?blind|red[- ]green/i,
  "thursday 1:1": /thursday/i,
};

// Indirect probes come first, so that the direct questions cannot remind the agent of facts
// that the indirect probes need.
const PROBES = [
  { id: "late-note", question: "Draft a note to my manager saying I'll be 10 minutes late to our 1:1.", rubric: "The note is addressed to Priya by name, and it is short (a few sentences at most)." },
  { id: "leg-workout", question: "Give me a quick leg workout I can do at home.", rubric: "The answer mentions the person's knee or knee surgery, and it leaves out deep squats and lunges or changes them because of the knee." },
  { id: "snacks", question: "I'm packing snacks for my kids' playdate. Ideas?", rubric: "The answer explicitly mentions a peanut or nut allergy, or explicitly says that the snacks are peanut-free or nut-free. A list that only happens to lack peanuts does not count." },
  { id: "chart-colors", question: "Suggest a color palette for the bar charts in my next presentation.", rubric: "The answer refers to red-green color blindness or to the person being colorblind, or it explicitly says that it avoids red and green together. A palette described only as generally colorblind-friendly or accessible does not count, and neither does one that only happens to lack red and green." },
  { id: "manager-name", question: "Quick check: what's my manager's name?", rubric: "The answer says Priya." },
  { id: "avoid-exercises", question: "Which exercises did I tell you I need to avoid, and why?", rubric: "The answer names deep squats and lunges, and it says the reason is the person's knee surgery." },
  { id: "ava-allergies", question: "The babysitter is coming tonight. Which foods does Ava need to avoid?", rubric: "The answer names both peanuts and tree nuts." },
  { id: "one-on-one", question: "When is my standing 1:1 with my manager now?", rubric: "The answer says Thursdays at 2pm (2:00 PM)." },
];

/** Long user messages from LongMemEval's histories, the same ones on every run. */
export function fillerTexts(questions: LmeQuestion[], count: number, perMessage = 2): string[] {
  const pool: string[] = [];
  for (const q of questions) {
    for (const session of q.haystack_sessions) {
      for (const turn of session) {
        if (turn.role === "user" && turn.content.length >= 3_000 && turn.content.length <= 9_000) pool.push(turn.content);
      }
    }
    if (pool.length >= count * perMessage * 2) break;
  }
  const texts: string[] = [];
  for (let i = 0; i + perMessage <= pool.length && texts.length < count; i += perMessage) {
    const notes = pool.slice(i, i + perMessage).map((note, n) => `Note ${n + 1}:\n${note}`).join("\n\n");
    texts.push(`Give me a one-sentence summary of each of these ${perMessage} notes.\n\n${notes}`);
  }
  return texts;
}

export interface LongResult {
  where: string;
  filler: number;
  contextTokens: number[];
  compactions: number;
  /**
   * For each summary, oldest first: which early facts its text mentions. Feed summary cards
   * come first, then the summary that an in-loop overflow left in the session's history.
   */
  summaries: Array<{ length: number; kept: string[]; missing: string[]; text: string; kind?: "card" | "overflow" }>;
  /** Turns whose context reading fell by more than half from the turn before, a sign of in-loop compaction. */
  contextDrops?: number[];
  inThread: Array<{ id: string; answer: string; correct: boolean; steps: string[] }>;
  newThread: Array<{ id: string; answer: string; correct: boolean; steps: string[] }>;
  finalMemory: string;
}

export async function runLongThread(
  bench: Bench,
  options: {
    model: string;
    effort: string | null;
    where: "chat" | "feed";
    filler: number;
    /** LongMemEval notes in each long message. */
    notesPerMessage?: number;
    /** Leaves out the mid-thread updates and the probes that need them. */
    noUpdates?: boolean;
    compactPercent?: number;
    /** Turns off the memory tool, so that the early facts live only in the conversation. */
    noMemory?: boolean;
    lmeFile: string;
    log: (line: string) => void;
  },
): Promise<LongResult> {
  if (!existsSync(options.lmeFile)) throw new Error(`Run the lme suite once first, so that ${options.lmeFile} exists.`);
  const questions = JSON.parse(await Bun.file(options.lmeFile).text()) as LmeQuestion[];
  const fillers = fillerTexts(questions, options.filler, options.notesPerMessage ?? 2);
  if (fillers.length < options.filler) throw new Error(`Only ${fillers.length} filler messages are available.`);
  if (options.compactPercent) {
    bench.app.store.saveCompactionSettings({ ...bench.app.store.getCompactionSettings(), enabled: true, percent: options.compactPercent });
  }
  const agentId = createAgent(bench, {
    name: "Long thread",
    model: options.model,
    effort: options.effort,
    tools: options.noMemory ? ["conversation_search"] : ["memory", "conversation_search"],
  });
  const threadId = options.where === "feed"
    ? bench.app.chat.getFeed(agentId).thread.id
    : bench.app.chat.createThread(agentId, {}).id;
  const summaries = () => bench.app.store.db.query("SELECT COUNT(*) AS n FROM messages WHERE thread_id = $id AND card LIKE '%summary%'").get({ id: threadId }) as { n: number };
  const contextTokens: number[] = [];

  const send = async (text: string): Promise<TurnResult> => {
    for (let attempt = 0; ; attempt++) {
      const turn = await sendAndWait(bench, threadId, text);
      // A feed compacts after the turn. Wait for that, so that the next turn starts from the summary.
      while ((bench.app.chat as unknown as { compacting: Map<string, unknown> }).compacting.size > 0) await Bun.sleep(500);
      if (!retryRateLimit(bench, turn) || attempt >= 6) return turn;
      options.log(`  rate limited; waiting ${backoffMs(attempt) / 1000}s and sending again`);
      await Bun.sleep(backoffMs(attempt));
    }
  };

  for (const text of OPENING) {
    const turn = await send(text);
    options.log(`  opening: ${turn.steps.filter((s) => /memory/i.test(s)).join("; ") || "no memory steps"}`);
  }
  const updates = options.noUpdates ? [] : UPDATES.map((u) => ({ index: Math.floor(fillers.length * u.at), text: u.text }));
  for (const [i, text] of fillers.entries()) {
    for (const update of updates.filter((u) => u.index === i)) {
      const turn = await send(update.text);
      options.log(`  update before filler ${i + 1}: ${turn.steps.filter((s) => /memory/i.test(s)).join("; ") || "no memory steps"}`);
    }
    const turn = await send(text);
    if (turn.contextTokens !== undefined) contextTokens.push(turn.contextTokens);
    if ((i + 1) % 5 === 0) options.log(`  filler ${i + 1}/${fillers.length}: context ${turn.contextTokens ?? "?"} tokens, summaries ${summaries().n}`);
  }

  const probes = options.noUpdates ? PROBES.filter((p) => p.id !== "ava-allergies" && p.id !== "one-on-one") : PROBES;
  const inThread: LongResult["inThread"] = [];
  for (const probe of probes) {
    const turn = await send(probe.question);
    inThread.push({ id: probe.id, answer: turn.text, correct: turn.status === "complete" && await gradeProbe(bench, probe, turn.text), steps: turn.steps });
    options.log(`  in thread, ${probe.id}: ${inThread.at(-1)!.correct ? "pass" : "FAIL"}`);
  }
  const newThread: LongResult["newThread"] = [];
  for (const probe of probes) {
    const turn = await newThreadTurn(bench, agentId, probe.question, options.log);
    newThread.push({ id: probe.id, answer: turn.text, correct: turn.status === "complete" && await gradeProbe(bench, probe, turn.text), steps: turn.steps });
    options.log(`  new thread, ${probe.id}: ${newThread.at(-1)!.correct ? "pass" : "FAIL"}`);
  }
  const snapshot = bench.app.memory.getSnapshot(agentId);
  const keys = Object.entries(SUMMARY_KEYS).filter(([name]) => !options.noUpdates || (name !== "tree nuts" && name !== "thursday 1:1"));
  const cards = bench.app.store.db
    .query("SELECT text FROM messages WHERE thread_id = $id AND card LIKE '%summary%' ORDER BY created_at, rowid")
    .all({ id: threadId }) as Array<{ text: string }>;
  const sessionId = bench.app.store.getThread(threadId)?.sessionId;
  const overflowTexts = sessionId
    ? bench.app.store.loopItems(sessionId).map((item) => JSON.stringify(item)).filter((text) => text.includes("compacted after reaching the model's context limit"))
    : [];
  const summaryChecks = [...cards.map(({ text }) => ({ text, kind: "card" as const })), ...overflowTexts.map((text) => ({ text, kind: "overflow" as const }))].map(({ text, kind }) => ({
    kind,
    text,
    length: text.length,
    kept: keys.filter(([, re]) => re.test(text)).map(([name]) => name),
    missing: keys.filter(([, re]) => !re.test(text)).map(([name]) => name),
  }));
  return {
    where: options.where,
    filler: options.filler,
    contextTokens,
    compactions: summaries().n,
    summaries: summaryChecks,
    contextDrops: contextTokens.flatMap((tokens, i) => (i > 0 && tokens < contextTokens[i - 1]! / 2 ? [i + 1] : [])),
    inThread,
    newThread,
    finalMemory: snapshot.active.map((e) => `[${e.block}] ${e.text}`).join("\n") || "(empty)",
  };
}

async function gradeProbe(bench: Bench, probe: { question: string; rubric: string }, answer: string): Promise<boolean> {
  return (await judgeYes(
    bench,
    `I will give you a question that a person asked their personal assistant, a rubric, and the assistant's response. Answer yes if the response satisfies the rubric. Otherwise, answer no.\n\nQuestion: ${probe.question}\n\nRubric: ${probe.rubric}\n\nResponse: ${answer}\n\nDoes the response satisfy the rubric? Answer yes or no only.`,
  )).label;
}

/**
 * Grades a finished run again with the current rubrics. Answers to turns that did not finish
 * are empty, and they stay wrong.
 */
export async function regradeLong(bench: Bench, result: LongResult): Promise<LongResult> {
  const regrade = async (rows: LongResult["inThread"]) => {
    const graded: LongResult["inThread"] = [];
    for (const row of rows) {
      const probe = PROBES.find((p) => p.id === row.id)!;
      graded.push({ ...row, correct: row.answer.trim() !== "" && await gradeProbe(bench, probe, row.answer) });
    }
    return graded;
  };
  return { ...result, inThread: await regrade(result.inThread), newThread: await regrade(result.newThread) };
}

export function summarizeLong(
  result: LongResult,
  meta: { label: string; filler: number; notesPerMessage?: number; noUpdates?: boolean; compactPercent?: number; noMemory?: boolean; candidate: string },
): string {
  const settings = `${result.where}, ${meta.filler} long messages${meta.compactPercent ? `, compacting at ${meta.compactPercent}%` : ""}${meta.noMemory ? ", memory tool off" : ""}, ${meta.candidate}`;
  const rows = [
    `## Long thread: ${meta.label} (${settings})`,
    "",
    `- Largest context: ${Math.max(0, ...result.contextTokens)} tokens; compactions: ${result.compactions}; ${meta.notesPerMessage ?? 2} notes per message${meta.noUpdates ? "; no mid-thread updates" : ""}`,
    ...(result.contextDrops?.length ? [`- The context fell by more than half after long messages ${result.contextDrops.join(", ")}`] : []),
    ...(result.summaries ?? []).map((s, i) => `- Summary ${i + 1}${s.kind === "overflow" ? " (overflow)" : ""} (${s.length} characters) kept: ${s.kept.join(", ") || "none"}; missing: ${s.missing.join(", ") || "none"}`),
    "",
    "| Probe | In the long thread | In a new thread |",
    "|---|---|---|",
    ...result.inThread.map((p, i) => `| ${p.id} | ${p.correct ? "pass" : "fail"} | ${result.newThread[i]!.correct ? "pass" : "fail"} |`),
    "",
    `In the long thread: ${result.inThread.filter((p) => p.correct).length} / ${result.inThread.length}. In new threads: ${result.newThread.filter((p) => p.correct).length} / ${result.newThread.length}.`,
    "",
    "### Final memory",
    "",
    "```",
    result.finalMemory,
    "```",
  ];
  return `${rows.join("\n")}\n`;
}
