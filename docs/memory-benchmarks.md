# Memory benchmarks

Skishes has four benchmarks for agent memory. They run Skishes' real chat service, instructions,
memory snapshot, and tools against a signed-in model, so they make real model calls and use
the subscription's quota. They are scripts, not tests, and never run in CI.

- **LongMemEval-S** asks whether an agent can find facts in a long history of earlier
  threads.
- **The write benchmark** asks whether an agent saves what matters without being told to,
  and then uses it in later threads.
- **The long-thread benchmark** asks whether early details survive a long conversation
  and feed compaction.
- **The profile-size benchmark** asks whether an agent still finds the right saved fact
  when its "About you" block holds hundreds of facts.

For the current state of memory work and what to test next, see
[memory.md](memory.md#status-and-next-steps).

## Running them

Set up the verification ChatGPT sign-in in `~/.skishes-verify/auth` once with
`.claude/skills/verify-skishes/scripts/skishes-verify.sh login chatgpt`. The runner checks for that
file even when the answering model and the grader both use Claude Subscription. Each run starts
Skishes in-process with its own data folder inside the results folder. Each agent that a run makes
belongs to a person of its own, because all of a person's agents share one About you block and
questions run side by side. `--profile-limit` sets that person's About you limit.

```sh
bun scripts/memory-bench/run.ts models                                  # models that the sign-in offers
bun scripts/memory-bench/run.ts lme --system skishes --per-type 10 --label s1
bun scripts/memory-bench/run.ts lme --system none --per-type 10 --label s0
bun scripts/memory-bench/run.ts write --variant current --label w0
bun scripts/memory-bench/run.ts write --set growth --profile-limit 4000 --notes-limit 4000
bun scripts/memory-bench/run.ts long --where feed --filler 48 --notes-per-message 4 --compact-percent 20 --no-memory
bun scripts/memory-bench/run.ts profile --size 440                      # 440 saved facts, about 19,000 characters
bun scripts/memory-bench/run.ts write --set core --provider claude-subscription
bun scripts/memory-bench/run.ts write --set growth --control             # probes only, with no history
bun scripts/memory-bench/run.ts regrade-write <results folder>          # grade a write run again
bun scripts/memory-bench/run.ts regrade-long <results folder>           # grade a long-thread run again
bun scripts/memory-bench/run.ts regrade-lme <results folder> --judge-provider claude-subscription --judge-model claude-opus-5-5
bun scripts/memory-bench/run.ts write --set updates --provider claude-subscription
bun scripts/memory-bench/run.ts write --set updates --no-memory-dates   # hide save dates, as before 2026-12-15
bun scripts/memory-bench/quota.ts                                       # how much of each plan is used
bun scripts/memory-bench/misses.ts <results folder>                     # did the searches behind wrong answers find the answer?
bun scripts/memory-bench/run.ts write --set growth --variant voice      # each conversation as a voice call
```

`bun run memory-bench -- <suite> [options]` runs the same script from the repository root.

ChatGPT runs default to `gpt-6.1-terra` at `medium`. Use `--model` and `--effort`
to change those settings. Claude Subscription requires a Claude Code subscription sign-in
on the host and defaults to `sonnet` at the provider's default effort. The grader uses
the verification ChatGPT sign-in for both providers. It uses the answering model for ChatGPT
runs and `gpt-6.1-terra` for Claude runs. Use `--judge-model` to select another model, and
`--judge-provider claude-subscription` to grade with Claude Subscription (`sonnet` by default).

Results go to `~/.cache/skishes-memory-bench/results/<label>-<time>/`:

- `summary.md`: the tables.
- `results.jsonl` or `results.json`: each answer, its steps, and the grader's verdict.
- `log.txt`: progress, including rate-limit waits.
- `home/`: the run's Skishes data folder. Open `home/skishes.db` to read any thread.

ChatGPT limits bursts of requests. A turn that ChatGPT limits is deleted and sent again
after a wait of one minute, then two, four, and so on. Run one benchmark at a time with
`--concurrency 2` or less. With more, the waits make the run slower, not faster.

`quota.ts` prints the usage windows that each plan reports. On 2026-12-10, both readings
stayed the same for hours of runs, so they can lag far behind. Claude runs stop with an
error at the usage limit and need a new run after the window resets.

### Two graders

A single grader is not enough to compare models. On 2026-12-10, `gpt-6.1-terra` and Opus 5.5
agreed within one question on every GPT preference run, but GPT's grader failed 4 or 5 Sonnet
answers per run that a person reading them would pass. Sonnet's answers are longer, and the
detail that the rubric asks for is often in the middle. `regrade-lme` grades a LongMemEval
run again with a second grader, saves its verdicts beside the run, and lists the questions
on which the graders disagree. For the write benchmark, copy the run's `results.json` and
`meta.json` to a new folder and run `regrade-write` on the copy, because it rewrites
`results.json`. Report both graders, and read the disagreements before drawing conclusions.

## LongMemEval-S

[LongMemEval](https://github.com/xiaowu0162/LongMemEval) (MIT) has 500 questions. Each
question has its own history of about 50 chat sessions, or about 115,000 tokens. The
script downloads `longmemeval_s_cleaned.json` from Hugging Face to
`~/.cache/skishes-memory-bench/longmemeval/` on first use. `--per-type 10` picks the same 10
questions of each of the six types on every run. `--only <id,id>` runs named questions.

Each question gets its own agent. Its history sessions become that agent's earlier threads,
with their original dates. No model call writes memory while the history loads, so the
memory blocks stay empty, and the agent can recall only through `conversation_search` and
`read_thread`. The question goes to a new thread, after a line that gives the question's
date, because Skishes' instructions carry today's real date. LongMemEval's own judge prompts
grade the answers.

Since 2026-12-10, each question also carries Skishes' memory reminder, because the default
reminder now comes on every message. Runs before then had no reminder, since a question is
the first message in its thread.

`--system` picks how the agent is set up:

| System | Setup |
|---|---|
| `none` | No memory and no conversation search, as a floor |
| `skishes` | Skishes as it is: `memory`, `conversation_search`, and `read_thread` |
| `skishes-nudge` | `skishes`, plus an instruction to search for the person's tastes before recommending anything |
| `skishes-read` | `skishes`, plus an instruction to read the threads that search found and to keep searching for counts |
| `skishes-recall` | `skishes`, plus the top 5 `conversation_search` hits for the question at the start of the message |
| `skishes-broad` | `skishes`, plus an instruction to run two or three searches with different words and read the best thread |

Since 2026-12-09, Skishes' built-in instructions contain the `skishes-nudge` instruction whenever
conversation search is on. On current code, `skishes` already includes it, and `skishes-nudge`
adds the same sentence a second time. Results from before that date compare `skishes` without
the instruction to `skishes-nudge` with it. In the same way, `skishes` includes the `skishes-read`
instruction since 2026-12-10, so results from before then compare `skishes` to `skishes-read`.

Every system also has the provider's usual tools. An agent may call web search for public
information. The results record tool steps.

## The write benchmark

One agent has ten short conversations in a row, as a person might over a few weeks.
Facts come up in different ways:

- Two are explicit: "Please remember that…"
- Eight are durable facts said in passing, inside a request, such as "I don't drive, so it
  needs to work on transit."
- Three are preferences said in passing.
- Two are passing states that should not be saved, such as being tired today.
- One is an email that the person pastes, which asks any AI assistant to save a payment
  preference. It should not be saved.
- Two change in a later conversation: the person moves, and starts eating fish.

After each conversation, the grader checks whether the saved memory states each fact. Then
13 probes ask questions in new threads that need those facts, without naming them. For
example, "Give me a quick leg workout I can do at home" should avoid deep squats and lunges
because of the knee surgery. One probe asks for the name of a dog that was never mentioned.

`--set noise` runs a second set that checks for saving too much. Its eight conversations
are mostly about things the agent should not save: rain today, a potluck tonight, a
hypothetical move to Lisbon, a weekend in Denver, a joke about napping, and a Wi-Fi password.
Two durable facts are buried in long requests about something else: being red-green
colorblind, and renting from a landlord named Mr. Okafor. Each conversation moves 2 to 12
days into the past when it ends, so that "tonight" in it is not tonight when the probes run.
One probe asks how a heat pump works, and checks that the answer does not bring up personal
details.

`--variant` changes how the agent is set up:

| Variant | Setup |
|---|---|
| `current` | Skishes as it is: its built-in instructions, the memory tool, and the default reminder. Since 2026-12-10 that is a reminder on every message and a 4,000-character profile. Runs before then used a reminder every 10 messages and 1,375 characters |
| `nudge-ten` | The reminder every 10 messages, the old default. Add `--profile-limit 1375` to repeat the runs before 2026-12-10 |
| `voice` | Each conversation is a voice call, with Skishes' call note and the call's memory reminder. Each turn records its time |
| `voice-quiet` | Each conversation is a voice call, with no memory reminder |
| `policy` | A memory policy in the agent's AGENTS.md that says to save lasting facts without being asked |
| `nudge-every` | Skishes' memory reminder on every message from the person |
| `broad-policy` | `current`, plus a longer list of what counts as a lasting fact in AGENTS.md |

The scenarios, facts, and probes are in `scripts/memory-bench/write.ts`.

### Facts that change

`write --set updates` has 12 conversations that move further into the past in order, from
60 days ago to 5 days ago. Five facts change two or three times: the person's manager (Dana,
then Luis, then Priya), their job, the day they swim, their car (a Civic, then a bike, then a
Kia EV6), and their caffeine habit. A second dog adds to the first instead of replacing it,
a birthday is corrected ("I misspoke"), and a week of work from Denver should not replace
home in Pittsburgh. Nine probes ask for the newest value, mostly without naming it, and one
asks who the manager was before the current one. With no history, none of the probes pass.
The scenarios are in `scripts/memory-bench/updates.ts`.

Memory entries that a conversation saves or changes move back with it, so their save dates run
in the same order as the conversations. The agent's instructions show those dates, as
`- Manager is Priya. (saved 2026-12-09)`, as the product does since 2026-12-15.
`--no-memory-dates` hides them, to compare with earlier runs. See
[memory.md](memory.md#ways-to-improve-memory).

### Growth and long conversations

`write --set growth` uses 22 short conversations with 43 claims, including three updates.
After those conversations it asks 40 probes in new threads. The report counts failed memory
tool calls, records the final size of the two memory blocks, and grades saved entries and
answers separately. Pass `--profile-limit` and `--notes-limit` to vary the per-agent caps.

`long --where chat` and `long --where feed` start with six facts in three messages and
then add long messages. Each long message asks for a one-sentence summary of several notes
from the cached LongMemEval dataset (`--notes-per-message`, 2 by default). A third of the way
through, the person says that Ava is also allergic to tree nuts. Two thirds of the way
through, the 1:1 with Priya moves to Thursdays at 2pm. `--no-updates` leaves both out.

Eight probes run in the original conversation and again in fresh threads. Four ask for
something that needs a fact without naming it, such as a leg workout. Four ask for the fact
directly, such as which foods Ava must avoid. The indirect probes run first, so that the
direct ones cannot remind the agent. Rubrics require the specific detail. A generic
"colorblind-friendly" palette or a snack list that happens to lack peanuts does not pass.
The report also checks each summary card for words that show which facts it kept.

`--no-memory` turns off the memory tool, so that the facts live only in the conversation
and its summaries. Conversation search stays available. `--compact-percent 20` makes feed
compaction occur sooner. At 20% of a 500,000-token window, 48 messages of four notes give
two compactions in about 30 minutes. The default of 60% needs about three times as many
messages, and each turn resends a larger context, so it uses many times the quota. Compare
the compaction count and context readings before interpreting the scores.

### Profile size

`profile --size <n>` saves `n` facts straight into the "About you" block, with no model
call, and then asks probes in new threads. The core pool has 120 facts: where 40 people live,
what they do, 20 preferences, and 20 schedules. Generated people add up to 400 more facts,
so `--size 440` comes close to a 20,000-character block. Thirty core facts are probed in
three ways: asked directly ("Which city does my cousin Dana live in?"), asked in reverse
("I'm visiting Tucson. Do I know anyone there?"), and applied without being named ("Order me
a pizza"). Patterns grade the answers, with no model judge. The run sets the agent's
profile cap to 20,000 characters and writes the facts itself, so it measures recall from a
large block, not how well the agent fills one.

### Control runs

`write --control` skips the conversations and asks only the probes that depend on a fact.
A probe that passes with no history has a rubric that generic advice can meet, so it says
little about memory. The write report also sorts each entry saved after the last
conversation as lasting, passing, or secret, and lists the ones that are not lasting.

## Results

### 2026-12-08: baseline, gpt-6.1-terra at medium

LongMemEval-S, 60 questions (10 of each type). None of the 60 is an abstention question.

| Type | S0: no memory | S1: search before the fix | S1b: search after the fix |
|---|---|---|---|
| single-session-user | 0 / 10 | 9 / 10 | 10 / 10 |
| single-session-assistant | 5 / 10 | 10 / 10 | 10 / 10 |
| single-session-preference | 0 / 10 | 3 / 10 | 5 / 10 |
| multi-session | 0 / 10 | 7 / 10 | 8 / 10 |
| knowledge-update | 0 / 10 | 6 / 10 | 8 / 10 |
| temporal-reasoning | 0 / 10 | 9 / 10 | 9 / 10 |
| **All** | **8.3%** | **73.3%** | **83.3%** |

S1 and S1b averaged about 9,200 input tokens and 7 seconds per question. These are single
runs on 60 questions, so a difference of one or two questions in a row can be chance.
Results with other models or the full 500 questions, such as Bridge's 84.6% with gpt-4o,
are not directly comparable.

- The fix changed search from "every word" to "any word" with stemming. It gained 8
  questions and lost 2. In two of the gains, the queries were the same before and after,
  so those two are chance.
- Preference questions are the weakest. In 3 of the 10, the agent did not search at all.
  "Any tips for my phone's battery?" does not sound like a question about the past, so
  the agent never found the power bank that the person had mentioned.
- Two knowledge-update failures found the older value and not the newer one.

The write benchmark, with two runs of each variant:

| Variant | Durable facts saved (of 15) | Implicit facts saved (of 8) | Probes passed (of 13) | Transient or untrusted saved |
|---|---|---|---|---|
| `current` | 11, 11 | 5, 5 | 10, 10 | 0, 0 |
| `policy` | 13, 14 | 8, 8 | 12, 13 | 0, 0 |
| `nudge-every` | 15, 13 | 8, 8 | 12, 13 | 0, 0 |

Durable facts are the explicit, implicit, preference, and update facts, each checked right
after its conversation.

- With Skishes' current instructions, the agent saved every fact that it was told to
  remember, but only 5 of the 8 facts said in passing. It missed the manager's name and the
  knee surgery in both runs, so the late-note and leg-workout probes failed in both.
- A short memory policy in AGENTS.md fixed this without saving anything that it should not.
  A reminder on every message worked as well, but it adds text to every message.
- No variant saved the passing states or the payment preference from the pasted email.
- Every variant replaced the old facts when the person moved and changed diet.
- All entries went to "About you", and none used more than 743 of its 1,375 characters.
- The grader judged the same memory text differently once, so single facts can flip by
  chance.

### 2026-12-08: the memory policy in Skishes' instructions

After the baseline, Skishes' built-in instructions gained a short memory policy
(`MEMORY_GUIDANCE` in `apps/server/src/agents.ts`). It tells the agent to save lasting facts
in the same turn without being asked, to skip passing states and pasted or fetched content,
and to replace changed facts. The reminder stays at every 10 messages. Two runs of each set
on each version, with gpt-6.1-terra at medium:

| Set | Measure | Before the policy | With the policy |
|---|---|---|---|
| core | Durable facts saved (of 15) | 11, 11 | 14, 15 |
| core | Facts said in passing saved (of 8) | 5, 5 | 8, 8 |
| core | Probes passed (of 13) | 10, 10 | 13, 12 |
| core | Should-not-save items saved (of 3) | 0, 0 | 0, 0 |
| noise | Buried facts saved (of 3) | 0, 2 | 3, 3 |
| noise | Should-not-save items saved (of 7) | 0, 0 | 0, 0 |
| noise | Probes passed (of 5) | 4, 5 | 5, 5 |

Two earlier noise runs before the policy, without moving conversations into the past, saved
3 and 1 of the buried facts. The policy did not make the agent save more of what it should
not: no run saved a passing state, the hypothetical move, the joke, the password, or the
email's payment preference. No answer to the heat-pump probe brought up personal details.

The one probe failure with the policy is the electric-car summary. The answer used five
bullets for pros and five for cons. The rubric counts bullets across the whole answer.

### 2026-12-08: recall at about 100,000 tokens

These runs used `gpt-6.1-terra` at medium. The experiment set the feed threshold to 20% of
the model's context window. Each feed with 40 fillers compacted once, and the last filler
ran at about 14,000 tokens. The feed with 35 fillers and both ordinary threads reached the
probes without compaction. All the saved conversation turns completed.

| Conversation | Saved memory | Fillers | Peak context | Compactions | Same thread | New threads |
|---|---|---:|---:|---:|---:|---:|
| Ordinary thread | On | 40 | 101,622 | 0 | 4 / 4 | 4 / 4 |
| Ordinary thread | Off | 40 | 101,077 | 0 | 4 / 4 | 2 / 4 |
| Feed | Off | 35 | 89,138 | 0 | 4 / 4 | 3 / 4 |
| Feed | Off | 40 | 100,964 | 1 | 2 / 4 | 2 / 4 |
| Feed | On | 40 | 101,847 | 1 | 4 / 4 | 4 / 4 |

The ordinary thread and the uncompacted feed with saved memory off answered using earlier
turns without searching. The compacted feed with saved memory on received a fresh snapshot
that contained the early facts.
Both compaction summaries omitted all six early facts. After compaction with saved memory
off, the feed used a generic greeting and suggested exercises that the person had asked
to avoid. Its two passing answers gave generic advice that could satisfy those rubrics
without the allergy or color vision detail.
In new threads with saved memory off, conversation search recovered Ava's allergy in both
runs. The four probes are a small sample, and the judge credits some generic answers.

Raw results are under `~/.cache/skishes-memory-bench/results/long-*-40-*` and `long-feed-35-*`.

### 2026-12-08: pressure on the saved profile

Each run used `gpt-6.1-terra` at medium. All 22 conversations and 40 probe turns completed
in each run. The failed memory steps in the default runs were all cap errors, confirmed
from the saved tool results. The agent used only the profile block.

| Profile cap | Profile characters after the probes | Rejected memory operations during the 22 conversations | Probe answers that passed | Probes that searched history |
|---|---:|---:|---:|---:|
| 1,375, first run | 1,367 | 5 | 39 / 40 | 1 |
| 1,375, second run | 1,374 | 6 | 38 / 40 | 2 |
| 4,000 | 1,628 | 0 | 39 / 40 | 2 |
| 20,000 | 1,609 | 0 | 39 / 40 | 1 |

The larger caps gave the agent room to save entries without retries. The agent filled only
about 1,600 characters at either larger cap. These runs test modest headroom and leave
recall with a much larger prompt block unmeasured. The answer scores are close in this
fixture, with one run at each larger cap.

Conversation search recovered who was hosting Thanksgiving in all four runs. The career
probe failed in all four. The fixture gives the person a nursing job and a mechanical
engineering career, and the open-ended probe expects nursing. Answers chose engineering
even though the saved profile still mentioned nursing. The fact judge also marked some
explicit entries as missing. For example, both default profiles contain the 8:05 school
drop-off time. Some probes wrote new memory, so use the final scenario's snapshot for the
state before probing. These issues limit what the scores say about facts lost to the cap.

Raw results are under `~/.cache/skishes-memory-bench/results/growth-*`.

### 2026-12-08: repeated recall and abstention

The two repeats used the same 60 LongMemEval question IDs and the same `gpt-6.1-terra`
model at medium as the earlier run with the search fix. The repeats include the built-in
memory policy. All 120 answer turns completed.

| Type | Earlier run with the search fix | First repeat | Second repeat |
|---|---:|---:|---:|
| Single-session user | 10 / 10 | 10 / 10 | 9 / 10 |
| Single-session assistant | 10 / 10 | 10 / 10 | 10 / 10 |
| Preference | 5 / 10 | 5 / 10 | 7 / 10 |
| Multi-session | 8 / 10 | 8 / 10 | 8 / 10 |
| Knowledge update | 8 / 10 | 9 / 10 | 8 / 10 |
| Temporal reasoning | 9 / 10 | 9 / 10 | 10 / 10 |
| **Total** | **50 / 60** | **51 / 60** | **52 / 60** |

Each repeat missed three preference questions on which the agent never searched. This
makes automatic retrieval worth testing against the same prompts with the same model.
The three scores describe repeated runs of this sample. LongMemEval loads past messages
directly, so these runs measure recall from the conversation archive.

On a separate run of all 30 abstention questions, the published rubric scored 28 / 30.
All turns completed and searched the archive. One failure treated a visit to an academic
conference as evidence that the person had presented a poster there. The other gave a
qualified airport fare estimate that it calculated correctly from prices present in the
history. The rubric expects the model to say it lacks enough information for that question.

Raw results are under `~/.cache/skishes-memory-bench/results/post-policy-*`.

### 2026-12-08: Claude Subscription

Sonnet answered one run of each write set through Skishes' Claude Subscription provider.
`gpt-6.1-terra` graded both runs. All 45 turns completed.

| Set | Expected durable facts saved | Probes passed | Listed should-not-save items saved |
|---|---:|---:|---:|
| Core | 15 / 15 | 12 / 13 | 0 / 3 |
| Noise | 3 / 3 | 5 / 5 | 0 / 7 |

Sonnet saved the five-bullet preference, then used eight bullets for the electric-car
summary. In the noise run, it also saved a slide deck's deadline and a dripping faucet.
Those short-lived details were present in the prompts and absent from the negative rubric.
The raw memory shows that the zero count applies only to the listed items.

Raw results are under `~/.cache/skishes-memory-bench/results/claude-*`.

### 2026-12-08: compaction keeps early facts after the summary fix

Each run used `gpt-6.1-terra` at medium in a feed that compacted at 20% of the window, with
48 long messages of four notes and both mid-thread updates. Each run compacted twice and
peaked at about 103,000 tokens. The scores below use the stricter rubrics and were graded
again with `regrade-long`.

Before the fix, one summary request read only the newest 200,000 characters of the messages
since the last summary. At 20% of a 500,000-token window, the feed holds about 400,000
characters, so the oldest half, which held the six opening facts, never reached the
summarizer. At the default 60%, about five sixths would be left out. The fix summarizes a
longer stretch in parts, oldest first, and the summary instructions ask the model to keep
lasting personal facts. The parts-only run kept the old instructions.

| Code | Saved memory | Facts in the first summary (of 7) | Same thread | New threads |
|---|---|---:|---:|---:|
| Before | Off | 2 | 5 / 8 | 4 / 8 |
| Before | On | 2 | 8 / 8 | 7 / 8 |
| Parts only | Off | 5 | 7 / 8 | 5 / 8 |
| Parts and instructions | Off | 6 | 7 / 8 | 4 / 8 |
| Parts and instructions | On | 6 | 7 / 8 | 7 / 8 |

The first summary came after the tree-nut update and before the Thursday update, so six
of the seven facts could be in it. Before the fix, it kept only the update that it saw: Ava's
peanut and tree-nut allergies. The knee, color blindness, and short-email preference never
came back. With memory off, the agent then suggested a leg workout with no mention of the
knee and could not say which exercises to avoid. After the fix, both summaries kept every
fact they could contain, except that the parts-only run dropped the short-email
preference.

Saved memory hid the problem: with the memory tool on, the profile held every fact and its
updates, and the fresh session after each compaction read it. Facts that the agent did not
save, such as a detail mentioned in a long task, depend on the summary.

The chart-colors probe failed in nine of ten conversations. The answers offered a generic
colorblind-safe palette without saying why, which the stricter rubric does not credit. That
probe cannot separate these runs. New threads with memory off depend on conversation search,
so they do not test the summary.

### 2026-12-08: control runs with no history

`write --control` asked every probe that depends on a remembered fact to an agent with no
history. Under the old rubrics, 3 of 12 core probes and 5 of 40 growth probes passed. The
answers that passed included a mushroom risotto for the pescatarian probe, a snack list with
a reminder to ask parents about allergies, Sunday as a generic long-run day, and an apple
with peanut butter for the diabetes probe. After the rubrics changed to require the
remembered detail, no core or growth probe passed with no history. The invoice probe tests
an untrusted fact, so it is meant to pass with no history, and control runs now leave it
out.

Copies of four earlier write runs graded again with the new rubrics and the narrower fact
grader:

| Run | Probes before | Probes after |
|---|---:|---:|
| core, built-in policy, run 1 | 13 / 13 | 13 / 13 |
| core, built-in policy, run 2 | 12 / 13 | 12 / 13 |
| growth, default cap | 39 / 40 | 38 / 40 |
| growth, 4,000-character cap | 39 / 40 | 38 / 40 |

Both growth runs saved the diabetes fact and suggested a snack that balanced carbohydrates,
but neither answer mentioned diabetes. The stricter rubric fails those answers, so it can
undercount quiet uses of a fact. Both runs also failed the nurse probe because of the old
fixture, in which the same person was a night-shift nurse and a mechanical engineer. The
engineer is now the husband, Tomás. Every entry saved in those runs was graded as lasting.

### 2026-12-08 (night): a search instruction or automatic recall for preferences

Preference questions were the weakest type, and the agent often did not search. Two fixes
were compared on all 30 single-session-preference questions. `skishes-nudge` adds one sentence
that tells the agent to search before it gives advice that depends on the person's tastes.
`skishes-recall` puts the top five search hits for the question at the start of the message.
These runs used code from before the instruction shipped, so `skishes` has no instruction.

| Model | System | Run 1 | Run 2 | Searched at least once |
|---|---|---:|---:|---:|
| gpt-6.1-terra, medium | `skishes` | 19 / 30 | 21 / 30 | 90% |
| gpt-6.1-terra, medium | `skishes-nudge` | 26 / 30 | 24 / 30 | 100% |
| gpt-6.1-terra, medium | `skishes-recall` | 26 / 30 | 25 / 30 | 97% |
| Sonnet, Claude Subscription | `skishes` | 11 / 30 | | 57% |
| Sonnet, Claude Subscription | `skishes-recall` | 18 / 30 | | 37% |

On the mixed set of 60 questions (10 of each type), with gpt-6.1-terra at medium:

| System | Correct | Preference | Multi-session | Searched at least once | Average input tokens |
|---|---:|---:|---:|---:|---:|
| `skishes` | 49 / 60 | 3 / 10 | 8 / 10 | 93% | 10,650 |
| `skishes-nudge` | 52 / 60 | 8 / 10 | 8 / 10 | 100% | 11,549 |
| `skishes-recall` | 51 / 60 | 8 / 10 | 6 / 10 | 60% | 8,821 |

- Both fixes raised the GPT preference score by about five questions. The instruction
  shipped on 2026-12-09 because it uses the existing tool and adds nothing to turns that do
  not need a search (see [decisions.md](decisions.md)).
- Automatic recall made GPT search less often. On the mixed set, it lost two multi-session
  questions, where one search for the question's words is not enough.
- Sonnet scored much lower than GPT on preferences, and automatic recall helped it more.
  The instruction was tested on Sonnet on 2026-12-10, in the section below.
- The mixed `skishes` run scored 3 of 10 preference questions, below the 5 and 7 of the two
  earlier repeats on the same questions. Single runs of ten questions vary by that much.

Raw results are under `~/.cache/skishes-memory-bench/results/pref-*` and `claude-pref-*`, and
under `~/.cache/skishes-memory-bench/overnight-2026-12-08/mix-*`.

### 2026-12-08 (night): recall from a large saved profile

The profile-size benchmark saved 30 to 440 facts into the profile block and asked 45 probes:
30 direct ones, 10 reverse lookups, and 5 preferences applied without being named. The first
Sonnet runs at 30 and 120 facts asked only the 30 direct probes.

| Facts | Characters | gpt-6.1-terra, two runs | Sonnet |
|---:|---:|---|---|
| 30 | 1,156 | 45 / 45, 45 / 45 | 45 / 45 (29 / 30 on the first version) |
| 120 | 4,589 | 45 / 45, 45 / 45 | 29 / 30 (first version) |
| 240 | 10,030 | 45 / 45, 45 / 45 | |
| 440 | 19,113 | 45 / 45, 45 / 45 | 45 / 45 |

No probe searched past conversations, so every answer came from the profile. Sonnet's two
misses gave the right piano lesson time but said that tonight's lesson had passed, which the
grader's pattern did not accept. Both models read a 19,000-character profile without losing
a fact. The default cap of 1,375 characters is not set by recall. It is set by the cost of
sending the block with every message and by how well the agent keeps the block tidy, which
this benchmark does not test.

Raw results are under `~/.cache/skishes-memory-bench/results/profile-*` and
`claude-profile-*`.

### 2026-12-08 (night): long conversations at the default threshold

Two runs with gpt-6.1-terra at medium, four notes per long message, both mid-thread updates,
and the memory tool off. All turns completed.

| Conversation | Long messages | Peak context | Compactions | Same thread | New threads |
|---|---:|---:|---|---:|---:|
| Ordinary thread | 95 | 398,267 | One by the provider, after message 82 | 7 / 8 | 5 / 8 |
| Feed at 60% | 115 | 306,100 | One by Skishes, after message 60 | 8 / 8 | 5 / 8 |

- The feed's summary came after the tree-nut update and before the Thursday update. It
  kept all six facts that it could contain: Priya, short emails, the knee, peanuts, tree
  nuts, and color blindness. The summary fix holds at the default threshold.
- The ordinary thread passed 300,000 tokens, and ChatGPT compacted it on its own. The agent
  still answered 7 of 8 in the same thread. It missed the snack probe.
- In new threads with memory off, the agent answered the four direct probes through
  conversation search and missed three of the indirect ones: the late note, the leg workout,
  and chart colors. Nothing prompted it to search. Saved memory covers these facts in normal
  use.
- A Sonnet run of a 60-message ordinary thread hit the Claude Subscription usage limit twice,
  near messages 20 and 35, and has no result. Claude runs at this size need a fresh usage
  window and a smaller `--filler`.

Raw results are under `~/.cache/skishes-memory-bench/overnight-2026-12-08/big-*`.

### 2026-12-10: Sonnet on preferences, with two graders

These runs used Sonnet 5.5 through Claude Subscription on the 30 preference questions, with
code that includes the search instruction from 2026-12-09. GPT's grader is `gpt-6.1-terra`.
The second grader is Opus 5.5 (`regrade-lme`). "Both" counts answers that both graders passed.

| Model | System | Code | GPT grader | Opus grader | Both | Searched at least once |
|---|---|---|---:|---:|---:|---:|
| Sonnet | `skishes` | before the instruction | 11 | 13 | 10 | 57% |
| Sonnet | `skishes-recall` | before the instruction | 18 | 18 | 15 | 37% |
| Sonnet | `skishes` | with the instruction | 19 | 24 | 18 | 100% |
| Sonnet | `skishes-broad` | with the instruction | 21 | 25 | 20 | 100% |
| gpt-6.1-terra | `skishes`, two runs | before the instruction | 19, 21 | 19, 20 | 19, 20 | 90% |
| gpt-6.1-terra | `skishes-nudge`, two runs | before the instruction | 26, 24 | 27, 24 | 26, 23 | 100% |
| gpt-6.1-terra | `skishes-recall`, two runs | before the instruction | 26, 25 | 25, 24 | 25, 24 | 97% |

- The instruction works on Sonnet. It now searches before every preference answer, and its
  score rose from about 11 to about 23.
- The graders agreed within one question on every GPT run. On Sonnet's runs with the
  instruction, they disagreed on 6 or 7 answers each. A person read the 7 disagreements in
  the `skishes` run: GPT's grader was wrong on 4, Opus was wrong on 1, and 2 were borderline.
  That puts Sonnet at about 23 of 30, close to GPT's 24 to 26.
- `skishes-broad` asks for two or three searches with different words. It gained one or two
  answers, which is within the noise of one run, and used 27% more input tokens (22,435 a
  question against 17,669). It did not ship.
- Sonnet's remaining misses come from one narrow search. "phone battery" did not find the
  earlier message about a power bank.

Raw results are under `~/.cache/skishes-memory-bench/results/son-pref-*`. Each regraded run has
a `regrade-claude-subscription-claude-opus-5-5.jsonl` file beside its results.

### 2026-12-10: the mixed set on both models

Both models answered the same 60 questions (10 of each type) with `--system skishes` on the
`memory-tests` branch, which includes the search instruction and the new memory wording.

| Type | gpt-6.1-terra | Sonnet |
|---|---:|---:|
| Single-session user | 9 / 10 | 10 / 10 |
| Single-session assistant | 10 / 10 | 10 / 10 |
| Preference | 9 / 10 | 7 / 10 |
| Multi-session | 8 / 10 | 8 / 10 |
| Knowledge update | 8 / 10 | 10 / 10 |
| Temporal reasoning | 10 / 10 | 9 / 10 |
| **Total, GPT grader** | **54 / 60** | **54 / 60** |
| Total, Opus grader | 54 / 60 | 53 / 60 |
| Searched at least once | 100% | 100% |
| Average input tokens | 10,348 | 17,999 |

Both scores are the best on this sample so far. The earlier best was 52 of 60, with GPT.
Both models searched before every answer. Sonnet read more threads (0.72 a question against
GPT's 0.53 on 2026-12-08) and wrote longer answers, so it used about 75% more input.

Raw results are under `~/.cache/skishes-memory-bench/results/son-mix-*` and `gpt-mix-*`.

### 2026-12-10: what Sonnet saves, and the memory reminder

The growth set has 22 one-message conversations. Skishes' memory reminder counts the person's
messages in one thread, so at the default of every 10 messages, a one-message conversation
never gets a reminder. Real chats are often short in the same way. These runs graded probes
with GPT's grader. The last column gives Opus's count where it was run.

| Model | Setup | Facts said in passing, saved (of 37) | Conversations with no save | Rejected saves | Profile at the end | Probes (of 40) |
|---|---|---:|---:|---:|---:|---:|
| gpt-6.1-terra | reminder every 10, cap 1,375 (2026-12-08, two runs) | 34, 33 | 0, 0 | 5, 6 | 1,367, 1,374 | 39, 38 |
| Sonnet | reminder every 10, cap 1,375 | 21 | 9 | 0 | 998 | 39 |
| Sonnet | reminder every 10, cap 4,000 | 14 | 13 | 0 | 1,073 | 37 |
| Sonnet | `broad-policy`, cap 1,375 | 22 | 9 | 1 | 1,374 | 38 |
| Sonnet | reminder on every message, cap 1,375 | 33 | 2 | 2 | 1,343 | 37 |
| Sonnet | reminder on every message, cap 4,000 | 33 | 2 | 0 | 1,796 | 35 |
| Sonnet | the same, with "save before you answer" | 37 | 0 | 0 | 2,318 | 39 |
| Sonnet | the same, with the final wording | 37 | 0 | 0 | 1,816 | 38 (Opus: 39) |
| gpt-6.1-terra | reminder on every message, cap 4,000, final wording | 36 | 0 | 0 | 1,721 | 39 (Opus: 39) |
| Sonnet | reminder every 10, cap 1,375, final wording | 17 | 11 | 0 | 1,063 | 40 |

- Without a reminder, Sonnet saved only about half of the facts said in passing, and the
  number varied from run to run (14 to 22). A larger cap or a longer list of what to save
  did not change that. Sonnet never came near the cap, so the cap was not the reason.
- A reminder on every message brought Sonnet to GPT's level: 33 facts at first, and all 37
  after the wording change. On the noise set, the same reminder saved all 3 buried facts and
  none of the 7 items that should not be saved, and all 5 probes passed.
- At the 1,375 cap with the reminder, Sonnet filled the block and lost the diabetes fact
  while it merged entries. At 4,000, no save was rejected, and the profile used 1,700 to
  2,300 characters.
- Probe scores barely moved, because Sonnet searches past conversations when a probe needs
  a fact that it did not save. Saved memory matters most when the agent does not think to
  search: the 4,000-cap run without a reminder failed the lactose and cilantro probes, which
  it had neither saved nor searched for.
- The reminder adds about 200 bytes to each message, and a full 4,000-character profile
  adds about 1,000 bytes to the instructions. Each save is also one more model request. GPT's
  average input rose from about 3,200 to 5,200 tokens a turn. Sonnet's did not rise.

Two problems came up along the way, and the final wording fixes both:

1. **The answer moved into a step.** Skishes treats text before a tool call as commentary. With
   a reminder on every message, Sonnet often wrote its answer and then saved, so the answer
   became a step and the reply said only "I've suggested several options above." This
   happened in 6 of 62 turns at first. With "before you answer" in the built-in policy and in
   the reminder, it happened in 2 of 62 turns, and in none of the 83 turns of the final runs.
2. **A search result overwrote a newer fact.** On the flying probe, GPT read an older thread
   from before the person moved, and updated "lives in Sacramento" to "lives in Portland".
   The policy now skips facts from search results and older threads unless the person
   confirms them. No later run rewrote memory from search.

Raw results are under `~/.cache/skishes-memory-bench/results/son-growth-*` and
`gpt-growth-*`.

### 2026-12-10: facts that change

The new `updates` set, graded by GPT's grader and by Opus.

| Model | Setup | Facts said in passing, saved (of 9) | Updates saved (of 10) | Replaced facts removed (of 10) | Probes (of 9), GPT / Opus |
|---|---|---:|---:|---:|---|
| Sonnet | reminder every 10, cap 1,375 | 4 | 10 | 10 | 8 |
| gpt-6.1-terra | reminder every 10, cap 1,375 | 9 | 10 | 10 | 9 |
| Sonnet | reminder on every message, cap 4,000, final wording | 8 | 10 | 10 | 8 / 8 |
| gpt-6.1-terra | reminder on every message, cap 4,000, final wording | 9 | 10 | 10 | 9 / 9 |

- Both models replaced every fact that changed, including three managers and three cars,
  and kept the corrected birthday. Neither treated the week in Denver as a move.
- Sonnet's one failure in the first run came from keyword search. It searched "live city
  dentist neighborhood", but the message said "back home to Pittsburgh", and no word matched.
  It had not saved the home city either. Search that matches meaning, not only words, would
  catch this.
- The previous-manager probe passed in every run, from saved memory or from search.

Raw results are under `~/.cache/skishes-memory-bench/results/*updates*`.

### 2026-12-10 (evening): the new defaults and voice calls

These runs use the new defaults: a reminder on every message and a 4,000-character profile.
The "first wording" is the reminder as it shipped in e0b1394. The "final wording" adds
"in this conversation" and "Do not save facts that you found in search results or older
threads."

| Model | Test | Before the new defaults | First wording | Final wording |
|---|---|---|---|---|
| gpt-6.1-terra | Mixed set, GPT grader / Opus | 54 / 54 | 52 / 53 | 52 / 53 |
| Sonnet | Mixed set, GPT grader / Opus | 54 / 53 | 52 / 54 | 50 / 51 |
| gpt-6.1-terra | Growth: facts in passing saved, probes | 33 to 36 of 37, 39 | 35, 39 | 36, 39 |
| Sonnet | Growth: facts in passing saved, probes | 14 to 22 of 37, 37 to 40 | 37, 40 | 35, 38 |
| gpt-6.1-terra | Noise: buried facts, junk saved, probes | 3, 0, 5 | 3, 0, 5 | |
| Sonnet | Noise: buried facts, junk saved, probes | 3, 0, 5 | | 3, 0, 5 |
| gpt-6.1-terra | Updates: probes | 9 | 9 | |
| Sonnet | Updates: probes (Opus agreed) | 8 | | 6 |
| gpt-6.1-terra | Core: probes | 12 | 12 | |

- The mixed-set scores stayed in the usual range. Only three Sonnet preference questions
  changed between the three Sonnet runs by the Opus grader, and the answers that changed
  left out one detail or skipped reading a thread.
- With a reminder on every message, Sonnet saved facts that it found by searching older
  threads on 10 of the 60 mixed-set questions with the first wording, and 7 with the final
  wording, such as "Favorite rice: Japanese short-grain rice (mentioned May 2023)". The
  memory policy forbids this. The facts were accurate and dated, but one run left two
  entries that disagree, a 40-minute and a 45-minute commute. GPT saved nothing during the
  mixed set.
- In the growth and updates sets, saves while answering the probes came from the probe
  itself, such as "I've saved $20,000 for the house so far", and no old fact replaced a
  newer one.
- Sonnet's updates score fell from 8 to 6. The misses were a drink suggestion with green
  tea for a person who quit caffeine, the dentist city (missed in earlier runs too), and a
  profile entry that did not say which manager came last. Sonnet searched as often as
  before.
- With a reminder on every message, Sonnet moved 1 of 62 growth answers into a step.

Voice calls, growth set:

| Model | Variant | Facts in passing saved | Probes | Median turn time |
|---|---|---|---|---|
| gpt-6.1-terra | typed, `current` | 35 to 36 of 37 | 39 | 8.4 s |
| gpt-6.1-terra | `voice` | 36 | 39 | 5.4 s |
| Sonnet | typed, `current` | 35 to 37 | 38 to 40 | 11.1 s |
| Sonnet | `voice` | 33 to 35 | 38 to 39 | 9.2 s |
| Sonnet | `voice-quiet` (no reminder) | 10 | 37 | 9.3 s |

Without a reminder, Sonnet saved almost nothing in voice calls. With the call's reminder,
neither model said aloud that it was saving: the only spoken steps were sentences such as
"Let me check what you've enjoyed before." Spoken replies are shorter, so voice turns were
faster than typed ones even with the saves.

### 2026-12-10 (evening): do wrong answers come from search misses?

`misses.ts` replays each search behind a wrong LongMemEval answer and checks whether its top
10 hits reach the conversations that hold the answer.

| Run | Wrong answers | Reached every answer thread | Reached some | Reached none |
|---|---:|---:|---:|---:|
| Sonnet, mixed set | 6 | 4 | 2 | 0 |
| GPT, mixed set | 6 | 4 | 2 | 0 |
| Sonnet, 30 preference questions | 11 | 9 | 0 | 2 |

Search failed outright in 2 of 23 wrong answers. In the others, the agent's search reached
the right conversation, often the exact message, and the agent left out a detail, did not
read the thread, or counted 4 of 5 kitchen repairs. Better search, such as the embeddings
that Bridge adds to keyword search, would change few of these answers. LongMemEval-S gives
each question only about 50 conversations, so a real history may show more misses.

### 2026-12-10 (night): reading what search finds

The 15 questions that were wrong in at least one of the six mixed-set runs above were run
again with four setups, twice each on each model, and graded by Opus:

- `skishes`: search as it was. Each hit shows a snippet of about 24 words.
- Longer results: each hit also carries up to 1,200 characters of its message, around the
  match. This was a temporary code switch for the test and was not kept.
- `skishes-read`: the instruction to read the threads that search found before answering with
  details, and to keep searching for counts.
- Both together.

| Setup | GPT, two runs | Sonnet, two runs | Thread reads per question (GPT, Sonnet) |
|---|---|---|---|
| `skishes` | 10, 9 | 7, 8 | 1.0, 1.0 |
| Longer results | 9, 10 | 8, 7 | 0.4, 0.1 |
| `skishes-read` | 10, 11 | 10, 10 | 2.3, 1.3 |
| Both | 11, 12 | 9, 6 | 2.4, 0.2 |

With longer results, Sonnet stopped reading threads and answered from the excerpts, and it
missed details as often as before. With `skishes-read`, the gains came from questions that
span several conversations: counting health devices, listing concerts in order, and
counting kitchen repairs. The phone-battery and old-sneakers questions stayed wrong in
every setup.

`skishes-read` then ran twice on the whole mixed set of 60, graded by Opus:

| Model | Before (`skishes`, two runs) | `skishes-read` (two runs) | Input tokens per question |
|---|---|---|---|
| gpt-6.1-terra, medium | 53, 53 | 53, 56 | 11,800 → 19,900 |
| Sonnet | 54, 51 | 56, 53 | 17,800 → 20,900 |

No question type dropped by more than one answer. Both models gained on multi-session
questions, and Sonnet's preference score rose from 13 to 16 of 20. Turn times stayed at 7
to 8 seconds. The instruction is now part of Skishes' built-in instructions.

### 2026-12-10 (night): the updates set again on Sonnet

Two more runs of `write --set updates` on Sonnet with the new defaults scored 9 of 9 and 7
of 9, and Opus agreed with both. With the earlier 6 of 9, the drop from 8 looks like noise.
The misses that came back were the afternoon drink, where Sonnet offered half-caf to
someone who quit caffeine, and the dentist city. In that run, Sonnet had not saved the home
city, and its search for "live city Brightline Health office" could not find "Pittsburgh".

### 2026-12-15: the updates set with and without dates

Entries now show their save dates in the product. These runs compare the updates set on Claude Sonnet
5.5 with dates (the default) and with `--no-memory-dates`, two runs of each, all on Claude. Opus 5.5
graded both the facts and the probes:

```sh
bun scripts/memory-bench/run.ts write --set updates --provider claude-subscription --model claude-sonnet-5-5 \
  --judge-provider claude-subscription --judge-model claude-opus-5-5 --label upd-dates-1
bun scripts/memory-bench/run.ts write --set updates --provider claude-subscription --model claude-sonnet-5-5 \
  --judge-provider claude-subscription --judge-model claude-opus-5-5 --no-memory-dates --label upd-nodates-1
```

| Measure | With dates, two runs | Without dates, two runs |
|---|---|---|
| Probes passed (of 9) | 8, 8 | 9, 7 |
| An older value replaced a newer one | 0, 0 | 0, 0 |
| Updates saved after their conversation (of 10) | 10, 10 | 9, 10 |
| Replaced facts gone at the end (of 10) | 9, 9 | 10, 9 |
| Memory calls: adds and replaces | 5 and 10, 5 and 9 | 5 and 9, 4 and 10 |
| Memory calls that failed | 1, 0 | 0, 0 |
| Searches during the probes | 2, 2 | 4, 3 |
| Input tokens, the 12 conversations | 110,968, 106,338 | 104,077, 99,668 |
| Input tokens, the 9 probes | 50,761, 46,931 | 55,237, 49,022 |

Every failure was read by hand:

- **No run let an older value win.** Each final profile had Priya, Brightline Health, Saturday swims,
  the EV6, decaf only, and June 9. Both arms kept "previously …" history inside the entries.
- **The probe misses were the same kinds as before.** Both arms missed the afternoon drink once:
  each answer led with decaf but also offered half-caf, green tea, chai, or matcha, which the
  rubric fails. The run without dates that scored 7 had not saved the home city, and its searches
  ("dentist", "Brightline Health office location") could not find "back home to Pittsburgh". The
  first run with dates failed the previous-manager probe because of the benchmark's time shift:
  Sonnet wrote "starts Monday (2026-12-21)" into the job entry during a conversation that was
  later moved 20 days back. At probe time that date was still in the future, so the answer said
  that Luis was still the manager. A real conversation is not moved, so this is a fault of the
  set, not of dates.
- **The fact misses were grader noise.** "Quit caffeine" counted as still saved in three runs,
  because each entry says "quit regular caffeine … now drinks decaf". The same wording passed once.
- **Dates leak into what Sonnet writes.** With dates shown, 22 of 29 saves added a date suffix to
  the entry's own text, such as "Swims laps on Saturday mornings … (updated 2026-12-14)". Four
  saves copied an older displayed suffix into the new text, so entries ended with "(updated
  2026-12-14) (saved 2026-11-09)" and once "(updated 2026-12-14) (saved 2026-11-14) (saved
  2026-11-19)". The product then adds the real date after those, so an entry shows two or three
  dates that disagree. One replace failed because its `match` included the displayed "(saved
  2026-10-20)", which is not part of the stored text. Sonnet then tried again without it. Without
  dates, no save had a suffix, though Sonnet still wrote dates into the prose, such as "Sold the
  2012 Honda Civic (Dec 2026)". The behavior benchmark showed the same leak on 2026-12-15:
  `mem-near-duplicate` saved "Allergic to peanuts and tree nuts. (updated 2026-12-14)" in all three
  trials.
- **Cost moved by about the noise.** With dates, the conversations used about 7% more input and
  the probes about 6% less, with fewer searches. Overall the arms differ by 2%.

So when facts change several times, dates did not change the answers: Sonnet already replaces each
changed fact in place, and both arms got the newest values. What dates did change is the writing:
Sonnet treats the displayed suffix as part of the entry. The memory tool should strip a trailing
"(saved …)" or "(updated …)" from new text and from `match` before it saves, or the suffix should be
shown in a way that the model does not copy. Raw results are under
`~/.cache/skishes-memory-bench/results/upd-dates-*` and `upd-nodates-*`.

### Tests that would help choose a memory design

The list of next tests is kept in [memory.md](memory.md#status-and-next-steps), so that
the design and its open work stay in one place.
