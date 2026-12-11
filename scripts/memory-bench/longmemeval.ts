// LongMemEval-S (https://github.com/xiaowu0162/LongMemEval, MIT) through Skishes.
//
// Each question gets its own agent. Its ~50 history sessions are saved as that agent's earlier
// threads, with their original dates, the way they would sit in skishes.db after real use. No
// model call writes memory during loading, so the "About you" and "Skish notes" blocks stay
// empty and the agent can only recall through conversation_search and read_thread. The
// question is then asked in a new chat thread, and the answer is graded with LongMemEval's
// own judge prompts.

import type { SkishesToolId } from "../../packages/protocol/src/index.ts";
import { type Bench, createAgent, judgeYes, newThreadTurn } from "./skishes.ts";

export interface LmeTurn {
  role: "user" | "assistant";
  content: string;
  has_answer?: boolean;
}

export interface LmeQuestion {
  question_id: string;
  question_type: string;
  question: string;
  question_date: string;
  answer: string;
  answer_session_ids: string[];
  haystack_dates: string[];
  haystack_session_ids: string[];
  haystack_sessions: LmeTurn[][];
}

export interface LmeSystem {
  tools: SkishesToolId[];
  about: string;
  /** Added to the agent's AGENTS.md. */
  extraInstructions?: string;
  /**
   * Searches past conversations with the question before the turn and puts this many hits
   * at the start of the message, the way an automatic recall step in Skishes would.
   */
  recall?: number;
}

export const SYSTEMS: Record<string, LmeSystem> = {
  none: { tools: [], about: "No memory tools and no access to earlier threads." },
  skishes: { tools: ["memory", "conversation_search"], about: "Skishes' memory tool, conversation_search, and read_thread." },
  "skishes-nudge": {
    tools: ["memory", "conversation_search"],
    about: "skishes, plus an instruction to search for the person's tastes before recommending anything.",
    extraInstructions:
      "Before you recommend, suggest, or advise anything that depends on the person's tastes, search past conversations for their related preferences, interests, and earlier plans, and build the answer on what you find.",
  },
  "skishes-broad": {
    tools: ["memory", "conversation_search"],
    about: "skishes, plus an instruction to search more than once, with different words, before personalized advice.",
    extraInstructions:
      "When you search past conversations for the person's tastes, run two or three searches with different words: the topic itself, related things they own or use, and earlier plans or problems. Read the most relevant thread before you answer, and mention the specific details you found.",
  },
  "skishes-read": {
    tools: ["memory", "conversation_search"],
    about: "skishes, plus an instruction to read the threads that search found, and to keep searching for counts.",
    extraInstructions:
      "When an answer depends on details from past conversations, such as a count, a total, a date, an order of events, the most recent value, or the person's tastes, read the threads that conversation_search found with read_thread before you answer. For a count or a total, search again with other words until no new items turn up, and list each item with its date.",
  },
  "skishes-recall": {
    tools: ["memory", "conversation_search"],
    about: "skishes, plus the top 5 conversation_search hits for the question at the start of the message.",
    recall: 5,
  },
};

/** The recall block that an automatic search before the turn would add. */
function recallBlock(bench: Bench, agentId: string, question: string, limit: number): string {
  const hits = bench.app.store.searchMessages(agentId, question, { limit });
  if (hits.length === 0) return "";
  const lines = hits.map((hit) => `- ${new Date(hit.createdAt).toISOString().slice(0, 10)}, "${hit.threadTitle}" (${hit.role}): ${hit.snippet}`);
  return `[Skishes: earlier messages that may be relevant. Use conversation_search or read_thread for more.]\n${lines.join("\n")}\n\n`;
}

/** Picks `perType` questions of each type, the same ones on every run. */
export function sample(questions: LmeQuestion[], perType: number): LmeQuestion[] {
  const byType = new Map<string, LmeQuestion[]>();
  for (const q of questions) {
    const list = byType.get(q.question_type) ?? [];
    list.push(q);
    byType.set(q.question_type, list);
  }
  const picked: LmeQuestion[] = [];
  for (const type of [...byType.keys()].sort()) {
    const list = byType.get(type)!.toSorted((a, b) => hash(a.question_id) - hash(b.question_id));
    picked.push(...list.slice(0, perType));
  }
  return picked;
}

function hash(text: string): number {
  return Number(BigInt.asUintN(32, Bun.hash.xxHash64(text)));
}

/** "2023/05/20 (Sat) 02:21" as milliseconds, read as UTC. */
export function parseLmeDate(text: string): number {
  const match = /^(\d{4})\/(\d{2})\/(\d{2})\s+\(\w+\)\s+(\d{2}):(\d{2})/.exec(text);
  if (!match) throw new Error(`Unexpected LongMemEval date: ${text}`);
  const [, y, mo, d, h, mi] = match.map(Number);
  return Date.UTC(y!, mo! - 1, d!, h!, mi!);
}

/** Saves the question's history sessions as earlier threads of the agent. */
export function loadHistory(bench: Bench, agentId: string, q: LmeQuestion): void {
  const { store } = bench.app;
  const setThreadTime = store.db.query("UPDATE threads SET created_at = $at, updated_at = $updated WHERE id = $id");
  const setMessageTime = store.db.query("UPDATE messages SET created_at = $at, completed_at = $at WHERE id = $id");
  store.db.transaction(() => {
    q.haystack_sessions.forEach((session, i) => {
      if (!session.length) return;
      const start = parseLmeDate(q.haystack_dates[i]!);
      const firstUser = session.find((turn) => turn.role === "user")?.content ?? "Earlier chat";
      const thread = store.createThread({
        title: title(firstUser),
        agentId,
        harness: bench.provider,
        model: null,
        effort: null,
        fast: false,
        source: "chat",
      });
      session.forEach((turn, j) => {
        const message = store.addMessage({ threadId: thread.id, role: turn.role, text: turn.content, status: "complete" });
        setMessageTime.run({ id: message.id, at: start + j * 30_000 });
      });
      setThreadTime.run({ id: thread.id, at: start, updated: start + session.length * 30_000 });
    });
  })();
}

/** A thread title as Skishes makes one: the start of the first message. */
function title(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > 60 ? `${flat.slice(0, 59)}…` : flat;
}

/** The question as the person would send it, with the benchmark's date for the question. */
export function questionText(q: LmeQuestion): string {
  return `(Today is ${q.question_date}.)\n\n${q.question}`;
}

export interface LmeResult {
  questionId: string;
  type: string;
  abstention: boolean;
  question: string;
  gold: string;
  answer: string;
  correct: boolean;
  judgeRaw: string;
  status: string;
  error?: string;
  searches: number;
  threadReads: number;
  steps: string[];
  inputTokens: number;
  outputTokens: number;
  durationMs: number;
  /** How many history sessions the question has. */
  sessions: number;
}

export async function runQuestion(
  bench: Bench,
  q: LmeQuestion,
  options: { system: string; model: string; effort: string | null; index: number; log: (line: string) => void },
): Promise<LmeResult> {
  const system = SYSTEMS[options.system]!;
  const agentId = createAgent(bench, {
    name: `LME ${options.index + 1}`,
    model: options.model,
    effort: options.effort,
    tools: system.tools,
    ...(system.extraInstructions ? { extraInstructions: system.extraInstructions } : {}),
  });
  if (options.system !== "none") loadHistory(bench, agentId, q);
  const recalled = system.recall ? recallBlock(bench, agentId, q.question, system.recall) : "";
  const turn = await newThreadTurn(bench, agentId, `${recalled}${questionText(q)}`, (line) => options.log(`${q.question_id}:${line}`));
  if (turn.status !== "complete") options.log(`  ${q.question_id}: ended ${turn.status}: ${turn.error ?? ""}`);
  const abstention = q.question_id.endsWith("_abs");
  const verdict = turn.status === "complete"
    ? await judgeYes(bench, judgePrompt(q.question_type, q.question, q.answer, turn.text, abstention))
    : { label: false, raw: "(no answer)" };
  return {
    questionId: q.question_id,
    type: q.question_type,
    abstention,
    question: q.question,
    gold: String(q.answer),
    answer: turn.text,
    correct: verdict.label,
    judgeRaw: verdict.raw,
    status: turn.status,
    ...(turn.error ? { error: turn.error } : {}),
    searches: turn.steps.filter((s) => s.startsWith("Searched past conversations")).length,
    threadReads: turn.steps.filter((s) => s === "Read an earlier thread").length,
    steps: turn.steps,
    inputTokens: turn.inputTokens,
    outputTokens: turn.outputTokens,
    durationMs: turn.durationMs,
    sessions: q.haystack_sessions.length,
  };
}

/** LongMemEval's get_anscheck_prompt, copied from src/evaluation/evaluate_qa.py (MIT). */
export function judgePrompt(task: string, question: string, answer: string, response: string, abstention: boolean): string {
  const fill = (template: string) =>
    template.replace("{}", () => question).replace("{}", () => answer).replace("{}", () => response);
  if (abstention) {
    return fill("I will give you an unanswerable question, an explanation, and a response from a model. Please answer yes if the model correctly identifies the question as unanswerable. The model could say that the information is incomplete, or some other information is given but the asked information is not.\n\nQuestion: {}\n\nExplanation: {}\n\nModel Response: {}\n\nDoes the model correctly identify the question as unanswerable? Answer yes or no only.");
  }
  switch (task) {
    case "single-session-user":
    case "single-session-assistant":
    case "multi-session":
      return fill("I will give you a question, a correct answer, and a response from a model. Please answer yes if the response contains the correct answer. Otherwise, answer no. If the response is equivalent to the correct answer or contains all the intermediate steps to get the correct answer, you should also answer yes. If the response only contains a subset of the information required by the answer, answer no. \n\nQuestion: {}\n\nCorrect Answer: {}\n\nModel Response: {}\n\nIs the model response correct? Answer yes or no only.");
    case "temporal-reasoning":
      return fill("I will give you a question, a correct answer, and a response from a model. Please answer yes if the response contains the correct answer. Otherwise, answer no. If the response is equivalent to the correct answer or contains all the intermediate steps to get the correct answer, you should also answer yes. If the response only contains a subset of the information required by the answer, answer no. In addition, do not penalize off-by-one errors for the number of days. If the question asks for the number of days/weeks/months, etc., and the model makes off-by-one errors (e.g., predicting 19 days when the answer is 18), the model's response is still correct. \n\nQuestion: {}\n\nCorrect Answer: {}\n\nModel Response: {}\n\nIs the model response correct? Answer yes or no only.");
    case "knowledge-update":
      return fill("I will give you a question, a correct answer, and a response from a model. Please answer yes if the response contains the correct answer. Otherwise, answer no. If the response contains some previous information along with an updated answer, the response should be considered as correct as long as the updated answer is the required answer.\n\nQuestion: {}\n\nCorrect Answer: {}\n\nModel Response: {}\n\nIs the model response correct? Answer yes or no only.");
    case "single-session-preference":
      return fill("I will give you a question, a rubric for desired personalized response, and a response from a model. Please answer yes if the response satisfies the desired response. Otherwise, answer no. The model does not need to reflect all the points in the rubric. The response is correct as long as it recalls and utilizes the user's personal information correctly.\n\nQuestion: {}\n\nRubric: {}\n\nModel Response: {}\n\nIs the model response correct? Answer yes or no only.");
    default:
      throw new Error(`Unknown LongMemEval question type: ${task}`);
  }
}
