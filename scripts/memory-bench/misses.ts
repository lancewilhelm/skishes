// Replays the searches of a LongMemEval run and reports, for each wrong answer, whether
// the agent's searches reached the conversations that hold the answer.
//
//   bun scripts/memory-bench/misses.ts <results folder> [<results folder> ...]
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Store } from "../../apps/server/src/store.ts";
import type { LmeQuestion } from "./longmemeval.ts";

const dataset = join(process.env.HOME ?? "", ".cache/skishes-memory-bench/longmemeval/longmemeval_s_cleaned.json");
const questions = new Map((JSON.parse(readFileSync(dataset, "utf8")) as LmeQuestion[]).map((q) => [q.question_id, q]));
const SEARCH = "Searched past conversations: ";

interface Row {
  questionId: string;
  type: string;
  abstention: boolean;
  question: string;
  gold: string;
  correct: boolean;
  steps: string[];
}

for (const dir of process.argv.slice(2)) {
  const store = new Store(join(dir, "home", "skishes.db"));
  const rows = readFileSync(join(dir, "results.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line) as Row);
  const counts = { found: 0, partly: 0, missed: 0, noSearch: 0 };
  const lines: string[] = [];
  for (const row of rows) {
    if (row.abstention || row.correct) continue;
    const q = questions.get(row.questionId);
    // The question went to the newest thread of its own agent.
    const agent = store.db
      .query("SELECT t.agent_id AS id, t.person_id AS personId FROM messages m JOIN threads t ON t.id = m.thread_id WHERE m.role = 'user' AND instr(m.text, $q) > 0 ORDER BY m.created_at DESC LIMIT 1")
      .get({ $q: row.question }) as { id: string; personId: string } | null;
    if (!q || !agent) {
      lines.push(`? ${row.questionId}: question or agent not found`);
      continue;
    }
    const answerThreads = new Set<string>();
    const evidence = new Set<string>();
    const findMessage = store.db.query(
      "SELECT m.id, m.thread_id FROM messages m JOIN threads t ON t.id = m.thread_id WHERE t.agent_id = $agent AND m.text = $text LIMIT 1",
    );
    q.haystack_sessions.forEach((session, i) => {
      if (!q.answer_session_ids.includes(q.haystack_session_ids[i]!)) return;
      for (const turn of session) {
        const message = findMessage.get({ $agent: agent.id, $text: turn.content }) as { id: string; thread_id: string } | null;
        if (!message) continue;
        answerThreads.add(message.thread_id);
        if ((turn as { has_answer?: boolean }).has_answer) evidence.add(message.id);
      }
    });
    const queries = row.steps.filter((step) => step.startsWith(SEARCH)).map((step) => step.slice(SEARCH.length));
    const reached = new Set<string>();
    let evidenceHit = false;
    for (const query of queries) {
      for (const hit of store.searchMessages(agent.id, query, { limit: 10, personId: agent.personId })) {
        if (answerThreads.has(hit.threadId)) reached.add(hit.threadId);
        if (evidence.has(hit.messageId)) evidenceHit = true;
      }
    }
    const kind = queries.length === 0 ? "noSearch" : reached.size === 0 ? "missed" : reached.size < answerThreads.size ? "partly" : "found";
    counts[kind]++;
    lines.push(
      `${kind} ${row.questionId} [${row.type}]: reached ${reached.size} of ${answerThreads.size} answer threads` +
        `${evidenceHit ? ", including an answer message" : ""}; searches: ${queries.join(" | ") || "none"}`,
    );
  }
  store.close();
  console.log(`\n## ${dir.split("/").pop()}`);
  console.log(
    `Wrong answers: ${counts.found} found every answer thread, ${counts.partly} found some, ${counts.missed} found none, ${counts.noSearch} did not search.`,
  );
  console.log(lines.join("\n"));
}
