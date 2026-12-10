# Memory

This describes how a Staf agent remembers things across conversations. Memory v1 is built
in slice 3 as a Staf tool, and sits behind a small `MemoryBackend`
interface so that a larger memory system (such as one modeled on Hindsight) can replace it
later.

Memory v1 copies the built-in memory of Hermes, which has worked well in daily use.
Larger systems are planned for later (see the end).

## Goals

- An agent remembers what matters: names, places, preferences, routines, and decisions.
  It does not need to be told again in every conversation.
- Memory works the same way on every provider. An agent that switches providers
  keeps the same memory.
- People can see, correct, and delete every memory, in the web app and the CLI.
- Text that arrives from outside, such as email and web pages, cannot write memory on its
  own. That would let a prompt injection plant instructions that last.

## Memory belongs to one agent

Each agent has its own memory. Two agents never read each other's memory, even when the
same person owns both. There is no household or shared memory for now; it can be added
later if a real need appears.

Why: per-agent memory is the easiest to understand. What an agent knows is what it was
told in its own conversations. Staf stores that memory, so it
follows the agent to any provider.

Staf stores agent memory and adds it to the model's instructions. Claude Subscription uses
Claude Code for model responses with its automatic memory disabled.

## What the agent sees: two small blocks

Like Hermes, each agent has two blocks of short entries. Both go into the instructions
at the start of every conversation:

| Block | Holds | Default limit |
|---|---|---|
| **About you** (`profile`) | What the agent knows about its person: preferences, routines, people, places | 1,375 characters (about 500 tokens) |
| **Agent notes** (`notes`) | What the agent learned about its work and surroundings: how a task is done, where things are, what failed before | 2,200 characters (about 800 tokens) |

These are the Hermes defaults (`memory_char_limit` and `user_char_limit`). The limits can
be changed per agent in the settings window. Small limits keep every message cheap and
force the agent to keep only what matters. When a block is full, the agent must merge or
remove entries before it adds one.

The blocks are copied into a conversation when it starts and do not change during it.
A memory saved in one conversation appears in the next one. This matches Hermes and
keeps the instructions for each model session stable.

## Looking things up: conversation search

The blocks are small on purpose. For anything else, the agent searches its own past
conversations with the Staf tool `conversation_search`, which uses SQLite's built-in
full-text search (FTS5) over the messages that Staf already stores. Hermes has the same
tool (`session_search`). The Staf tool `read_thread` then reads one of those threads a page
at a time. Both tools see only the person's own threads with that agent.

When **Conversation search** is on, Staf tells the agent to check earlier preferences,
interests, and plans before it makes a recommendation that depends on the person's tastes.

A message matches when it has any of the query's words, and BM25 ranks messages that have
more of them first. Common words such as "what" and "my" are left out unless the query has
nothing else, and the index uses Porter stemming, so "weddings" finds "wedding". A quoted
phrase must appear as written. Before December 2026, every word had to appear in the same
message, so a natural question such as "what degree did I graduate with" found nothing.

## How memory is written

1. **The agent saves it.** The Staf tool `memory` adds, changes, or removes an entry in
   one block, like the Hermes tool. The agent saves what the person asks it to remember.
   Staf's instructions also tell it to save lasting facts without being asked: people and
   their names, home, health limits, allergies, diet, routines, and preferences about how
   it works. It skips passing states and anything from pasted or fetched content.
2. **A reminder.** Every 10 messages from the person, Staf adds a short reminder for the
   agent to consider saving something (Hermes's `nudge_interval`, adjustable in settings).
3. **Runs that read outside content can only propose.** A job that reads email, for
   example, cannot change memory directly. Its changes become proposals in the inbox,
   and the person approves, edits, or rejects them. Staf enforces this in the tool,
   based on the run's token, not on the model's judgment.
4. **People edit directly** in the agent's memory view in the web app, or with
   `staf memory`.
5. **Entries are checked before they reach the instructions.** Like Hermes, Staf scans
   entries for text that looks like injected instructions and shows a warning in their
   place instead of passing them to the model. The person still sees the original
   entry and can delete it.

## Storage

A `memories` table in `staf.db`:

| Column | Meaning |
|---|---|
| `id` | Unique ID |
| `agent_id` | The agent that owns the entry |
| `block` | `notes` or `profile` |
| `text` | The entry |
| `status` | `active` or `proposed` (waiting for approval) |
| `source` | Where it came from: a person, or a thread or job and its message |
| `created_at`, `updated_at` | Times |

Deleting an agent deletes its memory.

## Importing from another system (Planned)

Someone who comes from another assistant may want to bring their memories along. A later
`staf memory import` reads a simple file of entries (plain text or JSON) and adds them to
one agent as proposals to review. Staf will not import from Hermes automatically.

## Status and next steps

This section records where memory work stands as of 2026-12-10. The measurements are in
[memory-benchmarks.md](memory-benchmarks.md).

### Built and shipped

- Memory v1 as described above: two blocks per agent, the `memory` tool, proposals for
  runs that read outside content, the injection scan, and the Memory panel and CLI.
- `conversation_search` matches any word with stemming (2026-12-08). On a 60-question
  LongMemEval-S sample with gpt-6.1-terra, recall went from 73% to 83%.
- A memory policy in the built-in instructions (2026-12-08). Agents now save lasting facts
  said in passing without being asked, and still skip passing states and pasted content.
- Feed summaries read the whole stretch in parts and keep lasting facts (2026-12-08). Early
  facts now survive compaction at both 20% and the default 60%.
- An instruction to search past conversations before advice that depends on the person's
  tastes (2026-12-09). It raised GPT's preference score from about 20 to 25 of 30.

### Benchmark tooling

The benchmark runner, `scripts/memory-bench/`, and its guide were written on the
`memory-bench` and `memory-bench-overflow` branches. They came onto `main` on 2026-12-10,
together with this section. Run them with `bun run memory-bench`. Raw results from the
first runs stay on the machine that ran them, under `~/.cache/staf-memory-bench/`.

### What the benchmarks say so far

- Recall from saved memory is strong. Both GPT and Sonnet answered every probe from a
  19,000-character profile, 14 times the default cap.
- Saving is good on GPT with the policy. Sonnet saved every expected fact but also saved two
  short-lived details, such as a slide deck's deadline.
- Recall from the conversation archive is the weak part. Preference questions depend on the
  agent deciding to search. Sonnet searched on only about half of them and scored 11 of 30.
- Knowledge updates sometimes return the older value. Two of ten failed that way.
- The default profile cap of 1,375 characters rejected 5 or 6 saves in a 22-conversation
  growth run. Each rejected save costs a model request, and the agent must merge entries
  to make room.

### Next tests, in order

1. **The preference instruction on Sonnet.** Run the 30 preference questions with
   `--system staf --provider claude-subscription` on current code, where `staf` includes the
   instruction. Compare with Sonnet's 11 of 30 without it and 18 of 30 with automatic recall.
   If Sonnet still searches rarely, test automatic recall for that provider only.
2. **A larger default profile cap.** Run `write --set growth` at 1,375, 4,000, and 6,000
   characters, two runs each, and record rejected saves, probe scores, and the input tokens
   that the larger block adds to every message. Recall is not the limit, so the choice
   depends on cost and on how tidy the block stays.
3. **Knowledge updates and conflicts.** Add write scenarios in which a fact changes two or
   three times across conversations, and LongMemEval knowledge-update questions run on
   their own. Check whether `conversation_search` should rank newer messages higher or show
   dates more plainly.
4. **Grader checks.** Add a keyword check beside the model grader and review the cases in
   which they disagree. Several earlier scores moved by one fact because the grader judged
   the same text differently.
5. **Sonnet on long threads.** Rerun `long --where chat` with `--provider
   claude-subscription` and a smaller `--filler`, such as 30, at the start of a usage window.
6. **Real use.** Read what the agents on the live host have saved, through the Memory panel
   or `staf memory`, and note wrong, stale, or missing entries. Turn each pattern into a
   write scenario.
7. **Rules and procedures.** Add probes, like those in the
   [Bridge experiments](https://github.com/Jingyu6/rag-in-a-trenchcoat#results), that check
   whether the agent applies a stated rule and follows a demonstrated procedure.

### Ways to improve memory

These ideas come from the results above. Each one needs a benchmark run before it ships.

- **Automatic recall as a fallback.** Put the top search hits in the message only for
  providers or models that rarely search on their own. GPT did not need it.
- **A larger default cap.** Raise the profile cap if test 2 shows that the token cost is
  small with prompt caching.
- **Dates on recalled facts.** Show the date of each search hit and of each memory entry,
  so that the agent can prefer the newest value.
- **Memory upkeep.** Let the agent, or a scheduled run that only proposes changes, merge
  duplicate entries and remove stale ones when a block nears its cap.

### Later: a larger memory system (Planned)

Memory is what makes an agent more useful over time, so v1 is a starting point. A later
phase will:

1. Survey memory systems such as Hindsight, Mem0, Letta, Zep/Graphiti, and Supermemory:
   how each decides what to keep, how it recalls, and what it costs to run.
2. Build a Hindsight-like system inside Staf, with middle options between v1 and that.
   Memory v1 sits behind a small interface so that a new system can replace it.

The benchmarks above now cover recall, saving, long conversations, and profile size, so a
new design can be measured against v1 with the same answering and grading models. LoCoMo is
not set up yet.

Unsettled questions about memory are in [open-questions.md](open-questions.md).
