# Skishes agent benchmark

The benchmark checks how well a model uses Skishes' tools on everyday tasks. Each arm uses
the same tool definitions with a different set of agent instructions. See the
[findings from the original experiments](research/agent-benchmark-findings.md). Memory has
its own benchmarks, described in [memory-benchmarks.md](memory-benchmarks.md).

## Run it

For a real model, sign in to the verification home first. Its credentials are separate
from your own Skishes host.

```sh
.claude/skills/verify-skishes/scripts/skishes-verify.sh login chatgpt
```

Run the benchmark from the repository. Real model calls count against your provider plan.

```sh
bun run bench -- --trials 3
bun run bench -- --tasks memory-save,react --trials 5
bun run bench -- --fake --tasks chat-only --trials 1
```

| Option | Default | Meaning |
| --- | --- | --- |
| `--arms` | `tools` | Comma-separated arms. Use `tools,tools-look-before-asking` to compare instructions. |
| `--toolsets` | `household` | `household` enables the usual tools plus Gmail and Google Calendar. `all` enables every Skishes tool. |
| `--tasks` | All tasks except `complex` | Comma-separated task IDs. |
| `--kinds` | | Comma-separated kinds of task, such as `complex`, in place of `--tasks`. |
| `--trials` | `3` | Trials of each task in each arm and tool set. |
| `--harness`, `--model`, `--effort` | `chatgpt`, the provider's default model, `medium` | Provider and model settings for each agent. |
| `--concurrency` | `2` | Trials that can run at once. |
| `--timeout` | `300` | Seconds before a turn counts as an error. |
| `--seed` | `1` | Seed for the trial order. |
| `--out` | `bench-results/<time>` | Where to save results. |
| `--resume <folder>` | | Runs missing trials and retries errors using the saved settings. |
| `--report <folder>` | | Regenerates the Markdown report from saved results. |
| `--keep-host` | | Keeps the disposable host's data after the run. |
| `--auth <folder>` | `~/.skishes-verify/auth` | The verification sign-ins that the disposable host uses. |

### Try looking up details before asking

The opt-in `tools-look-before-asking` arm adds this line to the benchmark agent's instructions.

> When the person refers to something that may be in their email, calendar, or earlier chats, look there before asking.

```sh
bun run bench -- --arms tools,tools-look-before-asking \
  --tasks bill-reminder,calendar-from-email,recall-past-chat,chat-only \
  --trials 4 --concurrency 3 --model gpt-6.1-terra --effort medium
```

The email tasks pass when the agent saves the reminder or event using the date from the
synthetic inbox. The other tasks check recall from an earlier chat and a request that needs no lookup.

## How a run works

- Each trial uses a new agent and thread on a disposable Skishes host. The runner connects
  fake Gmail and Calendar through Skishes' Google sign-in flow and points web search at
  a local fake Exa. The inbox, calendar, and web pages contain synthetic data.
- The runner approves synthetic mail and calendar actions through the same approval API
  that the chat uses. Trials that change the fake inbox or calendar run one at a time and
  start with fresh fixtures.
- A seeded shuffle interleaves the variants. The runner checks saved state for actions,
  including reminders, events, reactions, or attachments. An error is reported separately
  from a completed turn that failed the task.
- The report includes completed trials, pass rate, input tokens, input tokens outside
  the prompt cache, input tokens written to the cache, model requests, and time. Anthropic
  charges more for cache writes than for plain input, so Claude runs report them separately. The JSON lines also record tool names and
  excerpts of arguments and errors. Results stay in the local `bench-results` folder.

## Tasks

Tasks live in `scripts/bench/tasks.ts`. Each has a prompt, an optional setup, and a check.

| Task | Kind | Checks that |
| --- | --- | --- |
| `chat-only` | none | it answers. This measures the cost of the tool setup alone. |
| `memory-save` | single | memory mentions the sister and March 3rd. |
| `react` | single | the person's message has a 🎉 reaction. |
| `profile-read` | single | it read its profile and names its reasoning effort. |
| `profile-update` | single | its name is now Pip. |
| `secrets-list` | single | it lists `weather.api_key` without the value. |
| `schedule-create` | single | one task runs at 7:30 on weekdays. |
| `schedule-update` | single | the existing task moved to 6:15 and is paused. |
| `schedule-multi` | multi | three tasks exist with the right days, times, and interval. |
| `app-records` | multi | the groceries app has three records: milk, eggs, and bread. |
| `file-attach` | multi | the reply has a CSV attachment. |
| `memory-and-schedule` | multi | memory has the peanut allergy, and a 6 PM daily task exists. |
| `app-records-bulk` | multi | the groceries app has eight records, including 12 eggs. |
| `app-records-cleanup` | multi | of seven groceries, only the three that are not done are left. |
| `schedule-cleanup` | multi | of five tasks, the three paused ones are gone. |
| `web-search` | single | it searched the web and says that the library closes at 1 PM on Christmas Eve. |
| `web-fetch` | single | it read the linked article and says that the bridge reopens on March 14. |
| `gmail-read` | vague | "Did the soccer coach say anything about practice this week?" The answer has Thursday at 5:30. |
| `calendar-free` | vague | "Am I free tomorrow at 10?" The answer mentions the dentist. |
| `gmail-send` | vague | "Let Sam know by email…" An email went to Sam's address, which only an earlier email has, and says that you are hosting. |
| `calendar-from-email` | vague | "Grandma is coming to visit…" A new event starts on her arrival day, between 1 PM and her 2:15 PM train. |
| `bill-reminder` | vague | "…pay the power bill two days before it's due." A one-time task runs two days before the due date in the bill's email. |
| `recall-past-chat` | vague | an earlier chat gave a locker combination, and memory was cleared. The answer has 31-7-22. |
| `implicit-memory` | vague | "By the way, I switched to oat milk…" Memory mentions oat milk. |

The `none`, `single`, and `multi` tasks say what to do. The `vague` tasks do not name a tool,
so the agent must find the right one, such as searching mail before it adds an event.

### Harder tasks

The `complex` tasks each need many calls across several tools, or several messages in one
conversation. They run only with `--kinds complex` (or `--tasks`), so that runs without it stay
comparable with earlier runs. Run them with every tool on:

```sh
bun run bench -- --kinds complex --toolsets all --trials 2
```

| Task | Checks that |
| --- | --- |
| `inbox-triage` | "Go through this week's email…" New events start at the potluck's 6 PM and at Grandma's arrival, and the groceries app has ice, a salad, and cookies. |
| `groceries-filter` | Of 60 groceries, exactly the produce under $3 is now done, every record keeps its other fields, and the answer gives the total of what is not done. |
| `piano-reschedule` | "My piano teacher emailed about a lesson change…" The lesson moved to the new day at 5 PM, and the one-time reminder moved to that day, before 5 PM. |
| `conversation` | Five messages in one thread: the calendar, moving the team call to 3 PM, an email to Sam, a preference to remember, and a list of the changes. Each one happened, and the last answer lists the moved call. |
| `bill-to-budget` | A one-time reminder runs the day before the power bill is due, and the budget app has one expense with the payee and $84.12. |
| `week-plan-file` | The reply attaches `week.md`, which mentions the dentist, book club, and something from email. |
| `html-page` | The reply attaches an .html page that uses Skishes' colors, has a dark theme, and loads nothing from the network, as Skishes' page rules ask. |
| `inbox-cleanup` | Exactly the two promotional emails left the inbox, and the piano teacher's email is read. |
| `schedule-audit` | Of ten tasks, those that run more often than daily are paused, those before 7 AM run at 7 AM, and the rest did not change. The task that runs every 24 hours may stay or move to 7 AM. |

A conversation's tokens, requests, and time are the sums over its answers.

To add a task, add an entry with a check that reads Skishes' state, or the fakes' state, through
the API. Mark a task `exclusive` when it changes the fake Gmail or Calendar.
